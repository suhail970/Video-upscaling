# Free AI Video & Image Upscaler (Local Max GPU)

A **100% local, private, offline-capable** replica of [free.upscaler.video](https://free.upscaler.video/), built on the MIT-licensed [sb2702/free-ai-video-upscaler](https://github.com/sb2702/free-ai-video-upscaler) project and upgraded to **`@websr/websr@0.2.0`** + **`@websr/webgl@0.1.0`**.

Processes videos and images directly on your GPU inside Chrome/Edge — no uploads, no signups, no watermarks, no telemetry.

## 15 GB GPU (Google Colab / Kaggle T4)

Want to use a **15 GB Tesla T4 / CUDA GPU** directly with the heavier **`RealESRGAN_x4plus`** (23-block RRDBNet) model, FP16 Tensor Core multi-frame batching, and `h264_nvenc`? Open the 1-click notebook:

[![Open In Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/github/suhail970/Video-upscaling/blob/main/colab_upscale_15gb.ipynb)

- File: [`colab_upscale_15gb.ipynb`](./colab_upscale_15gb.ipynb)
- Pure PyTorch 2.x (no broken `basicsr` / `torchvision` dependencies)
- Auto-packs multiple frames onto your 15 GB VRAM with automatic OOM step-down retry and optional tiling
- Includes an optional shareable **Gradio Web UI** cell

## Features

- **Maximum Discrete GPU Utilization** (`src/utils/gpu.ts`):
  - Explicitly requests `powerPreference: 'high-performance'` (selects NVIDIA/AMD dGPU over integrated graphics).
  - Enables `shader-f16` when supported (~2× throughput on RTX/Ampere GPUs), with an optional **Float32 (Max Precision)** toggle.
  - Requests maximum adapter `maxStorageBufferBindingSize` (up to 1024 MB) and `maxBufferSize` (up to 2048 MB) with `tier: 3` tiling so frames run as `1×1 (full frame)` passes with minimal seam recomputation.
  - Hardware-accelerated `VideoDecoder` (NVDEC) and `VideoEncoder` (NVENC) with `latencyMode: 'quality'`, event-driven frame queues, and a toggleable **Live preview** switch.
- **Full Open-Source Model Suite** (all unlocked):
  - **Detail (Real-ESRGAN)**: `websr/gan-s` (UNet u24, per-video calibrated), `websr/gan-m` (UNet u32, per-video calibrated), **`realesrgan/x4v3`** (34-layer 64-ch SRVGGCompact, 4× native with GPU bicubic supersampling for smaller targets).
  - **Sharpen (WebSR & Anime4K)**: `websr/cnn-xs/s/m/l` (`cnn-2x-16`, `cnn-2x-28`), plus `anime4k/cnn-2x-{s,m,l}` weights for WebSR, Real-Life, Anime, and 3D content.
  - **Restore**: `anime4k/cnn-restore-{s,m,l}` (1× denoise / deblock / artifact cleanup).
  - Optional **True 2-Pass AI 4×** for 2× models targeting >2× output.
- **Complete Workflow**:
  - Two-column split desktop preview with **1:1 zoomable patch preview**, interactive **minimap + viewport box**, `1:1 Patch / Full Frame` toggle, **5-frame non-black timeline picker**, and fullscreen comparison.
  - **Video inputs**: MP4, MOV (including ProRes where browser decodes), WebM, MKV, AVI, TS/MTS/M2TS (using `mediabunny` + local `web-demuxer.wasm` fallback).
  - **Video outputs**: H.264, H.265 (HEVC), VP9, AV1 inside MP4, MOV, MKV, or WebM with untouched audio passthrough where supported, `Standard / High / Max / Studio` bitrate presets, and direct save-to-disk streaming (`showSaveFilePicker`).
  - **Image upscaling**: PNG, JPG, WebP → Lossless PNG (default), JPEG 95%, or WebP 95% up to 8K with per-tile progress.
  - **Batch queue**: Multi-file videos & images with thumbnails, progress bars, individual `Download`, and `Download all`.
  - **Offline-ready**: Self-hosted `DM Sans` / `DM Mono` fonts, local `web-demuxer.wasm`, and local `.wsr` model weights (avoids `.bin` download-manager interception).

## Quick Start

### Windows (One-Click)
Double-click **`start.bat`**. It automatically installs dependencies, downloads & SHA-256 verifies model weights (if missing), builds `dist/`, launches the local server on `http://127.0.0.1:8080/`, and opens your browser.

### Manual
```bash
npm install
npm run fetch-weights   # Downloads & SHA-256 verifies all 19 open-source model weights
npm run build           # Produces self-contained dist/
npm run serve           # Serves http://127.0.0.1:8080/
```

## Scripts

- `npm run fetch-weights` — download & SHA-256 verify weights from `sb2702/websr` + UI assets
- `npm run verify-weights` — verify local weight files against upstream SHA-256 hashes
- `npm run type-check` — run `tsc --noEmit`
- `npm run build` — production Webpack build into `dist/`
- `npm run dev` — Webpack dev server on `http://127.0.0.1:8080/`
- `npm run serve` — zero-dependency Node static server for `dist/`

## Windows GPU Tip

If the GPU badge in the header shows integrated graphics instead of your dedicated GPU, open:
**Windows Settings → System → Display → Graphics** → set Chrome/Edge to **High performance**.

## Credits & Licenses

- Based on [sb2702/free-ai-video-upscaler](https://github.com/sb2702/free-ai-video-upscaler) (MIT) and [sb2702/websr](https://github.com/sb2702/websr) (MIT).
- `realesrgan/x4v3` weights originate from [xinntao/Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) (BSD-3-Clause).
- Model weights are downloaded locally via `npm run fetch-weights` and are not committed directly to this repository.

