/**
 * 统一挥砍平面动力学与多段连招编排器（游戏本体与 3D 查看器 100% 共用）
 *
 * 核心运动学能力：
 * - evalSwingPlane：在任意倾斜 3D 挥砍平面内沿真实圆弧挥动武器，同步计算手腕滞后/甩鞭（wristOff）与刀刃切向朝向；
 * - blendWeaponPolar：极坐标球面插值过渡（起势/收势/连段衔接绝不穿模）；
 * - easeSlashWhip：高张力甩鞭曲线（起手压缩蓄力 → 瞬间爆发加速 → 斩停急收）；
 * - 支持双持独立驱动：主武器（Blade）与剑鞘（Sheath）可分别走挥砍平面、导轨架势或惯性腰挂。
 */

import * as THREE from 'three';
import type { HitWindowSpec, VfxCueSlot } from './actionTypes.js';
import type { SlashPaletteKey, SlashRenderStyle } from './vfxSystem.js';

export const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const easeOutCubic = (t: number): number => {
  const u = clamp01(t);
  return 1 - Math.pow(1 - u, 3);
};
export const easeInCubic = (t: number): number => {
  const u = clamp01(t);
  return u * u * u;
};
export const easeInOutCubic = (t: number): number => {
  const u = clamp01(t);
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
};
export const easeWindup = (t: number): number => 1 - Math.pow(1 - clamp01(t), 2.3);
export const easeSlashWhip = (t: number): number => {
  const u = clamp01(t);
  return u < 0.14
    ? (u / 0.14) * (u / 0.14) * 0.22
    : 0.22 + 0.78 * (1 - Math.pow(1 - (u - 0.14) / 0.86, 3.2));
};
export const smoothSquashArc = (s0: number, peak: number, s1: number, u: number): number => {
  const t = clamp01(u);
  const base = lerp(s0, s1, easeInOutCubic(t));
  return base + Math.sin(t * Math.PI) * (peak - (s0 + s1) * 0.5);
};

export interface HandPose {
  handPos: THREE.Vector3;
  quat: THREE.Quaternion;
}

export interface SwingPlaneConfig {
  center: [number, number, number];
  handR: number;
  roll: number;
  pitch: number;
  yaw: number;
  edgeSign: 1 | -1;
}

export function basisToQuaternion(xAxis: THREE.Vector3, yAxis: THREE.Vector3, zAxis: THREE.Vector3): THREE.Quaternion {
  const m = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
  return new THREE.Quaternion().setFromRotationMatrix(m);
}

/**
 * 在倾斜 3D 挥砍平面内求取某角度的握柄位置与武器四元数（局部 +Y = 剑尖方向，局部 +X = 刀刃切向）
 */
export function evalSwingPlane(
  cfg: SwingPlaneConfig,
  angle: number,
  wristOff: number,
  coneTilt = 0,
): HandPose {
  const P = new THREE.Matrix4()
    .makeRotationY(cfg.yaw || 0)
    .multiply(new THREE.Matrix4().makeRotationX(cfg.pitch || 0))
    .multiply(new THREE.Matrix4().makeRotationZ(cfg.roll || 0));

  const uRight = new THREE.Vector3(-1, 0, 0).applyMatrix4(P).normalize();
  const uFwd = new THREE.Vector3(0, 0, 1).applyMatrix4(P).normalize();
  const uNorm = new THREE.Vector3(0, 1, 0).applyMatrix4(P).normalize();

  const handPos = new THREE.Vector3(cfg.center[0], cfg.center[1], cfg.center[2])
    .addScaledVector(uRight, Math.sin(-angle) * cfg.handR)
    .addScaledVector(uFwd, Math.cos(angle) * cfg.handR);

  const ba = angle + wristOff;
  const tipDir = new THREE.Vector3()
    .addScaledVector(uRight, Math.sin(-ba))
    .addScaledVector(uFwd, Math.cos(ba));
  if (coneTilt !== 0) tipDir.addScaledVector(uNorm, coneTilt);
  tipDir.normalize();

  const cutDir = new THREE.Vector3()
    .addScaledVector(uRight, -Math.cos(ba) * cfg.edgeSign)
    .addScaledVector(uFwd, -Math.sin(ba) * cfg.edgeSign);
  cutDir.addScaledVector(tipDir, -cutDir.dot(tipDir)).normalize();

  const zAxis = new THREE.Vector3().crossVectors(cutDir, tipDir).normalize();
  return { handPos, quat: basisToQuaternion(cutDir, tipDir, zAxis) };
}

/**
 * 极坐标弧线混合两个持械姿态，防止过渡穿过躯干中心
 */
export function blendWeaponPolar(from: HandPose, to: HandPose, t: number, arcRadius = 0.48): HandPose {
  const u = clamp01(t);
  const a0 = Math.atan2(from.handPos.x, from.handPos.z);
  const a1 = Math.atan2(to.handPos.x, to.handPos.z);
  let da = a1 - a0;
  if (da > Math.PI) da -= Math.PI * 2;
  if (da < -Math.PI) da += Math.PI * 2;
  const a = a0 + da * u;

  const r0 = Math.hypot(from.handPos.x, from.handPos.z);
  const r1 = Math.hypot(to.handPos.x, to.handPos.z);
  const baseR = lerp(r0, r1, u);
  const r = Math.max(baseR, baseR + arcRadius * Math.sin(u * Math.PI) * 0.14);
  const y = lerp(from.handPos.y, to.handPos.y, u);

  return {
    handPos: new THREE.Vector3(Math.sin(a) * r, y, Math.cos(a) * r),
    quat: from.quat.clone().slerp(to.quat, u),
  };
}

export interface DashPathScarSpec {
  pos: THREE.Vector3;
  roll: number;
  yaw: number;
  age: number;
  rad: number;
}

export interface SonicRingSpec {
  pos: THREE.Vector3;
  age: number;
  radiusStart?: number;
  radiusGrow?: number;
}

export interface StraightBladeScarSpec {
  center: THREE.Vector3;
  dir: THREE.Vector3;
  halfLen: number;
  phase: 'telegraph' | 'detonate';
  progress: number;
}

export interface KinematicFrame {
  rootPos: THREE.Vector3;
  bodyYaw: number;
  /** Authored gaze can stay on the target while the torso completes a full turn. */
  headYaw?: number;
  vectorJets?: {
    right: ReadonlyArray<readonly [string, number]>;
    left: ReadonlyArray<readonly [string, number]>;
  };
  bodyPitch: number;
  bodyRoll: number;
  squash: number;
  /** 主武器（Blade）最终世界矩阵（直接赋给 rawMainGroup） */
  bladeMatrix: THREE.Matrix4;
  /** 独立剑鞘（Sheath）最终世界矩阵（直接赋给 rawSheathGroup） */
  sheathMatrix: THREE.Matrix4;
  /** 当前演出阶段文案与相位色标 */
  phase: string;
  phaseKey: 'wind' | 'slash' | 'hold' | 'rec';
  slashActive: boolean;
  /** 可选蓄压星芒位置与强度 */
  chargeGlint?: { pos: THREE.Vector3; intensity: number; colorHex: string };
  /** 可选落地/撞击波环 */
  impactShock?: { pos: THREE.Vector3; progress: number; colorHex: string; maxRadius: number };
  /** 可选穿刺光枪特效 */
  thrustLance?: { origin: THREE.Vector3; dir: THREE.Vector3; length: number; progress: number; decay: number };
  /** 机关鞘/刀刃沿轴过载涌能强度（驱动着色器脉冲 + 环绕流光） */
  sheathEnergy?: number;
  bladeEnergy?: number;
  energyColorHex?: string;
  /** 握柄解锁闪光星芒与扩圈（局部 sheath 锚点） */
  gripFlash?: { localY: number; intensity: number; colorHex?: string };
  /** 归鞘咔嗒锁止星芒与碎裂环（局部 sheath 口锚点） */
  lockFlash?: { localY: number; intensity: number; colorHex?: string };
  /** 露刃瞬闪冷冽十字芒（局部 blade 锚点） */
  bladeFlashGlint?: { localPos: THREE.Vector3; intensity: number };
  /** 鞘尾高压气动喷口逆向喷焰强度 */
  ejectExhaust?: { localY: number; intensity: number };
  /** 钝器重砸径向菱形棘刺爆裂 */
  smashSpikes?: { pos: THREE.Vector3; progress: number; colorHex?: string; maxRadius?: number };
  /** 实心鞘突刺前射多刃矛戟风翼 + 双重碎裂冲击环 */
  sheathThrustBurst?: { localTipY: number; progress: number; colorHex?: string };
  /** 突进拔刀路径多段斜向空间刀痕残影与音爆环 */
  dashPathScars?: DashPathScarSpec[];
  sonicRings?: SonicRingSpec[];
  /** 空间直线斩裂痕（「出鞘闪」预兆细线 & 爆裂斜直刀痕） */
  straightBladeScar?: StraightBladeScarSpec;
  /** 战镰「勾月曳拉」向内急曳紫白牵引流丝 */
  pullStreams?: { fromZ: number; toZ: number; y: number; progress: number; colorHex?: string };
  /** 3渲2 四芒星闪（勾刃扣咬锁芒 / 悬月顶点 / 枪刃切弹或破盾闪光） */
  celStarGlints?: Array<{ pos: THREE.Vector3; size: number; rot?: number; colorHex?: string }>;
  /** 3渲2 地面扩散/收缩聚能环（大招屏息环 / 落幕三重冲击环 / 锁刃环） */
  celGroundRings?: Array<{
    center: THREE.Vector3;
    progress: number;
    maxRadius: number;
    thin?: boolean;
    inward?: boolean;
    grand?: boolean;
    colorHex?: string;
  }>;
  /** 枪刃 Q「穿刺爆散」锯齿体内爆裂核与三层贯出爆炎锥 */
  celExplosionBurst?: { pos: THREE.Vector3; dir: THREE.Vector3; progress: number; scale?: number; colorHex?: string };
  /** 枪刃右键/弹道枪口瞬射激波光束 */
  muzzleShotBeam?: {
    origin: THREE.Vector3;
    dir: THREE.Vector3;
    length: number;
    width: number;
    progress: number;
    colorHex: string;
    coreHex?: string;
  };
}

export interface SlashEffectWindow {
  start: number;
  tWind: number;
  tSlash: number;
  tHold?: number;
  trailSpan: number;
  power: number;
  arcInBase: number;
  arcOutExt: number;
  palette: SlashPaletteKey;
  source: 'blade' | 'sheath';
  /** 硬边 3渲2 刀光几何构造样式（cel_scar / chiburi_whip / fractured_draw / blunt_smash / shader） */
  renderStyle?: SlashRenderStyle;
  /** 语义特效槽位覆写（供 VfxRegistry 按武器绑定路由） */
  hueSlot?: VfxCueSlot;
  /** 自定义兵器局部弧刃原点（如战镰偏心弯月刃需围绕握柄与刃尖射线采样） */
  bladeLocalOrigin?: [number, number, number];
  /** 自定义兵器局部刃线主方向向量（单位向量，默认 [0, 1, 0]） */
  bladeLocalDir?: [number, number, number];
  /** 给定局部时刻 ts，返回对应武器（Blade 或 Sheath）的世界矩阵 */
  sampleMatrix: (ts: number) => THREE.Matrix4;
}

/** 根据 SlashEffectWindow 统一计算局部/世界空间刀光内缘点、外缘点与切向方向（剑/刀与弯月镰共用） */
export function sampleSlashWindowPoints(
  sw: SlashEffectWindow,
  bm: THREE.Matrix4,
  u: number,
  rotMat?: THREE.Matrix3,
): { pIn: THREE.Vector3; pOut: THREE.Vector3; edgeDir: THREE.Vector3; tipDir: THREE.Vector3 } {
  const bulge = Math.sin(u * Math.PI) * 0.11 * sw.power;
  let pIn: THREE.Vector3;
  let pOut: THREE.Vector3;
  let localEdge: THREE.Vector3;
  let localTip: THREE.Vector3;

  if (sw.bladeLocalDir) {
    const ox = sw.bladeLocalOrigin?.[0] ?? 0;
    const oy = sw.bladeLocalOrigin?.[1] ?? 0;
    const oz = sw.bladeLocalOrigin?.[2] ?? 0;
    const ray = new THREE.Vector3(sw.bladeLocalDir[0], sw.bladeLocalDir[1], sw.bladeLocalDir[2]).normalize();
    pIn = new THREE.Vector3(ox + ray.x * sw.arcInBase, oy + ray.y * sw.arcInBase, oz + ray.z * sw.arcInBase).applyMatrix4(bm);
    const outS = sw.arcOutExt + bulge;
    pOut = new THREE.Vector3(ox + ray.x * outS, oy + ray.y * outS, oz + ray.z * outS).applyMatrix4(bm);
    localTip = ray;
    localEdge = new THREE.Vector3(ray.y, -ray.x, 0).normalize();
  } else {
    pIn = new THREE.Vector3(0.005, sw.arcInBase, 0).applyMatrix4(bm);
    pOut = new THREE.Vector3(0.026, sw.arcOutExt + bulge, 0).applyMatrix4(bm);
    localEdge = new THREE.Vector3(1, 0, 0);
    localTip = new THREE.Vector3(0, 1, 0);
  }

  const rMat = rotMat ?? new THREE.Matrix3();
  rMat.setFromMatrix4(bm);
  const edgeDir = localEdge.applyMatrix3(rMat).normalize();
  const tipDir = localTip.applyMatrix3(rMat).normalize();
  return { pIn, pOut, edgeDir, tipDir };
}

export interface TimelineSegment {
  len: number;
  key: 'wind' | 'slash' | 'hold' | 'rec';
}

export interface KinematicMoveSpec {
  id: string;
  name: string;
  subtitle: string;
  weaponKey: string;
  dur: number;
  segments: TimelineSegment[];
  slashWindows: SlashEffectWindow[];
  hitWindows: HitWindowSpec[];
  echoAt: number;
  echoColorHex: string;
  evalFrame: (t: number) => KinematicFrame;
}

/**
 * 将判定窗起点与真实 3D 挥刃视觉同步：
 * 原先多数近战判定窗把 tStart 设在 tWind（蓄力刚结束、刃尖仍停在肩后的瞬间），
 * 导致动画尚未明显挥出就先完成逻辑结算。此处将近战挥砍/突刺窗对齐到
 * 刀刃真正向前摆过中线（约 46% 挥程）后再激活判定，使起手动作可读。
 */
export function resolveEffectiveHitWindowSpan(
  kinematic: Pick<KinematicMoveSpec, 'dur' | 'slashWindows'>,
  hw: HitWindowSpec,
): { tStart: number; tEnd: number } {
  const shape = hw.geometry.shape;
  if (shape === 'projectile' || shape === 'transverse_line' || hw.id === 'gunblade_blast_hw') {
    return { tStart: hw.tStart, tEnd: hw.tEnd };
  }

  const matchedSlash = kinematic.slashWindows.find(
    (sw) => sw.start + sw.tWind <= hw.tStart + 0.035 && sw.start + sw.tSlash >= hw.tEnd - 0.06,
  );
  const baseStart = matchedSlash ? matchedSlash.start + matchedSlash.tWind : hw.tStart;
  const baseEnd = matchedSlash ? matchedSlash.start + matchedSlash.tSlash : hw.tEnd;
  const span = Math.max(0.04, baseEnd - baseStart);
  const effStart = Math.max(hw.tStart, baseStart + span * 0.28);
  const effEnd = Math.min(kinematic.dur, Math.max(hw.tEnd, effStart + 0.05));
  return { tStart: effStart, tEnd: effEnd };
}
