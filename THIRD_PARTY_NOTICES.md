# Third-party notices

Glitchr includes third-party open-source software. Dependency packages retain
their respective licenses. This file highlights source incorporated or modified
directly in the product.

## Dithering Studio / Steinberg Image

Copyright 2025 Oslo418 and contributors.

Licensed under the Apache License, Version 2.0.

Glitchr's `src/engine/classic` directory contains modified and reorganized
implementations derived from Dithering Studio. The code was converted into a
typed, DOM-independent processing engine with deterministic stochastic effects,
consistent alpha preservation, a bitmap ASCII renderer and a latest-job-wins
Worker API. GPU shaders in Glitchr are new realtime reinterpretations of several
techniques catalogued by the upstream project.

Upstream project: <https://github.com/Oslonline/dithering-studio>

Attribution requested by the upstream NOTICE:

> Built upon Steinberg Image – Dithering Studio by Oslo418 (Apache-2.0)

The complete Apache License 2.0 text is included at
`src/engine/classic/LICENSE`, and the component-specific modification notice is
included at `src/engine/classic/NOTICE.md`. Both files are bundled with desktop
distributions under the application resources directory.

## Runtime dependencies

Complete generated license inventories, including package/crate versions,
copyright notices and license texts, ship with every desktop distribution as
`THIRD_PARTY_JAVASCRIPT.txt` and `THIRD_PARTY_RUST.html`. Their reproducible
sources are `package-lock.json`, `src-tauri/Cargo.lock`, `src-tauri/about.toml`
and `src-tauri/about.hbs`.

Glitchr 2 does not bundle the global GPL FFmpeg installation or the legacy
PyQt6 runtime. The owner still needs to select a license for Glitchr's original
source before publishing the repository; no third-party license makes that
choice on the owner's behalf.
