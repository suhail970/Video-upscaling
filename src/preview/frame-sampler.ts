import { formatTime } from '../utils/codecs';

export interface SampledFrame {
  time: number;
  label: string;
  thumbnailUrl: string;
}

function measureLuma(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D): number {
  const sampleW = 64;
  const sampleH = 36;
  const tmp = document.createElement('canvas');
  tmp.width = sampleW;
  tmp.height = sampleH;
  const tctx = tmp.getContext('2d', { willReadFrequently: true });
  if (!tctx) return 128;
  tctx.drawImage(canvas, 0, 0, sampleW, sampleH);
  const data = tctx.getImageData(0, 0, sampleW, sampleH).data;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    count++;
  }
  return count > 0 ? sum / count : 0;
}

async function seekVideo(video: HTMLVideoElement, time: number): Promise<void> {
  if (Math.abs(video.currentTime - time) < 0.02) return;
  await new Promise<void>((resolve) => {
    const onSeeked = () => {
      cleanup();
      resolve();
    };
    const timer = window.setTimeout(() => {
      cleanup();
      resolve();
    }, 1500);
    const cleanup = () => {
      video.removeEventListener('seeked', onSeeked);
      window.clearTimeout(timer);
    };
    video.addEventListener('seeked', onSeeked);
    video.currentTime = time;
  });
}

/**
 * Samples up to 5 representative non-black frames across the video timeline
 * for the frame-picker thumbnail strip and UNet per-video calibration.
 */
export async function sampleVideoFrames(
  video: HTMLVideoElement,
  count = 5
): Promise<{ frames: SampledFrame[]; calibrationBitmaps: ImageBitmap[] }> {
  const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  if (duration < 0.2) {
    const bmp = await createImageBitmap(video);
    const thumb = document.createElement('canvas');
    thumb.width = 160;
    thumb.height = Math.max(1, Math.round((160 * video.videoHeight) / Math.max(1, video.videoWidth)));
    thumb.getContext('2d')?.drawImage(video, 0, 0, thumb.width, thumb.height);
    return {
      frames: [{ time: 0, label: '0:00', thumbnailUrl: thumb.toDataURL('image/jpeg', 0.8) }],
      calibrationBitmaps: [bmp],
    };
  }

  const candidateFractions = [0.08, 0.2, 0.35, 0.5, 0.65, 0.8, 0.92];
  const thumbW = 160;
  const thumbH = Math.max(1, Math.round((thumbW * video.videoHeight) / Math.max(1, video.videoWidth)));
  const canvas = document.createElement('canvas');
  canvas.width = thumbW;
  canvas.height = thumbH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const results: Array<{ time: number; label: string; thumbnailUrl: string; luma: number; calBmp: ImageBitmap }> = [];

  for (const frac of candidateFractions) {
    if (results.length >= count) break;
    const t = Math.min(duration - 0.05, Math.max(0.05, duration * frac));
    await seekVideo(video, t);
    if (!ctx) break;
    ctx.drawImage(video, 0, 0, thumbW, thumbH);
    const luma = measureLuma(canvas, ctx);
    // Skip nearly black intro/outro frames unless we don't have enough
    if (luma < 10 && results.length < count) {
      continue;
    }
    const calBmp = await createImageBitmap(canvas);
    results.push({
      time: t,
      label: formatTime(t),
      thumbnailUrl: canvas.toDataURL('image/jpeg', 0.78),
      luma,
      calBmp,
    });
  }

  // Fallback if entire video was very dark
  if (results.length === 0) {
    const t = duration * 0.2;
    await seekVideo(video, t);
    if (ctx) {
      ctx.drawImage(video, 0, 0, thumbW, thumbH);
      const calBmp = await createImageBitmap(canvas);
      results.push({
        time: t,
        label: formatTime(t),
        thumbnailUrl: canvas.toDataURL('image/jpeg', 0.78),
        luma: 0,
        calBmp,
      });
    }
  }

  return {
    frames: results.map(({ time, label, thumbnailUrl }) => ({ time, label, thumbnailUrl })),
    calibrationBitmaps: results.map((r) => r.calBmp),
  };
}

export async function grabFrameBitmapAt(
  video: HTMLVideoElement,
  time: number
): Promise<ImageBitmap> {
  await seekVideo(video, time);
  return createImageBitmap(video);
}

