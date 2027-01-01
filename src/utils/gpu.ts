import type { GpuInfo } from '../types/worker-messages';

export const MAX_GPU_TIER = {
  tier: 3,
  type: 'BENCHMARK' as const,
  isMobile: false,
  fps: 120,
  gpu: 'high-performance',
};

export interface MaxPerfGpuResult {
  device: GPUDevice;
  adapter: GPUAdapter;
  info: GpuInfo;
}

const REQUESTED_LIMIT_KEYS: Array<keyof GPUSupportedLimits> = [
  'maxBufferSize',
  'maxStorageBufferBindingSize',
  'maxUniformBufferBindingSize',
  'maxTextureDimension2D',
  'maxComputeWorkgroupStorageSize',
  'maxComputeInvocationsPerWorkgroup',
  'maxComputeWorkgroupSizeX',
  'maxComputeWorkgroupSizeY',
  'maxComputeWorkgroupSizeZ',
  'maxComputeWorkgroupsPerDimension',
  'maxSampledTexturesPerShaderStage',
  'maxStorageBuffersPerShaderStage',
  'maxStorageTexturesPerShaderStage',
];

function extractAdapterName(adapter: GPUAdapter): { name: string; vendor: string; architecture: string } {
  const rawInfo = (adapter as any).info || {};
  const description = String(rawInfo.description || '').trim();
  const device = String(rawInfo.device || '').trim();
  const vendor = String(rawInfo.vendor || '').trim();
  const architecture = String(rawInfo.architecture || '').trim();

  if (description) return { name: description, vendor, architecture };
  if (vendor || architecture || device) {
    const parts = [vendor, architecture, device].filter(Boolean);
    return { name: parts.join(' ').toUpperCase(), vendor, architecture };
  }
  return { name: 'WebGPU High-Performance GPU', vendor, architecture };
}

/**
 * Initializes WebGPU configured specifically for maximum discrete GPU utilization:
 * 1. Requests powerPreference: 'high-performance' (picks RTX/dGPU over iGPU).
 * 2. Enables shader-f16 when available (2x throughput on RTX/Ampere cores).
 * 3. Requests the adapter's maximum buffer & compute limits so WebSR runs large
 *    single-tile / minimal-tile passes without hitting WebGPU's 128 MB default cap.
 */
export async function initMaxPerfWebGPU(): Promise<MaxPerfGpuResult | null> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator) || !navigator.gpu) {
    return null;
  }

  let adapter: GPUAdapter | null = null;
  let isHighPerformance = true;

  try {
    adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  } catch {
    adapter = null;
  }

  if (!adapter) {
    isHighPerformance = false;
    try {
      adapter = await navigator.gpu.requestAdapter();
    } catch {
      return null;
    }
  }

  if (!adapter) return null;

  const hasF16 = adapter.features.has('shader-f16');
  const requiredFeatures: GPUFeatureName[] = hasF16 ? ['shader-f16'] : [];

  // Request maximum supported limits so WebSR minimizes tiling overhead
  const requiredLimits: Record<string, number> = {};
  for (const key of REQUESTED_LIMIT_KEYS) {
    const val = (adapter.limits as any)[key];
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      // Cap maxBufferSize at 2 GB (Chromium stability limit on some drivers)
      requiredLimits[key] = key === 'maxBufferSize'
        ? Math.min(val, 2 * 1024 * 1024 * 1024 - 16)
        : key === 'maxStorageBufferBindingSize'
        ? Math.min(val, 1024 * 1024 * 1024)
        : val;
    }
  }

  let device: GPUDevice;
  try {
    device = await adapter.requestDevice({
      requiredFeatures,
      requiredLimits,
    });
  } catch {
    // Fallback if driver rejects one of the aggressive limits
    try {
      device = await adapter.requestDevice({
        requiredFeatures,
        requiredLimits: {
          maxStorageBufferBindingSize: Math.min(
            adapter.limits.maxStorageBufferBindingSize,
            512 * 1024 * 1024
          ),
          maxBufferSize: Math.min(
            adapter.limits.maxBufferSize,
            1024 * 1024 * 1024
          ),
        },
      });
    } catch {
      device = await adapter.requestDevice({ requiredFeatures });
    }
  }

  const meta = extractAdapterName(adapter);
  const info: GpuInfo = {
    backend: 'webgpu',
    hasF16: device.features.has('shader-f16'),
    adapterName: meta.name,
    vendor: meta.vendor,
    architecture: meta.architecture,
    isHighPerformance,
    maxBufferSize: device.limits.maxBufferSize,
    maxStorageBufferBindingSize: device.limits.maxStorageBufferBindingSize,
    maxTextureDimension2D: device.limits.maxTextureDimension2D,
    tier: 3, // Force max tile memory budget (~1 GB network buffers) for desktop GPU saturation
  };

  return { device, adapter, info };
}

export function describeTileGrid(
  nominalTile: { width: number; height: number } | undefined,
  inputW: number,
  inputH: number
): string {
  if (!nominalTile || !inputW || !inputH) return '1×1';
  const cols = Math.max(1, Math.ceil(inputW / nominalTile.width));
  const rows = Math.max(1, Math.ceil(inputH / nominalTile.height));
  return cols === 1 && rows === 1 ? '1×1 (full frame)' : `${cols}×${rows} tiles`;
}
