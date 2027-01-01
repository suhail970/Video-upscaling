import type { EncodingQuality, OutputContainer, VideoCodec } from '../types/models';

export const ALL_CODECS: VideoCodec[] = ['avc', 'hevc', 'vp9', 'av1'];
export const ALL_CONTAINERS: OutputContainer[] = ['mp4', 'mov', 'mkv', 'webm'];

export const CODEC_LABELS: Record<VideoCodec, string> = {
  avc: 'H.264',
  hevc: 'H.265',
  vp9: 'VP9',
  av1: 'AV1',
};

export const CONTAINER_LABELS: Record<OutputContainer, string> = {
  mp4: 'MP4',
  mov: 'MOV',
  mkv: 'MKV',
  webm: 'WebM',
};

export const CONTAINER_MIME: Record<OutputContainer, string> = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  webm: 'video/webm',
};

export const QUALITY_MULTIPLIERS: Record<EncodingQuality, number> = {
  standard: 1.0,
  high: 2.0,
  max: 3.5,
  studio: 6.0,
};

export const CODEC_EFFICIENCY: Record<VideoCodec, number> = {
  avc: 1.0,
  hevc: 0.65,
  vp9: 0.68,
  av1: 0.52,
};

export const CODEC_CANDIDATES: Record<VideoCodec, string[]> = {
  avc: ['avc1.640034', 'avc1.640033', 'avc1.640032', 'avc1.4d0034', 'avc1.4d0033', 'avc1.420034'],
  hevc: ['hvc1.1.6.L153.B0', 'hvc1.1.6.L150.B0', 'hev1.1.6.L153.B0', 'hvc1.1.6.L123.B0'],
  vp9: ['vp09.00.51.08', 'vp09.00.50.08', 'vp09.00.41.08', 'vp09.00.31.08'],
  av1: ['av01.0.13M.08', 'av01.0.12M.08', 'av01.0.09M.08', 'av01.0.08M.08'],
};

const CONTAINER_CODECS: Record<OutputContainer, VideoCodec[]> = {
  mp4: ['avc', 'hevc', 'vp9', 'av1'],
  mov: ['avc', 'hevc'],
  mkv: ['avc', 'hevc', 'vp9', 'av1'],
  webm: ['vp9', 'av1'],
};

export function containerSupportsAudio(container: OutputContainer, audioCodec: string | null): boolean {
  if (!audioCodec) return true;
  const c = audioCodec.toLowerCase();
  if (container === 'mkv') return true;
  if (container === 'webm') return c.includes('opus') || c.includes('vorbis');
  if (container === 'mov') return c.includes('mp4a') || c.includes('aac') || c.includes('pcm') || c.includes('alac') || c.includes('mp3') || c.includes('ac3') || c.includes('ec3') || c === 'sowt' || c === 'twos' || c === 'lpcm';
  // mp4
  return c.includes('mp4a') || c.includes('aac') || c.includes('mp3') || c.includes('opus') || c.includes('ac3') || c.includes('ec3') || c.includes('flac') || c.includes('alac');
}

export function getContainerBlockReason(
  container: OutputContainer,
  codec: VideoCodec,
  audioCodec: string | null,
  saveToDisk: boolean
): 'codec' | 'audio' | 'disk' | null {
  if (!CONTAINER_CODECS[container].includes(codec)) return 'codec';
  if (saveToDisk && container !== 'mp4' && container !== 'mov' && container !== 'mkv' && container !== 'webm') {
    return 'disk';
  }
  if (audioCodec && !containerSupportsAudio(container, audioCodec)) {
    return 'audio';
  }
  return null;
}

export function calculateBitrate(
  width: number,
  height: number,
  fps: number,
  codec: VideoCodec,
  quality: EncodingQuality
): number {
  const safeFps = Math.max(15, Math.min(120, fps || 30));
  // Baseline: 5 Mbps at 720p30 for H.264 Standard (2x sharper than original repo's 2.5 Mbps)
  const areaRatio = (width * height) / (1280 * 720);
  const fpsFactor = Math.pow(safeFps / 30, 0.72);
  const base = 5_000_000 * Math.pow(areaRatio, 0.85) * fpsFactor;
  const bitrate = base * QUALITY_MULTIPLIERS[quality] * CODEC_EFFICIENCY[codec];
  return Math.round(Math.max(1_000_000, Math.min(150_000_000, bitrate)));
}

export function estimateOutputSizeBytes(
  width: number,
  height: number,
  durationSec: number,
  fps: number,
  codec: VideoCodec,
  quality: EncodingQuality,
  hasAudio: boolean
): number {
  const bitrate = calculateBitrate(width, height, fps, codec, quality);
  const audioBps = hasAudio ? 192_000 : 0;
  return Math.max(0, Math.round(((bitrate + audioBps) / 8) * Math.max(0, durationSec)));
}

export interface ProbedCodecResult {
  codec: VideoCodec;
  codecString: string;
  hardwareAcceleration: 'prefer-hardware' | 'no-preference';
  isHardware: boolean;
}

export async function probeSupportedCodecs(
  width = 1920,
  height = 1080,
  framerate = 30
): Promise<Record<VideoCodec, ProbedCodecResult | null>> {
  const results: Record<VideoCodec, ProbedCodecResult | null> = {
    avc: null,
    hevc: null,
    vp9: null,
    av1: null,
  };

  if (typeof VideoEncoder === 'undefined' || !VideoEncoder.isConfigSupported) {
    return results;
  }

  for (const codec of ALL_CODECS) {
    const bitrate = calculateBitrate(width, height, framerate, codec, 'high');
    // Try hardware acceleration first to maximize RTX 3050 NVENC utilization
    for (const hw of ['prefer-hardware', 'no-preference'] as const) {
      let matched: ProbedCodecResult | null = null;
      for (const candidate of CODEC_CANDIDATES[codec]) {
        try {
          const check = await VideoEncoder.isConfigSupported({
            codec: candidate,
            width,
            height,
            bitrate,
            framerate,
            hardwareAcceleration: hw,
            latencyMode: 'quality',
          });
          if (check.supported) {
            matched = {
              codec,
              codecString: candidate,
              hardwareAcceleration: hw,
              isHardware: hw === 'prefer-hardware',
            };
            break;
          }
        } catch {
          // try next candidate
        }
      }
      if (matched) {
        results[codec] = matched;
        break;
      }
    }
  }

  return results;
}

export async function pickBestEncoderConfig(
  codec: VideoCodec,
  width: number,
  height: number,
  framerate: number,
  bitrate: number
): Promise<{ config: VideoEncoderConfig; isHardware: boolean }> {
  const fallbackList = CODEC_CANDIDATES[codec];
  // First pass: prefer-hardware + latencyMode: 'quality' (NVENC High Quality)
  for (const hw of ['prefer-hardware', 'no-preference', 'prefer-software'] as const) {
    for (const latency of ['quality', 'realtime'] as const) {
      for (const candidate of fallbackList) {
        const cfg: VideoEncoderConfig = {
          codec: candidate,
          width,
          height,
          bitrate,
          framerate,
          hardwareAcceleration: hw,
          latencyMode: latency,
        };
        try {
          const res = await VideoEncoder.isConfigSupported(cfg);
          if (res.supported) {
            return {
              config: res.config ? { ...cfg, ...res.config } : cfg,
              isHardware: hw === 'prefer-hardware',
            };
          }
        } catch {
          // continue
        }
      }
    }
  }

  throw new Error(`This browser cannot encode ${CODEC_LABELS[codec]} at ${width}×${height}. Try another codec or lower resolution.`);
}

export function humanFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u++;
  }
  return `${val.toFixed(val >= 100 ? 0 : 1)} ${units[u]}`;
}

export function formatTime(secs: number): string {
  if (!Number.isFinite(secs) || secs < 0) return '0:00';
  const total = Math.floor(secs);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function inferContainerFromFilename(name: string): OutputContainer {
  const ext = name.split('.').pop()?.toLowerCase() || '';
  if (ext === 'mov') return 'mov';
  if (ext === 'mkv') return 'mkv';
  if (ext === 'webm') return 'webm';
  return 'mp4';
}

export function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true;
  return /\.(jpe?g|png|webp|bmp)$/i.test(file.name);
}

export function isVideoFile(file: File): boolean {
  if (file.type.startsWith('video/')) return true;
  return /\.(mp4|mov|webm|mkv|avi|ts|mts|m2ts|m4v)$/i.test(file.name);
}

