import type { ReplayHighlightMarker } from './replayRecorder.js';

export type ReplaySpeedEasing = 'linear' | 'step';

export interface ReplaySpeedKeyframe {
  id: string;
  timeSec: number;
  speed: number;
  easing: ReplaySpeedEasing;
}

export interface ReplayCutRange {
  id: string;
  startSec: number;
  endSec: number;
}

export interface ReplayEditPlan {
  mode: 'fixed' | 'keyframes';
  fixedSpeed: number;
  trimStartSec: number;
  trimEndSec: number;
  keyframes: ReplaySpeedKeyframe[];
  cuts: ReplayCutRange[];
}

export interface ReplayTimeSegment {
  startSec: number;
  endSec: number;
}

export interface ReplayExportSample {
  outFrameIndex: number;
  outTimeSec: number;
  sourceTimeSec: number;
  speed: number;
  jumpedCut: boolean;
}

export interface ReplayExportSchedule {
  plan: ReplayEditPlan;
  fps: number;
  keptSegments: ReplayTimeSegment[];
  outputDurationSec: number;
  totalOutputFrames: number;
  samples: ReplayExportSample[];
}

export const MIN_EXPORT_SPEED = 0.1;
export const MAX_EXPORT_SPEED = 8.0;
const MIN_KEPT_SPAN_SEC = 0.05;

export function clampReplaySpeed(v: number): number {
  if (!Number.isFinite(v)) return 1.0;
  return Math.max(MIN_EXPORT_SPEED, Math.min(MAX_EXPORT_SPEED, v));
}

export function createDefaultEditPlan(totalSourceSec: number, fixedSpeed = 1): ReplayEditPlan {
  const safeTotal = Math.max(MIN_KEPT_SPAN_SEC, totalSourceSec);
  return {
    mode: 'fixed',
    fixedSpeed: clampReplaySpeed(fixedSpeed),
    trimStartSec: 0,
    trimEndSec: safeTotal,
    keyframes: [
      { id: 'kf_start', timeSec: 0, speed: 1, easing: 'linear' },
      { id: 'kf_end', timeSec: Number(safeTotal.toFixed(3)), speed: 1, easing: 'linear' },
    ],
    cuts: [],
  };
}

/** 根据首尾裁剪与删减区间，计算最终保留并按时间顺序拼接的源视频片段 */
export function computeKeptSegments(
  trimStartSec: number,
  trimEndSec: number,
  cuts: readonly ReplayCutRange[],
): ReplayTimeSegment[] {
  const start = Math.max(0, trimStartSec);
  const end = Math.max(start + MIN_KEPT_SPAN_SEC, trimEndSec);

  const normalizedCuts = cuts
    .map((c) => ({
      startSec: Math.max(start, Math.min(end, c.startSec)),
      endSec: Math.max(start, Math.min(end, c.endSec)),
    }))
    .filter((c) => c.endSec - c.startSec > 0.01)
    .sort((a, b) => a.startSec - b.startSec);

  const mergedCuts: Array<{ startSec: number; endSec: number }> = [];
  for (const c of normalizedCuts) {
    const prev = mergedCuts[mergedCuts.length - 1];
    if (prev && c.startSec <= prev.endSec + 1e-4) {
      prev.endSec = Math.max(prev.endSec, c.endSec);
    } else {
      mergedCuts.push({ ...c });
    }
  }

  const kept: ReplayTimeSegment[] = [];
  let cursor = start;
  for (const c of mergedCuts) {
    if (c.startSec - cursor > 0.01) {
      kept.push({ startSec: cursor, endSec: c.startSec });
    }
    cursor = Math.max(cursor, c.endSec);
  }
  if (end - cursor > 0.01) {
    kept.push({ startSec: cursor, endSec: end });
  }

  if (kept.length === 0) {
    kept.push({ startSec: start, endSec: Math.max(start + MIN_KEPT_SPAN_SEC, end) });
  }
  return kept;
}

export function normalizeEditPlan(plan: ReplayEditPlan, totalSourceSec: number): ReplayEditPlan {
  const safeTotal = Math.max(MIN_KEPT_SPAN_SEC, totalSourceSec);
  const rawStart = Number.isFinite(plan.trimStartSec) ? plan.trimStartSec : 0;
  const rawEnd = Number.isFinite(plan.trimEndSec) ? plan.trimEndSec : safeTotal;
  const trimStartSec = Math.max(0, Math.min(safeTotal - MIN_KEPT_SPAN_SEC, rawStart));
  const trimEndSec = Math.max(trimStartSec + MIN_KEPT_SPAN_SEC, Math.min(safeTotal, rawEnd));

  const keyframes = [...plan.keyframes]
    .filter((k) => Number.isFinite(k.timeSec) && Number.isFinite(k.speed))
    .map((k) => ({
      ...k,
      timeSec: Math.max(0, Math.min(safeTotal, k.timeSec)),
      speed: clampReplaySpeed(k.speed),
    }))
    .sort((a, b) => a.timeSec - b.timeSec);

  const cuts = plan.cuts
    .filter((c) => Number.isFinite(c.startSec) && Number.isFinite(c.endSec))
    .map((c) => {
      const a = Math.max(0, Math.min(safeTotal, c.startSec));
      const b = Math.max(0, Math.min(safeTotal, c.endSec));
      return {
        id: c.id,
        startSec: Math.min(a, b),
        endSec: Math.max(a, b),
      };
    })
    .filter((c) => c.endSec - c.startSec > 0.01)
    .sort((a, b) => a.startSec - b.startSec);

  return {
    mode: plan.mode,
    fixedSpeed: clampReplaySpeed(plan.fixedSpeed),
    trimStartSec,
    trimEndSec,
    keyframes,
    cuts,
  };
}

/** 计算给定源时间戳处的播放倍率 */
export function evaluateSpeedAt(plan: ReplayEditPlan, sourceTimeSec: number): number {
  if (plan.mode === 'fixed') {
    return clampReplaySpeed(plan.fixedSpeed);
  }
  const kfs = plan.keyframes;
  if (kfs.length === 0) return clampReplaySpeed(plan.fixedSpeed);
  if (sourceTimeSec <= kfs[0]!.timeSec) return clampReplaySpeed(kfs[0]!.speed);
  const last = kfs[kfs.length - 1]!;
  if (sourceTimeSec >= last.timeSec) return clampReplaySpeed(last.speed);

  let lo = 0;
  let hi = kfs.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (kfs[mid]!.timeSec <= sourceTimeSec) lo = mid;
    else hi = mid;
  }
  const a = kfs[lo]!;
  const b = kfs[lo + 1]!;
  if (a.easing === 'step' || b.timeSec - a.timeSec <= 1e-5) {
    return clampReplaySpeed(a.speed);
  }
  const u = Math.max(0, Math.min(1, (sourceTimeSec - a.timeSec) / (b.timeSec - a.timeSec)));
  return clampReplaySpeed(a.speed + (b.speed - a.speed) * u);
}

/** 根据录制的破势/残影/终结标记自动生成高光慢镜关键帧 */
export function buildPresetHighlightKeyframes(
  markers: readonly ReplayHighlightMarker[],
  totalSourceSec: number,
): ReplaySpeedKeyframe[] {
  const safeTotal = Math.max(MIN_KEPT_SPAN_SEC, totalSourceSec);
  const priorityMarkers = markers
    .filter((m) => m.kind === 'convergence' || m.kind === 'ko' || m.kind === 'echo')
    .sort((a, b) => a.timeSec - b.timeSec);

  if (priorityMarkers.length === 0) {
    return [
      { id: 'kf_0', timeSec: 0, speed: 1, easing: 'linear' },
      { id: 'kf_1', timeSec: Number(safeTotal.toFixed(3)), speed: 1, easing: 'linear' },
    ];
  }

  // 合并间隔小于 0.75s 的高光时刻，形成干净的慢放弧线
  const clusters: Array<{ startSec: number; endSec: number; slowSpeed: number }> = [];
  for (const m of priorityMarkers) {
    const pre = m.kind === 'ko' ? 0.22 : 0.16;
    const post = m.kind === 'ko' ? 0.45 : 0.28;
    const speed = m.kind === 'echo' ? 0.4 : 0.25;
    const s = Math.max(0, m.timeSec - pre);
    const e = Math.min(safeTotal, m.timeSec + post);
    const prev = clusters[clusters.length - 1];
    if (prev && s <= prev.endSec + 0.35) {
      prev.endSec = Math.max(prev.endSec, e);
      prev.slowSpeed = Math.min(prev.slowSpeed, speed);
    } else {
      clusters.push({ startSec: s, endSec: e, slowSpeed: speed });
    }
  }

  const result: ReplaySpeedKeyframe[] = [];
  let seq = 0;
  const pushPoint = (t: number, speed: number): void => {
    const clampedT = Number(Math.max(0, Math.min(safeTotal, t)).toFixed(3));
    const prev = result[result.length - 1];
    if (prev && Math.abs(prev.timeSec - clampedT) < 0.02) {
      prev.speed = Math.min(prev.speed, speed);
      return;
    }
    result.push({
      id: `kf_auto_${seq++}`,
      timeSec: clampedT,
      speed,
      easing: 'linear',
    });
  };

  pushPoint(0, 1.0);
  for (const cl of clusters) {
    const rampIn = Math.max(0, cl.startSec - 0.12);
    const rampOut = Math.min(safeTotal, cl.endSec + 0.16);
    if (rampIn > 0.03) pushPoint(rampIn, 1.0);
    pushPoint(cl.startSec, cl.slowSpeed);
    pushPoint(cl.endSec, cl.slowSpeed);
    if (rampOut < safeTotal - 0.03) pushPoint(rampOut, 1.0);
  }
  pushPoint(safeTotal, 1.0);
  return result;
}

interface CurveSample {
  outTimeSec: number;
  sourceTimeSec: number;
  speed: number;
  segmentIndex: number;
}

/** 将编辑计划积分展开为严格等间隔 (fps=60) 的导出采样帧序列 */
export function buildReplayExportSchedule(
  rawPlan: ReplayEditPlan,
  totalSourceSec: number,
  fps = 60,
): ReplayExportSchedule {
  const plan = normalizeEditPlan(rawPlan, totalSourceSec);
  const keptSegments = computeKeptSegments(plan.trimStartSec, plan.trimEndSec, plan.cuts);
  const safeFps = Math.max(1, Math.round(fps));

  const curve: CurveSample[] = [];
  let accumOutSec = 0;

  for (let segIdx = 0; segIdx < keptSegments.length; segIdx++) {
    const seg = keptSegments[segIdx]!;
    const segLen = Math.max(1e-4, seg.endSec - seg.startSec);
    const stepCount = Math.max(2, Math.ceil(segLen / 0.002));
    const ds = segLen / stepCount;

    let s = seg.startSec;
    let speedPrev = evaluateSpeedAt(plan, s);
    curve.push({ outTimeSec: accumOutSec, sourceTimeSec: s, speed: speedPrev, segmentIndex: segIdx });

    for (let i = 1; i <= stepCount; i++) {
      const nextS = i === stepCount ? seg.endSec : seg.startSec + i * ds;
      const midSpeed = evaluateSpeedAt(plan, (s + nextS) * 0.5);
      const nextSpeed = evaluateSpeedAt(plan, nextS);
      accumOutSec += (nextS - s) / Math.max(MIN_EXPORT_SPEED, midSpeed);
      s = nextS;
      curve.push({ outTimeSec: accumOutSec, sourceTimeSec: s, speed: nextSpeed, segmentIndex: segIdx });
      speedPrev = nextSpeed;
    }
    void speedPrev;
  }

  const outputDurationSec = accumOutSec;
  const totalOutputFrames = Math.max(1, Math.round(outputDurationSec * safeFps));
  const samples: ReplayExportSample[] = [];

  let cursor = 0;
  let prevSegIndex = 0;
  for (let frameIdx = 0; frameIdx < totalOutputFrames; frameIdx++) {
    const outTimeSec = frameIdx / safeFps;
    while (cursor + 1 < curve.length && curve[cursor + 1]!.outTimeSec < outTimeSec) {
      cursor++;
    }
    const a = curve[cursor]!;
    const b = curve[Math.min(curve.length - 1, cursor + 1)]!;

    let sourceTimeSec = a.sourceTimeSec;
    let speed = a.speed;
    let segIndex = a.segmentIndex;

    if (b.segmentIndex === a.segmentIndex && b.outTimeSec - a.outTimeSec > 1e-7) {
      const u = Math.max(0, Math.min(1, (outTimeSec - a.outTimeSec) / (b.outTimeSec - a.outTimeSec)));
      sourceTimeSec = a.sourceTimeSec + (b.sourceTimeSec - a.sourceTimeSec) * u;
      speed = a.speed + (b.speed - a.speed) * u;
    } else if (outTimeSec >= b.outTimeSec) {
      sourceTimeSec = b.sourceTimeSec;
      speed = b.speed;
      segIndex = b.segmentIndex;
    }

    const jumpedCut = frameIdx > 0 && segIndex !== prevSegIndex;
    prevSegIndex = segIndex;
    samples.push({
      outFrameIndex: frameIdx,
      outTimeSec,
      sourceTimeSec,
      speed,
      jumpedCut,
    });
  }

  return {
    plan,
    fps: safeFps,
    keptSegments,
    outputDurationSec,
    totalOutputFrames,
    samples,
  };
}
