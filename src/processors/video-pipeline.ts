import {
  ALL_FORMATS,
  BlobSource,
  EncodedAudioPacketSource,
  EncodedPacket,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  MkvOutputFormat,
  MovOutputFormat,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  WebMOutputFormat,
} from 'mediabunny';
import { WebDemuxer } from 'web-demuxer';
import WebSR from '@websr/websr';
import WebSRWebGL from '@websr/webgl';
import type { BackendType, EncodingQuality, ModelSpec, OutputContainer, PrecisionMode, VideoCodec } from '../types/models';
import type { DecodeSkipInfo } from '../types/worker-messages';
import { CONTAINER_MIME, calculateBitrate, formatTime, pickBestEncoderConfig } from '../utils/codecs';
import { describeTileGrid, MAX_GPU_TIER } from '../utils/gpu';
import { loadWeights } from '../utils/weights-loader';
import InMemoryStorage from './in-memory-storage';

export interface VideoPipelineArgs {
  file: File;
  outputHandle?: FileSystemFileHandle;
  backend: BackendType;
  gpuDevice: GPUDevice | null;
  websr: WebSR | null;
  websrGL: WebSRWebGL | null;
  calibrationBitmaps: ImageBitmap[];
  spec: ModelSpec;
  precision: PrecisionMode;
  targetWidth: number;
  targetHeight: number;
  twoPass4x: boolean;
  codec: VideoCodec;
  container: OutputContainer;
  quality: EncodingQuality;
  srcWidth: number;
  srcHeight: number;
  getLivePreview: () => boolean;
  getPauseLock: () => Promise<void> | null;
  isCancelled: () => boolean;
  onProgress: (info: {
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
  }) => void;
  onPreviewFrame: (bitmap: ImageBitmap) => void;
}

export interface VideoPipelineResult {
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

function createOutputFormat(container: OutputContainer) {
  switch (container) {
    case 'mov': return new MovOutputFormat();
    case 'mkv': return new MkvOutputFormat();
    case 'webm': return new WebMOutputFormat();
    case 'mp4':
    default: return new Mp4OutputFormat();
  }
}

async function configureBestDecoder(
  baseConfig: VideoDecoderConfig
): Promise<{ config: VideoDecoderConfig; isHardware: boolean }> {
  // Prefer NVDEC / hardware decode so GPU handles decoding too
  for (const hw of ['prefer-hardware', 'no-preference', 'prefer-software'] as const) {
    const candidate: VideoDecoderConfig = {
      ...baseConfig,
      hardwareAcceleration: hw,
    };
    try {
      const check = await VideoDecoder.isConfigSupported(candidate);
      if (check.supported) {
        return { config: candidate, isHardware: hw === 'prefer-hardware' };
      }
    } catch {
      // try next
    }
  }
  return { config: baseConfig, isHardware: false };
}

interface UnifiedTrackSource {
  durationSec: number;
  framerate: number;
  videoConfig: VideoDecoderConfig;
  audioCodec: string | null;
  audioDecoderConfig: AudioDecoderConfig | null;
  readVideoChunks: () => AsyncGenerator<EncodedVideoChunk>;
  readAudioChunks: () => AsyncGenerator<EncodedAudioChunk>;
  cleanup: () => void;
}

async function openWithMediabunny(file: File): Promise<UnifiedTrackSource> {
  const input = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(file),
  });

  const videoTrack = await input.getPrimaryVideoTrack();
  if (!videoTrack) throw new Error('No video track found in file.');

  const videoConfig = await videoTrack.getDecoderConfig();
  if (!videoConfig) throw new Error('Could not read video decoder configuration.');

  const durationSec = (await videoTrack.computeDuration()) || (await input.computeDuration()) || 0;
  let framerate = 30;
  try {
    const stats = await videoTrack.computePacketStats(120);
    if (stats?.averagePacketRate && Number.isFinite(stats.averagePacketRate) && stats.averagePacketRate > 1) {
      framerate = stats.averagePacketRate;
    }
  } catch {
    framerate = 30;
  }

  const audioTrack = await input.getPrimaryAudioTrack();
  let audioDecoderConfig: AudioDecoderConfig | null = null;
  let audioCodec: string | null = null;
  if (audioTrack) {
    try {
      audioDecoderConfig = await audioTrack.getDecoderConfig();
      audioCodec = audioTrack.codec || null;
    } catch {
      audioDecoderConfig = null;
      audioCodec = null;
    }
  }

  return {
    durationSec,
    framerate,
    videoConfig,
    audioCodec,
    audioDecoderConfig,
    async *readVideoChunks() {
      const sink = new EncodedPacketSink(videoTrack);
      for await (const pkt of sink.packets()) {
        yield pkt.toEncodedVideoChunk();
      }
    },
    async *readAudioChunks() {
      if (!audioTrack) return;
      const sink = new EncodedPacketSink(audioTrack);
      for await (const pkt of sink.packets()) {
        yield pkt.toEncodedAudioChunk();
      }
    },
    cleanup() {
      input.dispose?.();
    },
  };
}

async function openWithWebDemuxer(file: File): Promise<UnifiedTrackSource> {
  const demuxer = new WebDemuxer({
    wasmFilePath: '/wasm/web-demuxer.wasm',
  });
  await demuxer.load(file);

  const mediaInfo = await demuxer.getMediaInfo();
  const videoStream = mediaInfo.streams.find((s: any) => s.codec_type_string === 'video');
  const audioStream = mediaInfo.streams.find((s: any) => s.codec_type_string === 'audio');
  if (!videoStream) throw new Error('No video track found in file.');

  const videoConfig = await demuxer.getDecoderConfig('video');
  let audioDecoderConfig: AudioDecoderConfig | null = null;
  let audioCodec: string | null = null;
  if (audioStream) {
    try {
      audioDecoderConfig = await demuxer.getDecoderConfig('audio');
      audioCodec = audioStream.codec_name || audioDecoderConfig?.codec || null;
    } catch {
      audioDecoderConfig = null;
      audioCodec = null;
    }
  }

  const [fpsNum, fpsDen] = String(videoStream.r_frame_rate || '30/1').split('/').map(Number);
  const framerate = fpsNum && fpsDen ? fpsNum / fpsDen : 30;
  const durationSec = Number(videoStream.duration) || Number(mediaInfo.duration) || 0;

  return {
    durationSec,
    framerate,
    videoConfig,
    audioCodec,
    audioDecoderConfig,
    async *readVideoChunks() {
      const stream = demuxer.read('video', 0) as ReadableStream<EncodedVideoChunk>;
      const reader = stream.getReader();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          yield value;
        }
      } finally {
        reader.releaseLock();
      }
    },
    async *readAudioChunks() {
      if (!audioStream) return;
      const stream = demuxer.read('audio', 0) as ReadableStream<EncodedAudioChunk>;
      const reader = stream.getReader();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          yield value;
        }
      } finally {
        reader.releaseLock();
      }
    },
    cleanup() {
      try {
        demuxer.destroy?.();
      } catch {
        // ignore
      }
    },
  };
}

function mapToMediabunnyAudioCodec(codecStr: string | null): string | null {
  if (!codecStr) return null;
  const c = codecStr.toLowerCase();
  if (c.includes('mp4a') || c.includes('aac')) return 'aac';
  if (c.includes('opus')) return 'opus';
  if (c.includes('vorbis')) return 'vorbis';
  if (c.includes('mp3')) return 'mp3';
  if (c.includes('flac')) return 'flac';
  if (c.includes('alac')) return 'alac';
  if (c.includes('pcm') || c === 'sowt' || c === 'twos' || c === 'lpcm') {
    if (c.includes('f32')) return 'pcm-f32';
    if (c.includes('s24')) return 'pcm-s24';
    if (c.includes('s32')) return 'pcm-s32';
    return 'pcm-s16';
  }
  if (c.includes('ac-3') || c === 'ac3') return 'ac3';
  if (c.includes('ec-3') || c === 'ec3') return 'eac3';
  return c;
}

export async function runVideoPipeline(args: VideoPipelineArgs): Promise<VideoPipelineResult> {
  const {
    file,
    outputHandle,
    backend,
    gpuDevice,
    spec,
    precision,
    targetWidth,
    targetHeight,
    twoPass4x,
    codec,
    container,
    quality,
    srcWidth,
    srcHeight,
    getLivePreview,
    getPauseLock,
    isCancelled,
    onProgress,
    onPreviewFrame,
  } = args;

  const isWebM = /\.webm$/i.test(file.name);
  const isLegacyDemuxExt = /\.(avi|ts|mts|m2ts)$/i.test(file.name);

  let source: UnifiedTrackSource;
  if (isLegacyDemuxExt) {
    source = await openWithWebDemuxer(file);
  } else {
    try {
      source = await openWithMediabunny(file);
    } catch (mbErr) {
      console.warn('mediabunny failed, falling back to local web-demuxer:', mbErr);
      source = await openWithWebDemuxer(file);
    }
  }

  const durationSec = source.durationSec;
  const framerate = Math.max(1, Math.min(240, source.framerate || 30));
  const estTotalFrames = durationSec > 0 ? Math.max(1, Math.round(durationSec * framerate)) : null;

  // Prepare output format & target (direct disk stream or chunked Blob)
  const outputFormat = createOutputFormat(container);
  let target: StreamTarget;
  let diskWriter: FileSystemWritableFileStream | undefined;
  let memStorage: InMemoryStorage | undefined;

  if (outputHandle) {
    diskWriter = await outputHandle.createWritable();
    target = new StreamTarget(diskWriter);
  } else {
    memStorage = new InMemoryStorage();
    target = new StreamTarget(
      new WritableStream({
        write(chunk) {
          memStorage!.write(chunk.data, chunk.position);
        },
      })
    );
  }

  const output = new Output({
    format: outputFormat,
    target,
  });

  // Configure hardware video encoder (NVENC prefer-hardware + quality mode)
  const bitrate = calculateBitrate(targetWidth, targetHeight, framerate, codec, quality);
  const { config: videoEncoderConfig, isHardware: hwEncode } = await pickBestEncoderConfig(
    codec,
    targetWidth,
    targetHeight,
    framerate,
    bitrate
  );

  // Configure hardware video decoder (NVDEC prefer-hardware)
  const { config: videoDecoderConfig, isHardware: hwDecode } = await configureBestDecoder(
    source.videoConfig
  );

  const videoSource = new EncodedVideoPacketSource(codec);
  output.addVideoTrack(videoSource, { frameRate: framerate });

  // Configure audio passthrough if compatible with chosen container
  let audioSource: EncodedAudioPacketSource | null = null;
  let audioDropped = false;
  if (source.audioDecoderConfig) {
    const mbAudioCodec = mapToMediabunnyAudioCodec(source.audioCodec || source.audioDecoderConfig.codec);
    const supportedAudio = (outputFormat as any).getSupportedAudioCodecs?.() as string[] | undefined;
    const canKeep = Boolean(mbAudioCodec && (!supportedAudio || supportedAudio.includes(mbAudioCodec)));
    if (canKeep && mbAudioCodec) {
      try {
        audioSource = new EncodedAudioPacketSource(mbAudioCodec as any);
        output.addAudioTrack(audioSource);
      } catch {
        audioSource = null;
        audioDropped = true;
      }
    } else {
      audioDropped = true;
    }
  }

  // Dedicated offscreen canvases & WebSR instances for zero-reinit max GPU throughput
  const weights = await loadWeights(spec.weightUrl, spec.weightFormat);
  const useTwoPass =
    backend === 'webgpu' &&
    twoPass4x &&
    spec.nativeScale === 2 &&
    (targetWidth > srcWidth * 2.1 || targetHeight > srcHeight * 2.1);

  const pass1W = useTwoPass ? srcWidth * 2 : targetWidth;
  const pass1H = useTwoPass ? srcHeight * 2 : targetHeight;

  const pass1Canvas = new OffscreenCanvas(pass1W, pass1H);
  const finalCanvas = useTwoPass ? new OffscreenCanvas(targetWidth, targetHeight) : pass1Canvas;
  const effectivePrecision: 'f16' | 'f32' =
    backend === 'webgpu' && spec.supportsPrecisionToggle && precision === 'f32'
      ? 'f32'
      : backend === 'webgpu' && gpuDevice?.features.has('shader-f16')
      ? 'f16'
      : 'f32';

  let procEngine1: WebSR | null = null;
  let procEngine2: WebSR | null = null;
  let procEngineGL: WebSRWebGL | null = null;
  let tileInfo = '1×1 (full frame)';

  if (backend === 'webgpu') {
    if (!gpuDevice) throw new Error('WebGPU device unavailable.');
    procEngine1 = new WebSR({
      network_name: spec.networkName as any,
      weights,
      gpu: gpuDevice,
      canvas: pass1Canvas,
      resolution: { width: srcWidth, height: srcHeight },
      outputResolution: { width: pass1W, height: pass1H },
      tier: MAX_GPU_TIER,
      precision: spec.supportsPrecisionToggle ? precision : 'auto',
    });

    if (useTwoPass) {
      procEngine2 = new WebSR({
        network_name: spec.networkName as any,
        weights,
        gpu: gpuDevice,
        canvas: finalCanvas,
        resolution: { width: pass1W, height: pass1H },
        outputResolution: { width: targetWidth, height: targetHeight },
        tier: MAX_GPU_TIER,
        precision: spec.supportsPrecisionToggle ? precision : 'auto',
      });
    }

    tileInfo = describeTileGrid(procEngine1.nominalTileResolution, srcWidth, srcHeight);
  } else {
    const gl = WebSRWebGL.initWebGL(pass1Canvas);
    if (!gl) throw new Error('WebGL2 fallback unavailable.');
    procEngineGL = new WebSRWebGL({
      canvas: pass1Canvas,
      gl,
      network_name: spec.networkName as any,
      weights,
      resolution: { width: srcWidth, height: srcHeight },
      outputResolution: { width: targetWidth, height: targetHeight },
      tier: MAX_GPU_TIER,
    });
    tileInfo = describeTileGrid(procEngineGL.nominalTileResolution, srcWidth, srcHeight);
  }

  // Calibration for UNet models (websr/gan-s, websr/gan-m) using live sample frames
  if (procEngine1 && spec.supportsCalibration && args.calibrationBitmaps.length > 0) {
    try {
      await procEngine1.calibrate(args.calibrationBitmaps);
      if (procEngine2) {
        await procEngine2.calibrate(args.calibrationBitmaps);
      }
    } catch (calErr) {
      console.warn('UNet calibration skipped during video processing:', calErr);
    }
  }

  await output.start();

  // Streaming encoder & decoder with deep pipelined queues so RTX 3050 stays busy
  let decoderError: Error | null = null;
  let encoderError: Error | null = null;
  let decodeTailAt: string | null = null;
  let decodeSkip: DecodeSkipInfo | null = null;
  let lastValidTimestampUs = 0;
  let encodedFrames = 0;
  let decodedFrames = 0;
  let lastProgressEmit = 0;
  let lastPreviewEmit = 0;
  let encoderChain = Promise.resolve();
  const keyframeInterval = Math.max(24, Math.round(framerate * 2));

  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      const packet = EncodedPacket.fromEncodedChunk(chunk);
      encoderChain = encoderChain.then(async () => {
        await videoSource.add(packet, meta);
      });
    },
    error: (err) => {
      console.error('Encoder error:', err);
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });
  encoder.configure(videoEncoderConfig);

  const pendingFrameQueue: VideoFrame[] = [];
  let decodeDone = false;
  let wakeConsumer: (() => void) | null = null;
  const notifyConsumer = () => {
    if (wakeConsumer) {
      const fn = wakeConsumer;
      wakeConsumer = null;
      fn();
    }
  };
  const waitForFrame = () =>
    new Promise<void>((resolve) => {
      wakeConsumer = resolve;
    });

  const decoder = new VideoDecoder({
    output: (frame) => {
      pendingFrameQueue.push(frame);
      decodedFrames++;
      lastValidTimestampUs = Math.max(lastValidTimestampUs, frame.timestamp);
      notifyConsumer();
    },
    error: (err) => {
      console.warn('Decoder error (attempting graceful finish):', err);
      if (!decodeTailAt && lastValidTimestampUs > 0) {
        decodeTailAt = formatTime(lastValidTimestampUs / 1_000_000);
      }
      decoderError = err instanceof Error ? err : new Error(String(err));
      notifyConsumer();
    },
  });
  decoder.configure(videoDecoderConfig);

  // Start FPS/ETA clock after shader setup & encoder config so reported FPS reflects real GPU throughput
  const startTime = performance.now();

  const emitProgress = (timestampUs: number, force = false) => {
    const now = performance.now();
    if (!force && now - lastProgressEmit < 220) return;
    lastProgressEmit = now;

    const elapsedSec = Math.max(0.001, (now - startTime) / 1000);
    const fps = encodedFrames / elapsedSec;
    const rawPct = durationSec > 0
      ? ((timestampUs / 1_000_000) / durationSec) * 100
      : estTotalFrames
      ? (encodedFrames / estTotalFrames) * 100
      : 0;
    const percent = Math.max(0, Math.min(99.9, force ? 100 : rawPct));

    let etaKey: 'wait' | 'soon' | 'min' | 'done' = 'wait';
    let etaN = 0;
    let etaText = 'Calculating…';
    if (percent >= 99) {
      etaKey = 'done';
      etaText = 'Almost done';
    } else if (elapsedSec > 1.2 && percent > 0.5) {
      const remainingSec = (elapsedSec / percent) * (100 - percent);
      if (remainingSec < 60) {
        etaKey = 'soon';
        etaText = formatTime(remainingSec);
      } else {
        etaKey = 'min';
        etaN = Math.max(1, Math.round(remainingSec / 60));
        etaText = formatTime(remainingSec);
      }
    }

    onProgress({
      percent,
      fps,
      frameCount: encodedFrames,
      totalFrames: estTotalFrames,
      elapsedSec,
      etaText,
      etaKey,
      etaN,
      hwEncode,
      hwDecode,
      tileInfo,
      activeModel: spec.label + (useTwoPass ? ' · 2-Pass' : ''),
      precision: effectivePrecision,
    });
  };

  // Async producer feeds VideoDecoder ahead of time (NVDEC runs concurrently with WebGPU compute!)
  const feedPromise = (async () => {
    try {
      for await (const chunk of source.readVideoChunks()) {
        if (isCancelled() || decoderError || encoderError) break;

        const pauseLock = getPauseLock();
        if (pauseLock) await pauseLock;

        // Keep decoder queue primed (16 frames) without blowing RAM
        while (
          !isCancelled() &&
          !decoderError &&
          !encoderError &&
          (decoder.decodeQueueSize >= 16 || pendingFrameQueue.length >= 16)
        ) {
          await new Promise((r) => setTimeout(r, 4));
        }
        if (isCancelled() || decoderError || encoderError) break;

        try {
          decoder.decode(chunk);
        } catch (err) {
          console.warn('Skipping undecodable chunk:', err);
          if (!decodeSkip) {
            decodeSkip = { at: formatTime(chunk.timestamp / 1_000_000), seconds: 1 };
          }
        }
      }
      if (!isCancelled() && !decoderError && decoder.state === 'configured') {
        await decoder.flush();
      }
    } catch (err) {
      if (!decodeTailAt && lastValidTimestampUs > 0) {
        decodeTailAt = formatTime(lastValidTimestampUs / 1_000_000);
      }
      console.warn('Video feed ended early:', err);
    } finally {
      decodeDone = true;
      notifyConsumer();
    }
  })();

  // Consumer drains decoded VideoFrames through WebSR (GPU) → NVENC VideoEncoder
  try {
    while (true) {
      if (isCancelled()) break;
      if (encoderError) throw encoderError;

      const pauseLock = getPauseLock();
      if (pauseLock) await pauseLock;

      const frame = pendingFrameQueue.shift();
      if (!frame) {
        if (decodeDone) break;
        await waitForFrame();
        continue;
      }

      const ts = frame.timestamp;
      const dur = frame.duration ?? Math.round(1_000_000 / framerate);

      // Run GPU super-resolution
      if (procEngine1) {
        await procEngine1.render(frame);
        if (procEngine2) {
          const pass1Bmp = await createImageBitmap(pass1Canvas);
          await procEngine2.render(pass1Bmp);
          pass1Bmp.close();
        }
      } else if (procEngineGL) {
        await procEngineGL.render(frame);
      }
      frame.close();

      // Update live processing preview at max ~4 Hz only when enabled (zero overhead when off)
      if (getLivePreview()) {
        const now = performance.now();
        if (now - lastPreviewEmit >= 250) {
          lastPreviewEmit = now;
          try {
            const scale = Math.min(1, 520 / targetWidth);
            const previewBmp = await createImageBitmap(finalCanvas, {
              resizeWidth: Math.max(2, Math.round(targetWidth * scale)),
              resizeHeight: Math.max(2, Math.round(targetHeight * scale)),
            });
            onPreviewFrame(previewBmp);
          } catch {
            // non-fatal
          }
        }
      }

      // Backpressure on NVENC encoder queue (keep 24 frames deep to saturate HW encoder)
      while (!isCancelled() && !encoderError && encoder.encodeQueueSize >= 24) {
        await new Promise((r) => setTimeout(r, 4));
      }
      if (isCancelled()) break;
      if (encoderError) throw encoderError;

      const outFrame = new VideoFrame(finalCanvas, {
        timestamp: ts,
        duration: dur,
        alpha: 'discard',
      });

      const isKey = encodedFrames % keyframeInterval === 0;
      encoder.encode(outFrame, { keyFrame: isKey });
      outFrame.close();

      encodedFrames++;
      emitProgress(ts, false);
    }

    await feedPromise;

    if (isCancelled()) {
      for (const f of pendingFrameQueue) f.close();
      pendingFrameQueue.length = 0;
      try { if (decoder.state !== 'closed') decoder.close(); } catch {}
      try { if (encoder.state !== 'closed') encoder.close(); } catch {}
      try { await diskWriter?.abort(); } catch {}
      memStorage?.dispose();
      throw new Error('Cancelled');
    }

    if (encoder.state === 'configured') {
      await encoder.flush();
    }
    await encoderChain;

    if (encodedFrames === 0) {
      throw new Error('No video frames could be decoded. This file codec may not be supported by your browser.');
    }

    // Audio passthrough (untouched packets)
    if (audioSource && source.audioDecoderConfig) {
      let configSent = false;
      try {
        for await (const audioChunk of source.readAudioChunks()) {
          if (isCancelled()) break;
          if (audioChunk.timestamp < 0) continue;
          const meta = configSent ? undefined : { decoderConfig: source.audioDecoderConfig };
          configSent = true;
          await audioSource.add(EncodedPacket.fromEncodedChunk(audioChunk), meta);
        }
      } catch (audioErr) {
        console.warn('Audio passthrough skipped due to error:', audioErr);
        audioDropped = true;
      }
    }

    emitProgress(durationSec * 1_000_000, true);
    await output.finalize();

    const elapsedSec = Math.max(0.01, (performance.now() - startTime) / 1000);
    const avgFps = encodedFrames / elapsedSec;

    if (diskWriter) {
      await diskWriter.close();
      return {
        blob: null,
        outputSize: 0,
        elapsedSec,
        width: targetWidth,
        height: targetHeight,
        container,
        codec,
        audioDropped,
        decodeTailAt,
        decodeSkip,
        avgFps,
      };
    }

    const blob = memStorage!.toBlob(CONTAINER_MIME[container]);
    const outputSize = blob.size;
    memStorage!.dispose();

    return {
      blob,
      outputSize,
      elapsedSec,
      width: targetWidth,
      height: targetHeight,
      container,
      codec,
      audioDropped,
      decodeTailAt,
      decodeSkip,
      avgFps,
    };
  } finally {
    for (const f of pendingFrameQueue) {
      try { f.close(); } catch {}
    }
    try { if (decoder.state !== 'closed') decoder.close(); } catch {}
    try { if (encoder.state !== 'closed') encoder.close(); } catch {}
    if (procEngineGL) {
      try { await procEngineGL.destroy(); } catch {}
    }
    // Note: Do NOT destroy procEngine1/2 here because WebSR.destroy() destroys the shared GPUDevice!
    void isWebM;
    source.cleanup();
  }
}
