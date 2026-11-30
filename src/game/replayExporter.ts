import type { PlayerPointerState } from '../arena/playerController.js';
import type { ArenaRenderer } from '../render/arenaRenderer.js';
import type { GameHudCanvas } from './hudCanvas.js';
import { Mp4Muxer, type H264BitstreamFormat, type Mp4ColorSpaceConfig } from './mp4Muxer.js';
import type { MatchReplayController } from './replayRecorder.js';
import { buildReplayExportSchedule, type ReplayEditPlan } from './replayTimeline.js';

export type ReplayExportResolutionPreset = '1080p' | '720p' | 'viewport' | 'portrait_1080' | '1440p';
export type ReplayExportFps = 60 | 30;
export type ReplayExportQuality = 'high' | 'balanced' | 'compact';

export type ReplayExportStage = 'preparing' | 'rendering' | 'muxing' | 'done';

export interface ReplayExportProgress {
  stage: ReplayExportStage;
  doneFrames: number;
  totalFrames: number;
  stageText: string;
  elapsedMs: number;
  etaMs: number | null;
  encodeFps: number;
  encoderLabel: string;
}

export interface ReplayExportOptions {
  plan: ReplayEditPlan;
  fps?: ReplayExportFps;
  resolutionPreset: ReplayExportResolutionPreset;
  quality?: ReplayExportQuality;
  includeHud: boolean;
  filenamePrefix?: string;
  onProgress?: (progress: ReplayExportProgress) => void;
  signal?: AbortSignal;
}

export interface ReplayExportResult {
  blob: Blob;
  filename: string;
  mimeType: string;
  durationSec: number;
  totalFrames: number;
  fps: number;
  width: number;
  height: number;
  bitrate: number;
  fileSizeBytes: number;
  elapsedMs: number;
  encoderLabel: string;
  usedWebCodecs: boolean;
}

export interface Mp4EncoderCapability {
  supported: boolean;
  backend: 'webcodecs' | 'mediarecorder' | 'none';
  label: string;
  codec?: string;
  mimeType?: string;
  bitstreamFormat?: H264BitstreamFormat;
  hardwareAcceleration?: HardwareAcceleration;
  bitrate: number;
  reason?: string;
}

const HIDDEN_POINTER: PlayerPointerState = {
  screenX: 0,
  screenY: 0,
  hasPointer: false,
  groundX: 0,
  groundZ: 0,
};

/** 将导出分辨率预设解析为 H.264 YUV420 所需的严格偶数宽高 */
export function resolveExportDimensions(
  preset: ReplayExportResolutionPreset,
  viewportW: number,
  viewportH: number,
): { width: number; height: number } {
  let w = viewportW;
  let h = viewportH;
  switch (preset) {
    case '1080p':
      w = 1920;
      h = 1080;
      break;
    case '720p':
      w = 1280;
      h = 720;
      break;
    case 'portrait_1080':
      w = 1080;
      h = 1920;
      break;
    case '1440p':
      w = 2560;
      h = 1440;
      break;
    case 'viewport':
    default:
      w = viewportW;
      h = viewportH;
      break;
  }
  const evenW = Math.max(320, Math.floor(w) & ~1);
  const evenH = Math.max(240, Math.floor(h) & ~1);
  return { width: evenW, height: evenH };
}

/** 按分辨率、帧率与画质档位计算推荐 H.264 目标码率 (bps) */
export function computeTargetBitrate(
  width: number,
  height: number,
  fps: number,
  quality: ReplayExportQuality = 'balanced',
): number {
  const bpp = quality === 'high' ? 0.145 : quality === 'compact' ? 0.055 : 0.095;
  const raw = Math.round(width * height * Math.max(1, fps) * bpp);
  const rounded = Math.round(raw / 100_000) * 100_000;
  return Math.max(1_500_000, Math.min(32_000_000, rounded));
}

/** 估算导出 MP4 文件大小 (MB) */
export function estimateMp4SizeMB(durationSec: number, bitrateBps: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0 || !Number.isFinite(bitrateBps) || bitrateBps <= 0) {
    return 0.1;
  }
  const bytes = (durationSec * bitrateBps) / 8;
  // 留出少量容器元数据与关键帧余量
  return Math.max(0.1, (bytes * 1.03) / (1024 * 1024));
}

export function formatExportFilename(params: {
  width: number;
  height: number;
  fps: number;
  prefix?: string;
  now?: Date;
}): string {
  const now = params.now ?? new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const rawPrefix = (params.prefix ?? 'octagon-replay').trim().replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-');
  const safePrefix = rawPrefix.length > 0 ? rawPrefix : 'octagon-replay';
  return `${safePrefix}-${params.width}x${params.height}-${params.fps}fps-${stamp}.mp4`;
}

function selectH264CodecCandidates(width: number, height: number, fps: number): Array<{ codec: string; profileName: string }> {
  const macroblocks = Math.ceil(width / 16) * Math.ceil(height / 16);
  const mbPerSec = macroblocks * fps;

  // H.264 Level 阶梯：高分辨率/高帧率优先选择 Level 5.1 / 4.2，避免低 Level 拒绝 1080p60+
  if (macroblocks > 8704 || mbPerSec > 522_240) {
    return [
      { codec: 'avc1.640034', profileName: 'H.264 High L5.2' },
      { codec: 'avc1.640033', profileName: 'H.264 High L5.1' },
      { codec: 'avc1.4d4033', profileName: 'H.264 Main L5.1' },
      { codec: 'avc1.42e033', profileName: 'H.264 Baseline L5.1' },
    ];
  }
  if (macroblocks > 3600 || mbPerSec > 245_760) {
    return [
      { codec: 'avc1.64002a', profileName: 'H.264 High L4.2' },
      { codec: 'avc1.640033', profileName: 'H.264 High L5.1' },
      { codec: 'avc1.4d402a', profileName: 'H.264 Main L4.2' },
      { codec: 'avc1.42e02a', profileName: 'H.264 Baseline L4.2' },
      { codec: 'avc1.42002a', profileName: 'H.264 Baseline L4.2' },
    ];
  }
  return [
    { codec: 'avc1.640028', profileName: 'H.264 High L4.0' },
    { codec: 'avc1.64002a', profileName: 'H.264 High L4.2' },
    { codec: 'avc1.4d4028', profileName: 'H.264 Main L4.0' },
    { codec: 'avc1.42e028', profileName: 'H.264 Baseline L4.0' },
    { codec: 'avc1.42001f', profileName: 'H.264 Baseline L3.1' },
  ];
}

function selectSupportedMediaRecorderMp4Mime(): string | null {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return null;
  }
  const candidates = [
    'video/mp4;codecs=avc1.64002a',
    'video/mp4;codecs=avc1.4d402a',
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4;codecs=avc1',
    'video/mp4',
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    } catch {
      // 忽略个别浏览器抛出异常
    }
  }
  return null;
}

/** 探测当前浏览器可用的 MP4 (H.264) 编码能力（优先 WebCodecs 精确离线编码，次选 MediaRecorder MP4） */
export async function detectMp4ExportCapability(
  width: number,
  height: number,
  fps: number,
  quality: ReplayExportQuality = 'balanced',
): Promise<Mp4EncoderCapability> {
  const evenW = Math.max(320, Math.floor(width) & ~1);
  const evenH = Math.max(240, Math.floor(height) & ~1);
  const safeFps = Math.max(1, Math.round(fps));
  const bitrate = computeTargetBitrate(evenW, evenH, safeFps, quality);

  if (typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined') {
    const codecCandidates = selectH264CodecCandidates(evenW, evenH, safeFps);
    const formatPlans: Array<{
      avcFormat: 'avc' | 'annexb';
      accel: HardwareAcceleration;
      accelTag: string;
    }> = [
      { avcFormat: 'avc', accel: 'no-preference', accelTag: 'WebCodecs' },
      { avcFormat: 'avc', accel: 'prefer-hardware', accelTag: 'WebCodecs 硬件加速' },
      { avcFormat: 'avc', accel: 'prefer-software', accelTag: 'WebCodecs 软件编码' },
      { avcFormat: 'annexb', accel: 'no-preference', accelTag: 'WebCodecs Annex-B' },
      { avcFormat: 'annexb', accel: 'prefer-software', accelTag: 'WebCodecs 软件 Annex-B' },
    ];

    for (const plan of formatPlans) {
      for (const cand of codecCandidates) {
        const config: VideoEncoderConfig = {
          codec: cand.codec,
          width: evenW,
          height: evenH,
          bitrate,
          framerate: safeFps,
          hardwareAcceleration: plan.accel,
          avc: { format: plan.avcFormat },
        };
        try {
          const res = await VideoEncoder.isConfigSupported(config);
          if (res.supported) {
            return {
              supported: true,
              backend: 'webcodecs',
              label: `${cand.profileName} (${plan.accelTag})`,
              codec: cand.codec,
              mimeType: 'video/mp4',
              bitstreamFormat: plan.avcFormat,
              hardwareAcceleration: plan.accel,
              bitrate,
            };
          }
        } catch {
          // 忽略单个配置探测错误，继续尝试下一个 H.264 Profile / Format
        }
      }
    }
  }

  const recorderMime = selectSupportedMediaRecorderMp4Mime();
  if (recorderMime) {
    return {
      supported: true,
      backend: 'mediarecorder',
      label: 'MediaRecorder 原生 MP4',
      mimeType: recorderMime,
      bitrate,
    };
  }

  return {
    supported: false,
    backend: 'none',
    label: '当前浏览器不支持 H.264 MP4 编码',
    bitrate,
    reason: '当前浏览器既未启用 WebCodecs H.264 编码器，也不支持 MediaRecorder MP4 录制；建议使用新版 Chrome / Edge / Safari。',
  };
}

function drawComposedFrame(params: {
  compositeCtx: CanvasRenderingContext2D;
  width: number;
  height: number;
  renderer: ArenaRenderer;
  hud: GameHudCanvas;
  replay: MatchReplayController;
  sourceTimeSec: number;
  sourceStepDt: number;
  jumpedCut: boolean;
  isFirstFrame: boolean;
  includeHud: boolean;
}): void {
  const {
    compositeCtx,
    width,
    height,
    renderer,
    hud,
    replay,
    sourceTimeSec,
    sourceStepDt,
    jumpedCut,
    isFirstFrame,
    includeHud,
  } = params;

  if (isFirstFrame || jumpedCut) {
    renderer.snapForCut(isFirstFrame);
  }

  const sampled = replay.sampleAtTime(sourceTimeSec, jumpedCut || isFirstFrame ? 1.0 : sourceStepDt, jumpedCut || isFirstFrame);
  if (!sampled) return;

  const { frame, renderDt } = sampled;
  const fxDt = frame.bulletTimeActive ? renderDt * frame.timeScale : renderDt;

  renderer.render(frame, renderDt, fxDt);

  compositeCtx.fillStyle = '#0c111d';
  compositeCtx.fillRect(0, 0, width, height);
  compositeCtx.drawImage(renderer.renderer.domElement, 0, 0, width, height);

  if (includeHud) {
    hud.render(
      frame,
      HIDDEN_POINTER,
      (x, y, z) => renderer.worldToScreen(x, y, z),
      renderDt,
      undefined,
      0,
      fxDt,
      undefined,
      { exportCleanHud: true },
    );
    compositeCtx.drawImage(hud.getCanvasElement(), 0, 0, width, height);
  }
}

async function waitForEncoderQueueDrain(
  encoder: VideoEncoder,
  targetQueueSize: number,
  signal?: AbortSignal,
): Promise<void> {
  while (encoder.state === 'configured' && encoder.encodeQueueSize > targetQueueSize) {
    if (signal?.aborted) {
      throw new DOMException('用户取消了 MP4 导出', 'AbortError');
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = (): void => {
        if (settled) return;
        settled = true;
        encoder.ondequeue = null;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, 16);
      encoder.ondequeue = done;
    });
  }
}

/**
 * 离线逐帧导出标准 MP4 (H.264 / ISO BMFF FastStart) 视频。
 * - 全程离线高精度亚帧采样，与实时帧率完全解耦，零掉帧；
 * - 优先使用 WebCodecs H.264 编码 + 自研 ISO BMFF FastStart MP4 封装；
 * - 自动隔离并无损恢复 3D 渲染器相机、环境色与视口分辨率。
 */
export async function exportReplayVideo(params: {
  replay: MatchReplayController;
  renderer: ArenaRenderer;
  hud: GameHudCanvas;
  viewportWidth: number;
  viewportHeight: number;
  options: ReplayExportOptions;
}): Promise<ReplayExportResult> {
  const { replay, renderer, hud, viewportWidth, viewportHeight, options } = params;
  const fps: ReplayExportFps = options.fps === 30 ? 30 : 60;
  const quality: ReplayExportQuality = options.quality ?? 'balanced';
  const totalSourceSec = replay.getRecordedDurationSec();
  if (!replay.canReplay() || totalSourceSec <= 0.01) {
    throw new Error('当前没有足够的战斗回放录像可供导出');
  }

  const startTimeMs = performance.now();
  const schedule = buildReplayExportSchedule(options.plan, totalSourceSec, fps);
  const { width, height } = resolveExportDimensions(options.resolutionPreset, viewportWidth, viewportHeight);

  options.onProgress?.({
    stage: 'preparing',
    doneFrames: 0,
    totalFrames: schedule.totalOutputFrames,
    stageText: '正在检测本机 H.264 MP4 编码器...',
    elapsedMs: 0,
    etaMs: null,
    encodeFps: 0,
    encoderLabel: '探测中...',
  });

  const capability = await detectMp4ExportCapability(width, height, fps, quality);
  if (!capability.supported) {
    throw new Error(capability.reason ?? '当前浏览器不支持 H.264 MP4 导出');
  }

  const compositeCanvas = document.createElement('canvas');
  compositeCanvas.width = width;
  compositeCanvas.height = height;
  const compositeCtx = compositeCanvas.getContext('2d', { alpha: false });
  if (!compositeCtx) {
    throw new Error('无法创建 2D 合成画布');
  }

  const savedVisualState = renderer.captureVisualState();
  renderer.resize(width, height, 1);
  if (options.includeHud) {
    hud.resize(width, height, 1);
  }

  try {
    if (capability.backend === 'webcodecs') {
      return await exportMp4WithWebCodecs({
        compositeCanvas,
        compositeCtx,
        width,
        height,
        fps,
        schedule,
        capability,
        renderer,
        hud,
        replay,
        includeHud: options.includeHud,
        filenamePrefix: options.filenamePrefix,
        startTimeMs,
        onProgress: options.onProgress,
        signal: options.signal,
      });
    }

    return await exportMp4WithMediaRecorder({
      compositeCanvas,
      compositeCtx,
      width,
      height,
      fps,
      schedule,
      capability,
      renderer,
      hud,
      replay,
      includeHud: options.includeHud,
      filenamePrefix: options.filenamePrefix,
      startTimeMs,
      onProgress: options.onProgress,
      signal: options.signal,
    });
  } finally {
    renderer.resize(viewportWidth, viewportHeight);
    hud.resize(viewportWidth, viewportHeight);
    renderer.restoreVisualState(savedVisualState);
  }
}

async function exportMp4WithWebCodecs(params: {
  compositeCanvas: HTMLCanvasElement;
  compositeCtx: CanvasRenderingContext2D;
  width: number;
  height: number;
  fps: ReplayExportFps;
  schedule: ReturnType<typeof buildReplayExportSchedule>;
  capability: Mp4EncoderCapability;
  renderer: ArenaRenderer;
  hud: GameHudCanvas;
  replay: MatchReplayController;
  includeHud: boolean;
  filenamePrefix?: string;
  startTimeMs: number;
  onProgress?: ReplayExportOptions['onProgress'];
  signal?: AbortSignal;
}): Promise<ReplayExportResult> {
  const {
    compositeCanvas,
    compositeCtx,
    width,
    height,
    fps,
    schedule,
    capability,
    renderer,
    hud,
    replay,
    includeHud,
    filenamePrefix,
    startTimeMs,
    onProgress,
    signal,
  } = params;

  const muxer = new Mp4Muxer({
    width,
    height,
    fps,
    bitstreamFormat: capability.bitstreamFormat ?? 'auto',
    colorSpace: {
      primaries: 'bt709',
      transfer: 'bt709',
      matrix: 'bt709',
      fullRange: false,
    },
  });

  let encoderError: Error | null = null;
  const frameDurationUs = Math.round(1_000_000 / fps);
  const keyFrameInterval = fps * 2;

  const encoder = new VideoEncoder({
    output: (chunk, metadata) => {
      const buf = new Uint8Array(chunk.byteLength);
      chunk.copyTo(buf);

      const decCfg = metadata?.decoderConfig;
      const cs = decCfg?.colorSpace;
      const colorSpace: Mp4ColorSpaceConfig | undefined = cs
        ? {
            primaries: cs.primaries ?? null,
            transfer: cs.transfer ?? null,
            matrix: cs.matrix ?? null,
            fullRange: cs.fullRange ?? null,
          }
        : undefined;

      muxer.addVideoChunk(
        buf,
        chunk.timestamp,
        chunk.type === 'key',
        chunk.duration ?? frameDurationUs,
        decCfg
          ? {
              decoderConfig: {
                description: decCfg.description ?? null,
                colorSpace,
              },
            }
          : undefined,
      );
    },
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });

  encoder.configure({
    codec: capability.codec!,
    width,
    height,
    bitrate: capability.bitrate,
    framerate: fps,
    hardwareAcceleration: capability.hardwareAcceleration ?? 'no-preference',
    avc: { format: capability.bitstreamFormat === 'annexb' ? 'annexb' : 'avc' },
  });

  const total = schedule.samples.length;
  let prevSourceT = schedule.samples[0]?.sourceTimeSec ?? 0;
  let lastProgressYieldMs = performance.now();

  try {
    for (let i = 0; i < total; i++) {
      if (signal?.aborted) {
        throw new DOMException('用户取消了 MP4 导出', 'AbortError');
      }
      if (encoderError) throw encoderError;

      if (encoder.encodeQueueSize >= 8) {
        await waitForEncoderQueueDrain(encoder, 4, signal);
        if (encoderError) throw encoderError;
      }

      const s = schedule.samples[i]!;
      const isFirstFrame = i === 0;
      const sourceStepDt = isFirstFrame || s.jumpedCut ? 1 / fps : Math.max(0.0005, s.sourceTimeSec - prevSourceT);
      prevSourceT = s.sourceTimeSec;

      drawComposedFrame({
        compositeCtx,
        width,
        height,
        renderer,
        hud,
        replay,
        sourceTimeSec: s.sourceTimeSec,
        sourceStepDt,
        jumpedCut: s.jumpedCut,
        isFirstFrame,
        includeHud,
      });

      const timestampUs = Math.round((i * 1_000_000) / fps);
      const vf = new VideoFrame(compositeCanvas, {
        timestamp: timestampUs,
        duration: frameDurationUs,
      });

      const forceKeyFrame = isFirstFrame || s.jumpedCut || i % keyFrameInterval === 0;
      try {
        encoder.encode(vf, { keyFrame: forceKeyFrame });
      } finally {
        vf.close();
      }

      const now = performance.now();
      if (i === total - 1 || now - lastProgressYieldMs >= 45 || i % 6 === 0) {
        lastProgressYieldMs = now;
        const elapsedMs = Math.max(1, now - startTimeMs);
        const done = i + 1;
        const encodeFps = (done / elapsedMs) * 1000;
        const etaMs = done > 2 ? ((total - done) / Math.max(0.1, encodeFps)) * 1000 : null;
        onProgress?.({
          stage: 'rendering',
          doneFrames: done,
          totalFrames: total,
          stageText: `正在渲染编码第 ${done} / ${total} 帧`,
          elapsedMs,
          etaMs,
          encodeFps,
          encoderLabel: capability.label,
        });
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    if (signal?.aborted) {
      throw new DOMException('用户取消了 MP4 导出', 'AbortError');
    }

    onProgress?.({
      stage: 'muxing',
      doneFrames: total,
      totalFrames: total,
      stageText: '正在封装 FastStart MP4 容器...',
      elapsedMs: performance.now() - startTimeMs,
      etaMs: 0,
      encodeFps: (total / Math.max(1, performance.now() - startTimeMs)) * 1000,
      encoderLabel: capability.label,
    });

    await encoder.flush();
    if (encoderError) throw encoderError;
  } finally {
    if (encoder.state !== 'closed') {
      encoder.close();
    }
  }

  const blob = muxer.finalizeToBlob();
  const elapsedMs = performance.now() - startTimeMs;
  const filename = formatExportFilename({ width, height, fps, prefix: filenamePrefix });

  onProgress?.({
    stage: 'done',
    doneFrames: total,
    totalFrames: total,
    stageText: 'MP4 导出完成',
    elapsedMs,
    etaMs: 0,
    encodeFps: (total / Math.max(1, elapsedMs)) * 1000,
    encoderLabel: capability.label,
  });

  return {
    blob,
    filename,
    mimeType: 'video/mp4',
    durationSec: schedule.outputDurationSec,
    totalFrames: total,
    fps,
    width,
    height,
    bitrate: capability.bitrate,
    fileSizeBytes: blob.size,
    elapsedMs,
    encoderLabel: capability.label,
    usedWebCodecs: true,
  };
}

async function exportMp4WithMediaRecorder(params: {
  compositeCanvas: HTMLCanvasElement;
  compositeCtx: CanvasRenderingContext2D;
  width: number;
  height: number;
  fps: ReplayExportFps;
  schedule: ReturnType<typeof buildReplayExportSchedule>;
  capability: Mp4EncoderCapability;
  renderer: ArenaRenderer;
  hud: GameHudCanvas;
  replay: MatchReplayController;
  includeHud: boolean;
  filenamePrefix?: string;
  startTimeMs: number;
  onProgress?: ReplayExportOptions['onProgress'];
  signal?: AbortSignal;
}): Promise<ReplayExportResult> {
  const {
    compositeCanvas,
    compositeCtx,
    width,
    height,
    fps,
    schedule,
    capability,
    renderer,
    hud,
    replay,
    includeHud,
    filenamePrefix,
    startTimeMs,
    onProgress,
    signal,
  } = params;

  if (typeof compositeCanvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
    throw new Error('当前浏览器不支持 MediaRecorder MP4 录制');
  }

  const mimeType = capability.mimeType ?? 'video/mp4';
  const stream = compositeCanvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as (MediaStreamTrack & { requestFrame?: () => void }) | undefined;

  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: capability.bitrate,
  });

  const recordedBlobs: Blob[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data.size > 0) recordedBlobs.push(ev.data);
  };

  const stopPromise = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(recordedBlobs, { type: 'video/mp4' }));
    recorder.onerror = () => reject(new Error('MediaRecorder MP4 录制失败'));
  });

  recorder.start();
  const total = schedule.samples.length;
  const intervalMs = 1000 / fps;
  let prevSourceT = schedule.samples[0]?.sourceTimeSec ?? 0;

  try {
    for (let i = 0; i < total; i++) {
      if (signal?.aborted) {
        throw new DOMException('用户取消了 MP4 导出', 'AbortError');
      }
      const s = schedule.samples[i]!;
      const isFirstFrame = i === 0;
      const sourceStepDt = isFirstFrame || s.jumpedCut ? 1 / fps : Math.max(0.0005, s.sourceTimeSec - prevSourceT);
      prevSourceT = s.sourceTimeSec;

      drawComposedFrame({
        compositeCtx,
        width,
        height,
        renderer,
        hud,
        replay,
        sourceTimeSec: s.sourceTimeSec,
        sourceStepDt,
        jumpedCut: s.jumpedCut,
        isFirstFrame,
        includeHud,
      });

      track?.requestFrame?.();
      const elapsedMs = Math.max(1, performance.now() - startTimeMs);
      const done = i + 1;
      const encodeFps = (done / elapsedMs) * 1000;
      onProgress?.({
        stage: 'rendering',
        doneFrames: done,
        totalFrames: total,
        stageText: `正在兼容录制 MP4 第 ${done} / ${total} 帧`,
        elapsedMs,
        etaMs: ((total - done) / Math.max(0.1, encodeFps)) * 1000,
        encodeFps,
        encoderLabel: capability.label,
      });
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  } finally {
    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    for (const t of stream.getTracks()) t.stop();
  }

  const blob = await stopPromise;
  const elapsedMs = performance.now() - startTimeMs;
  const filename = formatExportFilename({ width, height, fps, prefix: filenamePrefix });

  onProgress?.({
    stage: 'done',
    doneFrames: total,
    totalFrames: total,
    stageText: 'MP4 导出完成',
    elapsedMs,
    etaMs: 0,
    encodeFps: (total / Math.max(1, elapsedMs)) * 1000,
    encoderLabel: capability.label,
  });

  return {
    blob,
    filename,
    mimeType: 'video/mp4',
    durationSec: schedule.outputDurationSec,
    totalFrames: total,
    fps,
    width,
    height,
    bitrate: capability.bitrate,
    fileSizeBytes: blob.size,
    elapsedMs,
    encoderLabel: capability.label,
    usedWebCodecs: false,
  };
}
