# Glitchr

Glitchr is a Windows desktop app that plays a folder of videos forever and makes
the playback react to the audio currently playing on the computer. It captures
system audio through a Windows loopback device, analyzes low/mid/high frequency
energy in real time, and uses that signal to drive video cuts, zoom, RGB glitch
effects, and an optional PNG negative-color mask.

The app does not require cloud services, accounts, API keys, or internet access
after installation.

## For Most Users

Download and run the Windows installer:

```text
GlitchrSetup.exe
```

The installer includes the application runtime and Python dependencies. Users do
not need to install Python, FFmpeg, OpenCV, PyQt, NumPy, or SoundCard.

After installation, open **Glitchr** from the Start Menu.

## Basic Use

1. Choose a folder containing videos.
2. Optionally choose a PNG logo or silhouette.
3. Choose the audio loopback device. Use `Auto` first; if the app does not react
   to the audio, select the device that is actually playing sound.
4. Set the output resolution, FPS, zoom, audio sensitivity, and audio band.
5. Press **Start**.

Glitchr keeps playing until you stop it.

Supported video formats:

```text
.mp4, .avi, .mov, .mkv, .flv, .wmv, .webm, .m4v
```

## PNG Overlay

The optional PNG is used as a solid negative-color mask. Wherever the PNG is
visible, Glitchr replaces the video underneath with the opposite video colors.
For example, a dark area of the video becomes light inside the logo shape.

PNG controls:

- **PNG size**: scales the logo relative to the output width.
- **PNG position**: places the logo using presets or custom X/Y percentages.
- **Negative intensity**: controls how strongly the negative mask is applied.
- **Single-color PNG**: use this when the logo is a flat-color silhouette without
  useful transparency.
- **Color tolerance**: adjusts how aggressively a single-color PNG is separated
  from its background.
- **Reactive PNG**: makes the logo pulse, move, and scale with the audio instead
  of staying static.

## Audio Reaction

Glitchr reacts to live system audio, not to pre-rendered files. It uses:

- input level from the selected loopback device;
- low, mid, or high frequency energy;
- sudden energy rises and peaks;
- sustained energy to keep motion alive between peaks.

These signals drive video cuts, zoom, small movement, RGB glitch hits, and PNG
movement.

If the app does not react:

- play audio in another app first;
- try another option in **Audio loopback**;
- make sure Windows is sending sound to the same device selected in Glitchr;
- keep the audio monitor visible until the input bar moves.

## Keyboard Shortcuts

Use these shortcuts in the output window:

- `F11`: toggle fullscreen.
- `Esc`: leave fullscreen; if not fullscreen, stop playback.
- `+` / `-`: increase or decrease base zoom.
- `M`: show or hide the audio monitor overlay.

## Performance Tips

- Lower output width/height or FPS if playback feels heavy.
- Use 30 FPS for a good balance of responsiveness and CPU/GPU usage.
- Very large source videos are decoded in real time, so smaller or optimized
  source files usually perform better.
- The audio monitor is useful for setup; hide it with `M` during performance.

## Command-Line Launch

Installed users normally launch from the Start Menu. Developers can also run the
Python source directly:

```powershell
python glitchr.py
```

Useful developer examples:

```powershell
python glitchr.py --folder "C:\Videos" --width 1920 --height 1080
python glitchr.py --folder "C:\Videos" --width 1080 --height 1920 --fullscreen --auto-start
python glitchr.py --folder "C:\Videos" --audio-device "Headphones" --auto-start
python glitchr.py --folder "C:\Videos" --overlay "C:\Images\logo.png" --overlay-scale 35 --overlay-position custom --overlay-x 70 --overlay-y 12
python glitchr.py --folder "C:\Videos" --overlay "C:\Images\silhouette.png" --overlay-single-color --overlay-mask-tolerance 28
python glitchr.py --folder "C:\Videos" --overlay "C:\Images\logo.png" --overlay-motion-amount 55
```

## Running From Source

For development:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
python glitchr.py
```

## Building The Windows Installer

The installer build uses PyInstaller for the bundled app and Inno Setup for the
installer wrapper.

```powershell
python -m PyInstaller --noconfirm --clean Glitchr.spec
& "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe" installer\glitchr.iss
```

The final installer is written to:

```text
installer\output\GlitchrSetup.exe
```
