import WebSR from '@websr/websr';
import WebSRWebGL from '@websr/webgl';
import type { BackendType, ImageFormat, PrecisionMode } from '../types/models';
import type { ModelSpec } from '../types/models';
import { loadWeights } from '../utils/weights-loader';
import { MAX_GPU_TIER } from '../utils/gpu';

export interface ImagePipelineArgs {
  bitmap: ImageBitmap;
  backend: BackendType;
  gpuDevice: GPUDevice | null;
  spec: ModelSpec;
  precision: PrecisionMode;
  targetWidth: number;
  targetHeight: number;
  twoPass4x: boolean;
  format: ImageFormat;
  jpegQuality: number;
  onTileProgress: (done: number, total: number, percent: number) => void;
  isCancelled: () => boolean;
}

export interface ImagePipelineResult {
  blob: Blob;
  width: number;
  height: number;
  elapsedSec: number;
}

function getMimeType(format: ImageFormat): string {
  if (format === 'jpeg') return 'image/jpeg';
  if (format === 'webp') return 'image/webp';
  return 'image/png';
}

export async function runImagePipeline(args: ImagePipelineArgs): Promise<ImagePipelineResult> {
  const start = performance.now();
  const {
    bitmap,
    backend,
    gpuDevice,
    spec,
    precision,
    targetWidth,
    targetHeight,
    twoPass4x,
    format,
    jpegQuality,
    onTileProgress,
    isCancelled,
  } = args;

  const maxCanvasDim = 16384;
  if (targetWidth > maxCanvasDim || targetHeight > maxCanvasDim) {
    throw new Error(`Target image size ${targetWidth}×${targetHeight} exceeds browser canvas limit (${maxCanvasDim}px).`);
  }

  const weights = await loadWeights(spec.weightUrl, spec.weightFormat);
  const srcW = bitmap.width;
  const srcH = bitmap.height;
  const useTwoPass =
    backend === 'webgpu' &&
    twoPass4x &&
    spec.nativeScale === 2 &&
    (targetWidth > srcW * 2.1 || targetHeight > srcH * 2.1);

  if (backend === 'webgpu') {
    if (!gpuDevice) throw new Error('WebGPU device not initialized.');

    const pass1OutW = useTwoPass ? srcW * 2 : targetWidth;
    const pass1OutH = useTwoPass ? srcH * 2 : targetHeight;

    const canvas1 = new OffscreenCanvas(pass1OutW, pass1OutH);
    const engine = new WebSR({
      network_name: spec.networkName as any,
      weights,
      gpu: gpuDevice,
      canvas: canvas1,
      tier: MAX_GPU_TIER,
      precision: spec.supportsPrecisionToggle ? precision : 'auto',
      outputResolution: { width: pass1OutW, height: pass1OutH },
    });

    // Render pass 1
    await engine.render(bitmap, {
      onTileProgress: (done, total) => {
        const pct = useTwoPass
          ? Math.round((done / Math.max(1, total)) * 50)
          : Math.round((done / Math.max(1, total)) * 100);
        onTileProgress(done, total, pct);
      },
    });

    if (isCancelled()) {
      bitmap.close();
      throw new Error('Cancelled');
    }

    let finalCanvas = canvas1;
    if (useTwoPass) {
      const pass1Bitmap = await createImageBitmap(canvas1);
      bitmap.close();
      const canvas2 = new OffscreenCanvas(targetWidth, targetHeight);
      const engine2 = new WebSR({
        network_name: spec.networkName as any,
        weights,
        gpu: gpuDevice,
        canvas: canvas2,
        tier: MAX_GPU_TIER,
        precision: spec.supportsPrecisionToggle ? precision : 'auto',
        outputResolution: { width: targetWidth, height: targetHeight },
      });
      await engine2.render(pass1Bitmap, {
        onTileProgress: (done, total) => {
          const pct = 50 + Math.round((done / Math.max(1, total)) * 50);
          onTileProgress(done, total, pct);
        },
      });
      pass1Bitmap.close();
      finalCanvas = canvas2;
    } else {
      bitmap.close();
    }

    onTileProgress(1, 1, 100);
    const blob = await finalCanvas.convertToBlob({
      type: getMimeType(format),
      quality: format === 'png' ? undefined : jpegQuality,
    });
    return {
      blob,
      width: targetWidth,
      height: targetHeight,
      elapsedSec: (performance.now() - start) / 1000,
    };
  }

  // WebGL2 fallback
  const canvas = new OffscreenCanvas(targetWidth, targetHeight);
  const gl = WebSRWebGL.initWebGL(canvas);
  if (!gl) {
    bitmap.close();
    throw new Error('Neither WebGPU nor WebGL2 with float render targets is available.');
  }
  const engine = new WebSRWebGL({
    canvas,
    gl,
    network_name: spec.networkName as any,
    weights,
    tier: MAX_GPU_TIER,
    outputResolution: { width: targetWidth, height: targetHeight },
  });

  await engine.render(bitmap, (done, total) => {
    onTileProgress(done, total, Math.round((done / Math.max(1, total)) * 100));
  });
  await engine.destroy();
  bitmap.close();

  const blob = await canvas.convertToBlob({
    type: getMimeType(format),
    quality: format === 'png' ? undefined : jpegQuality,
  });

  return {
    blob,
    width: targetWidth,
    height: targetHeight,
    elapsedSec: (performance.now() - start) / 1000,
  };
}
