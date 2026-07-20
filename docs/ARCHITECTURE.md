# Glitchr 2 architecture

## Runtime boundaries

The operator React tree owns controls, library metadata, presets and telemetry.
It never receives decoded frame buffers from Rust. Each output window owns a
`VisualEngine` instance with independent media elements and GPU textures.

`BroadcastChannel` separates durable structural state from small realtime meter
updates. A second channel synchronizes media clocks and provides an
online/ready/unready handshake, so Auto Cut never puts a deck on-air before both
the preview and an open Output window have decoded it. WASAPI snapshots are
emitted from Rust and folded into the realtime stream.

## Realtime GPU path

The GPU renderer uploads the newest decoded `HTMLVideoElement`, image or live
capture frame into deck textures, performs cover crop, A/B mix, audio modulation,
tone processing, dithering, palette quantization, signal damage and overlay
composition in one WebGL 2 fragment pass.

The renderer has no unbounded queues. Browser media decode and texture upload
are latest-frame operations.

## Classic CPU path

Sequential error diffusion cannot be represented faithfully by the single-pass
GPU path. When a classic algorithm is selected, the compositor renders a second
pass into a configurable low-resolution framebuffer, reads only that buffer and
sends it to a dedicated Worker. The result is nearest-neighbor blitted to the
full-resolution program canvas, so PNG/WebM dimensions still match Output. Only
one request is active. Results from superseded requests are discarded and never
accumulate.

The last completed classic frame remains on screen while the Worker computes the
next frame. This keeps the operator responsive and makes latency explicit through
the working-resolution and Worker-FPS controls.

## Native backend

- `media.rs`: canonical, recursive, symlink-safe media scan and asset-scope grant.
- `audio.rs`: WASAPI render-device enumeration, loopback capture, FFT bands,
  smoothing, transient detection, retry and lifecycle cleanup.
- `lib.rs`: plugin setup, IPC registration and application shutdown handling.

## Future native render backend

The WebGL implementation is the production-ready first migration step. Spout,
NDI, hardware decode/encode and multi-output synchronization should be introduced
behind a Rust/wgpu or GStreamer render boundary rather than passing frames through
React or Tauri IPC.
