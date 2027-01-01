export type ModelFamily = 'detail' | 'sharpen' | 'restore';
export type ModelSize = 'xs' | 'small' | 'medium' | 'large' | 'xl';
export type SharpenStyle = 'websr' | 'rl' | 'an' | '3d';
export type PrecisionMode = 'auto' | 'f32';
export type VideoCodec = 'avc' | 'hevc' | 'vp9' | 'av1';
export type OutputContainer = 'mp4' | 'mov' | 'mkv' | 'webm';
export type EncodingQuality = 'standard' | 'high' | 'max' | 'studio';
export type ImageFormat = 'png' | 'jpeg' | 'webp';
export type BackendType = 'webgpu' | 'webgl' | 'none';

export type WebSRNetworkName =
  | 'websr/cnn-xs'
  | 'websr/cnn-s'
  | 'websr/cnn-m'
  | 'websr/cnn-l'
  | 'websr/gan-s'
  | 'websr/gan-m'
  | 'realesrgan/x4v3'
  | 'anime4k/cnn-2x-s'
  | 'anime4k/cnn-2x-m'
  | 'anime4k/cnn-2x-l'
  | 'anime4k/cnn-restore-s'
  | 'anime4k/cnn-restore-m'
  | 'anime4k/cnn-restore-l';

export interface ModelSpec {
  id: string;
  label: string;
  shortLabel: string;
  family: ModelFamily;
  size: ModelSize;
  style?: SharpenStyle;
  networkName: WebSRNetworkName;
  weightUrl: string;
  weightFormat: 'bin' | 'json';
  nativeScale: 1 | 2 | 4;
  supportsWebGL: boolean;
  supportsCalibration: boolean;
  supportsPrecisionToggle: boolean;
  sizeBytes: number;
  description: string;
  heavyWarning?: boolean;
}

export interface ResolutionOption {
  value: string;
  label: string;
  width: number;
  height: number;
  scale: number;
}

export const DETAIL_MODELS: Record<'small' | 'medium' | 'xl', ModelSpec> = {
  small: {
    id: 'detail-small',
    label: 'Detail · Fast (WebSR GAN-S)',
    shortLabel: 'Fast',
    family: 'detail',
    size: 'small',
    networkName: 'websr/gan-s',
    weightUrl: '/weights/websr/gan-s.wsr',
    weightFormat: 'bin',
    nativeScale: 2,
    supportsWebGL: false,
    supportsCalibration: true,
    supportsPrecisionToggle: true,
    sizeBytes: 17220060,
    description: 'UNet (u24) distilled from Real-ESRGAN x4v3 with per-video GPU calibration.',
  },
  medium: {
    id: 'detail-medium',
    label: 'Detail · Balanced (WebSR GAN-M)',
    shortLabel: 'Balanced',
    family: 'detail',
    size: 'medium',
    networkName: 'websr/gan-m',
    weightUrl: '/weights/websr/gan-m.wsr',
    weightFormat: 'bin',
    nativeScale: 2,
    supportsWebGL: false,
    supportsCalibration: true,
    supportsPrecisionToggle: true,
    sizeBytes: 16423552,
    description: 'Larger UNet (u32) distilled from Real-ESRGAN x4v3. Best speed/quality balance on RTX GPUs.',
  },
  xl: {
    id: 'detail-xl',
    label: 'Detail · Max (Real-ESRGAN x4v3)',
    shortLabel: 'Max',
    family: 'detail',
    size: 'xl',
    networkName: 'realesrgan/x4v3',
    weightUrl: '/weights/realesrgan/x4v3.wsr',
    weightFormat: 'bin',
    nativeScale: 4,
    supportsWebGL: true,
    supportsCalibration: false,
    supportsPrecisionToggle: true,
    sizeBytes: 4856783,
    description: 'Full 34-layer 64-ch Real-ESRGAN x4v3 SRVGGCompact network. Maximum local detail; 4× native with bicubic supersampling for smaller targets.',
    heavyWarning: true,
  },
};

export const SHARPEN_WEBSR_MODELS: Record<'xs' | 'small' | 'medium' | 'large', ModelSpec> = {
  xs: {
    id: 'sharpen-websr-xs',
    label: 'Sharpen · Lite (WebSR CNN-XS)',
    shortLabel: 'Lite',
    family: 'sharpen',
    size: 'xs',
    style: 'websr',
    networkName: 'websr/cnn-xs',
    weightUrl: '/weights/websr/cnn-xs.wsr',
    weightFormat: 'bin',
    nativeScale: 2,
    supportsWebGL: false,
    supportsCalibration: false,
    supportsPrecisionToggle: false,
    sizeBytes: 5766,
    description: 'Tiny ~1.4k param depthwise-separable CNN for ultra-fast real-time upscaling.',
  },
  small: {
    id: 'sharpen-websr-s',
    label: 'Sharpen · Fast (WebSR CNN-S)',
    shortLabel: 'Fast',
    family: 'sharpen',
    size: 'small',
    style: 'websr',
    networkName: 'websr/cnn-s',
    weightUrl: '/weights/websr/cnn-s.wsr',
    weightFormat: 'bin',
    nativeScale: 2,
    supportsWebGL: true,
    supportsCalibration: false,
    supportsPrecisionToggle: false,
    sizeBytes: 34865,
    description: '8-channel Anime4K-L architecture with WebSR-trained general weights.',
  },
  medium: {
    id: 'sharpen-websr-m',
    label: 'Sharpen · Balanced (WebSR CNN-M)',
    shortLabel: 'Balanced',
    family: 'sharpen',
    size: 'medium',
    style: 'websr',
    networkName: 'websr/cnn-m',
    weightUrl: '/weights/websr/cnn-m.wsr',
    weightFormat: 'bin',
    nativeScale: 2,
    supportsWebGL: true,
    supportsCalibration: false,
    supportsPrecisionToggle: false,
    sizeBytes: 124893,
    description: '16-channel WebSR CNN (cnn-2x-16). Crisp edges at very high GPU FPS.',
  },
  large: {
    id: 'sharpen-websr-l',
    label: 'Sharpen · High (WebSR CNN-L)',
    shortLabel: 'High',
    family: 'sharpen',
    size: 'large',
    style: 'websr',
    networkName: 'websr/cnn-l',
    weightUrl: '/weights/websr/cnn-l.wsr',
    weightFormat: 'bin',
    nativeScale: 2,
    supportsWebGL: false,
    supportsCalibration: false,
    supportsPrecisionToggle: false,
    sizeBytes: 363615,
    description: '28-channel WebSR CNN (cnn-2x-28). Highest-quality fast sharpening network.',
  },
};

export const RESTORE_MODELS: Record<'small' | 'medium' | 'large', ModelSpec> = {
  small: {
    id: 'restore-small',
    label: 'Restore · Fast (Anime4K Restore-S)',
    shortLabel: 'Fast',
    family: 'restore',
    size: 'small',
    networkName: 'anime4k/cnn-restore-s',
    weightUrl: '/weights/anime4k/cnn-restore-s-an.json',
    weightFormat: 'json',
    nativeScale: 1,
    supportsWebGL: false,
    supportsCalibration: false,
    supportsPrecisionToggle: false,
    sizeBytes: 12770,
    description: 'Fast 1× denoise & artifact cleanup without resizing.',
  },
  medium: {
    id: 'restore-medium',
    label: 'Restore · Balanced (Anime4K Restore-M)',
    shortLabel: 'Balanced',
    family: 'restore',
    size: 'medium',
    networkName: 'anime4k/cnn-restore-m',
    weightUrl: '/weights/anime4k/cnn-restore-m-an.json',
    weightFormat: 'json',
    nativeScale: 1,
    supportsWebGL: false,
    supportsCalibration: false,
    supportsPrecisionToggle: false,
    sizeBytes: 27433,
    description: 'Balanced 1× restoration network for compression artifacts and mild blur.',
  },
  large: {
    id: 'restore-large',
    label: 'Restore · High (Anime4K Restore-L)',
    shortLabel: 'High',
    family: 'restore',
    size: 'large',
    networkName: 'anime4k/cnn-restore-l',
    weightUrl: '/weights/anime4k/cnn-restore-l-an.json',
    weightFormat: 'json',
    nativeScale: 1,
    supportsWebGL: false,
    supportsCalibration: false,
    supportsPrecisionToggle: false,
    sizeBytes: 55441,
    description: 'Strongest 1× restoration network for cleaning linework and compression noise.',
  },
};

export function getAvailableSizes(family: ModelFamily, style: SharpenStyle): ModelSize[] {
  if (family === 'detail') return ['small', 'medium', 'xl'];
  if (family === 'restore') return ['small', 'medium', 'large'];
  if (style === 'websr') return ['xs', 'small', 'medium', 'large'];
  return ['small', 'medium', 'large'];
}

export function normalizeSizeForSelection(
  family: ModelFamily,
  size: ModelSize,
  style: SharpenStyle
): ModelSize {
  const allowed = getAvailableSizes(family, style);
  if (allowed.includes(size)) return size;
  if (family === 'detail') {
    if (size === 'large') return 'xl';
    if (size === 'xs') return 'small';
    return 'medium';
  }
  if (family === 'restore') {
    if (size === 'xl') return 'large';
    if (size === 'xs') return 'small';
    return 'medium';
  }
  if (size === 'xl') return 'large';
  if (size === 'xs' && style !== 'websr') return 'small';
  return 'medium';
}

export function getModelSpec(
  family: ModelFamily,
  size: ModelSize,
  style: SharpenStyle = 'websr',
  backend: BackendType = 'webgpu'
): ModelSpec {
  const safeSize = normalizeSizeForSelection(family, size, style);

  if (backend === 'webgl') {
    if (family === 'detail') {
      return DETAIL_MODELS.xl; // @websr/webgl supports cnn-s, cnn-m, realesrgan/x4v3
    }
    return safeSize === 'small' ? SHARPEN_WEBSR_MODELS.small : SHARPEN_WEBSR_MODELS.medium;
  }

  if (family === 'detail') {
    return DETAIL_MODELS[safeSize as 'small' | 'medium' | 'xl'];
  }

  if (family === 'restore') {
    return RESTORE_MODELS[safeSize as 'small' | 'medium' | 'large'];
  }

  if (style === 'websr') {
    return SHARPEN_WEBSR_MODELS[safeSize as 'xs' | 'small' | 'medium' | 'large'];
  }

  const sizeKey = (safeSize === 'small' ? 's' : safeSize === 'large' ? 'l' : 'm') as 's' | 'm' | 'l';
  const styleLabel = style === 'an' ? 'Anime' : style === '3d' ? '3D' : 'Real-Life';
  const sizeLabel = sizeKey === 's' ? 'Fast' : sizeKey === 'l' ? 'High' : 'Balanced';
  return {
    id: `sharpen-${style}-${sizeKey}`,
    label: `Sharpen · ${sizeLabel} (Anime4K ${styleLabel}-${sizeKey.toUpperCase()})`,
    shortLabel: sizeLabel,
    family: 'sharpen',
    size: safeSize,
    style,
    networkName: `anime4k/cnn-2x-${sizeKey}` as WebSRNetworkName,
    weightUrl: `/weights/anime4k/cnn-2x-${sizeKey}-${style}.json`,
    weightFormat: 'json',
    nativeScale: 2,
    supportsWebGL: false,
    supportsCalibration: false,
    supportsPrecisionToggle: false,
    sizeBytes: sizeKey === 's' ? 13600 : sizeKey === 'm' ? 34700 : 113800,
    description: `Anime4K CNN-2x-${sizeKey.toUpperCase()} trained for ${styleLabel} content.`,
  };
}

export function roundEven(n: number): number {
  const r = Math.round(n);
  return r % 2 === 0 ? Math.max(2, r) : Math.max(2, r + 1);
}

export function buildResolutionOptions(
  srcWidth: number,
  srcHeight: number,
  family: ModelFamily,
  isImage: boolean
): ResolutionOption[] {
  if (!srcWidth || !srcHeight) return [];

  if (family === 'restore') {
    return [
      {
        value: '1x',
        label: '1×',
        width: isImage ? srcWidth : roundEven(srcWidth),
        height: isImage ? srcHeight : roundEven(srcHeight),
        scale: 1,
      },
    ];
  }

  const maxDim = isImage ? 8192 : 3840;
  const maxShort = isImage ? 4320 : 2160;
  const aspect = srcWidth / srcHeight;
  const isLandscape = srcWidth >= srcHeight;
  const srcLong = Math.max(srcWidth, srcHeight);
  const srcShort = Math.min(srcWidth, srcHeight);

  const opts: ResolutionOption[] = [];
  const seenDims = new Set<string>();

  const pushOpt = (value: string, label: string, w: number, h: number) => {
    const rw = isImage ? Math.round(w) : roundEven(w);
    const rh = isImage ? Math.round(h) : roundEven(h);
    if (rw < 2 || rh < 2) return;
    if (Math.max(rw, rh) > maxDim && Math.min(rw, rh) > maxShort) return;
    const key = `${rw}x${rh}`;
    if (seenDims.has(key) && !value.endsWith('x')) return;
    seenDims.add(key);
    opts.push({
      value,
      label,
      width: rw,
      height: rh,
      scale: rw / srcWidth,
    });
  };

  // Standard multiplier options first
  pushOpt('2x', '2×', srcWidth * 2, srcHeight * 2);
  pushOpt('4x', '4×', srcWidth * 4, srcHeight * 4);

  // Named resolution targets (only if strictly larger than source)
  const presets = [
    { value: '720p', label: '720p', short: 720, long: 1280 },
    { value: '1080p', label: '1080p', short: 1080, long: 1920 },
    { value: '1440p', label: '1440p', short: 1440, long: 2560 },
    { value: '4k', label: '4K', short: 2160, long: 3840 },
    ...(isImage ? [{ value: '8k', label: '8K', short: 4320, long: 7680 }] : []),
  ];

  for (const p of presets) {
    if (srcShort >= p.short && srcLong >= p.long) continue;
    let w: number;
    let h: number;
    if (isLandscape) {
      w = Math.min(p.long, p.short * aspect);
      h = w / aspect;
    } else {
      h = Math.min(p.long, p.short / aspect);
      w = h * aspect;
    }
    if (Math.round(w) <= srcWidth + 2 || Math.round(h) <= srcHeight + 2) continue;
    pushOpt(p.value, p.label, w, h);
  }

  // Fallback if source is already at/above 4K for video
  if (opts.length === 0) {
    const scale = Math.min(maxDim / srcLong, maxShort / srcShort, 2);
    const w = isImage ? Math.round(srcWidth * scale) : roundEven(srcWidth * scale);
    const h = isImage ? Math.round(srcHeight * scale) : roundEven(srcHeight * scale);
    opts.push({
      value: 'max',
      label: scale > 1.05 ? `${scale.toFixed(1)}×` : 'Max',
      width: Math.max(srcWidth, w),
      height: Math.max(srcHeight, h),
      scale: Math.max(1, scale),
    });
  }

  return opts;
}

export function sizeLabel(size: ModelSize): string {
  switch (size) {
    case 'xs': return 'Lite';
    case 'small': return 'Fast';
    case 'medium': return 'Balanced';
    case 'large': return 'High';
    case 'xl': return 'Max';
  }
}

export const ALL_WEIGHT_URLS = [
  ...Object.values(DETAIL_MODELS),
  ...Object.values(SHARPEN_WEBSR_MODELS),
  ...Object.values(RESTORE_MODELS),
].map((m) => ({ url: m.weightUrl, format: m.weightFormat }));

