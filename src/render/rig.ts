/**
 * 统一程序化姿态与挂点矩阵求值器（游戏本体与 3D 动作查看器严格共用）
 *
 * 坐标系约定（右手系，对齐 Three.js 与 character_raw.glb）：
 * - +X: 角色右侧 (strafe)
 * - +Y: 竖直向上 (z 腾空高度)
 * - +Z: 角色正前方 (lunge)
 */

import * as THREE from 'three';
import type {
  ActionAssetData,
  BlackboardValue,
  BodyKeyframe,
  EasingKind,
  SocketDefinition,
  SocketKeyframe,
} from './actionTypes.js';

export const EASINGS: Record<EasingKind, (t: number) => number> = {
  linear: (t) => t,
  inQuad: (t) => t * t,
  outQuad: (t) => 1 - (1 - t) * (1 - t),
  inOutQuad: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  inExpo: (t) => (t === 0 ? 0 : Math.pow(2, 10 * t - 10)),
  outExpo: (t) => (t === 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  outBack: (t) => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  },
  step: (t) => (t < 1 ? 0 : 1),
};

export interface SampledBody {
  lunge: number;
  strafe: number;
  z: number;
  tiltRad: number;
  yawOffsetRad: number;
}

export interface SocketTransform {
  matrix: THREE.Matrix4;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
}

export interface EvaluatedPose {
  body: SampledBody;
  bodyRootMatrix: THREE.Matrix4;
  bodyVisualMatrix: THREE.Matrix4;
  sockets: Record<string, SocketTransform>;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export function getTotalDuration(asset: ActionAssetData): number {
  const p = asset.timeline?.phases;
  if (!p) return 0.5;
  return Math.max(0.05, (p.startup || 0) + (p.active || 0) + (p.recovery || 0));
}

export function getPhaseLabel(asset: ActionAssetData, t: number): string {
  const p = asset.timeline?.phases;
  if (!p) return 'UNKNOWN';
  if (t < p.startup) return '前摇 STARTUP';
  if (t < p.startup + p.active) return '判定 ACTIVE';
  return '后摇 RECOVERY';
}

export function evalBlackboardAt(
  asset: ActionAssetData,
  initial: Record<string, BlackboardValue> | undefined,
  t: number,
): Record<string, BlackboardValue> {
  const bb: Record<string, BlackboardValue> = { ...(initial ?? {}) };
  for (const te of asset.rules?.timedEffects ?? []) {
    if (t >= te.t && te.effect?.key) {
      if (te.effect.op === 'set_state' && te.effect.value !== undefined) {
        bb[te.effect.key] = te.effect.value;
      } else if (te.effect.op === 'add_state') {
        bb[te.effect.key] = (Number(bb[te.effect.key]) || 0) + (Number(te.effect.delta) || 0);
      }
    }
  }
  return bb;
}

function sampleTrack<T extends { t: number; ease?: EasingKind }, R>(
  list: T[] | undefined,
  t: number,
  interpolate: (a: T, b: T, k: number) => R,
  fromSingle: (a: T) => R,
  fallback: R,
): R {
  if (!list || list.length === 0) return fallback;
  const first = list[0]!;
  if (t <= first.t) return fromSingle(first);
  const last = list[list.length - 1]!;
  if (t >= last.t) return fromSingle(last);
  for (let i = 0; i < list.length - 1; i++) {
    const a = list[i]!;
    const b = list[i + 1]!;
    if (t >= a.t && t <= b.t) {
      const u = clamp((t - a.t) / Math.max(1e-6, b.t - a.t), 0, 1);
      const easeFn = EASINGS[b.ease ?? 'linear'] ?? EASINGS.linear;
      return interpolate(a, b, easeFn(u));
    }
  }
  return fromSingle(last);
}

export function sampleBodyTrack(asset: ActionAssetData, t: number): SampledBody {
  const toBody = (k: BodyKeyframe): SampledBody => ({
    lunge: k.lunge ?? 0,
    strafe: k.strafe ?? 0,
    z: k.z ?? 0,
    tiltRad: k.tiltRad ?? 0,
    yawOffsetRad: k.yawOffsetRad ?? 0,
  });
  return sampleTrack(
    asset.motionTracks?.body,
    t,
    (a, b, k) => ({
      lunge: lerp(a.lunge ?? 0, b.lunge ?? 0, k),
      strafe: lerp(a.strafe ?? 0, b.strafe ?? 0, k),
      z: lerp(a.z ?? 0, b.z ?? 0, k),
      tiltRad: lerp(a.tiltRad ?? 0, b.tiltRad ?? 0, k),
      yawOffsetRad: lerp(a.yawOffsetRad ?? 0, b.yawOffsetRad ?? 0, k),
    }),
    toBody,
    { lunge: 0, strafe: 0, z: 0, tiltRad: 0, yawOffsetRad: 0 },
  );
}

function sampleSocketTrack(
  list: SocketKeyframe[] | undefined,
  t: number,
): { pos: [number, number, number]; rotRad: [number, number, number] } | null {
  if (!list || list.length === 0) return null;
  return sampleTrack(
    list,
    t,
    (a, b, k) => ({
      pos: [lerp(a.pos[0], b.pos[0], k), lerp(a.pos[1], b.pos[1], k), lerp(a.pos[2], b.pos[2], k)],
      rotRad: [
        lerp(a.rotRad[0], b.rotRad[0], k),
        lerp(a.rotRad[1], b.rotRad[1], k),
        lerp(a.rotRad[2], b.rotRad[2], k),
      ],
    }),
    (a) => ({ pos: [...a.pos] as [number, number, number], rotRad: [...a.rotRad] as [number, number, number] }),
    null,
  );
}

function makeTransformFromMatrix(m: THREE.Matrix4): SocketTransform {
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  m.decompose(position, quaternion, scale);
  return { matrix: m, position, quaternion };
}

/**
 * 计算任意时刻的完整 3D 躯干与挂点世界矩阵（支持可选的演员世界锚点，供多人实机对战复用）
 */
export function evaluateActionPose(
  asset: ActionAssetData,
  weaponSockets: SocketDefinition[] | undefined,
  t: number,
  worldAnchor?: THREE.Matrix4,
): EvaluatedPose {
  const body = sampleBodyTrack(asset, t);

  const localBodyRoot = new THREE.Matrix4().compose(
    new THREE.Vector3(body.strafe, body.z, body.lunge),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0, body.yawOffsetRad, 0, 'YXZ')),
    new THREE.Vector3(1, 1, 1),
  );
  const bodyRootMatrix = worldAnchor
    ? new THREE.Matrix4().multiplyMatrices(worldAnchor, localBodyRoot)
    : localBodyRoot;

  // 角色视觉模型叠加前倾/后仰 tiltRad
  const tiltMatrix = new THREE.Matrix4().makeRotationX(body.tiltRad);
  const bodyVisualMatrix = new THREE.Matrix4().multiplyMatrices(bodyRootMatrix, tiltMatrix);

  const sockets: Record<string, SocketTransform> = {
    body: makeTransformFromMatrix(bodyRootMatrix.clone()),
  };

  const registerSocket = (name: string, fallbackPos: [number, number, number]) => {
    const sampled = sampleSocketTrack(asset.motionTracks?.sockets?.[name], t);
    const pos = sampled ? sampled.pos : fallbackPos;
    const rot = sampled ? sampled.rotRad : ([0, 0, 0] as [number, number, number]);
    const localM = new THREE.Matrix4().compose(
      new THREE.Vector3(pos[0], pos[1], pos[2]),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2], 'YXZ')),
      new THREE.Vector3(1, 1, 1),
    );
    const worldM = new THREE.Matrix4().multiplyMatrices(bodyRootMatrix, localM);
    sockets[name] = makeTransformFromMatrix(worldM);
  };

  registerSocket('weapon_main', [0.34, 0.72, 0.34]);
  for (const name of Object.keys(asset.motionTracks?.sockets ?? {})) {
    if (name !== 'weapon_main') {
      registerSocket(name, [-0.36, 0.54, 0.06]);
    }
  }

  // 解析武器资产声明的静态子挂点（支持多级父子链，如 sheath -> sheath_tip）
  const pending = [...(weaponSockets ?? [])];
  for (let pass = 0; pass < 3 && pending.length > 0; pass++) {
    for (let i = pending.length - 1; i >= 0; i--) {
      const def = pending[i]!;
      if (sockets[def.name]) {
        pending.splice(i, 1);
        continue;
      }
      const parent = sockets[def.parent];
      if (!parent) continue;
      const offsetM = new THREE.Matrix4().makeTranslation(
        def.localOffset[0],
        def.localOffset[1],
        def.localOffset[2],
      );
      const worldM = new THREE.Matrix4().multiplyMatrices(parent.matrix, offsetM);
      sockets[def.name] = makeTransformFromMatrix(worldM);
      pending.splice(i, 1);
    }
  }

  return { body, bodyRootMatrix, bodyVisualMatrix, sockets };
}
