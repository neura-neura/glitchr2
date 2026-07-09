#!/usr/bin/env python3
"""
Glitchr: realtime audio-reactive random video mixer.

This app adapts the low/mid/high band idea from random-video-mixer and applies it
to live system-audio loopback instead of offline song analysis.
"""

from __future__ import annotations

import argparse
import math
import os
import random
import sys
import threading
import time
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

try:
    import cv2
    import numpy as np
except ImportError as exc:  # pragma: no cover - runtime dependency guard
    print("Missing dependency. Install requirements first: python -m pip install -r requirements.txt")
    print(exc)
    sys.exit(1)

try:
    from PyQt6.QtCore import QRectF, Qt, QTimer, QThread, pyqtSignal
    from PyQt6.QtGui import QAction, QImage, QKeySequence, QPainter
    from PyQt6.QtWidgets import (
        QApplication,
        QCheckBox,
        QComboBox,
        QDoubleSpinBox,
        QFileDialog,
        QFormLayout,
        QFrame,
        QHBoxLayout,
        QLabel,
        QLineEdit,
        QMainWindow,
        QMessageBox,
        QPushButton,
        QProgressBar,
        QScrollArea,
        QSizePolicy,
        QSpinBox,
        QVBoxLayout,
        QWidget,
    )
except ImportError as exc:  # pragma: no cover - runtime dependency guard
    print("Missing PyQt6. Install requirements first: python -m pip install -r requirements.txt")
    print(exc)
    sys.exit(1)

APP_NAME = "Glitchr"
VIDEO_EXTENSIONS = {".mp4", ".avi", ".mov", ".mkv", ".flv", ".wmv", ".webm", ".m4v"}


@dataclass(frozen=True)
class BandSettings:
    label: str
    cutoffs: tuple[Optional[float], Optional[float]]
    btype: str
    window_sec: float
    thresh_mult: float
    cooldown_sec: float


BAND_SETTINGS: dict[str, BandSettings] = {
    "low": BandSettings("Bajos", (None, 250.0), "low", 0.030, 0.06, 0.18),
    "mid": BandSettings("Medios", (180.0, 2800.0), "band", 0.015, 0.15, 0.14),
    "high": BandSettings("Altos", (3500.0, None), "high", 0.008, 0.30, 0.10),
}


@dataclass
class AudioSnapshot:
    level: float = 0.0
    input_rms: float = 0.0
    rms: float = 0.0
    zscore: float = 0.0
    threshold: float = 0.0
    peak: bool = False
    device_name: str = ""
    error: str = ""
    updated_at: float = 0.0


@dataclass(frozen=True)
class RenderConfig:
    folder: Path
    overlay_path: Optional[Path]
    band: str
    fps: int
    render_width: int
    render_height: int
    audio_device_name: str
    switch_on_peaks: bool
    glitch_on_peaks: bool
    fullscreen_on_start: bool
    overlay_position: str
    overlay_single_color_mask: bool
    overlay_mask_tolerance: float
    show_audio_monitor: bool


class RuntimeControls:
    def __init__(
        self,
        base_zoom: float,
        audio_zoom: float,
        sensitivity: float,
        overlay_opacity: float,
        overlay_scale: float,
        overlay_x: float,
        overlay_y: float,
        overlay_motion_amount: float,
        show_audio_monitor: bool,
    ) -> None:
        self._lock = threading.Lock()
        self._base_zoom = base_zoom
        self._audio_zoom = audio_zoom
        self._sensitivity = sensitivity
        self._overlay_opacity = overlay_opacity
        self._overlay_scale = overlay_scale
        self._overlay_x = overlay_x
        self._overlay_y = overlay_y
        self._overlay_motion_amount = overlay_motion_amount
        self._show_audio_monitor = show_audio_monitor

    def update(
        self,
        *,
        base_zoom: Optional[float] = None,
        audio_zoom: Optional[float] = None,
        sensitivity: Optional[float] = None,
        overlay_opacity: Optional[float] = None,
        overlay_scale: Optional[float] = None,
        overlay_x: Optional[float] = None,
        overlay_y: Optional[float] = None,
        overlay_motion_amount: Optional[float] = None,
        show_audio_monitor: Optional[bool] = None,
    ) -> None:
        with self._lock:
            if base_zoom is not None:
                self._base_zoom = float(base_zoom)
            if audio_zoom is not None:
                self._audio_zoom = float(audio_zoom)
            if sensitivity is not None:
                self._sensitivity = float(sensitivity)
            if overlay_opacity is not None:
                self._overlay_opacity = float(overlay_opacity)
            if overlay_scale is not None:
                self._overlay_scale = float(overlay_scale)
            if overlay_x is not None:
                self._overlay_x = float(overlay_x)
            if overlay_y is not None:
                self._overlay_y = float(overlay_y)
            if overlay_motion_amount is not None:
                self._overlay_motion_amount = float(overlay_motion_amount)
            if show_audio_monitor is not None:
                self._show_audio_monitor = bool(show_audio_monitor)

    def snapshot(self) -> tuple[float, float, float, float, float, float, float, float, bool]:
        with self._lock:
            return (
                self._base_zoom,
                self._audio_zoom,
                self._sensitivity,
                self._overlay_opacity,
                self._overlay_scale,
                self._overlay_x,
                self._overlay_y,
                self._overlay_motion_amount,
                self._show_audio_monitor,
            )

    def sensitivity(self) -> float:
        with self._lock:
            return self._sensitivity


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def list_video_files(folder: Path) -> list[Path]:
    if not folder.exists() or not folder.is_dir():
        return []
    return sorted(
        path
        for path in folder.rglob("*")
        if path.is_file() and path.suffix.lower() in VIDEO_EXTENSIONS
    )


def even_size(width: int, height: int) -> tuple[int, int]:
    return max(2, width - width % 2), max(2, height - height % 2)


def rms_to_display_level(rms: float) -> float:
    dbfs = 20.0 * math.log10(max(rms, 1e-8))
    return clamp((dbfs + 60.0) / 48.0, 0.0, 1.0)


def list_audio_loopbacks() -> list[str]:
    try:
        import soundcard as sc

        devices = []
        for mic in sc.all_microphones(include_loopback=True):
            if getattr(mic, "isloopback", False):
                devices.append(str(getattr(mic, "name", mic)))
        return sorted(set(devices), key=str.lower)
    except Exception:
        return []


class LiveAudioAnalyzer:
    def __init__(
        self,
        band: str,
        controls: RuntimeControls,
        preferred_device_name: str = "",
        sample_rate: int = 48000,
        history_size: int = 96,
    ) -> None:
        self.band = band if band in BAND_SETTINGS else "low"
        self.controls = controls
        self.preferred_device_name = preferred_device_name.strip()
        self.sample_rate = sample_rate
        self.history: deque[float] = deque(maxlen=history_size)
        self.snapshot_lock = threading.Lock()
        self.snapshot_value = AudioSnapshot()
        self.stop_event = threading.Event()
        self.thread: Optional[threading.Thread] = None
        self.settings = BAND_SETTINGS[self.band]
        self.last_rms = 0.0
        self.last_peak_at = 0.0
        self.smoothed_level = 0.0
        self.lowpass_state = 0.0

    def start(self) -> None:
        self.stop_event.clear()
        self.thread = threading.Thread(target=self._run, name="audio-loopback", daemon=True)
        self.thread.start()

    def stop(self) -> None:
        self.stop_event.set()
        if self.thread and self.thread.is_alive():
            self.thread.join(timeout=1.5)

    def snapshot(self) -> AudioSnapshot:
        with self.snapshot_lock:
            return AudioSnapshot(**self.snapshot_value.__dict__)

    def _set_snapshot(self, snapshot: AudioSnapshot) -> None:
        with self.snapshot_lock:
            self.snapshot_value = snapshot

    def _set_error(self, message: str) -> None:
        current = self.snapshot()
        current.error = message
        current.updated_at = time.perf_counter()
        self._set_snapshot(current)

    def _select_loopback(self, sc):
        speaker = None
        microphones = sc.all_microphones(include_loopback=True)
        loopbacks = [mic for mic in microphones if getattr(mic, "isloopback", False)]

        if self.preferred_device_name:
            preferred = self.preferred_device_name.lower()
            for mic in loopbacks:
                mic_name = str(getattr(mic, "name", ""))
                if mic_name == self.preferred_device_name:
                    return mic
            for mic in loopbacks:
                mic_name = str(getattr(mic, "name", "")).lower()
                if preferred and preferred in mic_name:
                    return mic
            raise RuntimeError(f"Selected loopback was not found: {self.preferred_device_name}")

        try:
            speaker = sc.default_speaker()
            mic = sc.get_microphone(speaker.name, include_loopback=True)
            if getattr(mic, "isloopback", False):
                return mic
        except Exception:
            pass

        if speaker is not None:
            speaker_name = str(getattr(speaker, "name", "")).lower()
            for mic in loopbacks:
                if speaker_name and speaker_name in str(mic.name).lower():
                    return mic
        if loopbacks:
            return loopbacks[0]
        raise RuntimeError("No loopback audio device was found.")

    @staticmethod
    def _record_channels(mic) -> Optional[list[int]]:
        channels = getattr(mic, "channels", None)
        if isinstance(channels, int) and channels >= 2:
            return [0, 1]
        if isinstance(channels, (list, tuple)) and len(channels) >= 2:
            return list(channels[:2])
        return None

    def _run(self) -> None:
        try:
            import soundcard as sc
        except ImportError:
            self._set_error("Install soundcard to capture system audio loopback.")
            return

        try:
            mic = self._select_loopback(sc)
            channels = self._record_channels(mic)
            frames_per_read = max(256, int(self.sample_rate * self.settings.window_sec))
            blocksize = max(1024, frames_per_read * 4)
            device_name = str(getattr(mic, "name", "loopback"))

            with mic.recorder(samplerate=self.sample_rate, channels=channels, blocksize=blocksize) as recorder:
                self._set_snapshot(AudioSnapshot(device_name=device_name, updated_at=time.perf_counter()))
                while not self.stop_event.is_set():
                    data = recorder.record(numframes=frames_per_read)
                    if data is None or data.size == 0:
                        time.sleep(0.004)
                        continue
                    self._process_block(data.astype(np.float32, copy=False), device_name)
        except Exception as exc:
            self._set_error(f"Audio loopback failed: {exc}")

    def _filter_block(self, mono: np.ndarray) -> np.ndarray:
        if mono.size < 8:
            return mono

        low, high = self.settings.cutoffs
        window = np.hanning(mono.size).astype(np.float32)
        spectrum = np.abs(np.fft.rfft(mono * window)).astype(np.float32)
        freqs = np.fft.rfftfreq(mono.size, d=1.0 / self.sample_rate)

        if self.settings.btype == "low" and high:
            mask = freqs <= high
        elif self.settings.btype == "high" and low:
            mask = freqs >= low
        elif low and high:
            mask = (freqs >= low) & (freqs <= high)
        else:
            mask = np.ones_like(freqs, dtype=bool)

        band = spectrum[mask]
        if band.size == 0:
            return mono
        return band / max(1, mono.size)

    def _process_block(self, data: np.ndarray, device_name: str) -> None:
        if data.ndim == 2:
            mono = data.mean(axis=1)
        else:
            mono = data

        input_rms = float(np.sqrt(np.mean(mono * mono) + 1e-12))
        filtered = self._filter_block(mono)
        rms = float(np.sqrt(np.mean(filtered * filtered) + 1e-12))
        self.history.append(rms)
        if len(self.history) < 8:
            input_level = rms_to_display_level(input_rms)
            self.smoothed_level = self.smoothed_level * 0.82 + input_level * 0.18
            self._set_snapshot(
                AudioSnapshot(
                    level=clamp(self.smoothed_level, 0.0, 1.0),
                    input_rms=input_rms,
                    rms=rms,
                    device_name=device_name,
                    updated_at=time.perf_counter(),
                )
            )
            return

        arr = np.fromiter(self.history, dtype=np.float32)
        mean = float(arr.mean())
        std = max(float(arr.std()), mean * 0.05, 1e-6)
        zscore = max(0.0, (rms - mean) / std)

        sensitivity = clamp(self.controls.sensitivity(), 10.0, 300.0)
        realtime_threshold = max(0.45, self.settings.thresh_mult * 7.0) * (100.0 / sensitivity)
        peak_level = clamp(zscore / max(realtime_threshold * 2.4, 1.0), 0.0, 1.0)
        input_level = rms_to_display_level(input_rms)
        raw_level = max(peak_level, input_level * 0.78)

        if raw_level > self.smoothed_level:
            self.smoothed_level = self.smoothed_level * 0.45 + raw_level * 0.55
        else:
            self.smoothed_level = self.smoothed_level * 0.88 + raw_level * 0.12

        now = time.perf_counter()
        rising = rms >= self.last_rms
        peak = (
            rising
            and zscore > realtime_threshold
            and now - self.last_peak_at > self.settings.cooldown_sec
        )
        if peak:
            self.last_peak_at = now
        self.last_rms = rms

        self._set_snapshot(
            AudioSnapshot(
                level=clamp(self.smoothed_level, 0.0, 1.0),
                input_rms=input_rms,
                rms=rms,
                zscore=zscore,
                threshold=realtime_threshold,
                peak=peak,
                device_name=device_name,
                updated_at=now,
            )
        )


class NegativePngOverlay:
    def __init__(
        self,
        path: Path,
        output_width: int,
        output_height: int,
        position: str,
        single_color_mask: bool,
        mask_tolerance: float,
    ) -> None:
        image = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
        if image is None:
            raise ValueError(f"Could not read PNG overlay: {path}")
        if image.ndim == 2:
            image = cv2.cvtColor(image, cv2.COLOR_GRAY2BGRA)
        elif image.shape[2] == 3:
            alpha = np.full(image.shape[:2] + (1,), 255, dtype=np.uint8)
            image = np.concatenate([image, alpha], axis=2)

        self.source_mask = self._build_mask(image, single_color_mask, mask_tolerance)
        self.source_height, self.source_width = self.source_mask.shape[:2]
        self.mask: Optional[np.ndarray] = None
        self.width = 0
        self.height = 0
        self.cached_scale = -1.0
        self.position = position
        self.output_width = output_width
        self.output_height = output_height
        self.single_color_mask = single_color_mask

    @staticmethod
    def _build_mask(image: np.ndarray, single_color_mask: bool, mask_tolerance: float) -> np.ndarray:
        alpha = image[:, :, 3].astype(np.float32) / 255.0
        if not single_color_mask:
            if alpha.max() <= 0.0:
                return np.ones(image.shape[:2], dtype=np.float32)
            return (alpha > 0.02).astype(np.float32)

        has_transparency = alpha.min() < 0.98
        visible_ratio = float((alpha > 0.04).mean())
        if has_transparency and visible_ratio < 0.98:
            return (alpha > 0.02).astype(np.float32)

        bgr = image[:, :, :3].astype(np.float32)
        top = bgr[0:1, :, :].reshape(-1, 3)
        bottom = bgr[-1:, :, :].reshape(-1, 3)
        left = bgr[:, 0:1, :].reshape(-1, 3)
        right = bgr[:, -1:, :].reshape(-1, 3)
        border = np.vstack((top, bottom, left, right))
        background = np.median(border, axis=0)
        distance = np.linalg.norm(bgr - background, axis=2)
        mask = (distance > max(1.0, mask_tolerance)).astype(np.float32)
        area = float(mask.mean())

        if area < 0.005 or area > 0.98:
            mask = np.ones(image.shape[:2], dtype=np.float32)
        else:
            mask = (mask > 0.5).astype(np.float32)
        if alpha.max() > 0.0:
            mask = mask * (alpha > 0.02).astype(np.float32)
        return mask

    def _ensure_size(self, scale_percent: float) -> None:
        scale_percent = clamp(scale_percent, 1.0, 250.0)
        if self.mask is not None and abs(scale_percent - self.cached_scale) < 0.01:
            return

        target_w = max(2, int(self.output_width * (scale_percent / 100.0)))
        aspect = self.source_height / max(self.source_width, 1)
        target_h = max(2, int(target_w * aspect))
        if target_h > self.output_height:
            target_h = max(2, int(self.output_height * min(scale_percent / 100.0, 1.0)))
            target_w = max(2, int(target_h / max(aspect, 1e-6)))

        resized = cv2.resize(self.source_mask, (target_w, target_h), interpolation=cv2.INTER_NEAREST)
        self.mask = (resized > 0.02).astype(np.float32)[:, :, None]
        self.width = target_w
        self.height = target_h
        self.cached_scale = scale_percent

    def _coordinates(self, x_percent: float, y_percent: float) -> tuple[int, int]:
        margin = max(12, int(min(self.output_width, self.output_height) * 0.025))
        max_x = max(0, self.output_width - self.width)
        max_y = max(0, self.output_height - self.height)
        positions = {
            "center": ((self.output_width - self.width) // 2, (self.output_height - self.height) // 2),
            "bottom_right": (self.output_width - self.width - margin, self.output_height - self.height - margin),
            "bottom_left": (margin, self.output_height - self.height - margin),
            "top_right": (self.output_width - self.width - margin, margin),
            "top_left": (margin, margin),
        }
        if self.position == "custom":
            x = int(max_x * (clamp(x_percent, 0.0, 100.0) / 100.0))
            y = int(max_y * (clamp(y_percent, 0.0, 100.0) / 100.0))
        else:
            x, y = positions.get(self.position, positions["bottom_right"])
            x += int(max_x * ((clamp(x_percent, 0.0, 100.0) - 50.0) / 100.0))
            y += int(max_y * ((clamp(y_percent, 0.0, 100.0) - 50.0) / 100.0))
        return int(clamp(x, 0, max_x)), int(clamp(y, 0, max_y))

    def apply(
        self,
        frame: np.ndarray,
        opacity: float,
        _audio_level: float,
        scale_percent: float,
        x_percent: float,
        y_percent: float,
    ) -> np.ndarray:
        self._ensure_size(scale_percent)
        if self.mask is None:
            return frame

        x, y = self._coordinates(x_percent, y_percent)
        h = min(self.height, frame.shape[0] - y)
        w = min(self.width, frame.shape[1] - x)
        if h <= 0 or w <= 0:
            return frame

        roi = frame[y : y + h, x : x + w]
        negative = 255 - roi
        alpha = self.mask[:h, :w] * clamp(opacity, 0.0, 1.0)
        blended = roi.astype(np.float32) * (1.0 - alpha) + negative.astype(np.float32) * alpha
        frame[y : y + h, x : x + w] = blended.astype(np.uint8)
        return frame


class VideoDeck:
    def __init__(self, paths: list[Path], target_fps: int) -> None:
        if not paths:
            raise ValueError("No supported video files were found.")
        self.paths = paths
        self.target_fps = max(1, target_fps)
        self.bad_paths: set[Path] = set()
        self.current_path: Optional[Path] = None
        self.capture: Optional[cv2.VideoCapture] = None
        self.current_fps = float(self.target_fps)
        self.last_frame: Optional[np.ndarray] = None
        self.frame_debt = 0.0
        self.open_random()

    def close(self) -> None:
        if self.capture is not None:
            self.capture.release()
        self.capture = None

    def open_random(self) -> None:
        self.close()
        choices = [path for path in self.paths if path not in self.bad_paths]
        if not choices:
            raise ValueError("All videos failed to open.")
        if self.current_path in choices and len(choices) > 1:
            choices.remove(self.current_path)

        for _ in range(len(choices)):
            path = random.choice(choices)
            cap = cv2.VideoCapture(str(path), cv2.CAP_FFMPEG)
            if not cap.isOpened():
                cap.release()
                cap = cv2.VideoCapture(str(path))
            if cap.isOpened():
                self.capture = cap
                self.current_path = path
                self.current_fps = cap.get(cv2.CAP_PROP_FPS) or float(self.target_fps)
                if not math.isfinite(self.current_fps) or self.current_fps < 1:
                    self.current_fps = float(self.target_fps)
                self._seek_random_start()
                self.last_frame = None
                self.frame_debt = 0.0
                return
            self.bad_paths.add(path)
            choices = [candidate for candidate in choices if candidate != path]
            if not choices:
                break

        raise ValueError("No playable video could be opened.")

    def _seek_random_start(self) -> None:
        if self.capture is None:
            return
        frame_count = int(self.capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        if frame_count <= int(self.current_fps * 3):
            return
        safe_tail = max(1, int(self.current_fps * 2))
        max_start = max(0, frame_count - safe_tail)
        self.capture.set(cv2.CAP_PROP_POS_FRAMES, random.randint(0, max_start))

    def read_frame(self) -> np.ndarray:
        if self.capture is None:
            self.open_random()

        if self.last_frame is None:
            self.last_frame = self._read_one()
            return self.last_frame

        self.frame_debt += self.current_fps / float(self.target_fps)
        if self.frame_debt < 1.0:
            return self.last_frame

        while self.frame_debt >= 1.0:
            self.last_frame = self._read_one()
            self.frame_debt -= 1.0
        return self.last_frame

    def _read_one(self) -> np.ndarray:
        if self.capture is None:
            self.open_random()
        assert self.capture is not None
        ok, frame = self.capture.read()
        if ok and frame is not None:
            return frame
        self.open_random()
        assert self.capture is not None
        ok, frame = self.capture.read()
        if not ok or frame is None:
            raise ValueError("Failed to decode the next video frame.")
        return frame


def resize_cover(
    frame: np.ndarray,
    output_width: int,
    output_height: int,
    zoom: float,
    offset_x: int = 0,
    offset_y: int = 0,
) -> np.ndarray:
    src_h, src_w = frame.shape[:2]
    if src_w <= 0 or src_h <= 0:
        return np.zeros((output_height, output_width, 3), dtype=np.uint8)

    zoom = max(1.0, zoom)
    scale = max(output_width / src_w, output_height / src_h) * zoom
    scaled_w = max(output_width, int(src_w * scale))
    scaled_h = max(output_height, int(src_h * scale))
    interpolation = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_LINEAR
    resized = cv2.resize(frame, (scaled_w, scaled_h), interpolation=interpolation)

    max_x = max(0, scaled_w - output_width)
    max_y = max(0, scaled_h - output_height)
    x = int(clamp(max_x / 2 + offset_x, 0, max_x))
    y = int(clamp(max_y / 2 + offset_y, 0, max_y))
    return resized[y : y + output_height, x : x + output_width]


def apply_peak_glitch(frame: np.ndarray, amount: int) -> np.ndarray:
    if amount <= 0:
        return frame
    blue, green, red = cv2.split(frame)
    red = np.roll(red, amount, axis=1)
    blue = np.roll(blue, -amount, axis=1)
    return cv2.merge((blue, green, red))


def animated_overlay_values(
    base_scale: float,
    base_x: float,
    base_y: float,
    react_level: float,
    beat_impulse: float,
    elapsed_sec: float,
    amount_percent: float,
    enabled: bool,
) -> tuple[float, float, float]:
    if not enabled or amount_percent <= 0.0:
        return base_scale, base_x, base_y

    amount = clamp(amount_percent, 0.0, 100.0) / 100.0
    react_level = clamp(react_level, 0.0, 1.0)
    beat_impulse = clamp(beat_impulse, 0.0, 1.0)

    # Smooth drift keeps the logo alive; beat impulse gives it a musical kick.
    drift_speed = 0.85 + react_level * 1.25
    drift_x = math.sin(elapsed_sec * drift_speed * 2.3) * (1.2 + react_level * 2.5)
    drift_y = math.cos(elapsed_sec * drift_speed * 1.7) * (1.0 + react_level * 2.0)
    kick_angle = elapsed_sec * 9.0
    kick = beat_impulse * (2.0 + react_level * 5.0)

    animated_x = base_x + amount * (drift_x + math.cos(kick_angle) * kick)
    animated_y = base_y + amount * (drift_y + math.sin(kick_angle) * kick)
    scale_mult = 1.0 + amount * (react_level * 0.10 + beat_impulse * 0.16)
    animated_scale = base_scale * scale_mult
    return (
        clamp(animated_scale, 1.0, 300.0),
        clamp(animated_x, 0.0, 100.0),
        clamp(animated_y, 0.0, 100.0),
    )


def shortened_device_name(device_name: str, max_chars: int = 54) -> str:
    if len(device_name) <= max_chars:
        return device_name
    return "..." + device_name[-(max_chars - 3) :]


def draw_audio_monitor(frame: np.ndarray, snap: AudioSnapshot, fps: float) -> np.ndarray:
    width = frame.shape[1]
    panel_w = min(width - 24, 620)
    if panel_w < 260:
        return frame

    panel_h = 124
    x0, y0 = 12, 12
    x1, y1 = x0 + panel_w, y0 + panel_h
    overlay = frame.copy()
    cv2.rectangle(overlay, (x0, y0), (x1, y1), (0, 0, 0), -1)
    cv2.addWeighted(overlay, 0.58, frame, 0.42, 0.0, frame)
    cv2.rectangle(frame, (x0, y0), (x1, y1), (70, 70, 70), 1)

    age = time.perf_counter() - snap.updated_at if snap.updated_at else 999.0
    input_level = rms_to_display_level(snap.input_rms)
    has_signal = snap.input_rms > 1e-5 and age < 1.0
    if snap.error:
        title = "AUDIO ERROR"
        color = (40, 40, 240)
    elif has_signal:
        title = "AUDIO OK"
        color = (80, 230, 80)
    else:
        title = "SIN SENAL"
        color = (50, 190, 240)

    if snap.peak:
        color = (50, 255, 255)
        title = "PEAK"

    cv2.putText(frame, title, (x0 + 12, y0 + 28), cv2.FONT_HERSHEY_SIMPLEX, 0.72, color, 2, cv2.LINE_AA)
    cv2.putText(
        frame,
        f"{fps:04.1f} fps",
        (x1 - 118, y0 + 28),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.48,
        (220, 220, 220),
        1,
        cv2.LINE_AA,
    )

    bar_x = x0 + 14
    bar_w = panel_w - 28
    input_y = y0 + 48
    react_y = y0 + 74
    cv2.putText(frame, "IN", (bar_x, input_y - 5), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (210, 210, 210), 1, cv2.LINE_AA)
    cv2.putText(frame, "REACT", (bar_x, react_y - 5), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (210, 210, 210), 1, cv2.LINE_AA)

    meter_x = bar_x + 66
    meter_w = bar_w - 66
    for y, level, meter_color in (
        (input_y, input_level, (70, 210, 255)),
        (react_y, snap.level, (120, 245, 110)),
    ):
        cv2.rectangle(frame, (meter_x, y), (meter_x + meter_w, y + 12), (45, 45, 45), -1)
        cv2.rectangle(frame, (meter_x, y), (meter_x + int(meter_w * clamp(level, 0.0, 1.0)), y + 12), meter_color, -1)
        cv2.rectangle(frame, (meter_x, y), (meter_x + meter_w, y + 12), (110, 110, 110), 1)

    details = f"rms {snap.input_rms:.5f} | band {snap.rms:.5f} | z {snap.zscore:.2f}/{snap.threshold:.2f}"
    cv2.putText(frame, details, (x0 + 14, y0 + 104), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (230, 230, 230), 1, cv2.LINE_AA)

    if snap.error:
        device = snap.error
    else:
        device = shortened_device_name(snap.device_name or "esperando loopback")
    cv2.putText(frame, device, (x0 + 14, y0 + 120), cv2.FONT_HERSHEY_SIMPLEX, 0.38, (190, 190, 190), 1, cv2.LINE_AA)
    return frame


class VideoRenderThread(QThread):
    frame_ready = pyqtSignal(QImage)
    status = pyqtSignal(str)
    error = pyqtSignal(str)
    stats = pyqtSignal(str)
    audio_meter = pyqtSignal(float, bool, str)

    def __init__(self, config: RenderConfig, controls: RuntimeControls) -> None:
        super().__init__()
        self.config = config
        self.controls = controls
        self.stop_event = threading.Event()

    def stop(self) -> None:
        self.stop_event.set()

    def run(self) -> None:  # pragma: no cover - needs GUI/audio/video runtime
        cv2.setUseOptimized(True)
        videos = list_video_files(self.config.folder)
        if not videos:
            self.error.emit(f"No videos found in: {self.config.folder}")
            return

        audio = LiveAudioAnalyzer(self.config.band, self.controls, self.config.audio_device_name)
        audio.start()
        deck: Optional[VideoDeck] = None
        overlay: Optional[NegativePngOverlay] = None

        try:
            deck = VideoDeck(videos, self.config.fps)
            if self.config.overlay_path:
                try:
                    overlay = NegativePngOverlay(
                        self.config.overlay_path,
                        self.config.render_width,
                        self.config.render_height,
                        self.config.overlay_position,
                        self.config.overlay_single_color_mask,
                        self.config.overlay_mask_tolerance,
                    )
                except Exception as exc:
                    self.status.emit(f"Overlay disabled: {exc}")

            self.status.emit(f"Playing {len(videos)} videos.")
            last_switch = 0.0
            segment_deadline = time.perf_counter() + random.uniform(0.6, 2.4)
            last_stats = time.perf_counter()
            last_audio_emit = 0.0
            last_react_level = 0.0
            overlay_beat_impulse = 0.0
            frames = 0
            fps_started = time.perf_counter()
            target_interval = 1.0 / max(1, self.config.fps)

            while not self.stop_event.is_set():
                loop_started = time.perf_counter()
                snap = audio.snapshot()
                (
                    base_zoom,
                    audio_zoom,
                    _sensitivity,
                    overlay_opacity,
                    overlay_scale,
                    overlay_x,
                    overlay_y,
                    overlay_motion_amount,
                    show_audio_monitor,
                ) = self.controls.snapshot()

                input_level = rms_to_display_level(snap.input_rms)
                react_level = max(snap.level, input_level * 0.85)
                rise = max(0.0, react_level - last_react_level)
                last_react_level = react_level * 0.86 + last_react_level * 0.14
                min_switch_gap = 0.11 + (1.0 - react_level) * 0.22
                strong_transient = (
                    self.config.switch_on_peaks
                    and loop_started - last_switch > min_switch_gap
                    and (snap.peak or (rise > 0.13 and react_level > 0.18) or (snap.zscore > snap.threshold * 0.70 and react_level > 0.25))
                )
                audio_deadline = loop_started >= segment_deadline and react_level > 0.10
                quiet_deadline = loop_started >= segment_deadline + 2.4

                if strong_transient or audio_deadline or quiet_deadline:
                    deck.open_random()
                    last_switch = loop_started
                    if react_level > 0.55:
                        segment_deadline = loop_started + random.uniform(0.16, 0.62)
                    elif react_level > 0.25:
                        segment_deadline = loop_started + random.uniform(0.32, 1.05)
                    else:
                        segment_deadline = loop_started + random.uniform(0.90, 2.60)

                if strong_transient:
                    overlay_beat_impulse = max(overlay_beat_impulse, 0.72 + react_level * 0.28)
                elif audio_deadline:
                    overlay_beat_impulse = max(overlay_beat_impulse, 0.30 + react_level * 0.25)
                else:
                    overlay_beat_impulse *= 0.88

                frame = deck.read_frame()
                zoom = base_zoom + audio_zoom * react_level + (0.11 if strong_transient else 0.0)
                shake = int(3 + 14 * react_level) if strong_transient else int(7 * react_level)
                offset_x = random.randint(-shake, shake) if shake > 0 else 0
                offset_y = random.randint(-shake, shake) if shake > 0 else 0
                frame = resize_cover(
                    frame,
                    self.config.render_width,
                    self.config.render_height,
                    zoom,
                    offset_x,
                    offset_y,
                )

                if react_level > 0.02:
                    contrast = 1.0 + react_level * 0.20
                    brightness = react_level * 10.0
                    frame = cv2.convertScaleAbs(frame, alpha=contrast, beta=brightness)

                if self.config.glitch_on_peaks and strong_transient:
                    frame = apply_peak_glitch(frame, int(4 + react_level * 24))

                if overlay is not None:
                    elapsed_for_overlay = loop_started - fps_started
                    overlay_render_scale, overlay_render_x, overlay_render_y = animated_overlay_values(
                        overlay_scale,
                        overlay_x,
                        overlay_y,
                        react_level,
                        overlay_beat_impulse,
                        elapsed_for_overlay,
                        overlay_motion_amount,
                        overlay_motion_amount > 0.0,
                    )
                    frame = overlay.apply(
                        frame,
                        overlay_opacity,
                        react_level,
                        overlay_render_scale,
                        overlay_render_x,
                        overlay_render_y,
                    )

                now = time.perf_counter()
                elapsed = max(0.001, now - fps_started)
                actual_fps = frames / elapsed if frames else 0.0
                if show_audio_monitor:
                    frame = draw_audio_monitor(frame, snap, actual_fps)

                rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
                h, w = rgb.shape[:2]
                qimage = QImage(rgb.data, w, h, w * 3, QImage.Format.Format_RGB888).copy()
                self.frame_ready.emit(qimage)

                frames += 1
                if now - last_audio_emit >= 0.10:
                    if snap.error:
                        meter_text = snap.error
                    else:
                        meter_text = (
                            f"{shortened_device_name(snap.device_name or 'esperando loopback', 70)} | "
                            f"in {rms_to_display_level(snap.input_rms):.2f} | "
                            f"react {snap.level:.2f} | rms {snap.input_rms:.5f}"
                        )
                    self.audio_meter.emit(rms_to_display_level(snap.input_rms), snap.peak, meter_text)
                    last_audio_emit = now

                if now - last_stats >= 0.5:
                    audio_text = f"audio in {rms_to_display_level(snap.input_rms):.2f} react {snap.level:.2f}"
                    if snap.error:
                        audio_text = snap.error
                    current_name = deck.current_path.name if deck.current_path else "video"
                    self.stats.emit(f"{current_name} | {actual_fps:.1f} fps | {audio_text}")
                    last_stats = now

                sleep_for = target_interval - (time.perf_counter() - loop_started)
                if sleep_for > 0:
                    time.sleep(sleep_for)
        except Exception as exc:
            self.error.emit(str(exc))
        finally:
            audio.stop()
            if deck is not None:
                deck.close()


class FrameCanvas(QWidget):
    def __init__(self) -> None:
        super().__init__()
        self.image: Optional[QImage] = None
        self.setMinimumSize(640, 360)
        self.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Expanding)
        self.setAttribute(Qt.WidgetAttribute.WA_OpaquePaintEvent, True)

    def set_frame(self, image: QImage) -> None:
        self.image = image
        self.update()

    def paintEvent(self, event) -> None:  # pragma: no cover - GUI paint
        painter = QPainter(self)
        painter.fillRect(self.rect(), Qt.GlobalColor.black)
        if self.image is None or self.image.isNull():
            return

        iw = self.image.width()
        ih = self.image.height()
        ww = max(1, self.width())
        wh = max(1, self.height())
        scale = min(ww / iw, wh / ih)
        tw = iw * scale
        th = ih * scale
        target = QRectF((ww - tw) / 2, (wh - th) / 2, tw, th)
        painter.drawImage(target, self.image)


class ViewerWindow(QMainWindow):
    stop_requested = pyqtSignal()
    fullscreen_requested = pyqtSignal()
    zoom_delta = pyqtSignal(float)
    audio_monitor_toggle_requested = pyqtSignal()

    def __init__(self, output_width: int, output_height: int) -> None:
        super().__init__()
        self.setWindowTitle(f"{APP_NAME} Output")
        self.canvas = FrameCanvas()
        self.setCentralWidget(self.canvas)
        resize_width, resize_height = self._initial_window_size(output_width, output_height)
        self.resize(resize_width, resize_height)
        self.setStyleSheet("background: black;")

    def _initial_window_size(self, output_width: int, output_height: int) -> tuple[int, int]:
        screen = QApplication.primaryScreen()
        if screen is None:
            return output_width, output_height
        available = screen.availableGeometry()
        max_width = max(320, int(available.width() * 0.88))
        max_height = max(240, int(available.height() * 0.82))
        scale = min(1.0, max_width / max(output_width, 1), max_height / max(output_height, 1))
        return max(320, int(output_width * scale)), max(240, int(output_height * scale))

    def set_frame(self, image: QImage) -> None:
        self.canvas.set_frame(image)

    def closeEvent(self, event) -> None:  # pragma: no cover - GUI
        self.stop_requested.emit()
        event.accept()

    def keyPressEvent(self, event) -> None:  # pragma: no cover - GUI
        key = event.key()
        if key == Qt.Key.Key_F11:
            self.fullscreen_requested.emit()
        elif key == Qt.Key.Key_Escape:
            if self.isFullScreen():
                self.showNormal()
            else:
                self.stop_requested.emit()
        elif key in (Qt.Key.Key_Plus, Qt.Key.Key_Equal):
            self.zoom_delta.emit(0.05)
        elif key == Qt.Key.Key_Minus:
            self.zoom_delta.emit(-0.05)
        elif key == Qt.Key.Key_M:
            self.audio_monitor_toggle_requested.emit()
        else:
            super().keyPressEvent(event)


class MainWindow(QMainWindow):
    def __init__(self, args: argparse.Namespace) -> None:
        super().__init__()
        self.setWindowTitle(APP_NAME)
        self.resize(720, 520)
        self.worker: Optional[VideoRenderThread] = None
        self.viewer: Optional[ViewerWindow] = None
        self.controls: Optional[RuntimeControls] = None

        central = QWidget()
        root = QVBoxLayout(central)
        form_widget = QWidget()
        form = QFormLayout(form_widget)
        form.setFieldGrowthPolicy(QFormLayout.FieldGrowthPolicy.ExpandingFieldsGrow)

        self.folder_edit = QLineEdit(args.folder or "")
        browse_folder = QPushButton("Buscar")
        browse_folder.clicked.connect(self.browse_folder)
        folder_row = QHBoxLayout()
        folder_row.addWidget(self.folder_edit)
        folder_row.addWidget(browse_folder)
        form.addRow("Carpeta de videos", folder_row)

        self.overlay_edit = QLineEdit(args.overlay or "")
        browse_overlay = QPushButton("PNG")
        browse_overlay.clicked.connect(self.browse_overlay)
        clear_overlay = QPushButton("Quitar")
        clear_overlay.clicked.connect(lambda: self.overlay_edit.clear())
        overlay_row = QHBoxLayout()
        overlay_row.addWidget(self.overlay_edit)
        overlay_row.addWidget(browse_overlay)
        overlay_row.addWidget(clear_overlay)
        form.addRow("Imagen PNG opcional", overlay_row)

        self.overlay_scale_spin = QDoubleSpinBox()
        self.overlay_scale_spin.setRange(1.0, 250.0)
        self.overlay_scale_spin.setSingleStep(1.0)
        self.overlay_scale_spin.setDecimals(0)
        self.overlay_scale_spin.setValue(args.overlay_scale)
        self.overlay_scale_spin.valueChanged.connect(self.update_runtime_controls)
        form.addRow("Tamano PNG (% ancho)", self.overlay_scale_spin)

        self.position_combo = QComboBox()
        self.position_combo.addItem("Personalizada", "custom")
        self.position_combo.addItem("Inferior derecha", "bottom_right")
        self.position_combo.addItem("Inferior izquierda", "bottom_left")
        self.position_combo.addItem("Superior derecha", "top_right")
        self.position_combo.addItem("Superior izquierda", "top_left")
        self.position_combo.addItem("Centro", "center")
        position_index = max(0, self.position_combo.findData(args.overlay_position))
        self.position_combo.setCurrentIndex(position_index)
        form.addRow("Posicion PNG", self.position_combo)

        self.overlay_x_spin = QDoubleSpinBox()
        self.overlay_x_spin.setRange(0.0, 100.0)
        self.overlay_x_spin.setSingleStep(1.0)
        self.overlay_x_spin.setDecimals(0)
        self.overlay_x_spin.setValue(args.overlay_x)
        self.overlay_x_spin.valueChanged.connect(self.update_runtime_controls)
        self.overlay_y_spin = QDoubleSpinBox()
        self.overlay_y_spin.setRange(0.0, 100.0)
        self.overlay_y_spin.setSingleStep(1.0)
        self.overlay_y_spin.setDecimals(0)
        self.overlay_y_spin.setValue(args.overlay_y)
        self.overlay_y_spin.valueChanged.connect(self.update_runtime_controls)
        overlay_xy_row = QHBoxLayout()
        overlay_xy_row.addWidget(QLabel("X"))
        overlay_xy_row.addWidget(self.overlay_x_spin)
        overlay_xy_row.addWidget(QLabel("Y"))
        overlay_xy_row.addWidget(self.overlay_y_spin)
        form.addRow("PNG posicion libre (%)", overlay_xy_row)

        self.overlay_single_color_check = QCheckBox("PNG de un solo color: usar silueta como negativo reactivo")
        self.overlay_single_color_check.setChecked(args.overlay_single_color)
        form.addRow("", self.overlay_single_color_check)

        self.overlay_mask_tolerance_spin = QDoubleSpinBox()
        self.overlay_mask_tolerance_spin.setRange(1.0, 180.0)
        self.overlay_mask_tolerance_spin.setSingleStep(2.0)
        self.overlay_mask_tolerance_spin.setDecimals(0)
        self.overlay_mask_tolerance_spin.setValue(args.overlay_mask_tolerance)
        form.addRow("Tolerancia color PNG", self.overlay_mask_tolerance_spin)

        self.overlay_motion_check = QCheckBox("PNG reactivo: mover y escalar con el audio")
        self.overlay_motion_check.setChecked(not args.disable_overlay_motion)
        form.addRow("", self.overlay_motion_check)

        self.overlay_motion_amount_spin = QDoubleSpinBox()
        self.overlay_motion_amount_spin.setRange(0.0, 100.0)
        self.overlay_motion_amount_spin.setSingleStep(5.0)
        self.overlay_motion_amount_spin.setDecimals(0)
        self.overlay_motion_amount_spin.setValue(args.overlay_motion_amount)
        self.overlay_motion_amount_spin.valueChanged.connect(self.update_runtime_controls)
        self.overlay_motion_check.toggled.connect(self.update_runtime_controls)
        form.addRow("Intensidad movimiento PNG", self.overlay_motion_amount_spin)

        self.band_combo = QComboBox()
        for key, settings in BAND_SETTINGS.items():
            self.band_combo.addItem(settings.label, key)
        band_index = max(0, self.band_combo.findData(args.band))
        self.band_combo.setCurrentIndex(band_index)
        form.addRow("Banda de reaccion", self.band_combo)

        self.audio_device_combo = QComboBox()
        refresh_audio = QPushButton("Actualizar")
        refresh_audio.clicked.connect(lambda: self.refresh_audio_devices())
        audio_device_row = QHBoxLayout()
        audio_device_row.addWidget(self.audio_device_combo)
        audio_device_row.addWidget(refresh_audio)
        form.addRow("Audio loopback", audio_device_row)
        self.refresh_audio_devices(args.audio_device)

        self.sensitivity_spin = QDoubleSpinBox()
        self.sensitivity_spin.setRange(10.0, 300.0)
        self.sensitivity_spin.setSingleStep(5.0)
        self.sensitivity_spin.setDecimals(0)
        self.sensitivity_spin.setValue(args.sensitivity)
        self.sensitivity_spin.valueChanged.connect(self.update_runtime_controls)
        form.addRow("Sensibilidad (%)", self.sensitivity_spin)

        self.base_zoom_spin = QDoubleSpinBox()
        self.base_zoom_spin.setRange(1.0, 3.0)
        self.base_zoom_spin.setSingleStep(0.05)
        self.base_zoom_spin.setDecimals(2)
        self.base_zoom_spin.setValue(args.zoom)
        self.base_zoom_spin.valueChanged.connect(self.update_runtime_controls)
        form.addRow("Zoom base", self.base_zoom_spin)

        self.audio_zoom_spin = QDoubleSpinBox()
        self.audio_zoom_spin.setRange(0.0, 1.5)
        self.audio_zoom_spin.setSingleStep(0.05)
        self.audio_zoom_spin.setDecimals(2)
        self.audio_zoom_spin.setValue(args.audio_zoom)
        self.audio_zoom_spin.valueChanged.connect(self.update_runtime_controls)
        form.addRow("Zoom por audio", self.audio_zoom_spin)

        self.overlay_opacity_spin = QDoubleSpinBox()
        self.overlay_opacity_spin.setRange(0.05, 1.0)
        self.overlay_opacity_spin.setSingleStep(0.05)
        self.overlay_opacity_spin.setDecimals(2)
        self.overlay_opacity_spin.setValue(args.overlay_opacity)
        self.overlay_opacity_spin.valueChanged.connect(self.update_runtime_controls)
        form.addRow("Intensidad negativo PNG", self.overlay_opacity_spin)

        self.fps_spin = QSpinBox()
        self.fps_spin.setRange(15, 60)
        self.fps_spin.setValue(args.fps)
        form.addRow("FPS objetivo", self.fps_spin)

        self.output_width_spin = QSpinBox()
        self.output_width_spin.setRange(320, 7680)
        self.output_width_spin.setSingleStep(160)
        self.output_width_spin.setValue(args.render_width)
        self.output_height_spin = QSpinBox()
        self.output_height_spin.setRange(240, 4320)
        self.output_height_spin.setSingleStep(90)
        self.output_height_spin.setValue(args.render_height)
        resolution_row = QHBoxLayout()
        resolution_row.addWidget(self.output_width_spin)
        resolution_row.addWidget(QLabel("x"))
        resolution_row.addWidget(self.output_height_spin)
        form.addRow("Resolucion salida", resolution_row)

        self.fullscreen_check = QCheckBox("Abrir salida en pantalla completa")
        self.fullscreen_check.setChecked(args.fullscreen)
        form.addRow("", self.fullscreen_check)

        self.audio_monitor_check = QCheckBox("Mostrar monitor de audio en la salida")
        self.audio_monitor_check.setChecked(not args.hide_audio_monitor)
        self.audio_monitor_check.toggled.connect(self.update_runtime_controls)
        form.addRow("", self.audio_monitor_check)

        self.switch_peaks_check = QCheckBox("Cortar video en picos")
        self.switch_peaks_check.setChecked(True)
        form.addRow("", self.switch_peaks_check)

        self.glitch_peaks_check = QCheckBox("Glitch RGB en picos")
        self.glitch_peaks_check.setChecked(True)
        form.addRow("", self.glitch_peaks_check)

        scroll = QScrollArea()
        scroll.setWidgetResizable(True)
        scroll.setFrameShape(QFrame.Shape.NoFrame)
        scroll.setWidget(form_widget)
        root.addWidget(scroll, 1)

        line = QFrame()
        line.setFrameShape(QFrame.Shape.HLine)
        root.addWidget(line)

        buttons = QHBoxLayout()
        self.start_button = QPushButton("Iniciar")
        self.start_button.clicked.connect(self.start_playback)
        self.stop_button = QPushButton("Detener")
        self.stop_button.clicked.connect(self.stop_playback)
        self.stop_button.setEnabled(False)
        self.fullscreen_button = QPushButton("Pantalla completa")
        self.fullscreen_button.clicked.connect(self.toggle_fullscreen)
        buttons.addWidget(self.start_button)
        buttons.addWidget(self.stop_button)
        buttons.addWidget(self.fullscreen_button)
        root.addLayout(buttons)

        self.audio_bar = QProgressBar()
        self.audio_bar.setRange(0, 100)
        self.audio_bar.setValue(0)
        self.audio_bar.setFormat("Audio 0%")
        root.addWidget(self.audio_bar)

        self.audio_monitor_label = QLabel("Audio: sin iniciar.")
        self.audio_monitor_label.setWordWrap(True)
        root.addWidget(self.audio_monitor_label)

        self.status_label = QLabel("Listo.")
        self.status_label.setWordWrap(True)
        root.addWidget(self.status_label)

        self.setCentralWidget(central)

        if args.auto_start and args.folder:
            QTimer.singleShot(200, self.start_playback)

    def browse_folder(self) -> None:
        folder = QFileDialog.getExistingDirectory(self, "Seleccionar carpeta de videos")
        if folder:
            self.folder_edit.setText(folder)

    def browse_overlay(self) -> None:
        path, _ = QFileDialog.getOpenFileName(self, "Seleccionar PNG", "", "PNG (*.png)")
        if path:
            self.overlay_edit.setText(path)

    def refresh_audio_devices(self, preferred: str = "") -> None:
        current = preferred or str(self.audio_device_combo.currentData() or "")
        self.audio_device_combo.clear()
        self.audio_device_combo.addItem("Auto: salida predeterminada", "")
        devices = list_audio_loopbacks()
        for device_name in devices:
            self.audio_device_combo.addItem(device_name, device_name)

        if current:
            index = self.audio_device_combo.findData(current)
            if index < 0:
                for i in range(self.audio_device_combo.count()):
                    data = str(self.audio_device_combo.itemData(i) or "")
                    if current.lower() in data.lower():
                        index = i
                        break
            if index >= 0:
                self.audio_device_combo.setCurrentIndex(index)

        if not devices:
            self.audio_device_combo.setToolTip("No se detectaron loopbacks de audio.")
        else:
            self.audio_device_combo.setToolTip("")

    def update_runtime_controls(self) -> None:
        if self.controls is None:
            return
        self.controls.update(
            base_zoom=self.base_zoom_spin.value(),
            audio_zoom=self.audio_zoom_spin.value(),
            sensitivity=self.sensitivity_spin.value(),
            overlay_opacity=self.overlay_opacity_spin.value(),
            overlay_scale=self.overlay_scale_spin.value(),
            overlay_x=self.overlay_x_spin.value(),
            overlay_y=self.overlay_y_spin.value(),
            overlay_motion_amount=self.overlay_motion_amount_spin.value() if self.overlay_motion_check.isChecked() else 0.0,
            show_audio_monitor=self.audio_monitor_check.isChecked(),
        )

    def _render_size(self) -> tuple[int, int]:
        return even_size(self.output_width_spin.value(), self.output_height_spin.value())

    def start_playback(self) -> None:
        if self.worker is not None and self.worker.isRunning():
            return

        folder = Path(self.folder_edit.text().strip()).expanduser()
        if not folder.exists() or not folder.is_dir():
            QMessageBox.warning(self, APP_NAME, "Selecciona una carpeta valida de videos.")
            return

        overlay_text = self.overlay_edit.text().strip()
        overlay_path = Path(overlay_text).expanduser() if overlay_text else None
        if overlay_path is not None and not overlay_path.exists():
            QMessageBox.warning(self, APP_NAME, "La imagen PNG seleccionada no existe.")
            return

        render_width, render_height = self._render_size()
        band = self.band_combo.currentData()
        config = RenderConfig(
            folder=folder,
            overlay_path=overlay_path,
            band=band,
            fps=self.fps_spin.value(),
            render_width=render_width,
            render_height=render_height,
            audio_device_name=str(self.audio_device_combo.currentData() or ""),
            switch_on_peaks=self.switch_peaks_check.isChecked(),
            glitch_on_peaks=self.glitch_peaks_check.isChecked(),
            fullscreen_on_start=self.fullscreen_check.isChecked(),
            overlay_position=self.position_combo.currentData(),
            overlay_single_color_mask=self.overlay_single_color_check.isChecked(),
            overlay_mask_tolerance=self.overlay_mask_tolerance_spin.value(),
            show_audio_monitor=self.audio_monitor_check.isChecked(),
        )
        self.controls = RuntimeControls(
            base_zoom=self.base_zoom_spin.value(),
            audio_zoom=self.audio_zoom_spin.value(),
            sensitivity=self.sensitivity_spin.value(),
            overlay_opacity=self.overlay_opacity_spin.value(),
            overlay_scale=self.overlay_scale_spin.value(),
            overlay_x=self.overlay_x_spin.value(),
            overlay_y=self.overlay_y_spin.value(),
            overlay_motion_amount=self.overlay_motion_amount_spin.value() if self.overlay_motion_check.isChecked() else 0.0,
            show_audio_monitor=self.audio_monitor_check.isChecked(),
        )

        self.viewer = ViewerWindow(render_width, render_height)
        self.viewer.stop_requested.connect(self.stop_playback)
        self.viewer.fullscreen_requested.connect(self.toggle_fullscreen)
        self.viewer.zoom_delta.connect(self.adjust_zoom)
        self.viewer.audio_monitor_toggle_requested.connect(self.toggle_audio_monitor)
        self.viewer.show()
        if config.fullscreen_on_start:
            self.viewer.showFullScreen()

        self.worker = VideoRenderThread(config, self.controls)
        self.worker.frame_ready.connect(self.viewer.set_frame)
        self.worker.status.connect(self.set_status)
        self.worker.stats.connect(self.set_status)
        self.worker.audio_meter.connect(self.update_audio_meter)
        self.worker.error.connect(self.on_worker_error)
        self.worker.finished.connect(self.on_worker_finished)
        self.worker.start()

        self.start_button.setEnabled(False)
        self.stop_button.setEnabled(True)
        self.set_status(f"Render {render_width}x{render_height} @ {config.fps} fps")

    def stop_playback(self) -> None:
        if self.worker is not None and self.worker.isRunning():
            self.worker.stop()
            self.worker.wait(2500)
        if self.viewer is not None:
            self.viewer.blockSignals(True)
            self.viewer.close()
            self.viewer.blockSignals(False)
            self.viewer = None
        self.controls = None
        self.start_button.setEnabled(True)
        self.stop_button.setEnabled(False)
        self.audio_bar.setValue(0)
        self.audio_bar.setFormat("Audio 0%")
        self.audio_monitor_label.setText("Audio: detenido.")
        self.set_status("Detenido.")

    def toggle_fullscreen(self) -> None:
        if self.viewer is None:
            return
        if self.viewer.isFullScreen():
            self.viewer.showNormal()
        else:
            self.viewer.showFullScreen()

    def adjust_zoom(self, delta: float) -> None:
        value = clamp(self.base_zoom_spin.value() + delta, self.base_zoom_spin.minimum(), self.base_zoom_spin.maximum())
        self.base_zoom_spin.setValue(round(value, 2))

    def toggle_audio_monitor(self) -> None:
        self.audio_monitor_check.setChecked(not self.audio_monitor_check.isChecked())
        state = "visible" if self.audio_monitor_check.isChecked() else "oculto"
        self.set_status(f"Monitor de audio {state}.")

    def on_worker_error(self, message: str) -> None:
        QMessageBox.critical(self, APP_NAME, message)
        self.stop_playback()

    def on_worker_finished(self) -> None:
        self.start_button.setEnabled(True)
        self.stop_button.setEnabled(False)

    def update_audio_meter(self, level: float, peak: bool, message: str) -> None:
        percent = int(clamp(level, 0.0, 1.0) * 100)
        self.audio_bar.setValue(percent)
        self.audio_bar.setFormat(f"Audio {percent}%{' | PEAK' if peak else ''}")
        self.audio_monitor_label.setText(message)

    def set_status(self, message: str) -> None:
        self.status_label.setText(message)

    def closeEvent(self, event) -> None:  # pragma: no cover - GUI
        self.stop_playback()
        event.accept()


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Realtime audio-reactive random video mixer.")
    parser.add_argument("--folder", default="", help="Folder containing videos.")
    parser.add_argument("--overlay", default="", help="Optional PNG overlay used as a realtime negative mask.")
    parser.add_argument("--band", choices=sorted(BAND_SETTINGS), default="low", help="Audio band used for reaction.")
    parser.add_argument("--sensitivity", type=float, default=100.0, help="Reaction sensitivity percent.")
    parser.add_argument("--zoom", type=float, default=1.0, help="Base zoom.")
    parser.add_argument("--audio-zoom", type=float, default=0.45, help="Extra zoom driven by audio.")
    parser.add_argument("--overlay-opacity", type=float, default=1.0, help="PNG negative-mask intensity.")
    parser.add_argument("--overlay-scale", type=float, default=28.0, help="PNG overlay width as percent of output width.")
    parser.add_argument("--overlay-x", type=float, default=50.0, help="Custom PNG X position, 0-100 percent.")
    parser.add_argument("--overlay-y", type=float, default=50.0, help="Custom PNG Y position, 0-100 percent.")
    parser.add_argument(
        "--overlay-position",
        choices=["custom", "bottom_right", "bottom_left", "top_right", "top_left", "center"],
        default="custom",
        help="PNG placement preset. Use custom to apply overlay X/Y.",
    )
    parser.add_argument("--overlay-single-color", action="store_true", help="Use a single-color PNG as a negative mask.")
    parser.add_argument("--overlay-mask-tolerance", type=float, default=28.0, help="Tolerance for single-color PNG mask.")
    parser.add_argument("--overlay-motion-amount", type=float, default=35.0, help="How strongly the PNG moves/scales with audio, 0-100.")
    parser.add_argument("--disable-overlay-motion", action="store_true", help="Keep the PNG static.")
    parser.add_argument("--fps", type=int, default=30, help="Target render FPS.")
    parser.add_argument("--width", "--render-width", dest="render_width", type=int, default=1280, help="Output width.")
    parser.add_argument("--height", "--render-height", dest="render_height", type=int, default=720, help="Output height.")
    parser.add_argument("--audio-device", default="", help="Loopback device name or substring. Empty means auto.")
    parser.add_argument("--hide-audio-monitor", action="store_true", help="Hide the audio monitor overlay.")
    parser.add_argument("--fullscreen", action="store_true", help="Open output fullscreen.")
    parser.add_argument("--auto-start", action="store_true", help="Start playback immediately.")
    return parser.parse_args(argv)


def main(argv: Optional[list[str]] = None) -> int:
    args = parse_args(argv if argv is not None else sys.argv[1:])
    os.environ.setdefault("QT_ENABLE_HIGHDPI_SCALING", "1")
    app = QApplication(sys.argv[:1])
    app.setApplicationName(APP_NAME)
    window = MainWindow(args)

    fullscreen_action = QAction(window)
    fullscreen_action.setShortcut(QKeySequence("F11"))
    fullscreen_action.triggered.connect(window.toggle_fullscreen)
    window.addAction(fullscreen_action)

    window.show()
    return app.exec()


if __name__ == "__main__":
    raise SystemExit(main())
