import WebSR from '@websr/websr';
import WebSRWebGL from '@websr/webgl';
import { getModelSpec } from './types/models';
import type { GpuInfo, PreviewConfig, WorkerRequestMessage, WorkerResponseMessage } from './types/worker-messages';
import { describeTileGrid, initMaxPerfWebGPU, MAX_GPU_TIER } from './utils/gpu';
import { loadWeights } from './utils/weights-loader';
import { runImagePipeline } from './processors/image-pipeline';
import { runVideoPipeline } from './processors/video-pipeline';

let gpuDevice: GPUDevice | null = null;
let gpuInfo: GpuInfo = {
  backend: 'none',
  hasF16: false,
  adapterName: 'Unavailable',
  vendor: '',
  architecture: '',
  isHighPerformance: false,
  maxBufferSize: 0,
  maxStorageBufferBindingSize: 0,
  maxTextureDimension2D: 0,
  tier: 0,
};

let upscaledCanvas: OffscreenCanvas | null = null;
let originalCanvas: OffscreenCanvas | null = null;
let progressCanvas: OffscreenCanvas | null = null;

let previewBitmap: ImageBitmap | null = null;
let previewSrcW = 0;
let previewSrcH = 0;
let calibrationBitmaps: ImageBitmap[] = [];

// Cached preview engines so model/patch switches are fast without leaking GPUDevice
let previewEngine: WebSR | null = null;
let previewEnginePrecision: 'auto' | 'f32' = 'auto';
let previewEngineSpecId = '';
let previewEngineGL: WebSRWebGL | null = null;
let previewEngineGLSpecId = '';

let pauseLock: Promise<void> | null = null;
let resolvePause: (() => void) | null = null;
let cancelled = false;
let livePreviewEnabled = true;

function reply(msg: WorkerResponseMessage, transfer: Transferable[] = []): void {
  (self as unknown as Worker).postMessage(msg, transfer);
}

async function handleProbe(): Promise<void> {
  const result = await initMaxPerfWebGPU();
  if (result) {
    const dev = result.device;
    gpuDevice = dev;
    gpuInfo = result.info;

    // Handle GPU device loss gracefully
    dev.lost.then((loss) => {
      console.warn('WebGPU device lost:', loss.reason, loss.message);
      previewEngine = null;
      previewEngineSpecId = '';
      gpuDevice = null;
    });

    reply({ cmd: 'probeResult', info: gpuInfo });
    return;
  }

  // Fallback check: WebGL2 with EXT_color_buffer_float
  try {
    const scratch = new OffscreenCanvas(16, 16);
    const gl = WebSRWebGL.initWebGL(scratch);
    if (gl) {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : 'WebGL2 GPU';
      gpuInfo = {
        backend: 'webgl',
        hasF16: false,
        adapterName: renderer,
        vendor: '',
        architecture: '',
        isHighPerformance: true,
        maxBufferSize: 0,
        maxStorageBufferBindingSize: 0,
        maxTextureDimension2D: gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096,
        tier: 2,
      };
      reply({ cmd: 'probeResult', info: gpuInfo });
      return;
    }
  } catch (err) {
    gpuInfo.webglError = String(err);
  }

  reply({ cmd: 'probeResult', info: gpuInfo });
}

async function ensurePreviewEngine(
  config: PreviewConfig,
  renderW: number,
  renderH: number,
  outW: number,
  outH: number
): Promise<{ spec: ReturnType<typeof getModelSpec>; engine: WebSR | null; engineGL: WebSRWebGL | null; tempCanvas: OffscreenCanvas }> {
  const spec = getModelSpec(config.family, config.size, config.style, gpuInfo.backend);
  const weights = await loadWeights(spec.weightUrl, spec.weightFormat);

  if (gpuInfo.backend === 'webgpu') {
    if (!gpuDevice) {
      const re = await initMaxPerfWebGPU();
      if (!re) throw new Error('WebGPU device could not be initialized.');
      gpuDevice = re.device;
      gpuInfo = re.info;
    }

    const dev = gpuDevice;
    if (!dev) throw new Error('WebGPU device could not be initialized.');

    const desiredPrecision = spec.supportsPrecisionToggle ? config.precision : 'auto';
    const tempCanvas = new OffscreenCanvas(outW, outH);

    // Build a fresh WebSR wrapper bound to tempCanvas on the SAME GPUDevice
    // (avoids resizing/destroying the shared GPUDevice while keeping shaders & max limits)
    if (previewEngine && previewEnginePrecision === desiredPrecision && previewEngineSpecId === spec.id) {
      previewEngine.setOutputResolution({ width: outW, height: outH });
      // Render via fresh canvas wrapper if dimensions differ from bound canvas
      if (previewEngine.canvas === upscaledCanvas && config.patch.fullFrame) {
        return { spec, engine: previewEngine, engineGL: null, tempCanvas: upscaledCanvas! };
      }
    }

    const fresh = new WebSR({
      network_name: spec.networkName as any,
      weights,
      gpu: dev,
      canvas: tempCanvas,
      resolution: { width: renderW, height: renderH },
      outputResolution: { width: outW, height: outH },
      tier: MAX_GPU_TIER,
      precision: desiredPrecision,
    });

    if (spec.supportsCalibration && calibrationBitmaps.length > 0) {
      try {
        const alphas = await fresh.calibrate(calibrationBitmaps);
        reply({ cmd: 'calibrationDone', applied: alphas !== null, model: spec.id });
      } catch (calErr) {
        console.warn('UNet calibration skipped:', calErr);
      }
    }

    previewEngine = fresh;
    previewEnginePrecision = desiredPrecision;
    previewEngineSpecId = spec.id;
    return { spec, engine: fresh, engineGL: null, tempCanvas };
  }

  // WebGL2 fallback
  const tempCanvas = new OffscreenCanvas(outW, outH);
  const gl = WebSRWebGL.initWebGL(tempCanvas);
  if (!gl) throw new Error('WebGL2 fallback failed to initialize.');
  if (previewEngineGL && previewEngineGLSpecId !== spec.id) {
    try { await previewEngineGL.destroy(); } catch {}
    previewEngineGL = null;
  }
  const glEngine = new WebSRWebGL({
    canvas: tempCanvas,
    gl,
    network_name: spec.networkName as any,
    weights,
    resolution: { width: renderW, height: renderH },
    outputResolution: { width: outW, height: outH },
    tier: MAX_GPU_TIER,
  });
  previewEngineGL = glEngine;
  previewEngineGLSpecId = spec.id;
  return { spec, engine: null, engineGL: glEngine, tempCanvas };
}

async function handleRenderPreview(config: PreviewConfig): Promise<void> {
  if (!previewBitmap || !upscaledCanvas || !originalCanvas) return;

  const t0 = performance.now();
  const { patch, targetWidth, targetHeight } = config;
  const spec = getModelSpec(config.family, config.size, config.style, gpuInfo.backend);

  // Add context padding around patch crops so conv layers see true neighbor pixels (zero border artifacts)
  const padSrc = patch.fullFrame ? 0 : (spec.nativeScale === 4 ? 36 : spec.family === 'detail' ? 36 : 16);
  const cropX0 = Math.max(0, Math.floor(patch.sx) - padSrc);
  const cropY0 = Math.max(0, Math.floor(patch.sy) - padSrc);
  const cropX1 = Math.min(previewSrcW, Math.ceil(patch.sx + patch.sw) + padSrc);
  const cropY1 = Math.min(previewSrcH, Math.ceil(patch.sy + patch.sh) + padSrc);
  const cropW = Math.max(2, cropX1 - cropX0);
  const cropH = Math.max(2, cropY1 - cropY0);

  const scaleX = targetWidth / previewSrcW;
  const scaleY = targetHeight / previewSrcH;

  const fullUpscaledCropW = Math.max(2, Math.round(cropW * scaleX));
  const fullUpscaledCropH = Math.max(2, Math.round(cropH * scaleY));

  const useTwoPass =
    gpuInfo.backend === 'webgpu' &&
    config.twoPass4x &&
    spec.nativeScale === 2 &&
    (targetWidth > previewSrcW * 2.1 || targetHeight > previewSrcH * 2.1);

  // Crop source bitmap with padding
  const srcCropBmp = await createImageBitmap(previewBitmap, cropX0, cropY0, cropW, cropH);

  // Render pass 1
  const pass1OutW = useTwoPass ? cropW * 2 : fullUpscaledCropW;
  const pass1OutH = useTwoPass ? cropH * 2 : fullUpscaledCropH;

  const { engine, engineGL, tempCanvas } = await ensurePreviewEngine(
    config,
    cropW,
    cropH,
    pass1OutW,
    pass1OutH
  );

  if (engine) {
    await engine.render(srcCropBmp);
  } else if (engineGL) {
    await engineGL.render(srcCropBmp);
  }
  srcCropBmp.close();

  let renderedCanvas = tempCanvas;
  if (useTwoPass && gpuDevice) {
    const weights = await loadWeights(spec.weightUrl, spec.weightFormat);
    const canvas2 = new OffscreenCanvas(fullUpscaledCropW, fullUpscaledCropH);
    const engine2 = new WebSR({
      network_name: spec.networkName as any,
      weights,
      gpu: gpuDevice,
      canvas: canvas2,
      resolution: { width: pass1OutW, height: pass1OutH },
      outputResolution: { width: fullUpscaledCropW, height: fullUpscaledCropH },
      tier: MAX_GPU_TIER,
      precision: spec.supportsPrecisionToggle ? config.precision : 'auto',
    });
    if (spec.supportsCalibration && calibrationBitmaps.length > 0) {
      try { await engine2.calibrate(calibrationBitmaps); } catch {}
    }
    const pass1Bmp = await createImageBitmap(tempCanvas);
    await engine2.render(pass1Bmp);
    pass1Bmp.close();
    renderedCanvas = canvas2;
  }

  // Extract the exact unpadded patch rectangle to the display OffscreenCanvases
  const outW = patch.outWidth;
  const outH = patch.outHeight;

  const srcExtractX = (patch.sx - cropX0) * (renderedCanvas.width / cropW);
  const srcExtractY = (patch.sy - cropY0) * (renderedCanvas.height / cropH);
  const srcExtractW = patch.sw * (renderedCanvas.width / cropW);
  const srcExtractH = patch.sh * (renderedCanvas.height / cropH);

  upscaledCanvas.width = outW;
  upscaledCanvas.height = outH;
  const uCtx = upscaledCanvas.getContext('2d');
  if (uCtx) {
    uCtx.imageSmoothingEnabled = true;
    uCtx.imageSmoothingQuality = 'high';
    uCtx.clearRect(0, 0, outW, outH);
    uCtx.drawImage(
      renderedCanvas,
      srcExtractX,
      srcExtractY,
      srcExtractW,
      srcExtractH,
      0,
      0,
      outW,
      outH
    );
  }

  // Original comparison canvas (bicubic scaled to exact same patch coordinates)
  originalCanvas.width = outW;
  originalCanvas.height = outH;
  const oCtx = originalCanvas.getContext('2d');
  if (oCtx) {
    oCtx.imageSmoothingEnabled = true;
    oCtx.imageSmoothingQuality = 'high';
    oCtx.clearRect(0, 0, outW, outH);
    oCtx.drawImage(
      previewBitmap,
      patch.sx,
      patch.sy,
      patch.sw,
      patch.sh,
      0,
      0,
      outW,
      outH
    );
  }

  const tileInfo = engine
    ? describeTileGrid(engine.nominalTileResolution, cropW, cropH)
    : engineGL
    ? describeTileGrid(engineGL.nominalTileResolution, cropW, cropH)
    : undefined;

  reply({
    cmd: 'previewReady',
    width: outW,
    height: outH,
    elapsedMs: Math.round(performance.now() - t0),
    modelLabel: spec.label + (useTwoPass ? ' · 2-Pass' : ''),
    tileInfo,
    twoPassActive: useTwoPass,
  });
}

self.onmessage = async (event: MessageEvent<WorkerRequestMessage>) => {
  const msg = event.data;
  if (!msg?.cmd) return;

  try {
    switch (msg.cmd) {
      case 'probe':
        await handleProbe();
        break;

      case 'initPreviewCanvases':
        upscaledCanvas = msg.upscaled;
        originalCanvas = msg.original;
        if (msg.progressCanvas) progressCanvas = msg.progressCanvas;
        break;

      case 'setPreviewFrame':
        if (previewBitmap) previewBitmap.close();
        previewBitmap = msg.bitmap;
        previewSrcW = msg.srcWidth;
        previewSrcH = msg.srcHeight;
        break;

      case 'calibrate':
        for (const b of calibrationBitmaps) {
          try { b.close(); } catch {}
        }
        calibrationBitmaps = msg.frames;
        if (previewEngine && calibrationBitmaps.length > 0) {
          try {
            const alphas = await previewEngine.calibrate(calibrationBitmaps);
            reply({ cmd: 'calibrationDone', applied: alphas !== null, model: previewEngineSpecId });
          } catch {
            reply({ cmd: 'calibrationDone', applied: false, model: previewEngineSpecId });
          }
        }
        break;

      case 'renderPreview':
        await handleRenderPreview(msg.config);
        break;

      case 'setLivePreview':
        livePreviewEnabled = msg.enabled;
        break;

      case 'pause':
        if (!pauseLock) {
          pauseLock = new Promise<void>((res) => { resolvePause = res; });
          reply({ cmd: 'paused' });
        }
        break;

      case 'resume':
        if (pauseLock && resolvePause) {
          const fn = resolvePause;
          pauseLock = null;
          resolvePause = null;
          fn();
          reply({ cmd: 'resumed' });
        }
        break;

      case 'cancel':
        cancelled = true;
        if (pauseLock && resolvePause) {
          const fn = resolvePause;
          pauseLock = null;
          resolvePause = null;
          fn();
        }
        break;

      case 'processVideo': {
        cancelled = false;
        pauseLock = null;
        resolvePause = null;
        livePreviewEnabled = msg.config.livePreview;
        const spec = getModelSpec(msg.config.family, msg.config.size, msg.config.style, gpuInfo.backend);
        const result = await runVideoPipeline({
          ...msg.config,
          backend: gpuInfo.backend,
          gpuDevice,
          websr: previewEngine,
          websrGL: previewEngineGL,
          calibrationBitmaps,
          spec,
          getLivePreview: () => livePreviewEnabled,
          getPauseLock: () => pauseLock,
          isCancelled: () => cancelled,
          onProgress: (info) => reply({ cmd: 'progress', ...info }),
          onPreviewFrame: (bitmap) => {
            if (progressCanvas) {
              progressCanvas.width = bitmap.width;
              progressCanvas.height = bitmap.height;
              const pctx = progressCanvas.getContext('2d');
              if (pctx) {
                pctx.drawImage(bitmap, 0, 0);
                bitmap.close();
                return;
              }
            }
            reply({ cmd: 'progressFrame', bitmap }, [bitmap]);
          },
        });
        reply({ cmd: 'videoFinished', ...result });
        break;
      }

      case 'processImage': {
        cancelled = false;
        const spec = getModelSpec(msg.config.family, msg.config.size, msg.config.style, gpuInfo.backend);
        const result = await runImagePipeline({
          ...msg.config,
          backend: gpuInfo.backend,
          gpuDevice,
          spec,
          onTileProgress: (done, total, percent) => reply({ cmd: 'tileProgress', done, total, percent }),
          isCancelled: () => cancelled,
        });
        reply({
          cmd: 'imageFinished',
          blob: result.blob,
          outputSize: result.blob.size,
          elapsedSec: result.elapsedSec,
          width: result.width,
          height: result.height,
          format: msg.config.format,
        });
        break;
      }

      case 'dispose':
        if (previewBitmap) { previewBitmap.close(); previewBitmap = null; }
        for (const b of calibrationBitmaps) {
          try { b.close(); } catch {}
        }
        calibrationBitmaps = [];
        break;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message === 'Cancelled') {
      reply({ cmd: 'cancelled' });
      return;
    }
    console.error('Worker error:', err);
    reply({ cmd: 'error', message, detail: err instanceof Error ? err.stack : undefined });
  }
};
