import type {
  BackendType,
  EncodingQuality,
  ImageFormat,
  ModelFamily,
  ModelSize,
  OutputContainer,
  PrecisionMode,
  SharpenStyle,
  VideoCodec,
} from './models';

export interface Resolution {
  width: number;
  height: number;
}

export interface PatchRect {
  /** Source-space crop origin & size */
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  /** Output canvas dimensions */
  outWidth: number;
  outHeight: number;
  fullFrame: boolean;
}

export interface GpuInfo {
  backend: BackendType;
  hasF16: boolean;
  adapterName: string;
  vendor: string;
  architecture: string;
  isHighPerformance: boolean;
  maxBufferSize: number;
  maxStorageBufferBindingSize: number;
  maxTextureDimension2D: number;
  tier: number;
  webglError?: string;
}

export interface PreviewConfig {
  family: ModelFamily;
  size: ModelSize;
  style: SharpenStyle;
  precision: PrecisionMode;
  targetWidth: number;
  targetHeight: number;
  twoPass4x: boolean;
  patch: PatchRect;
}

export interface ProcessVideoConfig {
  file: File;
  outputHandle?: FileSystemFileHandle;
  family: ModelFamily;
  size: ModelSize;
  style: SharpenStyle;
  precision: PrecisionMode;
  targetWidth: number;
  targetHeight: number;
  twoPass4x: boolean;
  codec: VideoCodec;
  container: OutputContainer;
  quality: EncodingQuality;
  livePreview: boolean;
  srcWidth: number;
  srcHeight: number;
}

export interface ProcessImageConfig {
  bitmap: ImageBitmap;
  family: ModelFamily;
  size: ModelSize;
  style: SharpenStyle;
  precision: PrecisionMode;
  targetWidth: number;
  targetHeight: number;
  twoPass4x: boolean;
  format: ImageFormat;
  jpegQuality: number;
}

export interface DecodeSkipInfo {
  at: string;
  seconds: number;
}

export type WorkerRequestMessage =
  | { cmd: 'probe' }
  | {
      cmd: 'initPreviewCanvases';
      upscaled: OffscreenCanvas;
      original: OffscreenCanvas;
      progressCanvas?: OffscreenCanvas;
    }
  | { cmd: 'setPreviewFrame'; bitmap: ImageBitmap; srcWidth: number; srcHeight: number }
  | { cmd: 'calibrate'; frames: ImageBitmap[] }
  | { cmd: 'renderPreview'; config: PreviewConfig }
  | { cmd: 'processVideo'; config: ProcessVideoConfig }
  | { cmd: 'processImage'; config: ProcessImageConfig }
  | { cmd: 'setLivePreview'; enabled: boolean }
  | { cmd: 'pause' }
  | { cmd: 'resume' }
  | { cmd: 'cancel' }
  | { cmd: 'dispose' };

export type WorkerResponseMessage =
  | { cmd: 'probeResult'; info: GpuInfo }
  | { cmd: 'previewReady'; width: number; height: number; elapsedMs: number; modelLabel: string; tileInfo?: string; twoPassActive?: boolean }
  | { cmd: 'previewBitmap'; upscaled: ImageBitmap; original: ImageBitmap; width: number; height: number; elapsedMs: number; modelLabel: string }
  | { cmd: 'calibrationDone'; applied: boolean; model: string }
  | { cmd: 'tileProgress'; done: number; total: number; percent: number }
  | {
      cmd: 'progress';
      percent: number;
      fps: number;
      frameCount: number;
      totalFrames: number | null;
      elapsedSec: number;
      etaText: string;
      etaKey: 'wait' | 'soon' | 'min' | 'done';
      etaN: number;
      hwEncode: boolean | null;
      hwDecode: boolean | null;
      tileInfo: string;
      activeModel: string;
      precision: 'f16' | 'f32';
    }
  | { cmd: 'progressFrame'; bitmap: ImageBitmap }
  | { cmd: 'paused' }
  | { cmd: 'resumed' }
  | { cmd: 'cancelled' }
  | {
      cmd: 'videoFinished';
      blob: Blob | null;
      outputSize: number;
      elapsedSec: number;
      width: number;
      height: number;
      container: OutputContainer;
      codec: VideoCodec;
      audioDropped: boolean;
      decodeTailAt: string | null;
      decodeSkip: DecodeSkipInfo | null;
      avgFps: number;
    }
  | {
      cmd: 'imageFinished';
      blob: Blob;
      outputSize: number;
      elapsedSec: number;
      width: number;
      height: number;
      format: ImageFormat;
    }
  | { cmd: 'error'; message: string; detail?: string };

