# Glitchr 2

Glitchr is a local-first, GPU-accelerated visual performance instrument for VJs.
It combines the audio-reactive montage behavior of the original Python app with
the dithering catalogue and palette ideas of Dithering Studio in a new Tauri 2
desktop application.

The operator interface is React 19 + TypeScript + shadcn-style Radix components.
Realtime effects run in WebGL 2; sequential dithering algorithms run in a
latest-job-wins Worker at an adaptive resolution. Windows system audio is
captured natively through WASAPI loopback and analyzed in Rust.

> Status: **2.0.0**. Test your exact codecs, capture chain and output hardware
> before a live show, as you would with any realtime video system.

## What is included

- Two video/image/live-input decks with an A/B crossfader.
- Recursive folder import and individual file import.
- Video, still image, camera and screen-capture sources.
- Separate clean output window for a projector or capture application.
- Native Windows system-audio loopback with low/mid/high FFT bands.
- Audio-reactive cuts, zoom, shake, RGB separation and glitch slices.
- Reactive negative PNG/WebP mask, including single-color silhouette extraction.
- 11 GPU dithering/artistic effects designed for realtime playback.
- All 30 classic Dithering Studio algorithms in a DOM-free CPU Worker.
- Built-in palettes, factory looks and persistent user presets.
- PNG frame capture and realtime WebM recording.
- Keyboard performance controls and optional Web MIDI/MIDI Learn.
- 720p, 1080p, 1440p, 4K, vertical and custom output dimensions at 30/60 FPS.
- No account, cloud service, analytics, media upload or internet requirement.

## Quick start for development

Requirements: Windows 10/11, WebView2, Node 20.19+ or 22.12+, Rust stable with
the MSVC toolchain, Visual Studio C++ build tools and a Windows SDK.

```powershell
npm install
npm run tauri:dev
```

Web-only UI development is also available:

```powershell
npm run dev
```

The browser version cannot use the native folder scanner or WASAPI loopback.

## Build installers

```powershell
npm run check
npm run tauri:build
```

Release artifacts are written to:

```text
src-tauri/target/release/glitchr.exe
src-tauri/target/release/bundle/msi/Glitchr_2.0.0_x64_en-US.msi
src-tauri/target/release/bundle/nsis/Glitchr_2.0.0_x64-setup.exe
```

Local builds are unsigned. Before public distribution, configure the owner's
Windows code-signing certificate in the release pipeline and sign the EXE, MSI
and NSIS installer; otherwise Windows will identify the publisher as unknown.

## Performance workflow

1. Import a folder of loops or individual clips into **Media bin**.
2. Select `TARGET A` or `TARGET B`, then click a source to load that deck.
3. Mix manually with the crossfader, or enable **Auto** for audio-reactive cuts.
4. Choose a GPU look in **Dither** for the lowest latency.
5. Choose a Classic CPU algorithm when exact diffusion behavior matters; tune
   its working resolution and Worker FPS until it fits the performance budget.
6. In the **Look** tab, use **Logo / mascara negativa** to load a PNG/WebP VJ
   logo. Enable **Negativo del video** and **Reaccionar al audio**; the
   movement/temblor control follows the live meter and adds a stronger impulse
   on peaks. **Extraer silueta** is useful when the logo has a solid background.
7. Open the **Output** tab to select HD/Full HD/QHD/4K/vertical or enter custom
   width and height in pixels. Glitchr prefers a secondary display automatically; use the
   **Monitor** control to cycle displays or hover the top-center drag handle for
   manual placement. Press `F` from the operator or Output window, or double-click
   Output, to toggle its fullscreen state.
8. Capture a PNG frame or record the program canvas as WebM.

GPU effects are the preferred live path. Error-diffusion algorithms are
inherently sequential; Glitchr intentionally renders those at a configurable
internal resolution and drops stale jobs instead of building latency.
Auto Cut uses the decks as a true double buffer: it cuts only to a decoded
source, then refills the deck that went off-air. When Output is open, both
windows must report the hidden deck ready before the transition begins.

## Keyboard controls

| Key | Action |
| --- | --- |
| `Space` | Play/pause selected deck |
| `A` / `B` | Select target deck |
| `←` / `→` | Nudge crossfader |
| `Shift` + `←` / `→` | Fast crossfader nudge |
| `1`–`8` | Recall look slot |
| `F` | Toggle the independent Output window fullscreen |
| `M` | Toggle output monitor HUD |
| `P` | Panic / reset visual effects |
| `R` | Start or stop recording |

Shortcuts ignore text fields and other editable controls.

## Media and codec notes

The folder scanner recognizes:

```text
Video: .mp4 .avi .mov .mkv .flv .wmv .webm .m4v
Image: .png .jpg .jpeg .webp .bmp .gif .tif .tiff .avif
```

Actual video playback depends on codecs available to Windows WebView2. H.264 in
MP4 and VP8/VP9 in WebM are the safest live-delivery formats. An accepted file
extension does not guarantee that every codec inside that container can decode.

MediaRecorder exports the visual canvas as a video-only WebM in realtime. If the
render path misses its target FPS, the recording reflects the frames actually
presented; it is not an offline, deterministic render.

## Audio behavior

Glitchr captures the selected Windows render endpoint at 48 kHz via WASAPI
loopback. It calculates input RMS, FFT energy, a rolling z-score, smoothed
envelope and transient peaks. The three reaction bands preserve the original
Glitchr v1 profiles:

- Low: up to 250 Hz, 30 ms window, 180 ms cooldown.
- Mid: 180–2800 Hz, 15 ms window, 140 ms cooldown.
- High: 3500 Hz and above, 8 ms window, 100 ms cooldown.

If the device disconnects, capture reports the error and retries without
stopping video playback.

## Architecture

```text
React/shadcn operator UI
        │ parameter/state patches only
        ├── WebGL 2 realtime compositor and shader effects
        ├── Classic Worker (30 CPU algorithms, latest job wins)
        └── Tauri IPC
              ├── recursive media scanner + asset scopes
              └── WASAPI loopback + Rust FFT analyzer
```

Frames never travel through Tauri IPC. The clean output window runs its own GPU
renderer and receives compact state plus a clock-compensated media playhead
through `BroadcastChannel`.

## Live operational limitations

- The WASAPI **Auto** choice resolves the Windows default output when a capture
  session starts. If Windows changes its default endpoint during a set, select
  the new output in Glitchr or restart audio monitoring.
- Stopping audio waits for the WASAPI worker to leave the current driver call.
  Normal shutdown is bounded by its short event polling interval, but a faulty
  audio driver can still delay application shutdown.
- Local videos and images are reproduced and playhead-synchronized in the
  independent Output WebView. Browser security does not permit a camera or
  screen-capture `MediaStream` to be reused by another WebView, so those live
  inputs remain available in the operator preview but are deliberately blocked
  in independent Output instead of triggering a second capture prompt. Use a
  capture card exposed as a local video source, or route the operator canvas in
  your capture stack, when that workflow is required.

## Verification

```powershell
npm run build
npm test
cargo test --all-targets --manifest-path src-tauri/Cargo.toml
cargo clippy --all-targets --manifest-path src-tauri/Cargo.toml -- -D warnings
```

The current suite covers classic algorithms, deterministic stochastic effects,
alpha preservation, keyboard/MIDI mappings, media extension handling and audio
meter scaling. Visual QA is performed at 1180×720, 1440×900 and clean 1280×720
output sizes.

## Legacy Python version

`glitchr.py`, `requirements.txt`, `Glitchr.spec` and `installer/` are retained as
the v1 reference implementation. They are not used by Glitchr 2. Do not ship the
old PyInstaller bundle without first resolving the PyQt6 GPL/commercial licensing
requirements and auditing all bundled notices.

## Licensing and attribution

No license has yet been selected for original Glitchr code. Choose one before
publishing or distributing the source as an open-source project.

The classic engine contains modified software derived from Dithering Studio /
Steinberg Image, Copyright 2025 Oslo418 and contributors, under Apache License
2.0. See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md),
[`src/engine/classic/NOTICE.md`](./src/engine/classic/NOTICE.md) and
[`src/engine/classic/LICENSE`](./src/engine/classic/LICENSE). Complete generated
dependency notices are bundled from `src-tauri/THIRD_PARTY_JAVASCRIPT.txt` and
`src-tauri/THIRD_PARTY_RUST.html`.
