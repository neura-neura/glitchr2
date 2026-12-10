# Glitchr 2

Glitchr is a local-first, GPU-accelerated visual performance instrument for VJs.
It combines the audio-reactive montage behavior of the original Python app with
the dithering catalogue and palette ideas of Dithering Studio in a new Tauri 2
desktop application.

The operator interface is React 19 + TypeScript + shadcn-style Radix components.
Realtime effects run in WebGL 2; sequential dithering algorithms run in a
latest-job-wins Worker at an adaptive resolution. Windows system audio is
captured natively through WASAPI loopback and analyzed in Rust.

> Status: **2.1.0**. Test your exact codecs, capture chain and output hardware
> before a live show, as you would with any realtime video system.

## What is included

- Any number of video/image/live-input tracks, each with its own library and effects, composited in order, with an optional A/B crossfader.
- Resizable side panels with contained controls and independent scrolling.
- Recursive folder import and individual file import.
- Video, still image, camera and screen-capture sources.
- Separate clean output window for a projector or capture application.
- Native Windows system-audio loopback with low/mid/high FFT bands.
- Audio-reactive cuts, zoom, shake, RGB separation and glitch slices.
- Reactive negative PNG/WebP mask, including single-color silhouette extraction.
- 11 GPU dithering/artistic effects designed for realtime playback.
- All 30 classic Dithering Studio algorithms in a DOM-free CPU Worker.
- Built-in palettes, factory looks and persistent user presets.
- PNG frame capture and realtime WebM recording with selectable quality and a song, system audio or silence. All source videos remain silent.
- Image or looping video overlay with independent color, pixelation, RGB effects and five blend modes.
- Uniform random clip selection and fresh random segments when a long video is reused.
- Adjustable random cut interval (0.05–30 seconds), plus independent peak threshold and cooldown controls for all playing tracks.
- Keyboard performance controls and optional Web MIDI/MIDI Learn.
- 720p, 1080p, 1440p, 4K, vertical and custom output dimensions at 30/60 FPS.
- No account, cloud service, analytics, media upload or internet requirement.

## Quick start for development

Requirements: Windows 10/11, WebView2, Node 20.19+ or 22.12+, Rust 1.90+ with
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
src-tauri/target/release/bundle/msi/Glitchr_2.1.0_x64_en-US.msi
src-tauri/target/release/bundle/nsis/Glitchr_2.1.0_x64-setup.exe
```

The Windows builds are unsigned. Windows may show an unknown publisher warning.

## Performance workflow

1. Select a track above the preview, then add a folder or files in **Biblioteca**. Imports belong to that track; selecting another track shows its own library.
2. Use **Añadir pista** to create more tracks. Each has playback controls, an opacity slider and independent effects. **Capas en orden** places B above A and every new track above the preceding tracks. Reduce the upper track's opacity to reveal the tracks below. Choose **Mezcla A/B** for the optional crossfader. Drag either divider to resize a side panel, or focus it and use the arrow keys.
   Open **Combinar clips de varias pistas**, select any tracks (or **Seleccionar todas**) and click **Combinar aleatoriamente**. Each selected track starts a random clip/fragment from its own library, preserving its effects and layer order, even when automatic cuts are disabled.
3. Open **Montaje** to enable automatic random cuts and choose minimum/maximum fragment durations. Every reused video is sought to a fresh random position; files have equal selection probability regardless of duration. Peak cuts use the selected audio band, adjustable threshold and independent cooldown, even with timed montage disabled. Every playing track cuts from its own library; paused tracks stay unchanged.
4. Use **Efectos** for the selected track's GPU styles, color, motion and texture. Exact classic dithering algorithms remain under the advanced disclosure.
5. In **Capa**, edit the selected track's blend mode, size, position, opacity, negative mask, background extraction, audio motion and color/texture. Choose **Capa global** to apply those controls to an image or video above the complete track mix. Overlay videos loop and can be paused.
6. In **Exportar**, choose output resolution (or custom dimensions), FPS and recording quality. The preview and exported canvas share those dimensions. Preview scale changes only the displayed size; it never lowers export resolution. Resolution/FPS changes are blocked during recording.
7. In **Audio del video exportado**, choose **Canción cargada**, **Audio de la computadora** (Windows desktop build), or **Silencio**. Load an audio file for song mode: it starts at the beginning of each recording, with optional repeat. Without repeat, recording continues silently after the song ends. All track and overlay videos are always muted, including in recordings. Click **Grabar clip**, then **Detener y guardar** to save a WebM. Desktop recordings stream into the app cache instead of accumulating the entire clip in memory. If recording stops unexpectedly or saving is canceled, use **Grabación recuperable** to export the preserved clip, including after restarting the desktop app.
8. Open the independent output window from **Exportar**, move it between monitors or enter fullscreen. Drag the native title bar to move the window. The window displays the finished preview mix, using direct pixel copies through 1080p and local video streaming for larger frames or when direct transfer is unavailable.

Automatic cuts prepare two random fragments ahead of each playing track, park their decoded frames, and reuse a bounded pool of three decoders per track. They choose a ready reserve when another candidate is slow and keep the current video moving until a decoded fragment is available, including libraries with a single long video. A peak received during loading remains pending for a subsequent frame instead of being discarded. PNG captures and WebM recordings include the rendered effects but exclude UI guides.

### Subtitles

Use **Añadir subtítulo** below the preview, then edit its text, font, color and transition. Drag the block to move it in time, or drag its edges to change its start and end. Drag the guide inside the preview to position the text and its corner handle to resize it. Arrow keys also adjust the selected block or guide.

The subtitle timeline has its own play/pause and seek controls, a duration of up to two hours, and zoom for precise edits. It follows the live composition while random source clips continue playing. Import or export SRT files with the buttons beside the timeline. Font, position and transitions are saved in the project settings; SRT stores text and timing only.

Subtitles enter each track before its visual effects, so distortion, color changes and dithering affect the text as well as the video. Track opacity and the crossfader combine them with the footage; the global overlay remains above the completed mix. The output window, PNG captures and recordings include them; editing guides remain in the preview.

Video decoding uses presented-frame callbacks where available. Automatic cuts wait for advancing frames, and unchanged frames, palettes and subtitle layers reuse their GPU resources. Audio meter updates feed the compositor directly without rerendering the canvas component.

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

MediaRecorder exports the visual canvas as a WebM in realtime, with optional
system loopback audio and silent source videos. VP8 is preferred to reduce encoding cost during long sessions. If the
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

Frames never travel through Tauri IPC. The preview renders the finished mix once.
The output window displays those frames, including camera and screen sources already in the mix.

## Live operational limitations

- The WASAPI **Auto** choice resolves the Windows default output when a capture
  session starts. If Windows changes its default endpoint during a set, select
  the new output in Glitchr or restart audio monitoring.
- Stopping audio waits for the WASAPI worker to leave the current driver call.
  Normal shutdown is bounded by its short event polling interval, but a faulty
  audio driver can still delay application shutdown.
- Projection cadence depends on the output dimensions and the GPU. The local video
  fallback may add latency or compression artifacts.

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

## Chaos and musical motion

The **Caos** panel applies feedback, collisions and other effects to the completed mix. Presets combine effects with gradual changes. Lock individual effects to keep them when you mutate the mix. Strobe is opt-in.

Audio-reactive movement responds to both signal strength and changes in dominant frequencies across the low, mid and high bands. Each track, the global overlay and the finished mix can have its own shake settings. The global overlay preserves its proportions. Enable deformation on an individual track when you want stretching or other geometric effects.

Hold **Trabar** to repeat a short fragment of the finished mix. Adjust the repetition rate beside the control and release it to return to live output.

## Song processing and recording

In **Procesar canción**, load an audio file and choose **Procesar y exportar**. Glitchr analyzes the song and renders it to WebM with the project's clips, effects and subtitles. If a clip cannot be opened, the exporter tries other clips and reports skipped files after saving. Its playback decoder can handle some files the faster export decoder rejects, though it may take longer.

In a Windows live recording, system audio is captured to disk separately and joined to the rendered video on save. This keeps UI delays from interrupting the delivery of captured samples. Glitchr writes the duration to the final WebM for playback in external players.
