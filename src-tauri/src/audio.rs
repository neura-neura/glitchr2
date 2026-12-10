use rustfft::{num_complex::Complex32, FftPlanner};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    fs::File,
    io::{BufWriter, Seek, SeekFrom, Write},
    sync::mpsc,
    sync::{
        atomic::{AtomicBool, AtomicU8, Ordering},
        Arc, Mutex, RwLock,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};

pub const AUDIO_SNAPSHOT_EVENT: &str = "audio://snapshot";
pub const AUDIO_PCM_EVENT: &str = "audio://pcm";
pub const AUDIO_RECORDING_ERROR_EVENT: &str = "audio://recording-error";
const SAMPLE_RATE: usize = 48_000;
const SPECTRAL_FFT_SIZE: usize = 4_096;
const SPECTRAL_HOP_SIZE: usize = 512;
const CHANNELS: usize = 2;
const PCM_PACKET_FRAMES: usize = SAMPLE_RATE / 50;
const RECORDING_BUFFER_PERIODS: i64 = 16;
const EMIT_INTERVAL: Duration = Duration::from_millis(16);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AudioBand {
    Low,
    Mid,
    High,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioSnapshot {
    pub motion_level: f32,
    pub peak_intensity: f32,
    pub level: f32,
    pub input_rms: f32,
    pub band_rms: f32,
    pub spectral: SpectralAudio,
    pub zscore: f32,
    pub threshold: f32,
    pub peak: bool,
    pub device_id: String,
    pub device_name: String,
    pub error: Option<String>,
    pub seq: u64,
    pub captured_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpectralBand {
    pub energy: f32,
    pub pitch_hz: f32,
    pub pitch: f32,
    pub confidence: f32,
    pub change: f32,
}

#[derive(Debug, Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpectralAudio {
    pub low: SpectralBand,
    pub mid: SpectralBand,
    pub high: SpectralBand,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioMonitorStatus {
    pub running: bool,
    pub state: AudioMonitorState,
    pub device_id: Option<String>,
    pub band: AudioBand,
    pub sensitivity: f32,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[repr(u8)]
#[serde(rename_all = "lowercase")]
pub enum AudioMonitorState {
    Starting = 0,
    Running = 1,
    Failed = 2,
    Stopped = 3,
}

impl AudioMonitorState {
    fn from_raw(value: u8) -> Self {
        match value {
            0 => Self::Starting,
            1 => Self::Running,
            2 => Self::Failed,
            _ => Self::Stopped,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct MonitorConfig {
    band: AudioBand,
    sensitivity: f32,
}

#[derive(Debug, Clone, Copy)]
struct BandProfile {
    low_hz: Option<f32>,
    high_hz: Option<f32>,
    window_samples: usize,
    threshold_multiplier: f32,
    cooldown: Duration,
}

impl AudioBand {
    fn profile(self) -> BandProfile {
        match self {
            Self::Low => BandProfile {
                low_hz: None,
                high_hz: Some(250.0),
                window_samples: SAMPLE_RATE * 30 / 1_000,
                threshold_multiplier: 0.06,
                cooldown: Duration::from_millis(180),
            },
            Self::Mid => BandProfile {
                low_hz: Some(180.0),
                high_hz: Some(2_800.0),
                window_samples: SAMPLE_RATE * 15 / 1_000,
                threshold_multiplier: 0.15,
                cooldown: Duration::from_millis(140),
            },
            Self::High => BandProfile {
                low_hz: Some(3_500.0),
                high_hz: None,
                window_samples: SAMPLE_RATE * 8 / 1_000,
                threshold_multiplier: 0.30,
                cooldown: Duration::from_millis(100),
            },
        }
    }
}

fn clamp(value: f32, low: f32, high: f32) -> f32 {
    value.max(low).min(high)
}

fn band_motion_level(rms: f32, sensitivity: f32) -> f32 {
    // Smooth compression preserves loudness ordering and leaves headroom.
    // FFT band RMS is lower than broadband RMS: gain lifts it without
    // normalizing quiet hits to the same strength as loud ones.
    let amplitude = rms.max(0.0) * clamp(sensitivity, 10.0, 300.0) / 100.0 * 12.0;
    amplitude / (1.0 + amplitude)
}

fn spectral_with_sensitivity(mut spectral: SpectralAudio, sensitivity: f32) -> SpectralAudio {
    let gain = clamp(sensitivity, 10.0, 300.0) / 100.0;
    let scale_energy = |energy: f32| {
        let base_amplitude = energy / (1.0 - energy).max(1.0e-6);
        let amplitude = base_amplitude * gain;
        amplitude / (1.0 + amplitude)
    };
    spectral.low.energy = scale_energy(spectral.low.energy);
    spectral.mid.energy = scale_energy(spectral.mid.energy);
    spectral.high.energy = scale_energy(spectral.high.energy);
    spectral
}

/// Streaming, independent 3-band analysis. The 4096-sample history is shared
/// across bands and the FFT is only recomputed at the 512-sample hop cadence.
struct SpectralAnalyzer {
    ring: Vec<f32>,
    write_index: usize,
    samples_since_fft: usize,
    filled: bool,
    window: Vec<f32>,
    window_sum: f32,
    fft: Arc<dyn rustfft::Fft<f32>>,
    previous_magnitudes: Vec<f32>,
    latest: SpectralAudio,
}

impl SpectralAnalyzer {
    fn new(planner: &mut FftPlanner<f32>) -> Self {
        let denominator = (SPECTRAL_FFT_SIZE - 1) as f32;
        let window: Vec<f32> = (0..SPECTRAL_FFT_SIZE)
            .map(|index| 0.5 - 0.5 * (std::f32::consts::TAU * index as f32 / denominator).cos())
            .collect();
        let window_sum = window.iter().sum();

        Self {
            ring: vec![0.0; SPECTRAL_FFT_SIZE],
            write_index: 0,
            samples_since_fft: 0,
            filled: false,
            window,
            window_sum,
            fft: planner.plan_fft_forward(SPECTRAL_FFT_SIZE),
            previous_magnitudes: vec![0.0; SPECTRAL_FFT_SIZE / 2 + 1],
            latest: SpectralAudio::default(),
        }
    }

    fn latest(&self) -> SpectralAudio {
        self.latest
    }

    fn push(&mut self, samples: &[f32]) {
        for &sample in samples {
            self.ring[self.write_index] = if sample.is_finite() { sample } else { 0.0 };
            self.write_index = (self.write_index + 1) % SPECTRAL_FFT_SIZE;

            if !self.filled {
                if self.write_index == 0 {
                    self.filled = true;
                    self.samples_since_fft = 0;
                    self.analyze();
                }
            } else {
                self.samples_since_fft += 1;
                if self.samples_since_fft >= SPECTRAL_HOP_SIZE {
                    self.samples_since_fft = 0;
                    self.analyze();
                }
            }
        }
    }

    fn analyze(&mut self) {
        let mut spectrum: Vec<Complex32> = (0..SPECTRAL_FFT_SIZE)
            .map(|offset| {
                let index = (self.write_index + offset) % SPECTRAL_FFT_SIZE;
                Complex32::new(self.ring[index] * self.window[offset], 0.0)
            })
            .collect();
        self.fft.process(&mut spectrum);

        // Convert each FFT bin to approximately the sinusoid's peak amplitude.
        let magnitudes: Vec<f32> = spectrum
            .iter()
            .take(SPECTRAL_FFT_SIZE / 2 + 1)
            .map(|value| 2.0 * value.norm() / self.window_sum.max(1.0e-12))
            .collect();
        let resolution = SAMPLE_RATE as f32 / SPECTRAL_FFT_SIZE as f32;
        let low = analyze_spectral_band(
            &magnitudes,
            &self.previous_magnitudes,
            resolution,
            30.0,
            250.0,
            0.0015,
        );
        let mid = analyze_spectral_band(
            &magnitudes,
            &self.previous_magnitudes,
            resolution,
            250.0,
            3_500.0,
            0.0015,
        );
        let high = analyze_spectral_band(
            &magnitudes,
            &self.previous_magnitudes,
            resolution,
            3_500.0,
            16_000.0,
            0.0015,
        );

        self.latest = SpectralAudio { low, mid, high };
        self.previous_magnitudes = magnitudes;
    }
}

fn analyze_spectral_band(
    magnitudes: &[f32],
    previous: &[f32],
    bin_hz: f32,
    low_hz: f32,
    high_hz: f32,
    energy_gate: f32,
) -> SpectralBand {
    if magnitudes.is_empty() || bin_hz <= 0.0 {
        return SpectralBand::default();
    }

    let first_bin = ((low_hz / bin_hz).ceil() as usize).max(1);
    let last_bin = ((high_hz / bin_hz).floor() as usize).min(magnitudes.len() - 1);
    if first_bin > last_bin {
        return SpectralBand::default();
    }

    let bin_count = last_bin - first_bin + 1;
    let mut total_power = 0.0_f32;
    let mut magnitude_sum = 0.0_f32;
    let mut positive_flux = 0.0_f32;
    let mut peak_bin = first_bin;
    let mut peak_magnitude = 0.0_f32;

    for (bin, magnitude) in magnitudes
        .iter()
        .enumerate()
        .take(last_bin + 1)
        .skip(first_bin)
    {
        let magnitude = *magnitude;
        total_power += magnitude * magnitude;
        magnitude_sum += magnitude;
        positive_flux += (magnitude - previous.get(bin).copied().unwrap_or(0.0)).max(0.0);
        if magnitude > peak_magnitude {
            peak_bin = bin;
            peak_magnitude = magnitude;
        }
    }

    // One-sided FFT bins represent both sides of the spectrum. Divide by two
    // to recover the band's RMS energy, then use the legacy smooth compressor.
    let rms = (total_power * 0.5).sqrt();
    let energy = if rms >= energy_gate {
        band_motion_level(rms, 100.0)
    } else {
        0.0
    };
    let flux = if magnitude_sum > 1.0e-8 {
        clamp(positive_flux / magnitude_sum, 0.0, 1.0)
    } else {
        0.0
    };
    if energy == 0.0 || peak_magnitude <= 1.0e-8 || magnitude_sum <= 1.0e-8 {
        return SpectralBand {
            energy,
            change: flux,
            ..SpectralBand::default()
        };
    }

    let peak_power = peak_magnitude * peak_magnitude;
    let band_power = total_power.max(1.0e-12);
    let raw_confidence = peak_power / band_power;
    let uniform_share = 1.0 / bin_count as f32;
    let confidence = clamp(
        (raw_confidence - uniform_share) / (0.70 - uniform_share),
        0.0,
        1.0,
    );

    // A coherent peak dominates neighboring bins; diffuse/noisy spectra stay
    // below the threshold so their reported pitch does not jump randomly.
    const MIN_PITCH_CONFIDENCE: f32 = 0.30;
    if confidence < MIN_PITCH_CONFIDENCE {
        return SpectralBand {
            energy,
            confidence,
            change: flux,
            ..SpectralBand::default()
        };
    }

    let log_magnitude = |index: usize| magnitudes[index].max(1.0e-12).ln();
    let center = log_magnitude(peak_bin);
    let left = if peak_bin > 0 {
        log_magnitude(peak_bin - 1)
    } else {
        center
    };
    let right = if peak_bin + 1 < magnitudes.len() {
        log_magnitude(peak_bin + 1)
    } else {
        center
    };
    let denominator = left - 2.0 * center + right;
    let offset = if denominator.abs() > 1.0e-8 {
        clamp(0.5 * (left - right) / denominator, -0.5, 0.5)
    } else {
        0.0
    };
    let pitch_hz = clamp((peak_bin as f32 + offset) * bin_hz, low_hz, high_hz);
    let pitch = clamp((pitch_hz / low_hz).ln() / (high_hz / low_hz).ln(), 0.0, 1.0);

    SpectralBand {
        energy,
        pitch_hz,
        pitch,
        confidence,
        change: flux,
    }
}

pub(crate) fn rms_to_display_level(rms: f32) -> f32 {
    let dbfs = 20.0 * rms.max(1.0e-8).log10();
    clamp((dbfs + 60.0) / 48.0, 0.0, 1.0)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|duration| u64::try_from(duration.as_millis()).ok())
        .unwrap_or_default()
}

struct Analyzer {
    samples: VecDeque<f32>,
    history: VecDeque<f32>,
    planner: FftPlanner<f32>,
    spectral: SpectralAnalyzer,
    active_band: AudioBand,
    last_rms: f32,
    last_peak_at: Option<Instant>,
    smoothed_level: f32,
}

impl Analyzer {
    fn new(band: AudioBand) -> Self {
        let mut planner = FftPlanner::new();
        let spectral = SpectralAnalyzer::new(&mut planner);
        Self {
            samples: VecDeque::with_capacity(SAMPLE_RATE / 10),
            history: VecDeque::with_capacity(96),
            planner,
            spectral,
            active_band: band,
            last_rms: 0.0,
            last_peak_at: None,
            smoothed_level: 0.0,
        }
    }

    fn push(
        &mut self,
        mono_samples: &[f32],
        config: MonitorConfig,
        device_id: &str,
        device_name: &str,
    ) -> Vec<AudioSnapshot> {
        self.spectral.push(mono_samples);
        if config.band != self.active_band {
            self.active_band = config.band;
            self.samples.clear();
            self.history.clear();
            self.last_rms = 0.0;
            self.last_peak_at = None;
        }

        self.samples.extend(mono_samples.iter().copied());
        let profile = config.band.profile();
        let mut snapshots = Vec::new();
        while self.samples.len() >= profile.window_samples {
            let block: Vec<f32> = self.samples.drain(..profile.window_samples).collect();
            snapshots.push(self.analyze_block(&block, config, profile, device_id, device_name));
        }
        snapshots
    }

    fn analyze_block(
        &mut self,
        block: &[f32],
        config: MonitorConfig,
        profile: BandProfile,
        device_id: &str,
        device_name: &str,
    ) -> AudioSnapshot {
        let input_rms = (block.iter().map(|sample| sample * sample).sum::<f32>()
            / block.len().max(1) as f32
            + 1.0e-12)
            .sqrt();

        let denominator = (block.len().saturating_sub(1)).max(1) as f32;
        let mut spectrum: Vec<Complex32> = block
            .iter()
            .enumerate()
            .map(|(index, sample)| {
                let window = 0.5 - 0.5 * (std::f32::consts::TAU * index as f32 / denominator).cos();
                Complex32::new(sample * window, 0.0)
            })
            .collect();
        self.planner
            .plan_fft_forward(spectrum.len())
            .process(&mut spectrum);

        let mut band_power = 0.0_f32;
        let mut band_bins = 0_usize;
        let normalizer = block.len().max(1) as f32;
        for (index, value) in spectrum.iter().take(block.len() / 2 + 1).enumerate() {
            let frequency = index as f32 * SAMPLE_RATE as f32 / block.len().max(1) as f32;
            if profile.low_hz.is_some_and(|low| frequency < low)
                || profile.high_hz.is_some_and(|high| frequency > high)
            {
                continue;
            }
            let magnitude = value.norm() / normalizer;
            band_power += magnitude * magnitude;
            band_bins += 1;
        }
        let band_rms = (band_power / band_bins.max(1) as f32 + 1.0e-12).sqrt();

        if self.history.len() == 96 {
            self.history.pop_front();
        }
        self.history.push_back(band_rms);

        let sensitivity = clamp(config.sensitivity, 10.0, 300.0);
        let threshold = (profile.threshold_multiplier * 7.0).max(0.45) * (100.0 / sensitivity);
        let input_level = rms_to_display_level(input_rms);
        let (zscore, peak) = if self.history.len() < 8 {
            self.smoothed_level = self.smoothed_level * 0.82 + input_level * 0.18;
            (0.0, false)
        } else {
            let mean = self.history.iter().sum::<f32>() / self.history.len() as f32;
            let variance = self
                .history
                .iter()
                .map(|value| {
                    let delta = value - mean;
                    delta * delta
                })
                .sum::<f32>()
                / self.history.len() as f32;
            let standard_deviation = variance.sqrt().max(mean * 0.05).max(1.0e-6);
            let zscore = ((band_rms - mean) / standard_deviation).max(0.0);
            let peak_level = clamp(zscore / (threshold * 2.4).max(1.0), 0.0, 1.0);
            let raw_level = peak_level.max(input_level * 0.78);
            if raw_level > self.smoothed_level {
                self.smoothed_level = self.smoothed_level * 0.45 + raw_level * 0.55;
            } else {
                self.smoothed_level = self.smoothed_level * 0.88 + raw_level * 0.12;
            }

            let now = Instant::now();
            let cooldown_elapsed = match self.last_peak_at {
                Some(last_peak) => now.duration_since(last_peak) > profile.cooldown,
                None => true,
            };
            let peak = band_rms >= self.last_rms && zscore > threshold && cooldown_elapsed;
            if peak {
                self.last_peak_at = Some(now);
            }
            (zscore, peak)
        };
        self.last_rms = band_rms;

        let captured_at_ms = now_ms();
        AudioSnapshot {
            // Actual band amplitude drives motion; novelty/z-score only detects cuts.
            motion_level: band_motion_level(band_rms, sensitivity),
            peak_intensity: band_motion_level(band_rms, sensitivity),
            level: clamp(self.smoothed_level, 0.0, 1.0),
            input_rms,
            band_rms,
            // Sensitivity scales displayed band energy only. Detected note
            // frequencies and confidence remain invariant to gain settings.
            spectral: spectral_with_sensitivity(self.spectral.latest(), sensitivity),
            zscore,
            threshold,
            peak,
            device_id: device_id.to_owned(),
            device_name: device_name.to_owned(),
            error: None,
            seq: 0,
            captured_at_ms,
            updated_at_ms: captured_at_ms,
        }
    }
}

struct AudioWorker {
    stop: Arc<AtomicBool>,
    config: Arc<RwLock<MonitorConfig>>,
    lifecycle: Arc<WorkerLifecycle>,
    device_id: Option<String>,
    handle: JoinHandle<()>,
}

struct AudioRecordingWorker {
    stop: Arc<AtomicBool>,
    handle: JoinHandle<Result<(), String>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PcmAudioPacket {
    pub sample_rate: u32,
    pub channels: u32,
    pub pcm16_base64: String,
    pub captured_at_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioRecordingError {
    pub message: String,
}

struct WorkerLifecycle {
    state: AtomicU8,
    warning: Mutex<Option<String>>,
}

impl WorkerLifecycle {
    fn starting() -> Self {
        Self {
            state: AtomicU8::new(AudioMonitorState::Starting as u8),
            warning: Mutex::new(None),
        }
    }

    fn transition(&self, state: AudioMonitorState, warning: Option<String>) {
        if let Ok(mut current_warning) = self.warning.lock() {
            *current_warning = warning;
            self.state.store(state as u8, Ordering::Release);
            return;
        }
        self.state.store(state as u8, Ordering::Release);
    }

    fn mark_starting(&self) {
        self.transition(AudioMonitorState::Starting, None);
    }

    fn mark_running(&self) {
        self.transition(AudioMonitorState::Running, None);
    }

    fn mark_failed(&self, warning: String) {
        self.transition(AudioMonitorState::Failed, Some(warning));
    }

    fn mark_stopped(&self) {
        self.transition(AudioMonitorState::Stopped, None);
    }

    fn snapshot(&self) -> (AudioMonitorState, Option<String>) {
        let warning = self.warning.lock().ok().and_then(|warning| warning.clone());
        let state = AudioMonitorState::from_raw(self.state.load(Ordering::Acquire));
        (state, warning)
    }
}

#[derive(Default)]
pub struct AudioService {
    worker: Mutex<Option<AudioWorker>>,
    recording_worker: Mutex<Option<AudioRecordingWorker>>,
}

impl AudioService {
    fn start(
        &self,
        app: AppHandle,
        device_id: Option<String>,
        band: AudioBand,
        sensitivity: f32,
    ) -> Result<AudioMonitorStatus, String> {
        self.stop_internal()?;

        let sensitivity = normalize_sensitivity(sensitivity)?;
        let device_id = device_id.and_then(|id| {
            let trimmed = id.trim();
            (!trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("default"))
                .then(|| trimmed.to_owned())
        });
        let stop = Arc::new(AtomicBool::new(false));
        let config = Arc::new(RwLock::new(MonitorConfig { band, sensitivity }));
        let lifecycle = Arc::new(WorkerLifecycle::starting());
        let thread_stop = Arc::clone(&stop);
        let thread_config = Arc::clone(&config);
        let thread_lifecycle = Arc::clone(&lifecycle);
        let selected_device = device_id.clone();
        let handle = thread::Builder::new()
            .name("glitchr-wasapi-loopback".into())
            .spawn(move || {
                run_audio_worker(
                    app,
                    thread_stop,
                    thread_config,
                    thread_lifecycle,
                    selected_device,
                );
            })
            .map_err(|error| format!("Could not start the audio monitor: {error}"))?;

        let mut worker = self
            .worker
            .lock()
            .map_err(|_| "The audio monitor state is unavailable.".to_owned())?;
        *worker = Some(AudioWorker {
            stop,
            config,
            lifecycle: Arc::clone(&lifecycle),
            device_id: device_id.clone(),
            handle,
        });

        let (state, warning) = lifecycle.snapshot();

        Ok(AudioMonitorStatus {
            running: state == AudioMonitorState::Running,
            state,
            device_id,
            band,
            sensitivity,
            warning,
        })
    }

    fn update(
        &self,
        band: Option<AudioBand>,
        sensitivity: Option<f32>,
    ) -> Result<AudioMonitorStatus, String> {
        let worker = self
            .worker
            .lock()
            .map_err(|_| "The audio monitor state is unavailable.".to_owned())?;
        let worker = worker
            .as_ref()
            .ok_or_else(|| "The audio monitor is not running.".to_owned())?;
        let mut config = worker
            .config
            .write()
            .map_err(|_| "The audio monitor configuration is unavailable.".to_owned())?;
        if let Some(band) = band {
            config.band = band;
        }
        if let Some(sensitivity) = sensitivity {
            config.sensitivity = normalize_sensitivity(sensitivity)?;
        }

        let (state, warning) = worker.lifecycle.snapshot();
        Ok(AudioMonitorStatus {
            running: state == AudioMonitorState::Running,
            state,
            device_id: worker.device_id.clone(),
            band: config.band,
            sensitivity: config.sensitivity,
            warning,
        })
    }

    fn stop_internal(&self) -> Result<(), String> {
        let worker = self
            .worker
            .lock()
            .map_err(|_| "The audio monitor state is unavailable.".to_owned())?
            .take();
        if let Some(worker) = worker {
            worker.stop.store(true, Ordering::Release);
            worker
                .handle
                .join()
                .map_err(|_| "The audio monitor thread ended unexpectedly.".to_owned())?;
        }
        Ok(())
    }

    fn start_recording(
        &self,
        app: AppHandle,
        device_id: Option<String>,
        recording_id: Option<String>,
    ) -> Result<u64, String> {
        let mut recording_worker = self
            .recording_worker
            .lock()
            .map_err(|_| "The audio recording state is unavailable.".to_owned())?;
        if recording_worker.is_some() {
            return Err("System audio is already being recorded.".into());
        }
        let wav = if let Some(id) = recording_id {
            if !crate::recording::valid_recording_id(&id) {
                return Err("Invalid audio recording ID.".into());
            }
            let path = app
                .path()
                .app_cache_dir()
                .map_err(|error| error.to_string())?
                .join("glitchr-recordings")
                .join(format!("{id}.wav"));
            Some(
                WavCapture::new(File::create(path).map_err(|error| error.to_string())?)
                    .map_err(|error| error.to_string())?,
            )
        } else {
            None
        };
        let device_id = normalize_device_id(device_id);
        let stop = Arc::new(AtomicBool::new(false));
        let thread_stop = Arc::clone(&stop);
        let (ready_sender, ready_receiver) = mpsc::sync_channel(1);
        let selected_device = device_id.clone();
        let handle = thread::Builder::new()
            .name("glitchr-wasapi-recording".into())
            .spawn(move || {
                run_audio_recording_worker(app, thread_stop, selected_device, ready_sender, wav)
            })
            .map_err(|error| format!("Could not start system audio recording: {error}"))?;

        match ready_receiver.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(started_at_ms)) => {
                *recording_worker = Some(AudioRecordingWorker { stop, handle });
                Ok(started_at_ms)
            }
            Ok(Err(error)) => {
                let _ = handle.join();
                Err(error)
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                stop.store(true, Ordering::Release);
                let _ = handle.join();
                Err("Timed out while opening the Windows audio loopback device.".into())
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                let _ = handle.join();
                Err("The Windows audio recording thread ended unexpectedly.".into())
            }
        }
    }

    fn stop_recording(&self) -> Result<(), String> {
        let worker = self
            .recording_worker
            .lock()
            .map_err(|_| "The audio recording state is unavailable.".to_owned())?
            .take();
        if let Some(worker) = worker {
            worker.stop.store(true, Ordering::Release);
            worker.handle.join().map_err(|_| {
                "The system-audio recording thread ended unexpectedly.".to_owned()
            })??;
        }
        Ok(())
    }

    pub fn stop_lossy(&self) {
        let _ = self.stop_internal();
        let _ = self.stop_recording();
    }
}

impl Drop for AudioService {
    fn drop(&mut self) {
        self.stop_lossy();
    }
}

fn normalize_sensitivity(value: f32) -> Result<f32, String> {
    if !value.is_finite() {
        return Err("Audio sensitivity must be a finite number.".into());
    }
    Ok(clamp(value, 10.0, 300.0))
}

fn normalize_device_id(device_id: Option<String>) -> Option<String> {
    device_id.and_then(|id| {
        let trimmed = id.trim();
        (!trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("default"))
            .then(|| trimmed.to_owned())
    })
}

fn encode_pcm16_base64(interleaved: &[f32]) -> String {
    use base64::{engine::general_purpose::STANDARD, Engine as _};

    let mut bytes = Vec::with_capacity(interleaved.len() * 2);
    for sample in interleaved {
        let scaled = (sample.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16;
        bytes.extend_from_slice(&scaled.to_le_bytes());
    }
    STANDARD.encode(bytes)
}

fn recording_buffer_duration(default_period_hns: i64) -> Result<i64, String> {
    default_period_hns
        .checked_mul(RECORDING_BUFFER_PERIODS)
        .filter(|duration| *duration > 0)
        .ok_or_else(|| "The Windows audio device reported an invalid buffer period.".to_owned())
}

struct WavCapture {
    file: BufWriter<File>,
    bytes: u32,
    clock: Option<(u64, u64)>,
}

impl WavCapture {
    fn new(file: File) -> std::io::Result<Self> {
        let mut file = BufWriter::with_capacity(256 * 1024, file);
        file.write_all(&[0; 44])?;
        Ok(Self {
            file,
            bytes: 0,
            clock: None,
        })
    }

    fn write_packet(
        &mut self,
        data: &[u8],
        silent: bool,
        gap: bool,
        timestamp: Option<u64>,
        elapsed: Duration,
    ) -> std::io::Result<()> {
        let frame_bytes = (CHANNELS * 4) as u64;
        let frames = data.len() as u64 / frame_bytes;
        let written = u64::from(self.bytes) / frame_bytes;
        if let Some(timestamp) = timestamp {
            let (base, origin) = *self.clock.get_or_insert_with(|| {
                let elapsed_frames = (elapsed.as_secs_f64() * SAMPLE_RATE as f64) as u64;
                (
                    timestamp,
                    written.max(elapsed_frames.saturating_sub(frames)),
                )
            });
            // WASAPI provides this timestamp in 100 ns units regardless of endpoint sample rate.
            let expected = origin.saturating_add(
                timestamp
                    .saturating_sub(base)
                    .saturating_mul(SAMPLE_RATE as u64)
                    / 10_000_000,
            );
            let missing = expected.saturating_sub(written);
            if (written == 0 || gap || missing > SAMPLE_RATE as u64 / 10)
                && missing <= SAMPLE_RATE as u64 * 30
            {
                self.write_silence(missing * frame_bytes)?;
            }
        }
        if silent {
            self.write_silence(data.len() as u64)
        } else {
            self.write(data)
        }
    }

    fn write(&mut self, data: &[u8]) -> std::io::Result<()> {
        self.bytes = self
            .bytes
            .checked_add(data.len() as u32)
            .filter(|size| *size <= u32::MAX - 36)
            .ok_or_else(|| {
                std::io::Error::other("Loopback recording exceeded the WAV size limit")
            })?;
        self.file.write_all(data)
    }

    fn write_silence(&mut self, mut bytes: u64) -> std::io::Result<()> {
        let zeroes = [0; 4096];
        while bytes > 0 {
            let size = bytes.min(zeroes.len() as u64) as usize;
            self.write(&zeroes[..size])?;
            bytes -= size as u64;
        }
        Ok(())
    }

    fn finish(&mut self) -> std::io::Result<()> {
        self.file.seek(SeekFrom::Start(0))?;
        self.file.write_all(b"RIFF")?;
        self.file.write_all(&(36 + self.bytes).to_le_bytes())?;
        self.file.write_all(b"WAVEfmt ")?;
        self.file.write_all(&16_u32.to_le_bytes())?;
        self.file.write_all(&3_u16.to_le_bytes())?; // IEEE float
        self.file.write_all(&(CHANNELS as u16).to_le_bytes())?;
        self.file.write_all(&(SAMPLE_RATE as u32).to_le_bytes())?;
        self.file
            .write_all(&((SAMPLE_RATE * CHANNELS * 4) as u32).to_le_bytes())?;
        self.file
            .write_all(&((CHANNELS * 4) as u16).to_le_bytes())?;
        self.file.write_all(&32_u16.to_le_bytes())?;
        self.file.write_all(b"data")?;
        self.file.write_all(&self.bytes.to_le_bytes())?;
        self.file.flush()
    }
}

fn publish(app: &AppHandle, sequence: &mut u64, mut snapshot: AudioSnapshot) {
    *sequence = sequence.saturating_add(1);
    snapshot.seq = *sequence;
    let _ = app.emit(AUDIO_SNAPSHOT_EVENT, snapshot);
}

fn error_snapshot(device_id: Option<&str>, message: String) -> AudioSnapshot {
    let captured_at_ms = now_ms();
    AudioSnapshot {
        motion_level: 0.0,
        peak_intensity: 0.0,
        level: 0.0,
        input_rms: 0.0,
        band_rms: 0.0,
        spectral: SpectralAudio::default(),
        zscore: 0.0,
        threshold: 0.0,
        peak: false,
        device_id: device_id.unwrap_or_default().to_owned(),
        device_name: String::new(),
        error: Some(message),
        seq: 0,
        captured_at_ms,
        updated_at_ms: captured_at_ms,
    }
}

fn wait_until_retry(stop: &AtomicBool) {
    for _ in 0..10 {
        if stop.load(Ordering::Acquire) {
            break;
        }
        thread::sleep(Duration::from_millis(100));
    }
}

struct WorkerExitGuard<'a> {
    stop: &'a AtomicBool,
    lifecycle: &'a WorkerLifecycle,
}

impl Drop for WorkerExitGuard<'_> {
    fn drop(&mut self) {
        if self.stop.load(Ordering::Acquire) {
            self.lifecycle.mark_stopped();
            return;
        }
        let (state, _) = self.lifecycle.snapshot();
        if state != AudioMonitorState::Failed {
            self.lifecycle
                .mark_failed("The audio monitor stopped unexpectedly.".to_owned());
        }
    }
}

fn run_audio_worker(
    app: AppHandle,
    stop: Arc<AtomicBool>,
    config: Arc<RwLock<MonitorConfig>>,
    lifecycle: Arc<WorkerLifecycle>,
    device_id: Option<String>,
) {
    let _exit_guard = WorkerExitGuard {
        stop: &stop,
        lifecycle: &lifecycle,
    };
    let mut sequence = 0_u64;
    let _com = match platform::ComGuard::initialize() {
        Ok(guard) => guard,
        Err(error) => {
            lifecycle.mark_failed(error.clone());
            publish(
                &app,
                &mut sequence,
                error_snapshot(device_id.as_deref(), error),
            );
            return;
        }
    };

    while !stop.load(Ordering::Acquire) {
        lifecycle.mark_starting();
        match platform::capture_session(
            &app,
            &stop,
            &config,
            &lifecycle,
            device_id.as_deref(),
            &mut sequence,
        ) {
            Ok(()) => break,
            Err(error) => {
                lifecycle.mark_failed(error.clone());
                publish(
                    &app,
                    &mut sequence,
                    error_snapshot(device_id.as_deref(), error),
                );
                wait_until_retry(&stop);
            }
        }
    }
}

fn run_audio_recording_worker(
    app: AppHandle,
    stop: Arc<AtomicBool>,
    device_id: Option<String>,
    ready: mpsc::SyncSender<Result<u64, String>>,
    wav: Option<WavCapture>,
) -> Result<(), String> {
    let _com = match platform::ComGuard::initialize() {
        Ok(guard) => guard,
        Err(error) => {
            let _ = ready.send(Err(error.clone()));
            return Err(error);
        }
    };
    let result =
        platform::capture_recording_session(&app, &stop, device_id.as_deref(), ready.clone(), wav);
    if let Err(error) = &result {
        let _ = ready.send(Err(error.clone()));
    }
    result
}

#[tauri::command]
pub fn list_audio_devices() -> Result<Vec<AudioDevice>, String> {
    thread::Builder::new()
        .name("glitchr-wasapi-enumeration".into())
        .spawn(platform::list_render_devices)
        .map_err(|error| format!("Could not enumerate audio devices: {error}"))?
        .join()
        .map_err(|_| "The audio device enumeration thread ended unexpectedly.".to_owned())?
}

#[tauri::command(rename_all = "camelCase")]
pub fn start_audio_monitor(
    app: AppHandle,
    state: State<'_, AudioService>,
    device_id: Option<String>,
    band: AudioBand,
    sensitivity: f32,
) -> Result<AudioMonitorStatus, String> {
    state.start(app, device_id, band, sensitivity)
}

#[tauri::command(rename_all = "camelCase")]
pub fn update_audio_monitor(
    state: State<'_, AudioService>,
    band: Option<AudioBand>,
    sensitivity: Option<f32>,
) -> Result<AudioMonitorStatus, String> {
    state.update(band, sensitivity)
}

#[tauri::command]
pub fn stop_audio_monitor(state: State<'_, AudioService>) -> Result<AudioMonitorStatus, String> {
    state.stop_internal()?;
    Ok(AudioMonitorStatus {
        running: false,
        state: AudioMonitorState::Stopped,
        device_id: None,
        band: AudioBand::Low,
        sensitivity: 100.0,
        warning: None,
    })
}

#[tauri::command(rename_all = "camelCase")]
pub fn start_audio_recording(
    app: AppHandle,
    state: State<'_, AudioService>,
    device_id: Option<String>,
    recording_id: Option<String>,
) -> Result<u64, String> {
    state.start_recording(app, device_id, recording_id)
}

#[tauri::command]
pub fn stop_audio_recording(state: State<'_, AudioService>) -> Result<(), String> {
    state.stop_recording()
}

#[cfg(windows)]
mod platform {
    use super::*;
    use wasapi::{
        deinitialize, initialize_mta, DeviceEnumerator, Direction, SampleType, StreamMode,
        WaveFormat,
    };

    pub(super) struct ComGuard;

    impl ComGuard {
        pub(super) fn initialize() -> Result<Self, String> {
            initialize_mta()
                .ok()
                .map_err(|error| format!("Could not initialize Windows audio: {error}"))?;
            Ok(Self)
        }
    }

    impl Drop for ComGuard {
        fn drop(&mut self) {
            deinitialize();
        }
    }

    pub(super) fn list_render_devices() -> Result<Vec<AudioDevice>, String> {
        let _com = ComGuard::initialize()?;
        let enumerator = DeviceEnumerator::new()
            .map_err(|error| format!("Could not access Windows audio devices: {error}"))?;
        let default_id = enumerator
            .get_default_device(&Direction::Render)
            .and_then(|device| device.get_id())
            .ok();
        let collection = enumerator
            .get_device_collection(&Direction::Render)
            .map_err(|error| format!("Could not enumerate Windows output devices: {error}"))?;
        let mut devices = Vec::new();
        for device in &collection {
            let Ok(device) = device else {
                continue;
            };
            let Ok(id) = device.get_id() else {
                continue;
            };
            let name = device.get_friendlyname().unwrap_or_else(|_| id.clone());
            devices.push(AudioDevice {
                is_default: default_id.as_deref() == Some(id.as_str()),
                id,
                name,
            });
        }
        devices.sort_unstable_by(|left, right| {
            right
                .is_default
                .cmp(&left.is_default)
                .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
        });
        Ok(devices)
    }

    pub(super) fn capture_session(
        app: &AppHandle,
        stop: &AtomicBool,
        config: &RwLock<MonitorConfig>,
        lifecycle: &WorkerLifecycle,
        selected_device_id: Option<&str>,
        sequence: &mut u64,
    ) -> Result<(), String> {
        let enumerator = DeviceEnumerator::new()
            .map_err(|error| format!("Could not access Windows audio devices: {error}"))?;
        let device = if let Some(id) = selected_device_id {
            enumerator
                .get_device(id)
                .map_err(|error| format!("The selected audio output is unavailable: {error}"))?
        } else {
            enumerator
                .get_default_device(&Direction::Render)
                .map_err(|error| format!("No default Windows audio output is available: {error}"))?
        };
        let resolved_device_id = device
            .get_id()
            .map_err(|error| format!("Could not read the audio device ID: {error}"))?;
        let device_name = device
            .get_friendlyname()
            .unwrap_or_else(|_| resolved_device_id.clone());
        let mut audio_client = device
            .get_iaudioclient()
            .map_err(|error| format!("Could not open the audio loopback device: {error}"))?;
        let desired_format =
            WaveFormat::new(32, 32, &SampleType::Float, SAMPLE_RATE, CHANNELS, None);
        let (default_period, _) = audio_client
            .get_device_period()
            .map_err(|error| format!("Could not query the audio device period: {error}"))?;
        let mode = StreamMode::EventsShared {
            autoconvert: true,
            buffer_duration_hns: default_period,
        };
        audio_client
            .initialize_client(&desired_format, &Direction::Capture, &mode)
            .map_err(|error| format!("Could not initialize WASAPI loopback: {error}"))?;
        let event = audio_client
            .set_get_eventhandle()
            .map_err(|error| format!("Could not create the WASAPI event: {error}"))?;
        let capture_client = audio_client
            .get_audiocaptureclient()
            .map_err(|error| format!("Could not initialize WASAPI capture: {error}"))?;
        audio_client
            .start_stream()
            .map_err(|error| format!("Could not start WASAPI loopback: {error}"))?;
        lifecycle.mark_running();

        let captured_at_ms = now_ms();
        publish(
            app,
            sequence,
            AudioSnapshot {
                motion_level: 0.0,
                peak_intensity: 0.0,
                level: 0.0,
                input_rms: 0.0,
                band_rms: 0.0,
                spectral: SpectralAudio::default(),
                zscore: 0.0,
                threshold: 0.0,
                peak: false,
                device_id: resolved_device_id.clone(),
                device_name: device_name.clone(),
                error: None,
                seq: 0,
                captured_at_ms,
                updated_at_ms: captured_at_ms,
            },
        );

        let initial_band = config
            .read()
            .map_err(|_| "The audio monitor configuration is unavailable.".to_owned())?
            .band;
        let mut analyzer = Analyzer::new(initial_band);
        let bytes_per_frame = desired_format.get_blockalign() as usize;
        let mut last_emit = Instant::now()
            .checked_sub(EMIT_INTERVAL)
            .unwrap_or_else(Instant::now);
        let mut pending: Option<AudioSnapshot> = None;
        let mut pending_peak = false;
        let mut pending_intensity = 0.0_f32;

        let capture_result = (|| {
            while !stop.load(Ordering::Acquire) {
                // A timeout is expected while the output is idle; polling the stop flag keeps shutdown fast.
                let _ = event.wait_for_event(100);
                loop {
                    let packet_frames = capture_client
                        .get_next_packet_size()
                        .map_err(|error| format!("WASAPI loopback was interrupted: {error}"))?
                        .unwrap_or_default();
                    if packet_frames == 0 {
                        break;
                    }

                    let mut bytes = vec![0_u8; packet_frames as usize * bytes_per_frame];
                    let (frames_read, info) = capture_client
                        .read_from_device(&mut bytes)
                        .map_err(|error| format!("Could not read WASAPI loopback data: {error}"))?;
                    bytes.truncate(frames_read as usize * bytes_per_frame);
                    let mono = if info.flags.silent {
                        vec![0.0; frames_read as usize]
                    } else {
                        decode_float32_stereo(&bytes)
                    };
                    let current_config = *config.read().map_err(|_| {
                        "The audio monitor configuration is unavailable.".to_owned()
                    })?;
                    for snapshot in
                        analyzer.push(&mono, current_config, &resolved_device_id, &device_name)
                    {
                        pending_peak |= snapshot.peak;
                        pending_intensity = pending_intensity.max(snapshot.peak_intensity);
                        pending = Some(snapshot);
                    }
                }

                if last_emit.elapsed() >= EMIT_INTERVAL {
                    if let Some(mut snapshot) = pending.take() {
                        snapshot.peak |= pending_peak;
                        snapshot.peak_intensity = pending_intensity;
                        pending_peak = false;
                        pending_intensity = 0.0;
                        publish(app, sequence, snapshot);
                        last_emit = Instant::now();
                    }
                }
            }
            Ok(())
        })();

        if let Some(mut snapshot) = pending {
            snapshot.peak |= pending_peak;
            snapshot.peak_intensity = pending_intensity;
            publish(app, sequence, snapshot);
        }
        let _ = audio_client.stop_stream();
        capture_result
    }

    pub(super) fn capture_recording_session(
        app: &AppHandle,
        stop: &AtomicBool,
        selected_device_id: Option<&str>,
        ready: mpsc::SyncSender<Result<u64, String>>,
        mut wav: Option<WavCapture>,
    ) -> Result<(), String> {
        let enumerator = DeviceEnumerator::new()
            .map_err(|error| format!("Could not access Windows audio devices: {error}"))?;
        let device = if let Some(id) = selected_device_id {
            enumerator
                .get_device(id)
                .map_err(|error| format!("The selected audio output is unavailable: {error}"))?
        } else {
            enumerator
                .get_default_device(&Direction::Render)
                .map_err(|error| format!("No default Windows audio output is available: {error}"))?
        };
        let mut audio_client = device
            .get_iaudioclient()
            .map_err(|error| format!("Could not open the audio loopback device: {error}"))?;
        let desired_format =
            WaveFormat::new(32, 32, &SampleType::Float, SAMPLE_RATE, CHANNELS, None);
        let (default_period, _) = audio_client
            .get_device_period()
            .map_err(|error| format!("Could not query the audio device period: {error}"))?;
        let buffer_duration_hns = recording_buffer_duration(default_period)?;
        let mode = StreamMode::EventsShared {
            autoconvert: true,
            buffer_duration_hns,
        };
        audio_client
            .initialize_client(&desired_format, &Direction::Capture, &mode)
            .map_err(|error| format!("Could not initialize WASAPI loopback recording: {error}"))?;
        let event = audio_client
            .set_get_eventhandle()
            .map_err(|error| format!("Could not create the WASAPI recording event: {error}"))?;
        let capture_client = audio_client
            .get_audiocaptureclient()
            .map_err(|error| format!("Could not initialize WASAPI audio recording: {error}"))?;
        audio_client
            .start_stream()
            .map_err(|error| format!("Could not start WASAPI audio recording: {error}"))?;
        let started = Instant::now();
        let _ = ready.send(Ok(now_ms()));

        let bytes_per_frame = desired_format.get_blockalign() as usize;
        let packet_samples = PCM_PACKET_FRAMES * CHANNELS;
        let mut pending_pcm = Vec::with_capacity(packet_samples * 2);
        let mut bytes = Vec::new();
        let capture_result: Result<(), String> = (|| {
            while !stop.load(Ordering::Acquire) {
                let _ = event.wait_for_event(100);
                loop {
                    let packet_frames = capture_client
                        .get_next_packet_size()
                        .map_err(|error| format!("WASAPI recording was interrupted: {error}"))?
                        .unwrap_or_default();
                    if packet_frames == 0 {
                        break;
                    }

                    bytes.resize(packet_frames as usize * bytes_per_frame, 0);
                    let (frames_read, info) =
                        capture_client
                            .read_from_device(&mut bytes)
                            .map_err(|error| {
                                format!("Could not read WASAPI recording data: {error}")
                            })?;
                    bytes.truncate(frames_read as usize * bytes_per_frame);
                    if let Some(wav) = &mut wav {
                        wav.write_packet(
                            &bytes,
                            info.flags.silent,
                            info.flags.data_discontinuity,
                            (!info.flags.timestamp_error).then_some(info.timestamp),
                            started.elapsed(),
                        )
                        .map_err(|error| format!("Could not write loopback audio: {error}"))?;
                        continue;
                    }
                    let interleaved = if info.flags.silent {
                        vec![0.0; frames_read as usize * CHANNELS]
                    } else {
                        decode_float32_interleaved_stereo(&bytes)
                    };
                    pending_pcm.extend(interleaved);
                    while pending_pcm.len() >= packet_samples {
                        emit_pcm_packet(app, &pending_pcm[..packet_samples]);
                        pending_pcm.drain(..packet_samples);
                    }
                }
            }
            Ok(())
        })();
        if !pending_pcm.is_empty() {
            emit_pcm_packet(app, &pending_pcm);
        }
        let _ = audio_client.stop_stream();
        let wav_result = wav.as_mut().map_or(Ok(()), |wav| {
            wav.finish()
                .map_err(|error| format!("Could not finalize loopback audio: {error}"))
        });
        let capture_result = capture_result.and(wav_result);
        if let Err(error) = &capture_result {
            if !stop.load(Ordering::Acquire) {
                let _ = app.emit(
                    AUDIO_RECORDING_ERROR_EVENT,
                    AudioRecordingError {
                        message: error.clone(),
                    },
                );
            }
        }
        capture_result
    }

    fn emit_pcm_packet(app: &AppHandle, interleaved: &[f32]) {
        let _ = app.emit(
            AUDIO_PCM_EVENT,
            PcmAudioPacket {
                sample_rate: SAMPLE_RATE as u32,
                channels: CHANNELS as u32,
                pcm16_base64: encode_pcm16_base64(interleaved),
                captured_at_ms: now_ms(),
            },
        );
    }

    fn decode_float32_interleaved_stereo(bytes: &[u8]) -> Vec<f32> {
        bytes
            .chunks_exact(size_of::<f32>())
            .map(|sample| f32::from_le_bytes(sample.try_into().unwrap_or_default()))
            .collect()
    }

    fn decode_float32_stereo(bytes: &[u8]) -> Vec<f32> {
        decode_float32_interleaved_stereo(bytes)
            .chunks_exact(CHANNELS)
            .map(|frame| (frame[0] + frame[1]) * 0.5)
            .collect()
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;

    pub(super) struct ComGuard;

    impl ComGuard {
        pub(super) fn initialize() -> Result<Self, String> {
            Ok(Self)
        }
    }

    pub(super) fn list_render_devices() -> Result<Vec<AudioDevice>, String> {
        Err("System-audio loopback is currently available on Windows only.".into())
    }

    pub(super) fn capture_session(
        _app: &AppHandle,
        _stop: &AtomicBool,
        _config: &RwLock<MonitorConfig>,
        _lifecycle: &WorkerLifecycle,
        _selected_device_id: Option<&str>,
        _sequence: &mut u64,
    ) -> Result<(), String> {
        Err("System-audio loopback is currently available on Windows only.".into())
    }

    pub(super) fn capture_recording_session(
        _app: &AppHandle,
        _stop: &AtomicBool,
        _selected_device_id: Option<&str>,
        _ready: mpsc::SyncSender<Result<u64, String>>,
        _wav: Option<WavCapture>,
    ) -> Result<(), String> {
        Err("System-audio loopback is currently available on Windows only.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_wav_preserves_pcm_and_clocked_silence() {
        let path = std::env::temp_dir().join(format!(
            "glitchr-loopback-{}-{}.wav",
            std::process::id(),
            now_ms()
        ));
        let mut writer = WavCapture::new(File::create(&path).unwrap()).unwrap();
        let frame = [0, 0, 0, 63, 0, 0, 0, 191];
        writer
            .write_packet(&frame, false, false, Some(1_000_000), Duration::ZERO)
            .unwrap();
        writer
            .write_packet(
                &frame,
                true,
                true,
                Some(1_001_000),
                Duration::from_micros(100),
            )
            .unwrap();
        writer.finish().unwrap();
        drop(writer);
        let bytes = std::fs::read(&path).unwrap();
        std::fs::remove_file(path).unwrap();
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(u32::from_le_bytes(bytes[40..44].try_into().unwrap()), 40);
        assert_eq!(&bytes[44..52], &frame);
        assert!(bytes[52..].iter().all(|&sample| sample == 0));
    }

    fn tone_samples(frequencies: &[(f32, f32)], frames: usize) -> Vec<f32> {
        (0..frames)
            .map(|index| {
                frequencies
                    .iter()
                    .map(|(frequency, amplitude)| {
                        amplitude
                            * (std::f32::consts::TAU * frequency * index as f32
                                / SAMPLE_RATE as f32)
                                .sin()
                    })
                    .sum()
            })
            .collect()
    }

    fn analyze_spectrum(samples: &[f32]) -> SpectralAudio {
        let mut planner = FftPlanner::new();
        let mut analyzer = SpectralAnalyzer::new(&mut planner);
        analyzer.push(samples);
        analyzer.latest()
    }

    #[test]
    fn motion_preserves_hit_amplitude_and_has_headroom() {
        assert_eq!(band_motion_level(0.0, 100.0), 0.0);
        let soft = band_motion_level(0.01, 100.0);
        let loud = band_motion_level(0.08, 100.0);
        assert!(loud > soft * 3.0);
        assert!(band_motion_level(0.2, 100.0) > loud);
        assert!(band_motion_level(1.0, 100.0) < 1.0);
        assert!(band_motion_level(0.01, 200.0) > soft);
    }

    #[test]
    fn recording_pcm_is_interleaved_little_endian_pcm16_base64() {
        use base64::{engine::general_purpose::STANDARD, Engine as _};

        let encoded = encode_pcm16_base64(&[-1.0, -0.5, 0.0, 0.5, 1.0, f32::NAN]);
        let decoded = STANDARD.decode(encoded).unwrap();
        let samples: Vec<i16> = decoded
            .chunks_exact(2)
            .map(|sample| i16::from_le_bytes([sample[0], sample[1]]))
            .collect();

        assert_eq!(samples, [-32_767, -16_384, 0, 16_384, 32_767, 0]);
    }

    #[test]
    fn recording_capture_buffer_has_headroom_for_packet_emission() {
        assert_eq!(recording_buffer_duration(100_000).unwrap(), 1_600_000);
        assert!(recording_buffer_duration(0).is_err());
        assert!(recording_buffer_duration(i64::MAX).is_err());
    }

    #[test]
    fn rms_display_scaling_matches_the_legacy_meter() {
        let minus_sixty_db = 10.0_f32.powf(-60.0 / 20.0);
        let minus_twelve_db = 10.0_f32.powf(-12.0 / 20.0);
        assert!((rms_to_display_level(minus_sixty_db) - 0.0).abs() < 1.0e-5);
        assert!((rms_to_display_level(minus_twelve_db) - 1.0).abs() < 1.0e-5);
        assert_eq!(rms_to_display_level(0.0), 0.0);
        assert_eq!(rms_to_display_level(1.0), 1.0);
    }

    #[test]
    fn sensitivity_is_finite_and_clamped() {
        assert_eq!(normalize_sensitivity(1.0).unwrap(), 10.0);
        assert_eq!(normalize_sensitivity(900.0).unwrap(), 300.0);
        assert!(normalize_sensitivity(f32::NAN).is_err());
    }

    #[test]
    fn worker_lifecycle_reports_real_state_and_clears_stale_errors() {
        let lifecycle = WorkerLifecycle::starting();
        assert_eq!(lifecycle.snapshot(), (AudioMonitorState::Starting, None));

        lifecycle.mark_failed("device unavailable".to_owned());
        assert_eq!(
            lifecycle.snapshot(),
            (
                AudioMonitorState::Failed,
                Some("device unavailable".to_owned())
            )
        );

        lifecycle.mark_running();
        assert_eq!(lifecycle.snapshot(), (AudioMonitorState::Running, None));
        lifecycle.mark_stopped();
        assert_eq!(lifecycle.snapshot(), (AudioMonitorState::Stopped, None));
    }

    #[test]
    fn spectral_low_band_resolves_55_and_82_hz_notes() {
        let frames = SPECTRAL_FFT_SIZE + SAMPLE_RATE / 5;
        let low_a = analyze_spectrum(&tone_samples(&[(55.0, 0.35)], frames)).low;
        let low_b = analyze_spectrum(&tone_samples(&[(82.0, 0.35)], frames)).low;

        assert!(low_a.confidence > 0.5, "{low_a:?}");
        assert!(low_b.confidence > 0.5, "{low_b:?}");
        assert!((low_a.pitch_hz - 55.0).abs() < 5.0, "{low_a:?}");
        assert!((low_b.pitch_hz - 82.0).abs() < 5.0, "{low_b:?}");
        assert!(low_b.pitch_hz - low_a.pitch_hz > 20.0);
        assert!((0.0..=1.0).contains(&low_a.pitch));
    }

    #[test]
    fn spectral_bands_track_simultaneous_low_mid_and_high_tones() {
        let mixed = analyze_spectrum(&tone_samples(
            &[(82.0, 0.30), (1_000.0, 0.24), (8_000.0, 0.18)],
            SPECTRAL_FFT_SIZE + SAMPLE_RATE / 5,
        ));

        for (band, expected) in [
            (mixed.low, 82.0),
            (mixed.mid, 1_000.0),
            (mixed.high, 8_000.0),
        ] {
            assert!(band.energy > 0.0, "{band:?}");
            assert!(band.confidence > 0.5, "{band:?}");
            assert!(
                (band.pitch_hz - expected).abs() < expected * 0.02,
                "{band:?}"
            );
            assert!((0.0..=1.0).contains(&band.pitch));
            assert!((0.0..=1.0).contains(&band.change));
        }
        assert!(mixed.low.energy > mixed.high.energy);
    }

    #[test]
    fn sensitivity_changes_energy_without_changing_pitch_measurements() {
        let spectral = analyze_spectrum(&tone_samples(
            &[(82.0, 0.25)],
            SPECTRAL_FFT_SIZE + SAMPLE_RATE / 5,
        ));
        let quiet = spectral_with_sensitivity(spectral, 50.0).low;
        let loud = spectral_with_sensitivity(spectral, 200.0).low;

        assert!(loud.energy > quiet.energy);
        assert_eq!(quiet.pitch_hz, loud.pitch_hz);
        assert_eq!(quiet.pitch, loud.pitch);
        assert_eq!(quiet.confidence, loud.confidence);
    }

    #[test]
    fn sustained_note_pitch_stays_stable_and_flux_falls_after_onset() {
        let samples = tone_samples(&[(55.0, 0.35)], SPECTRAL_FFT_SIZE + SAMPLE_RATE / 2);
        let mut planner = FftPlanner::new();
        let mut analyzer = SpectralAnalyzer::new(&mut planner);
        analyzer.push(&samples[..SPECTRAL_FFT_SIZE]);
        let mut first = analyzer.latest().low;
        analyzer.push(&samples[SPECTRAL_FFT_SIZE..SPECTRAL_FFT_SIZE + SPECTRAL_HOP_SIZE]);
        let next = analyzer.latest().low;
        assert!(first.change > 0.8, "{first:?}");
        assert!(
            (next.pitch_hz - first.pitch_hz).abs() < 2.0,
            "{first:?} {next:?}"
        );

        let mut stable_bands = Vec::new();
        for chunk in samples[SPECTRAL_FFT_SIZE + SPECTRAL_HOP_SIZE..].chunks(SPECTRAL_HOP_SIZE) {
            analyzer.push(chunk);
            stable_bands.push(analyzer.latest().low);
        }
        let last = *stable_bands.last().unwrap();
        assert!(
            (last.pitch_hz - first.pitch_hz).abs() < 2.0,
            "{first:?} {last:?}"
        );
        assert!(last.change < first.change, "{first:?} {last:?}");
        assert!(stable_bands
            .iter()
            .all(|band| (band.pitch_hz - first.pitch_hz).abs() < 2.0));
        first = last;
        assert!(first.pitch_hz > 0.0);
    }

    #[test]
    fn diffuse_noise_keeps_pitch_confidence_low() {
        let mut state = 0x1234_5678_u32;
        let noise: Vec<f32> = (0..SPECTRAL_FFT_SIZE + SAMPLE_RATE / 5)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 17;
                state ^= state << 5;
                ((state as f32 / u32::MAX as f32) * 2.0 - 1.0) * 0.06
            })
            .collect();
        let spectral = analyze_spectrum(&noise);

        for band in [spectral.low, spectral.mid, spectral.high] {
            assert!(band.confidence < 0.30, "{band:?}");
            assert_eq!(band.pitch_hz, 0.0, "{band:?}");
            assert_eq!(band.pitch, 0.0, "{band:?}");
        }
    }

    #[test]
    fn silence_and_incomplete_window_have_no_spectral_activity() {
        let mut planner = FftPlanner::new();
        let mut analyzer = SpectralAnalyzer::new(&mut planner);
        let tone = tone_samples(&[(82.0, 0.35)], SPECTRAL_FFT_SIZE + 1);

        analyzer.push(&tone[..SPECTRAL_FFT_SIZE - 1]);
        assert_eq!(analyzer.latest().low.pitch_hz, 0.0);
        analyzer.push(&tone[SPECTRAL_FFT_SIZE - 1..SPECTRAL_FFT_SIZE]);
        assert!(analyzer.latest().low.energy > 0.0);

        let silence = analyze_spectrum(&vec![0.0; SPECTRAL_FFT_SIZE + SPECTRAL_HOP_SIZE]);
        assert_eq!(silence.low.energy, 0.0);
        assert_eq!(silence.mid.energy, 0.0);
        assert_eq!(silence.high.energy, 0.0);
        assert_eq!(silence.low.change, 0.0);
        assert_eq!(silence.mid.change, 0.0);
        assert_eq!(silence.high.change, 0.0);
    }

    #[test]
    fn spectral_hops_are_independent_of_capture_packet_sizes() {
        let samples = tone_samples(
            &[(55.0, 0.25), (1_000.0, 0.2), (8_000.0, 0.15)],
            SPECTRAL_FFT_SIZE + SAMPLE_RATE / 4,
        );
        let mut small_chunks_planner = FftPlanner::new();
        let mut small_chunks = SpectralAnalyzer::new(&mut small_chunks_planner);
        for chunk in samples.chunks(257) {
            small_chunks.push(chunk);
        }

        let mut large_chunks_planner = FftPlanner::new();
        let mut large_chunks = SpectralAnalyzer::new(&mut large_chunks_planner);
        for chunk in samples.chunks(1_024) {
            large_chunks.push(chunk);
        }

        let left = small_chunks.latest();
        let right = large_chunks.latest();
        for (a, b) in [
            (left.low, right.low),
            (left.mid, right.mid),
            (left.high, right.high),
        ] {
            assert!((a.energy - b.energy).abs() < 1.0e-6, "{a:?} {b:?}");
            assert!((a.pitch_hz - b.pitch_hz).abs() < 1.0e-4, "{a:?} {b:?}");
            assert!((a.change - b.change).abs() < 1.0e-6, "{a:?} {b:?}");
        }
    }
}
