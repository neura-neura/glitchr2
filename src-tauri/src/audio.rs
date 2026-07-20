use rustfft::{num_complex::Complex32, FftPlanner};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, AtomicU8, Ordering},
        Arc, Mutex, RwLock,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, State};

pub const AUDIO_SNAPSHOT_EVENT: &str = "audio://snapshot";
const SAMPLE_RATE: usize = 48_000;
const CHANNELS: usize = 2;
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
    pub level: f32,
    pub input_rms: f32,
    pub band_rms: f32,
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
    active_band: AudioBand,
    last_rms: f32,
    last_peak_at: Option<Instant>,
    smoothed_level: f32,
}

impl Analyzer {
    fn new(band: AudioBand) -> Self {
        Self {
            samples: VecDeque::with_capacity(SAMPLE_RATE / 10),
            history: VecDeque::with_capacity(96),
            planner: FftPlanner::new(),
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
            level: clamp(self.smoothed_level, 0.0, 1.0),
            input_rms,
            band_rms,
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

    pub fn stop_lossy(&self) {
        let _ = self.stop_internal();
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

fn publish(app: &AppHandle, sequence: &mut u64, mut snapshot: AudioSnapshot) {
    *sequence = sequence.saturating_add(1);
    snapshot.seq = *sequence;
    let _ = app.emit(AUDIO_SNAPSHOT_EVENT, snapshot);
}

fn error_snapshot(device_id: Option<&str>, message: String) -> AudioSnapshot {
    let captured_at_ms = now_ms();
    AudioSnapshot {
        level: 0.0,
        input_rms: 0.0,
        band_rms: 0.0,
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
                level: 0.0,
                input_rms: 0.0,
                band_rms: 0.0,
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
                        pending = Some(snapshot);
                    }
                }

                if last_emit.elapsed() >= EMIT_INTERVAL {
                    if let Some(mut snapshot) = pending.take() {
                        snapshot.peak |= pending_peak;
                        pending_peak = false;
                        publish(app, sequence, snapshot);
                        last_emit = Instant::now();
                    }
                }
            }
            Ok(())
        })();

        if let Some(mut snapshot) = pending {
            snapshot.peak |= pending_peak;
            publish(app, sequence, snapshot);
        }
        let _ = audio_client.stop_stream();
        capture_result
    }

    fn decode_float32_stereo(bytes: &[u8]) -> Vec<f32> {
        bytes
            .chunks_exact(CHANNELS * size_of::<f32>())
            .map(|frame| {
                let left = f32::from_le_bytes(frame[0..4].try_into().unwrap_or_default());
                let right = f32::from_le_bytes(frame[4..8].try_into().unwrap_or_default());
                (left + right) * 0.5
            })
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
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
