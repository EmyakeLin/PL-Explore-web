import { actorAttackPose, attackHeadYaw } from '../arena/attackPose.js';
import * as THREE from 'three';
import type { ArenaFrameOutput } from '../arena/arenaWorld.js';
import type { EchoFlashInstance, FighterSnapshot, ProjectileSnapshot } from '../arena/types.js';
import type { KinematicFrame } from '../render/swingRig.js';
import { isVectorAttack, vectorActorFrame } from '../arena/vectorDualsMotion.js';
import {
  computeKeptSegments,
  evaluateSpeedAt,
  normalizeEditPlan,
  type ReplayEditPlan,
} from './replayTimeline.js';

export type ReplaySpeedOption = 0.25 | 0.5 | 1 | 2;

export interface ReplayHighlightMarker {
  frameIndex: number;
  timeSec: number;
  kind: 'echo' | 'convergence' | 'ko';
  colorHex: string;
}

export interface ReplayFrameSample {
  frame: ArenaFrameOutput;
  rawDt: number;
  realTimeSec: number;
}

export interface ReplayViewState {
  active: boolean;
  paused: boolean;
  speed: ReplaySpeedOption;
  currentTimeSec: number;
  totalTimeSec: number;
  frameIndex: number;
  totalFrames: number;
  markers: readonly ReplayHighlightMarker[];
}

function lerpNum(a: number, b: number, u: number): number {
  return a + (b - a) * u;
}

function lerpAngleShortest(a: number, b: number, u: number): number {
  let diff = b - a;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * u;
}

const _posA = new THREE.Vector3();
const _quatA = new THREE.Quaternion();
const _scaleA = new THREE.Vector3();
const _posB = new THREE.Vector3();
const _quatB = new THREE.Quaternion();
const _scaleB = new THREE.Vector3();

function lerpMatrix4(a: THREE.Matrix4, b: THREE.Matrix4, u: number): THREE.Matrix4 {
  a.decompose(_posA, _quatA, _scaleA);
  b.decompose(_posB, _quatB, _scaleB);
  _posA.lerp(_posB, u);
  _quatA.slerp(_quatB, u);
  _scaleA.lerp(_scaleB, u);
  return new THREE.Matrix4().compose(_posA, _quatA, _scaleA);
}

function interpolateFighterSnapshot(a: FighterSnapshot, b: FighterSnapshot, u: number): FighterSnapshot {
  const sameAttack =
    a.state === 'attack' &&
    b.state === 'attack' &&
    a.activeMove !== null &&
    b.activeMove !== null &&
    a.activeMove.id === b.activeMove.id && b.moveTime >= a.moveTime;

  const moveTime = sameAttack ? lerpNum(a.moveTime, b.moveTime, u) : u < 0.5 ? a.moveTime : b.moveTime;

  let kinematicFrame: KinematicFrame;
  if (sameAttack) {
    kinematicFrame = isVectorAttack(a.activeMove!)
      ? vectorActorFrame(a.activeMove!, a.weaponState, moveTime, {
          x: lerpNum(a.x, b.x, u), z: lerpNum(a.z, b.z, u), yaw: lerpAngleShortest(a.yaw, b.yaw, u), attackTransition: a.attackTransition,
        })
      : actorAttackPose(a.activeMove!, moveTime, a.attackTransition);
  } else if (a.state === 'attack' && b.state === 'attack' && b.attackTransition) {
    const yaw = lerpAngleShortest(a.yaw, b.yaw, u);
    const inA = new THREE.Matrix4().makeRotationY(a.yaw - yaw);
    const inB = new THREE.Matrix4().makeRotationY(b.yaw - yaw);
    const ka = a.kinematicFrame, kb = b.kinematicFrame;
    const weapon = (key: 'bladeMatrix' | 'sheathMatrix') =>
      lerpMatrix4(inA.clone().multiply(ka[key]), inB.clone().multiply(kb[key]), u);
    kinematicFrame = { ...(u < .5 ? ka : kb),
      rootPos: ka.rootPos.clone().applyMatrix4(inA).lerp(kb.rootPos.clone().applyMatrix4(inB), u),
      bodyYaw: lerpAngleShortest(ka.bodyYaw + a.yaw, kb.bodyYaw + b.yaw, u) - yaw,
      headYaw: lerpAngleShortest(attackHeadYaw(ka) + a.yaw, attackHeadYaw(kb) + b.yaw, u) - yaw,
      bodyPitch: lerpNum(ka.bodyPitch, kb.bodyPitch, u), bodyRoll: lerpNum(ka.bodyRoll, kb.bodyRoll, u),
      squash: lerpNum(ka.squash, kb.squash, u), bladeMatrix: weapon('bladeMatrix'), sheathMatrix: weapon('sheathMatrix') };
  } else if (a.state === b.state && a.state !== 'attack') {
    const ka = a.kinematicFrame;
    const kb = b.kinematicFrame;
    kinematicFrame = {
      ...(u < 0.5 ? ka : kb),
      rootPos: ka.rootPos.clone().lerp(kb.rootPos, u),
      bodyYaw: lerpAngleShortest(ka.bodyYaw, kb.bodyYaw, u),
      bodyPitch: lerpNum(ka.bodyPitch, kb.bodyPitch, u),
      bodyRoll: lerpNum(ka.bodyRoll, kb.bodyRoll, u),
      squash: lerpNum(ka.squash, kb.squash, u),
      bladeMatrix: lerpMatrix4(ka.bladeMatrix, kb.bladeMatrix, u),
      sheathMatrix: lerpMatrix4(ka.sheathMatrix, kb.sheathMatrix, u),
    };
  } else {
    kinematicFrame = (u < 0.5 ? a : b).kinematicFrame;
  }

  const base = u < 0.5 ? a : b;
  return {
    ...base,
    x: lerpNum(a.x, b.x, u),
    y: sameAttack ? kinematicFrame.rootPos.y : lerpNum(a.y, b.y, u),
    z: lerpNum(a.z, b.z, u),
    yaw: lerpAngleShortest(a.yaw, b.yaw, u),
    moveTime,
    kinematicFrame,
  };
}

/**
 * 在两帧录制输出间做亚帧高精度插值（60fps 慢放导出保持丝滑刀弧与平滑运镜）
 */
export function interpolateArenaFrame(a: ArenaFrameOutput, b: ArenaFrameOutput, alpha: number): ArenaFrameOutput {
  const u = Math.max(0, Math.min(1, alpha));
  if (u <= 0.001) return a;
  if (u >= 0.999) return b;

  const bFighters = new Map(b.fighters.map((f) => [f.id, f]));
  const fighters = a.fighters.map((fa) => {
    const fb = bFighters.get(fa.id);
    return fb ? interpolateFighterSnapshot(fa, fb, u) : fa;
  });

  const bPulses = new Map(b.pulses.map((p) => [p.id, p]));
  const pulses = a.pulses.map((pa) => {
    const pb = bPulses.get(pa.id);
    if (!pb) return pa;
    return { ...pb, pos: pa.pos.clone().lerp(pb.pos, u), age: lerpNum(pa.age, pb.age, u) };
  });

  const bEchoes = new Map(b.echoFlashes.map((e) => [e.id, e]));
  const echoFlashes = a.echoFlashes.map((ea) => {
    const eb = bEchoes.get(ea.id);
    return eb ? { ...eb, age: lerpNum(ea.age, eb.age, u) } : ea;
  });

  const bCallouts = new Map(b.callouts.map((c) => [c.id, c]));
  const callouts = a.callouts.map((ca) => {
    const cb = bCallouts.get(ca.id);
    if (!cb) return ca;
    return {
      ...cb,
      worldY: lerpNum(ca.worldY, cb.worldY, u),
      age: lerpNum(ca.age, cb.age, u),
    };
  });

  const bProjs = new Map((b.projectiles ?? []).map((p) => [p.id, p]));
  const projectiles: ProjectileSnapshot[] = (a.projectiles ?? []).map((pa) => {
    const pb = bProjs.get(pa.id);
    if (!pb) return pa;
    return {
      ...pb,
      x: lerpNum(pa.x, pb.x, u),
      y: lerpNum(pa.y, pb.y, u),
      z: lerpNum(pa.z, pb.z, u),
    };
  });

  return {
    ...(u < 0.5 ? a : b),
    fighters,
    pulses,
    projectiles,
    echoFlashes,
    callouts,
    cameraShake: lerpNum(a.cameraShake, b.cameraShake, u),
    echoSlowFactor: lerpNum(a.echoSlowFactor, b.echoSlowFactor, u),
    timeScale: lerpNum(a.timeScale, b.timeScale, u),
  };
}

function cloneFrameForReplay(src: ArenaFrameOutput): ArenaFrameOutput {
  return {
    ...src,
    fighters: src.fighters.map((f) => ({
      ...f,
      preparations: f.preparations.map((p) => ({ ...p })),
      weaponState: { ...f.weaponState },
      weaponStateBadge: f.weaponStateBadge ? { ...f.weaponStateBadge } : null,
    })),
    pulses: src.pulses.map((p) => ({
      ...p,
      pos: p.pos.clone(),
    })),
    projectiles: (src.projectiles ?? []).map((p) => ({ ...p })),
    echoFlashes: src.echoFlashes.map((e): EchoFlashInstance => ({ ...e })),
    liveIntents: src.liveIntents.map((m) => ({ ...m })),
    bulletTimePreview: src.bulletTimePreview
      ? {
          ...src.bulletTimePreview,
          light: { ...src.bulletTimePreview.light },
          special: { ...src.bulletTimePreview.special },
          skill: { ...src.bulletTimePreview.skill },
          ultimate: { ...src.bulletTimePreview.ultimate },
          activeIntentIds: src.bulletTimePreview.activeIntentIds.slice(),
        }
      : null,
    callouts: src.callouts.map((c) => ({ ...c })),
    echoConvergencePoint: src.echoConvergencePoint ? { ...src.echoConvergencePoint } : null,
    telegraphCue: src.telegraphCue ? { ...src.telegraphCue } : null,
    matchStats: { ...src.matchStats },
  };
}

/**
 * 轻量化高保真对局录像与回放控制器：
 * - 实时无感录制每一帧引擎输出（深拷贝瞬态 age/pos/callout，共享只读骨架曲线）；
 * - 支持任意时刻进入回放、暂停、1/4×~2× 慢放、逐帧步进、时间轴拖拽及关键残影/破势时刻标记直达。
 */
export class MatchReplayController {
  private readonly maxFrames: number;
  private frames: ReplayFrameSample[] = [];
  private markers: ReplayHighlightMarker[] = [];

  private totalRealSec = 0;
  private prevHasEchoes = false;
  private prevIsConvergence = false;
  private prevHasWinner = false;
  private lastMarkerRealSec = -10;

  private active = false;
  private paused = false;
  private speed: ReplaySpeedOption = 1;
  private cursorTimeSec = 0;
  private cursorIndex = 0;
  private justSought = false;
  private editPlanPreview: ReplayEditPlan | null = null;

  constructor(maxFrames = 18000) {
    this.maxFrames = maxFrames;
  }

  clear(): void {
    this.frames = [];
    this.markers = [];
    this.totalRealSec = 0;
    this.prevHasEchoes = false;
    this.prevIsConvergence = false;
    this.prevHasWinner = false;
    this.lastMarkerRealSec = -10;
    this.active = false;
    this.paused = false;
    this.speed = 1;
    this.cursorTimeSec = 0;
    this.cursorIndex = 0;
    this.editPlanPreview = null;
  }

  record(frameOut: ArenaFrameOutput, rawDt: number): void {
    const dt = Math.min(0.05, Math.max(0.0001, rawDt));
    const t = this.totalRealSec;
    this.totalRealSec += dt;

    const cloned = cloneFrameForReplay(frameOut);
    this.frames.push({ frame: cloned, rawDt: dt, realTimeSec: t });

    const frameIdx = this.frames.length - 1;
    const hasEchoes = cloned.echoFlashes.length > 0;
    const hasConvergence = cloned.echoFlashes.some((e) => e.isConvergence);
    const hasWinner = cloned.winnerTeam !== null;

    if (hasWinner && !this.prevHasWinner) {
      this.markers.push({ frameIndex: frameIdx, timeSec: t, kind: 'ko', colorHex: '#ff595e' });
      this.lastMarkerRealSec = t;
    } else if (hasConvergence && !this.prevIsConvergence) {
      this.markers.push({ frameIndex: frameIdx, timeSec: t, kind: 'convergence', colorHex: '#ffe066' });
      this.lastMarkerRealSec = t;
    } else if (hasEchoes && !this.prevHasEchoes && t - this.lastMarkerRealSec >= 0.25) {
      this.markers.push({ frameIndex: frameIdx, timeSec: t, kind: 'echo', colorHex: '#5be6ff' });
      this.lastMarkerRealSec = t;
    }

    this.prevHasEchoes = hasEchoes;
    this.prevIsConvergence = hasConvergence;
    this.prevHasWinner = hasWinner;

    if (this.frames.length > this.maxFrames) {
      const dropCount = this.frames.length - this.maxFrames;
      this.frames.splice(0, dropCount);
      const baseTime = this.frames[0]!.realTimeSec;
      for (const f of this.frames) {
        f.realTimeSec -= baseTime;
      }
      this.totalRealSec -= baseTime;
      this.lastMarkerRealSec = Math.max(-10, this.lastMarkerRealSec - baseTime);
      this.markers = this.markers
        .filter((m) => m.frameIndex >= dropCount)
        .map((m) => ({
          ...m,
          frameIndex: m.frameIndex - dropCount,
          timeSec: Math.max(0, m.timeSec - baseTime),
        }));
    }
  }

  canReplay(): boolean {
    return this.frames.length >= 2;
  }

  isActive(): boolean {
    return this.active;
  }

  getRecordedDurationSec(): number {
    return this.totalRealSec;
  }

  getMarkers(): readonly ReplayHighlightMarker[] {
    return this.markers;
  }

  setEditPlanPreview(plan: ReplayEditPlan | null): void {
    this.editPlanPreview = plan ? normalizeEditPlan(plan, this.totalRealSec) : null;
  }

  isPreviewingEdit(): boolean {
    return this.editPlanPreview !== null;
  }

  enterReplay(startFromSec = 0): boolean {
    if (!this.canReplay()) return false;
    this.active = true;
    this.paused = false;
    this.editPlanPreview = null;
    this.seekToSec(startFromSec);
    return true;
  }

  exitReplay(): void {
    this.active = false;
    this.paused = false;
    this.editPlanPreview = null;
  }

  setPaused(paused: boolean): void {
    if (!this.active) return;
    if (!paused) {
      if (this.editPlanPreview) {
        const segs = computeKeptSegments(
          this.editPlanPreview.trimStartSec,
          this.editPlanPreview.trimEndSec,
          this.editPlanPreview.cuts,
        );
        const lastEnd = segs[segs.length - 1]!.endSec;
        if (this.cursorTimeSec >= lastEnd - 0.01) {
          this.seekToSec(segs[0]!.startSec);
        }
      } else if (this.cursorIndex >= this.frames.length - 1) {
        this.seekToSec(0);
      }
    }
    this.paused = paused;
  }

  togglePaused(): void {
    this.setPaused(!this.paused);
  }

  setSpeed(speed: ReplaySpeedOption): void {
    this.editPlanPreview = null;
    this.speed = speed;
  }

  restartAndPlay(): void {
    if (!this.active || !this.canReplay()) return;
    const startSec = this.editPlanPreview
      ? computeKeptSegments(this.editPlanPreview.trimStartSec, this.editPlanPreview.trimEndSec, this.editPlanPreview.cuts)[0]!
          .startSec
      : 0;
    this.seekToSec(startSec);
    this.paused = false;
  }

  stepFrame(delta: number): void {
    if (!this.active || this.frames.length === 0) return;
    this.paused = true;
    const nextIdx = Math.max(0, Math.min(this.frames.length - 1, this.cursorIndex + delta));
    this.cursorIndex = nextIdx;
    this.cursorTimeSec = this.frames[nextIdx]!.realTimeSec;
    this.justSought = true;
  }

  seekByRatio(ratio: number): void {
    const r = Math.max(0, Math.min(1, ratio));
    this.seekToSec(r * this.totalRealSec);
  }

  seekToSec(sec: number): void {
    if (this.frames.length === 0) return;
    const clamped = Math.max(0, Math.min(this.totalRealSec, sec));
    this.cursorTimeSec = clamped;
    this.cursorIndex = this.findIndexForTime(clamped);
    this.justSought = true;
  }

  /** 在任意连续源时间戳采样子帧插值后的战斗画面（用于慢放 60fps 导出与顺滑回放） */
  sampleAtTime(
    sourceTimeSec: number,
    renderDtOverride?: number,
    snapCamera = false,
  ): { frame: ArenaFrameOutput; renderDt: number; snapCamera: boolean } | null {
    if (this.frames.length === 0) return null;
    const clamped = Math.max(0, Math.min(this.totalRealSec, sourceTimeSec));
    const idx = this.findIndexForTime(clamped);
    const sampleA = this.frames[idx]!;
    const sampleB = this.frames[Math.min(this.frames.length - 1, idx + 1)]!;
    const dtSpan = sampleB.realTimeSec - sampleA.realTimeSec;
    const alpha = dtSpan > 1e-6 ? Math.max(0, Math.min(1, (clamped - sampleA.realTimeSec) / dtSpan)) : 0;
    const frame = interpolateArenaFrame(sampleA.frame, sampleB.frame, alpha);
    const renderDt = snapCamera ? 1.0 : (renderDtOverride ?? 0);
    return { frame, renderDt, snapCamera };
  }

  private findIndexForTime(t: number): number {
    let lo = 0;
    let hi = this.frames.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.frames[mid]!.realTimeSec <= t) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  advance(rawDt: number): ReturnType<MatchReplayController['sampleAtTime']> {
    if (!this.active || this.frames.length === 0) return null;
    const clampedRaw = Math.min(0.05, Math.max(0.001, rawDt));
    let activeSpeed: number = this.speed;
    let jumpedCut = false;

    if (!this.paused) {
      if (this.editPlanPreview) {
        const plan = this.editPlanPreview;
        const segs = computeKeptSegments(plan.trimStartSec, plan.trimEndSec, plan.cuts);
        let curSegIdx = segs.findIndex((s) => this.cursorTimeSec >= s.startSec - 1e-4 && this.cursorTimeSec <= s.endSec + 1e-4);
        if (curSegIdx < 0) {
          const nextSeg = segs.find((s) => s.startSec > this.cursorTimeSec);
          if (nextSeg) {
            this.cursorTimeSec = nextSeg.startSec;
            jumpedCut = true;
            curSegIdx = segs.indexOf(nextSeg);
          } else {
            this.cursorTimeSec = segs[0]!.startSec;
            jumpedCut = true;
            curSegIdx = 0;
          }
        }
        activeSpeed = evaluateSpeedAt(plan, this.cursorTimeSec);
        this.cursorTimeSec += clampedRaw * activeSpeed;
        const curSeg = segs[curSegIdx]!;
        if (this.cursorTimeSec >= curSeg.endSec) {
          if (curSegIdx + 1 < segs.length) {
            this.cursorTimeSec = segs[curSegIdx + 1]!.startSec;
            jumpedCut = true;
          } else {
            this.cursorTimeSec = curSeg.endSec;
            this.paused = true;
          }
        }
        this.cursorIndex = this.findIndexForTime(this.cursorTimeSec);
      } else {
        const stepDt = clampedRaw * this.speed;
        this.cursorTimeSec += stepDt;
        if (this.cursorTimeSec >= this.totalRealSec) {
          this.cursorTimeSec = this.totalRealSec;
          this.cursorIndex = this.frames.length - 1;
          this.paused = true;
        } else {
          this.cursorIndex = this.findIndexForTime(this.cursorTimeSec);
        }
      }
    } else if (this.editPlanPreview) {
      activeSpeed = evaluateSpeedAt(this.editPlanPreview, this.cursorTimeSec);
    }

    const snapCamera = this.justSought || jumpedCut;
    const renderDt = this.paused ? 0 : clampedRaw * activeSpeed;
    this.justSought = false;
    return this.sampleAtTime(this.cursorTimeSec, renderDt, snapCamera);
  }

  getViewState(): ReplayViewState {
    return {
      active: this.active,
      paused: this.paused,
      speed: this.speed,
      currentTimeSec: this.cursorTimeSec,
      totalTimeSec: this.totalRealSec,
      frameIndex: this.cursorIndex,
      totalFrames: this.frames.length,
      markers: this.markers,
    };
  }
}
