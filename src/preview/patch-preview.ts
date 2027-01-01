import type { PatchRect } from '../types/worker-messages';

export interface PatchState {
  srcWidth: number;
  srcHeight: number;
  targetWidth: number;
  targetHeight: number;
  /** Center of viewport in normalized [0..1] source coordinates */
  centerX: number;
  centerY: number;
  fullFrame: boolean;
}

export function computeDisplayDimensions(
  srcW: number,
  srcH: number,
  maxBoxW: number,
  maxBoxH: number
): { width: number; height: number } {
  if (!srcW || !srcH) return { width: 480, height: 270 };
  const aspect = srcW / srcH;
  let w = maxBoxW;
  let h = w / aspect;
  if (h > maxBoxH) {
    h = maxBoxH;
    w = h * aspect;
  }
  return {
    width: Math.max(120, Math.round(w / 2) * 2),
    height: Math.max(90, Math.round(h / 2) * 2),
  };
}

/**
 * Computes the exact source crop rectangle and output canvas size.
 * In Patch 1:1 mode, each canvas pixel represents 1 real output pixel so
 * users can inspect true upscaled sharpness without blurry browser downscaling.
 */
export function computePatchRect(
  state: PatchState,
  maxBoxW: number,
  maxBoxH: number
): PatchRect {
  const { srcWidth, srcHeight, targetWidth, targetHeight, centerX, centerY, fullFrame } = state;

  const display = computeDisplayDimensions(srcWidth, srcHeight, maxBoxW, maxBoxH);

  // If fullFrame or target already fits inside display box, show full frame
  if (fullFrame || (targetWidth <= display.width && targetHeight <= display.height)) {
    return {
      sx: 0,
      sy: 0,
      sw: srcWidth,
      sh: srcHeight,
      outWidth: display.width,
      outHeight: display.height,
      fullFrame: true,
    };
  }

  // In 1:1 patch mode, output pixels = display pixels; map back to source coordinates
  const scaleX = targetWidth / srcWidth;
  const scaleY = targetHeight / srcHeight;
  const sw = Math.min(srcWidth, display.width / scaleX);
  const sh = Math.min(srcHeight, display.height / scaleY);

  const halfW = sw / 2;
  const halfH = sh / 2;
  const clampedCx = Math.max(halfW, Math.min(srcWidth - halfW, centerX * srcWidth));
  const clampedCy = Math.max(halfH, Math.min(srcHeight - halfH, centerY * srcHeight));

  const sx = Math.max(0, Math.min(srcWidth - sw, clampedCx - halfW));
  const sy = Math.max(0, Math.min(srcHeight - sh, clampedCy - halfH));

  return {
    sx,
    sy,
    sw,
    sh,
    outWidth: display.width,
    outHeight: display.height,
    fullFrame: false,
  };
}

export function drawMinimap(
  canvas: HTMLCanvasElement | null,
  viewportBox: HTMLElement | null,
  sourceImage: CanvasImageSource | null,
  srcW: number,
  srcH: number,
  patch: PatchRect
): void {
  if (!canvas || !viewportBox || !sourceImage || patch.fullFrame || !srcW || !srcH) return;

  const mapW = srcW >= srcH ? 116 : Math.max(60, Math.round((116 * srcW) / srcH));
  const mapH = Math.max(36, Math.round((mapW * srcH) / srcW));

  if (canvas.width !== mapW || canvas.height !== mapH) {
    canvas.width = mapW;
    canvas.height = mapH;
  }

  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.drawImage(sourceImage, 0, 0, mapW, mapH);
  }

  const x = (patch.sx / srcW) * mapW;
  const y = (patch.sy / srcH) * mapH;
  const w = Math.max(6, (patch.sw / srcW) * mapW);
  const h = Math.max(6, (patch.sh / srcH) * mapH);

  viewportBox.style.left = `${x}px`;
  viewportBox.style.top = `${y}px`;
  viewportBox.style.width = `${w}px`;
  viewportBox.style.height = `${h}px`;
}

