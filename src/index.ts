import Alpine from 'alpinejs';
import ImageCompare from './lib/image-compare-viewer.min.js';
import './lib/image-compare-viewer.min.css';
import './index.css';

import { attachBrandKnob } from './brand-knob';
import { grabFrameBitmapAt, sampleVideoFrames, type SampledFrame } from './preview/frame-sampler';
import { computeDisplayDimensions, computePatchRect, drawMinimap } from './preview/patch-preview';
import {
  buildResolutionOptions,
  getAvailableSizes,
  getModelSpec,
  normalizeSizeForSelection,
  sizeLabel,
  type BackendType,
  type EncodingQuality,
  type ImageFormat,
  type ModelFamily,
  type ModelSize,
  type OutputContainer,
  type ResolutionOption,
  type SharpenStyle,
  type VideoCodec,
  type PrecisionMode,
} from './types/models';
import type { GpuInfo, PatchRect, WorkerRequestMessage, WorkerResponseMessage } from './types/worker-messages';
import {
  ALL_CODECS,
  ALL_CONTAINERS,
  CODEC_LABELS,
  CONTAINER_MIME,
  estimateOutputSizeBytes,
  formatTime,
  getContainerBlockReason,
  humanFileSize,
  inferContainerFromFilename,
  isImageFile,
  isVideoFile,
  probeSupportedCodecs,
} from './utils/codecs';

const MAX_BLOB_BYTES = 1500 * 1024 * 1024; // Stream directly to disk above ~1.5 GB

type AppState =
  | 'init'
  | 'unsupported'
  | 'unsupported_format'
  | 'file_loading'
  | 'loading_weights'
  | 'preview'
  | 'processing'
  | 'paused'
  | 'complete'
  | 'batch'
  | 'error';

interface BatchItem {
  id: number;
  file: File;
  handle: FileSystemFileHandle | null;
  name: string;
  isImage: boolean;
  width: number;
  height: number;
  duration: number;
  thumbnailUrl: string;
  meta: string;
  status: 'reading' | 'ready' | 'queued' | 'processing' | 'done' | 'failed';
  progress: number;
  outputUrl: string | null;
  outputName: string;
  outputSizeText: string;
  error: string;
}

const worker = new Worker(new URL('./worker.ts', import.meta.url));
let canvasesTransferred = false;
let progressCanvasTransferred = false;
let patchCompareMounted = false;
let videoCompareMounted = false;
let previewRequestId = 0;

let activeFile: File | null = null;
let activeFileHandle: FileSystemFileHandle | null = null;
let activeVideoEl: HTMLVideoElement | null = null;
let activeImageBitmap: ImageBitmap | null = null;
let activeSourceUrl: string | null = null;
let activeOutputUrl: string | null = null;
let activeAudioCodec: string | null = null;
let activeFramerate = 30;
let activeDuration = 0;
let lastPatchRect: PatchRect | null = null;
let patchCenterX = 0.5;
let patchCenterY = 0.5;
let pendingBatchResolve: ((res: { blob: Blob | null; size: number; ext: string }) => void) | null = null;
let pendingBatchReject: ((err: Error) => void) | null = null;
let nextBatchId = 1;

function sendWorker(msg: WorkerRequestMessage, transfer: Transferable[] = []): void {
  worker.postMessage(msg, transfer);
}

function getPreviewBoxSize(): { maxW: number; maxH: number } {
  const vw = window.innerWidth;
  if (vw >= 860) {
    const colW = Math.min(820, vw - 440);
    return { maxW: Math.max(420, colW), maxH: Math.min(540, window.innerHeight - 230) };
  }
  return { maxW: Math.max(280, vw - 56), maxH: 380 };
}

function mountPatchCompare(): void {
  const el = document.getElementById('patch-preview-compare');
  if (!el || patchCompareMounted) return;
  try {
    new ImageCompare(el, { controlColor: '#5145cd', addCircle: false }).mount();
    attachBrandKnob(el);
    patchCompareMounted = true;
  } catch (err) {
    console.warn('ImageCompare mount error:', err);
  }
}

function mountVideoCompare(): void {
  const el = document.getElementById('video-compare');
  if (!el || videoCompareMounted) return;
  try {
    new ImageCompare(el, { controlColor: '#5145cd', addCircle: false }).mount();
    attachBrandKnob(el);
    videoCompareMounted = true;
  } catch (err) {
    console.warn('VideoCompare mount error:', err);
  }
}

function ensureWorkerCanvases(): void {
  if (canvasesTransferred) return;
  const orig = document.getElementById('patch-original') as HTMLCanvasElement | null;
  const ups = document.getElementById('patch-upscaled') as HTMLCanvasElement | null;
  if (!orig || !ups) return;

  const offOrig = orig.transferControlToOffscreen();
  const offUps = ups.transferControlToOffscreen();

  const transfer: Transferable[] = [offUps, offOrig];
  const msg: WorkerRequestMessage = {
    cmd: 'initPreviewCanvases',
    upscaled: offUps,
    original: offOrig,
  };

  if (!progressCanvasTransferred) {
    const prog = document.getElementById('progress-preview-canvas') as HTMLCanvasElement | null;
    if (prog) {
      const offProg = prog.transferControlToOffscreen();
      msg.progressCanvas = offProg;
      transfer.push(offProg);
      progressCanvasTransferred = true;
    }
  }

  sendWorker(msg, transfer);
  canvasesTransferred = true;
}

function syncCompareSizes(width: number, height: number): void {
  const frame = document.getElementById('patch-preview-frame');
  const compare = document.getElementById('patch-preview-compare');
  const orig = document.getElementById('patch-original');
  const ups = document.getElementById('patch-upscaled');
  if (frame) {
    frame.style.width = `${width}px`;
  }
  if (compare) {
    compare.style.width = `${width}px`;
    compare.style.height = `${height}px`;
  }
  if (orig) {
    orig.style.width = `${width}px`;
    orig.style.height = `${height}px`;
  }
  if (ups) {
    ups.style.width = `${width}px`;
    ups.style.height = `${height}px`;
  }
}

function setupMinimapInteraction(app: any): void {
  const wrap = document.getElementById('patch-minimap-wrap');
  if (!wrap || (wrap as any)._bound) return;
  (wrap as any)._bound = true;

  let dragging = false;
  const moveTo = (clientX: number, clientY: number) => {
    const rect = wrap.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    patchCenterX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    patchCenterY = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    app.requestPreviewRender();
  };

  wrap.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    dragging = true;
    wrap.setPointerCapture(e.pointerId);
    moveTo(e.clientX, e.clientY);
  });
  wrap.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    e.stopPropagation();
    moveTo(e.clientX, e.clientY);
  });
  wrap.addEventListener('pointerup', (e) => {
    dragging = false;
    try { wrap.releasePointerCapture(e.pointerId); } catch {}
  });
}

function updateMinimapCanvas(app: any): void {
  if (!lastPatchRect || lastPatchRect.fullFrame) return;
  const source: CanvasImageSource | null = app.isImage ? activeImageBitmap : activeVideoEl;
  drawMinimap(
    document.getElementById('patch-minimap') as HTMLCanvasElement | null,
    document.getElementById('patch-viewport-box'),
    source,
    app.srcWidth,
    app.srcHeight,
    lastPatchRect
  );
}

async function readVideoMetadata(file: File): Promise<{
  video: HTMLVideoElement;
  url: string;
  width: number;
  height: number;
  duration: number;
  fps: number;
  audioCodec: string | null;
}> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;

  await new Promise<void>((resolve, reject) => {
    const onLoaded = () => { cleanup(); resolve(); };
    const onErr = () => { cleanup(); reject(new Error('Browser cannot decode this video format.')); };
    const timer = window.setTimeout(() => { cleanup(); reject(new Error('Timed out reading video metadata.')); }, 15000);
    const cleanup = () => {
      video.removeEventListener('loadeddata', onLoaded);
      video.removeEventListener('error', onErr);
      window.clearTimeout(timer);
    };
    video.addEventListener('loadeddata', onLoaded);
    video.addEventListener('error', onErr);
  });

  // Heuristic for audio track presence (true value checked inside worker muxer)
  const audioCodec = ((video as any).mozHasAudio || Boolean((video as any).webkitAudioDecodedByteCount) || Boolean((video as any).audioTracks?.length))
    ? 'aac'
    : 'aac'; // assume present unless container blocks it

  return {
    video,
    url,
    width: video.videoWidth,
    height: video.videoHeight,
    duration: Number.isFinite(video.duration) ? video.duration : 0,
    fps: 30,
    audioCodec,
  };
}

function buildAppStore() {
  return {
    state: 'init' as AppState,
    missingComponent: '',
    unsupportedFormatExt: '',
    unsupportedFormatMsg: '',
    error: '',
    canReturnToPreview: false,
    isDragging: false,
    helpMenuOpen: false,
    helpModalTab: null as null | 'models' | 'gpu' | 'faq',
    leaveModalOpen: false,
    loadingMessage: 'Having a look at your video…',

    // GPU info
    gpuInfo: null as GpuInfo | null,
    gpuBackend: 'none' as BackendType,
    gpuBadgeText: 'Detecting GPU…',
    gpuTooltip: 'Probing WebGPU / WebGL2 capabilities',

    // Active file
    filename: '',
    isImage: false,
    srcWidth: 0,
    srcHeight: 0,
    targetWidth: 0,
    targetHeight: 0,
    durationText: '',
    imagePreviewUrl: '',
    imageUpscaleProgress: null as number | null,
    imageTileLabel: '',

    // Settings (defaults optimized for RTX 3050 max quality + speed)
    modelFamily: 'detail' as ModelFamily,
    modelSize: 'medium' as ModelSize,
    sharpenStyle: 'websr' as SharpenStyle,
    precision: 'auto' as PrecisionMode,
    twoPass4x: true,
    selectedResolution: '2x',
    resolutionOptions: [] as ResolutionOption[],
    advancedOpen: false,
    outputCodec: 'avc' as VideoCodec,
    outputContainer: 'mp4' as OutputContainer,
    encodingQuality: 'high' as EncodingQuality,
    availableCodecs: ['avc'] as VideoCodec[],
    containers: ALL_CONTAINERS,
    saveToDisk: false,
    hasSavePicker: typeof window !== 'undefined' && 'showSaveFilePicker' in window,
    imageFormat: 'png' as ImageFormat,
    livePreview: true,

    // Preview state
    patchFullFrame: false,
    patchIsPannable: false,
    isPreviewRendering: false,
    previewStatusText: '',
    previewElapsedMs: 0,
    previewTileInfo: '',
    calibrationApplied: false,
    previewFrames: [] as SampledFrame[],
    selectedFrameTime: 0,

    // Processing telemetry
    progress: 0,
    fps: 0,
    frameCount: 0,
    totalFrames: null as number | null,
    etaDisplay: 'Working out the time…',
    hwEncode: null as boolean | null,
    hwDecode: null as boolean | null,
    tileInfo: '',
    activePrecision: 'f16' as 'f16' | 'f32',

    // Completion state
    downloadUrl: null as string | null,
    downloadName: '',
    hasVideoBlob: false,
    savedToDiskDone: false,
    resultSaved: false,
    completeSummary: '',
    audioNotice: false,
    decodeTailAt: null as string | null,
    comparePlaying: false,

    get activeModelSpec() {
      return getModelSpec(this.modelFamily, this.modelSize, this.sharpenStyle, this.gpuBackend);
    },
    get activeModelShort() {
      return this.activeModelSpec.shortLabel;
    },
    get activeModelDescription() {
      return this.activeModelSpec.description;
    },
    get availableSizes() {
      return getAvailableSizes(this.modelFamily, this.sharpenStyle).map((v) => ({
        value: v,
        label: sizeLabel(v),
      }));
    },
    get canUseTwoPass() {
      const spec = this.activeModelSpec;
      return (
        this.gpuBackend === 'webgpu' &&
        spec.nativeScale === 2 &&
        (this.targetWidth > this.srcWidth * 2.1 || this.targetHeight > this.srcHeight * 2.1)
      );
    },
    get advancedSummary() {
      const parts = [sizeLabel(this.modelSize)];
      if (this.modelFamily === 'sharpen') {
        parts.push(this.sharpenStyle === 'websr' ? 'WebSR' : this.sharpenStyle.toUpperCase());
      }
      if (!this.isImage) {
        parts.push(CODEC_LABELS[this.outputCodec]);
        parts.push(this.encodingQuality[0].toUpperCase() + this.encodingQuality.slice(1));
      } else {
        parts.push(this.imageFormat.toUpperCase());
      }
      return parts.join(' · ');
    },
    get estimatedSize() {
      if (this.isImage || !this.targetWidth || !this.targetHeight) return '';
      const bytes = estimateOutputSizeBytes(
        this.targetWidth,
        this.targetHeight,
        activeDuration,
        activeFramerate,
        this.outputCodec,
        this.encodingQuality,
        true
      );
      return humanFileSize(bytes);
    },
    get shouldStreamToDisk() {
      if (!this.hasSavePicker || this.isImage) return false;
      if (this.saveToDisk) return true;
      const bytes = estimateOutputSizeBytes(
        this.targetWidth,
        this.targetHeight,
        activeDuration,
        activeFramerate,
        this.outputCodec,
        this.encodingQuality,
        true
      );
      return bytes > MAX_BLOB_BYTES;
    },

    codecLabel(c: VideoCodec) {
      return CODEC_LABELS[c];
    },
    containerBlock(f: OutputContainer) {
      return getContainerBlockReason(f, this.outputCodec, activeAudioCodec, this.shouldStreamToDisk);
    },
    containerBlockTitle(f: OutputContainer) {
      const r = this.containerBlock(f);
      if (r === 'codec') return `${f.toUpperCase()} does not support ${CODEC_LABELS[this.outputCodec]}`;
      if (r === 'audio') return `${f.toUpperCase()} may drop this video's audio`;
      if (r === 'disk') return 'Direct disk save only supports standard containers';
      return '';
    },
    audioWillDrop() {
      return this.containerBlock(this.outputContainer) === 'audio';
    },
    openHelp(tab: 'models' | 'gpu' | 'faq') {
      this.helpMenuOpen = false;
      this.helpModalTab = tab;
    },

    async chooseSingleFile() {
      try {
        if ('showOpenFilePicker' in window) {
          const [handle] = await (window as any).showOpenFilePicker({
            types: [
              {
                description: 'Video or image files',
                accept: {
                  'video/*': ['.mp4', '.webm', '.mov', '.avi', '.mkv', '.ts', '.mts', '.m2ts'],
                  'image/*': ['.jpg', '.jpeg', '.png', '.webp'],
                },
              },
            ],
            multiple: false,
          });
          const file = await handle.getFile();
          await this.loadSingleFile(file, handle);
          return;
        }
      } catch (e: any) {
        if (e?.name === 'AbortError') return;
      }

      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.mp4,.mov,.avi,.mkv,.webm,.ts,.mts,.m2ts,image/jpeg,image/png,image/webp';
      input.onchange = async () => {
        const f = input.files?.[0];
        if (f) await this.loadSingleFile(f, null);
      };
      input.click();
    },

    async handleDrop(ev: DragEvent) {
      this.isDragging = false;
      const files = Array.from(ev.dataTransfer?.files || []);
      if (files.length === 0) return;
      if (files.length > 1) {
        const batch = Alpine.store('batch') as any;
        this.state = 'batch';
        await batch.addFiles(files.map((file) => ({ file, handle: null })));
        return;
      }
      await this.loadSingleFile(files[0], null);
    },

    async loadSingleFile(file: File, handle: FileSystemFileHandle | null) {
      this.cleanupActiveMedia();
      activeFile = file;
      activeFileHandle = handle;
      this.filename = file.name;
      this.error = '';
      this.resultSaved = false;
      this.savedToDiskDone = false;
      this.audioNotice = false;
      this.decodeTailAt = null;
      this.imageUpscaleProgress = null;
      this.imageTileLabel = '';
      this.calibrationApplied = false;
      patchCenterX = 0.5;
      patchCenterY = 0.5;

      const isImg = isImageFile(file);
      const isVid = isVideoFile(file);
      if (!isImg && !isVid) {
        this.unsupportedFormatExt = (file.name.split('.').pop() || 'FILE').toUpperCase();
        this.unsupportedFormatMsg = 'Supported formats: MP4, MOV, WebM, MKV, AVI, TS/MTS videos and PNG, JPG, WebP images.';
        this.state = 'unsupported_format';
        return;
      }

      this.isImage = isImg;
      this.state = 'file_loading';
      this.loadingMessage = isImg ? 'Opening your image…' : 'Having a look at your video…';

      if (isImg) {
        try {
          const url = URL.createObjectURL(file);
          activeSourceUrl = url;
          this.imagePreviewUrl = url;
          const bmp = await createImageBitmap(file);
          activeImageBitmap = bmp;
          this.srcWidth = bmp.width;
          this.srcHeight = bmp.height;
          this.durationText = '';
          this.patchFullFrame = true; // Images default to full frame compare
          this.refreshResolutions('2x');
          this.state = 'preview';
          await Alpine.nextTick();
          ensureWorkerCanvases();
          sendWorker({ cmd: 'setPreviewFrame', bitmap: await createImageBitmap(bmp), srcWidth: bmp.width, srcHeight: bmp.height });
          mountPatchCompare();
          setupMinimapInteraction(this);
          this.requestPreviewRender();
        } catch (err: any) {
          this.unsupportedFormatExt = (file.name.split('.').pop() || 'IMG').toUpperCase();
          this.unsupportedFormatMsg = err?.message || 'Could not decode image file.';
          this.state = 'unsupported_format';
        }
        return;
      }

      // Video flow
      try {
        const meta = await readVideoMetadata(file);
        activeVideoEl = meta.video;
        activeSourceUrl = meta.url;
        activeDuration = meta.duration;
        activeFramerate = meta.fps;
        activeAudioCodec = meta.audioCodec;

        this.srcWidth = meta.width;
        this.srcHeight = meta.height;
        this.durationText = formatTime(meta.duration);
        this.outputContainer = inferContainerFromFilename(file.name);
        if (this.containerBlock(this.outputContainer)) {
          this.outputContainer = this.outputCodec === 'vp9' ? 'webm' : 'mp4';
        }
        this.patchFullFrame = false; // Videos default to 1:1 patch preview with minimap
        this.refreshResolutions('2x');

        this.loadingMessage = 'Sampling representative frames for preview & UNet calibration…';
        const sampled = await sampleVideoFrames(meta.video, 5);
        this.previewFrames = sampled.frames;
        this.selectedFrameTime = sampled.frames[0]?.time || 0;

        const initialBmp = await grabFrameBitmapAt(meta.video, this.selectedFrameTime);

        this.state = 'preview';
        await Alpine.nextTick();
        ensureWorkerCanvases();

        const transferList: Transferable[] = [initialBmp];
        sendWorker({ cmd: 'setPreviewFrame', bitmap: initialBmp, srcWidth: meta.width, srcHeight: meta.height }, transferList);
        if (sampled.calibrationBitmaps.length > 0) {
          sendWorker({ cmd: 'calibrate', frames: sampled.calibrationBitmaps }, sampled.calibrationBitmaps);
        }

        mountPatchCompare();
        setupMinimapInteraction(this);
        this.requestPreviewRender();
      } catch (err: any) {
        this.unsupportedFormatExt = (file.name.split('.').pop() || 'VIDEO').toUpperCase();
        this.unsupportedFormatMsg = `Your browser could not decode this video directly (${err?.message || 'unsupported codec'}). Try MP4 (H.264), WebM (VP9/AV1), or MOV.`;
        this.state = 'unsupported_format';
      }
    },

    refreshResolutions(preferredValue?: string) {
      this.resolutionOptions = buildResolutionOptions(
        this.srcWidth,
        this.srcHeight,
        this.modelFamily,
        this.isImage
      );
      const want = preferredValue || this.selectedResolution;
      const found = this.resolutionOptions.find((o) => o.value === want) || this.resolutionOptions[0];
      if (found) {
        this.selectedResolution = found.value;
        this.targetWidth = found.width;
        this.targetHeight = found.height;
      }
    },

    selectFamily(family: ModelFamily, skipPreview = false) {
      if (this.modelFamily === family) return;
      this.modelFamily = family;
      this.modelSize = normalizeSizeForSelection(family, this.modelSize, this.sharpenStyle);
      if (this.srcWidth && this.srcHeight) {
        this.refreshResolutions(family === 'restore' ? '1x' : '2x');
      }
      if (!skipPreview && this.state === 'preview') this.requestPreviewRender();
    },

    selectSize(size: ModelSize, skipPreview = false) {
      if (this.modelSize === size) return;
      this.modelSize = size;
      if (!skipPreview && this.state === 'preview') this.requestPreviewRender();
    },

    selectStyle(style: SharpenStyle) {
      if (this.sharpenStyle === style) return;
      this.sharpenStyle = style;
      this.modelSize = normalizeSizeForSelection(this.modelFamily, this.modelSize, style);
      if (this.state === 'preview') this.requestPreviewRender();
    },

    selectPrecision(p: PrecisionMode) {
      if (this.precision === p) return;
      this.precision = p;
      if (this.state === 'preview') this.requestPreviewRender();
    },

    selectResolution(val: string) {
      const opt = this.resolutionOptions.find((o) => o.value === val);
      if (!opt) return;
      this.selectedResolution = opt.value;
      this.targetWidth = opt.width;
      this.targetHeight = opt.height;
      if (this.state === 'preview') this.requestPreviewRender();
    },

    applyMaxQualityPreset() {
      this.modelFamily = 'detail';
      this.modelSize = 'xl'; // realesrgan/x4v3
      this.precision = 'auto';
      this.encodingQuality = 'max';
      this.twoPass4x = true;
      this.advancedOpen = true;
      if (this.state === 'preview') this.requestPreviewRender();
    },

    pickCodec(codec: VideoCodec) {
      this.outputCodec = codec;
      if (this.containerBlock(this.outputContainer)) {
        const fallback = ALL_CONTAINERS.find((f) => !this.containerBlock(f));
        if (fallback) this.outputContainer = fallback;
      }
    },

    setPatchFullFrame(full: boolean) {
      if (this.patchFullFrame === full) return;
      this.patchFullFrame = full;
      this.requestPreviewRender();
    },

    async selectPreviewFrame(time: number) {
      if (!activeVideoEl) return;
      this.selectedFrameTime = time;
      this.isPreviewRendering = true;
      this.previewStatusText = 'Loading frame…';
      try {
        const bmp = await grabFrameBitmapAt(activeVideoEl, time);
        sendWorker({ cmd: 'setPreviewFrame', bitmap: bmp, srcWidth: this.srcWidth, srcHeight: this.srcHeight }, [bmp]);
        this.requestPreviewRender();
      } catch (err) {
        this.isPreviewRendering = false;
        console.warn('Frame seek failed:', err);
      }
    },

    requestPreviewRender() {
      if (!this.srcWidth || !this.srcHeight || this.state !== 'preview') return;
      const box = getPreviewBoxSize();
      const patch = computePatchRect(
        {
          srcWidth: this.srcWidth,
          srcHeight: this.srcHeight,
          targetWidth: this.targetWidth,
          targetHeight: this.targetHeight,
          centerX: patchCenterX,
          centerY: patchCenterY,
          fullFrame: this.patchFullFrame,
        },
        box.maxW,
        box.maxH
      );
      lastPatchRect = patch;
      this.patchIsPannable = !patch.fullFrame;
      syncCompareSizes(patch.outWidth, patch.outHeight);
      if (!patch.fullFrame) {
        updateMinimapCanvas(this);
      }

      this.isPreviewRendering = true;
      this.previewStatusText = this.modelSize === 'xl' && this.modelFamily === 'detail'
        ? 'Running Real-ESRGAN x4v3 on GPU…'
        : 'Rendering preview…';
      previewRequestId++;
      void previewRequestId;

      sendWorker({
        cmd: 'renderPreview',
        config: {
          family: this.modelFamily,
          size: this.modelSize,
          style: this.sharpenStyle,
          precision: this.precision,
          targetWidth: this.targetWidth,
          targetHeight: this.targetHeight,
          twoPass4x: this.twoPass4x,
          patch,
        },
      });
    },

    async startVideoUpscale() {
      if (!activeFile) return;
      let outputHandle: FileSystemFileHandle | undefined;
      const baseName = activeFile.name.replace(/\.[^.]+$/, '');
      this.downloadName = `${baseName}-upscaled.${this.outputContainer}`;

      if (this.shouldStreamToDisk) {
        try {
          outputHandle = await (window as any).showSaveFilePicker({
            suggestedName: this.downloadName,
            types: [
              {
                description: `${this.outputContainer.toUpperCase()} Video`,
                accept: { [CONTAINER_MIME[this.outputContainer]]: [`.${this.outputContainer}`] },
              },
            ],
          });
        } catch (err: any) {
          if (err?.name === 'AbortError') return;
        }
      }

      this.progress = 0;
      this.fps = 0;
      this.frameCount = 0;
      this.totalFrames = null;
      this.etaDisplay = 'Working out the time…';
      this.hwEncode = null;
      this.hwDecode = null;
      this.tileInfo = '';
      this.state = 'processing';
      this.canReturnToPreview = true;

      sendWorker({
        cmd: 'processVideo',
        config: {
          file: activeFile,
          outputHandle,
          family: this.modelFamily,
          size: this.modelSize,
          style: this.sharpenStyle,
          precision: this.precision,
          targetWidth: this.targetWidth,
          targetHeight: this.targetHeight,
          twoPass4x: this.twoPass4x,
          codec: this.outputCodec,
          container: this.outputContainer,
          quality: this.encodingQuality,
          livePreview: this.livePreview,
          srcWidth: this.srcWidth,
          srcHeight: this.srcHeight,
        },
      });
    },

    async startImageUpscale() {
      if (!activeImageBitmap || !activeFile) return;
      const ext = this.imageFormat === 'jpeg' ? 'jpg' : this.imageFormat;
      const baseName = activeFile.name.replace(/\.[^.]+$/, '');
      this.downloadName = `${baseName}-upscaled.${ext}`;
      this.imageUpscaleProgress = 0;
      this.imageTileLabel = '';
      this.state = 'loading_weights';
      this.canReturnToPreview = true;

      const bmpCopy = await createImageBitmap(activeImageBitmap);
      sendWorker(
        {
          cmd: 'processImage',
          config: {
            bitmap: bmpCopy,
            family: this.modelFamily,
            size: this.modelSize,
            style: this.sharpenStyle,
            precision: this.precision,
            targetWidth: this.targetWidth,
            targetHeight: this.targetHeight,
            twoPass4x: this.twoPass4x,
            format: this.imageFormat,
            jpegQuality: 0.95,
          },
        },
        [bmpCopy]
      );
    },

    syncLivePreview() {
      sendWorker({ cmd: 'setLivePreview', enabled: this.livePreview });
    },

    togglePause() {
      if (this.state === 'processing') sendWorker({ cmd: 'pause' });
      else if (this.state === 'paused') sendWorker({ cmd: 'resume' });
    },

    cancelProcessing() {
      sendWorker({ cmd: 'cancel' });
    },

    backToPreview() {
      this.error = '';
      this.imageUpscaleProgress = null;
      this.state = 'preview';
      this.requestPreviewRender();
    },

    toggleVideoPlayback() {
      const origV = document.getElementById('original-video') as HTMLVideoElement | null;
      const upV = document.getElementById('upscaled-video') as HTMLVideoElement | null;
      if (!origV || !upV) return;
      if (origV.paused) {
        upV.currentTime = origV.currentTime;
        origV.play().catch(() => {});
        upV.play().catch(() => {});
        this.comparePlaying = true;
      } else {
        origV.pause();
        upV.pause();
        this.comparePlaying = false;
      }
    },

    toggleFullscreen(elementId: string) {
      const el = document.getElementById(elementId);
      if (!el) return;
      if (!document.fullscreenElement) {
        el.requestFullscreen().catch(() => {});
      } else {
        document.exitFullscreen().catch(() => {});
      }
    },

    triggerDownload() {
      if (!this.downloadUrl) return;
      const a = document.createElement('a');
      a.href = this.downloadUrl;
      a.download = this.downloadName || 'upscaled.mp4';
      document.body.appendChild(a);
      a.click();
      a.remove();
      this.resultSaved = true;
    },

    requestUpscaleAnother() {
      if (this.downloadUrl && !this.resultSaved) {
        this.leaveModalOpen = true;
        return;
      }
      this.resetToHome();
    },

    confirmGoHome() {
      if (this.state === 'processing' || this.state === 'paused') return;
      if (this.state === 'complete' && this.downloadUrl && !this.resultSaved) {
        this.leaveModalOpen = true;
        return;
      }
      this.resetToHome();
    },

    forceLeave() {
      this.leaveModalOpen = false;
      this.resultSaved = true;
      this.resetToHome();
    },

    openBatch() {
      this.state = 'batch';
    },

    cleanupActiveMedia() {
      if (activeVideoEl) {
        activeVideoEl.pause();
        activeVideoEl.removeAttribute('src');
        activeVideoEl.load();
        activeVideoEl = null;
      }
      if (activeImageBitmap) {
        activeImageBitmap.close();
        activeImageBitmap = null;
      }
      if (activeSourceUrl) {
        URL.revokeObjectURL(activeSourceUrl);
        activeSourceUrl = null;
      }
      if (activeOutputUrl) {
        URL.revokeObjectURL(activeOutputUrl);
        activeOutputUrl = null;
      }
      this.downloadUrl = null;
      this.hasVideoBlob = false;
      this.comparePlaying = false;
      this.previewFrames = [];
    },

    resetToHome() {
      this.cleanupActiveMedia();
      activeFile = null;
      activeFileHandle = null;
      this.error = '';
      this.imageUpscaleProgress = null;
      this.state = 'init';
    },
  };
}

function buildBatchStore() {
  return {
    items: [] as BatchItem[],
    isDragging: false,
    running: false,
    finished: false,
    cancelled: false,
    scale: '2x' as '2x' | '4x',

    get readyCount() {
      return this.items.filter((i: BatchItem) => i.status === 'ready' || i.status === 'queued').length;
    },
    get doneCount() {
      return this.items.filter((i: BatchItem) => i.status === 'done').length;
    },

    async chooseFiles() {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      input.accept = '.mp4,.mov,.avi,.mkv,.webm,.ts,.mts,.m2ts,image/jpeg,image/png,image/webp';
      input.onchange = async () => {
        const files = Array.from(input.files || []);
        if (files.length > 0) {
          await this.addFiles(files.map((file) => ({ file, handle: null })));
        }
      };
      input.click();
    },

    async handleDrop(ev: DragEvent) {
      this.isDragging = false;
      const files = Array.from(ev.dataTransfer?.files || []);
      if (files.length > 0) {
        await this.addFiles(files.map((file) => ({ file, handle: null })));
      }
    },

    async addFiles(entries: Array<{ file: File; handle: FileSystemFileHandle | null }>) {
      this.finished = false;
      for (const { file, handle } of entries) {
        const img = isImageFile(file);
        const vid = isVideoFile(file);
        if (!img && !vid) continue;
        const rawItem: BatchItem = {
          id: nextBatchId++,
          file,
          handle,
          name: file.name,
          isImage: img,
          width: 0,
          height: 0,
          duration: 0,
          thumbnailUrl: '',
          meta: 'Reading…',
          status: 'reading',
          progress: 0,
          outputUrl: null,
          outputName: '',
          outputSizeText: '',
          error: '',
        };
        this.items.push(rawItem);
        const item = this.items[this.items.length - 1];

        try {
          if (img) {
            const url = URL.createObjectURL(file);
            const bmp = await createImageBitmap(file);
            item.width = bmp.width;
            item.height = bmp.height;
            item.thumbnailUrl = url;
            item.meta = `${bmp.width}×${bmp.height} · Image · ${humanFileSize(file.size)}`;
            item.status = 'ready';
            bmp.close();
          } else {
            const meta = await readVideoMetadata(file);
            item.width = meta.width;
            item.height = meta.height;
            item.duration = meta.duration;
            const sampled = await sampleVideoFrames(meta.video, 1);
            item.thumbnailUrl = sampled.frames[0]?.thumbnailUrl || '';
            for (const b of sampled.calibrationBitmaps) b.close();
            meta.video.pause();
            meta.video.removeAttribute('src');
            URL.revokeObjectURL(meta.url);
            item.meta = `${meta.width}×${meta.height} · ${formatTime(meta.duration)} · ${humanFileSize(file.size)}`;
            item.status = 'ready';
          }
        } catch (err: any) {
          item.status = 'failed';
          item.error = err?.message || 'Unreadable file';
          item.meta = 'Cannot decode';
        }
      }
    },

    removeItem(id: number) {
      this.items = this.items.filter((i: BatchItem) => i.id !== id);
    },

    cancel() {
      this.cancelled = true;
      sendWorker({ cmd: 'cancel' });
    },

    async start() {
      const app = Alpine.store('app') as any;
      this.running = true;
      this.finished = false;
      this.cancelled = false;

      for (const item of this.items) {
        if (item.status === 'ready') item.status = 'queued';
      }

      const mult = this.scale === '4x' ? 4 : 2;
      for (const item of this.items) {
        if (this.cancelled) break;
        if (item.status !== 'queued') continue;

        item.status = 'processing';
        item.progress = 0;

        try {
          const maxDim = item.isImage ? 8192 : 3840;
          const targetMult = app.modelFamily === 'restore' ? 1 : mult;
          let targetW = Math.min(maxDim, Math.round(item.width * targetMult));
          let targetH = Math.min(maxDim, Math.round(item.height * targetMult));
          if (!item.isImage) {
            if (targetW % 2) targetW++;
            if (targetH % 2) targetH++;
          }

          const res = await new Promise<{ blob: Blob | null; size: number; ext: string }>((resolve, reject) => {
            pendingBatchResolve = resolve;
            pendingBatchReject = reject;

            if (item.isImage) {
              createImageBitmap(item.file).then((bmp) => {
                sendWorker(
                  {
                    cmd: 'processImage',
                    config: {
                      bitmap: bmp,
                      family: app.modelFamily,
                      size: app.modelSize,
                      style: app.sharpenStyle,
                      precision: app.precision,
                      targetWidth: targetW,
                      targetHeight: targetH,
                      twoPass4x: app.twoPass4x,
                      format: app.imageFormat,
                      jpegQuality: 0.95,
                    },
                  },
                  [bmp]
                );
              }).catch(reject);
            } else {
              sendWorker({
                cmd: 'processVideo',
                config: {
                  file: item.file,
                  family: app.modelFamily,
                  size: app.modelSize,
                  style: app.sharpenStyle,
                  precision: app.precision,
                  targetWidth: targetW,
                  targetHeight: targetH,
                  twoPass4x: app.twoPass4x,
                  codec: app.outputCodec,
                  container: app.outputContainer,
                  quality: app.encodingQuality,
                  livePreview: false, // Max GPU throughput in batch mode
                  srcWidth: item.width,
                  srcHeight: item.height,
                },
              });
            }
          });

          if (res.blob) {
            const base = item.name.replace(/\.[^.]+$/, '');
            item.outputName = `${base}-upscaled.${res.ext}`;
            item.outputUrl = URL.createObjectURL(res.blob);
            item.outputSizeText = humanFileSize(res.size);
          }
          item.progress = 100;
          item.status = 'done';
        } catch (err: any) {
          item.status = 'failed';
          item.error = err?.message || 'Processing failed';
        } finally {
          pendingBatchResolve = null;
          pendingBatchReject = null;
        }
      }

      this.running = false;
      this.finished = true;
    },

    downloadItem(id: number) {
      const item = this.items.find((i: BatchItem) => i.id === id);
      if (!item?.outputUrl) return;
      const a = document.createElement('a');
      a.href = item.outputUrl;
      a.download = item.outputName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    },

    downloadAll() {
      for (const item of this.items) {
        if (item.status === 'done' && item.outputUrl) {
          this.downloadItem(item.id);
        }
      }
    },
  };
}

function wireWorkerMessages(): void {
  worker.onmessage = async (event: MessageEvent<WorkerResponseMessage>) => {
    const msg = event.data;
    const app = Alpine.store('app') as any;
    const batch = Alpine.store('batch') as any;

    switch (msg.cmd) {
      case 'probeResult': {
        app.gpuInfo = msg.info;
        app.gpuBackend = msg.info.backend;

        if (msg.info.backend === 'webgpu') {
          const shortName = msg.info.adapterName.length > 26
            ? msg.info.adapterName.slice(0, 26) + '…'
            : msg.info.adapterName;
          app.gpuBadgeText = `${shortName} · ${msg.info.hasF16 ? 'f16' : 'f32'}`;
          app.gpuTooltip = `WebGPU High-Perf (${msg.info.adapterName}) | Max storage binding: ${Math.round(msg.info.maxStorageBufferBindingSize / 1048576)} MB | Tier 3`;
        } else if (msg.info.backend === 'webgl') {
          app.gpuBadgeText = 'WebGL2 Fallback';
          app.gpuTooltip = 'WebGPU unavailable — running @websr/webgl fallback';
          app.modelFamily = 'detail';
          app.modelSize = 'xl';
        } else {
          app.gpuBadgeText = 'No GPU backend';
          app.missingComponent = 'WebGPU / WebGL2';
          app.state = 'unsupported';
        }

        // Probe available codecs using hardware acceleration priority
        const codecMap = await probeSupportedCodecs(1920, 1080, 30);
        const supported = ALL_CODECS.filter((c) => Boolean(codecMap[c]));
        app.availableCodecs = supported.length > 0 ? supported : ['avc'];
        if (!app.availableCodecs.includes(app.outputCodec)) {
          app.outputCodec = app.availableCodecs[0];
        }
        break;
      }

      case 'calibrationDone':
        app.calibrationApplied = msg.applied;
        break;

      case 'previewReady':
        app.isPreviewRendering = false;
        app.previewElapsedMs = msg.elapsedMs;
        app.previewTileInfo = msg.tileInfo || '';
        updateMinimapCanvas(app);
        break;

      case 'tileProgress':
        app.imageUpscaleProgress = msg.percent;
        app.imageTileLabel = `Tile ${msg.done}/${msg.total}`;
        if (batch.running) {
          const current = batch.items.find((i: BatchItem) => i.status === 'processing');
          if (current) current.progress = msg.percent;
        }
        break;

      case 'progress':
        if (batch.running) {
          const current = batch.items.find((i: BatchItem) => i.status === 'processing');
          if (current) current.progress = msg.percent;
          return;
        }
        app.progress = msg.percent;
        app.fps = msg.fps;
        app.frameCount = msg.frameCount;
        app.totalFrames = msg.totalFrames;
        app.hwEncode = msg.hwEncode;
        app.hwDecode = msg.hwDecode;
        app.tileInfo = msg.tileInfo;
        app.activePrecision = msg.precision;
        if (msg.etaKey === 'wait') app.etaDisplay = 'Working out the time…';
        else if (msg.etaKey === 'done') app.etaDisplay = 'Almost done…';
        else if (msg.etaKey === 'soon') app.etaDisplay = `About ${msg.etaText} left`;
        else app.etaDisplay = `About ${msg.etaN} min left`;
        break;

      case 'paused':
        app.state = 'paused';
        break;

      case 'resumed':
        app.state = 'processing';
        break;

      case 'cancelled':
        if (pendingBatchReject) {
          pendingBatchReject(new Error('Cancelled'));
        } else {
          app.state = 'preview';
          app.requestPreviewRender();
        }
        break;

      case 'videoFinished':
        if (pendingBatchResolve) {
          pendingBatchResolve({ blob: msg.blob, size: msg.outputSize, ext: msg.container });
          return;
        }
        app.progress = 100;
        app.audioNotice = msg.audioDropped;
        app.decodeTailAt = msg.decodeTailAt;
        app.completeSummary = `· ${msg.width}×${msg.height} · ${msg.outputSize ? humanFileSize(msg.outputSize) + ' · ' : ''}${msg.elapsedSec.toFixed(1)}s (${msg.avgFps.toFixed(1)} fps)`;

        if (msg.blob) {
          if (activeOutputUrl) URL.revokeObjectURL(activeOutputUrl);
          activeOutputUrl = URL.createObjectURL(msg.blob);
          app.downloadUrl = activeOutputUrl;
          app.hasVideoBlob = true;
          app.savedToDiskDone = false;
          app.state = 'complete';
          await Alpine.nextTick();

          const origV = document.getElementById('original-video') as HTMLVideoElement | null;
          const upV = document.getElementById('upscaled-video') as HTMLVideoElement | null;
          const outer = document.getElementById('video-compare-outer');
          const box = getPreviewBoxSize();
          const disp = computeDisplayDimensions(msg.width, msg.height, Math.min(720, box.maxW), 440);
          if (outer) {
            outer.style.width = `${disp.width}px`;
            outer.style.height = `${disp.height}px`;
          }
          const vc = document.getElementById('video-compare');
          if (vc) {
            vc.style.width = `${disp.width}px`;
            vc.style.height = `${disp.height}px`;
          }
          if (origV && activeSourceUrl) {
            origV.src = activeSourceUrl;
            origV.load();
          }
          if (upV && activeOutputUrl) {
            upV.src = activeOutputUrl;
            upV.load();
          }
          mountVideoCompare();
        } else {
          app.downloadUrl = null;
          app.hasVideoBlob = false;
          app.savedToDiskDone = true;
          app.resultSaved = true;
          app.state = 'complete';
        }
        break;

      case 'imageFinished':
        if (pendingBatchResolve) {
          pendingBatchResolve({ blob: msg.blob, size: msg.outputSize, ext: msg.format === 'jpeg' ? 'jpg' : msg.format });
          return;
        }
        app.imageUpscaleProgress = null;
        if (activeOutputUrl) URL.revokeObjectURL(activeOutputUrl);
        activeOutputUrl = URL.createObjectURL(msg.blob);
        app.downloadUrl = activeOutputUrl;
        app.completeSummary = `· ${msg.width}×${msg.height} · ${humanFileSize(msg.outputSize)} · ${msg.elapsedSec.toFixed(2)}s`;
        app.state = 'complete';
        await Alpine.nextTick();
        app.triggerDownload();
        break;

      case 'error':
        if (pendingBatchReject) {
          pendingBatchReject(new Error(msg.message));
          return;
        }
        app.isPreviewRendering = false;
        app.imageUpscaleProgress = null;
        app.error = msg.message;
        app.state = 'error';
        break;
    }
  };
}

document.addEventListener('DOMContentLoaded', () => {
  Alpine.store('app', buildAppStore());
  Alpine.store('batch', buildBatchStore());
  Alpine.start();

  const app = Alpine.store('app') as any;
  if (!('VideoEncoder' in window) || !('VideoDecoder' in window)) {
    app.missingComponent = 'WebCodecs';
    app.state = 'unsupported';
    return;
  }

  wireWorkerMessages();
  sendWorker({ cmd: 'probe' });

  window.addEventListener('beforeunload', (e) => {
    if (app.state === 'processing' || app.state === 'paused' || (app.state === 'complete' && app.downloadUrl && !app.resultSaved)) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  window.addEventListener('resize', () => {
    if (app.state === 'preview' && app.srcWidth && app.srcHeight) {
      app.requestPreviewRender();
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      app.helpMenuOpen = false;
      app.helpModalTab = null;
      app.leaveModalOpen = false;
    }
    if (e.key === ' ' && app.state === 'complete' && !app.isImage && app.hasVideoBlob) {
      e.preventDefault();
      app.toggleVideoPlayback();
    }
  });

  // Ensure unused variable lint stays silent
  void activeFileHandle;
});

