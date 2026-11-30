/**
 * 机关鞘弹射刀（ejector_katana.glb）完整高水准 3渲2 实战攻击模组
 *
 * 严格对齐三份标杆预览文件：
 * 1) ejector_katana_attack_preview.html      — 拔刀平A 3段连击（右斜袈裟 / 左逆风反撩 / 上段纵劈）
 * 2) ejector_katana_sheath_slash_preview.html — 真实空心鞘轨归鞘「收刀斩」（斜劈 → 引刃对口 → 滑入空心鞘 → 咔嗒锁止）
 * 3) ejector_katana_draw_and_bash_preview.html — 真实空心鞘气动弹射「拔刀斩」「突进拔刀斩」「双手鞘击」「大招·出鞘闪」
 *
 * 核心物理亮点：
 * - SHEATH_SLIDE_DIST = 0.94：刀刃精确沿空心机关鞘轴线滑入/弹射出鞘口，附带蓄能震颤、弹簧后坐力与咔嗒锁止回弹；
 * - 全程外弧极坐标插值（零穿胸/零扫地）；
 * - 兼容游戏本体多角色实战与 3D 动作查看器。
 */

import * as THREE from 'three';
import type { HitWindowSpec } from './actionTypes.js';
import {
  basisToQuaternion,
  clamp01,
  easeInOutCubic,
  easeOutCubic,
  easeSlashWhip,
  easeWindup,
  evalSwingPlane,
  lerp,
  type HandPose,
  type KinematicFrame,
  type KinematicMoveSpec,
  type SlashEffectWindow,
  type SwingPlaneConfig,
} from './swingRig.js';
import type { SlashPaletteKey } from './vfxSystem.js';

const BLADE_GRIP_Y = 0.15;
const SHEATH_SLIDE_DIST = 0.94;
const TWO_HAND_PIVOT_Y = 0.02;

const easeOutExpo = (t: number): number => {
  const u = clamp01(t);
  return u >= 1 ? 1 : 1 - Math.pow(2, -10 * u);
};
const easeHeavySmash = (t: number): number => {
  const u = clamp01(t);
  return u < 0.25 ? Math.pow(u / 0.25, 2.2) * 0.16 : 0.16 + 0.84 * (1 - Math.pow(1 - (u - 0.25) / 0.75, 2.6));
};
const easeSheatheLock = (t: number): number => {
  const u = clamp01(t);
  return u < 0.72 ? (u / 0.72) * 0.78 : 0.78 + 0.22 * Math.pow((u - 0.72) / 0.28, 2.4);
};

interface SheathPoseParams {
  ox: number;
  oy: number;
  oz: number;
  ry: number;
  rx: number;
  rz: number;
}

const SHEATH_REST: SheathPoseParams = { ox: 0.42, oy: 0.50, oz: -0.02, ry: 0.26, rx: -1.82, rz: -0.16 };
const SHEATH_CATCH_LOW: SheathPoseParams = { ox: 0.42, oy: 0.52, oz: 0.05, ry: 0.28, rx: -1.78, rz: -0.14 };
const SHEATH_CATCH_MID: SheathPoseParams = { ox: 0.42, oy: 0.54, oz: 0.08, ry: 0.22, rx: -1.76, rz: -0.10 };
const SHEATH_IAIDO: SheathPoseParams = { ox: 0.45, oy: 0.50, oz: 0.06, ry: 0.36, rx: -1.86, rz: -0.14 };
const SHEATH_ULT_FLASH: SheathPoseParams = { ox: 0.46, oy: 0.56, oz: 0.12, ry: 0.14, rx: -1.68, rz: -0.10 };

function lerpSheath(a: SheathPoseParams, b: SheathPoseParams, t: number): SheathPoseParams {
  return {
    ox: lerp(a.ox, b.ox, t),
    oy: lerp(a.oy, b.oy, t),
    oz: lerp(a.oz, b.oz, t),
    ry: lerp(a.ry, b.ry, t),
    rx: lerp(a.rx, b.rx, t),
    rz: lerp(a.rz, b.rz, t),
  };
}

function dirEdgeToQuat(tipDirArr: [number, number, number], rawEdgeArr: [number, number, number]): THREE.Quaternion {
  const tipDir = new THREE.Vector3(...tipDirArr).normalize();
  const rawEdge = new THREE.Vector3(...rawEdgeArr).normalize();
  const edgeDir = rawEdge.clone().addScaledVector(tipDir, -rawEdge.dot(tipDir)).normalize();
  const zAxis = new THREE.Vector3().crossVectors(edgeDir, tipDir).normalize();
  return basisToQuaternion(edgeDir, tipDir, zAxis);
}

function composeBladeM(pose: HandPose, rootPos: THREE.Vector3): THREE.Matrix4 {
  return new THREE.Matrix4()
    .compose(pose.handPos.clone().add(rootPos), pose.quat, new THREE.Vector3(1, 1, 1))
    .multiply(new THREE.Matrix4().makeTranslation(0, BLADE_GRIP_Y, 0));
}

function computeBodyM(rootPos: THREE.Vector3, bodyYaw: number, bodyPitch: number, bodyRoll: number): THREE.Matrix4 {
  return new THREE.Matrix4()
    .makeTranslation(rootPos.x, rootPos.y, rootPos.z)
    .multiply(new THREE.Matrix4().makeRotationY(bodyYaw))
    .multiply(new THREE.Matrix4().makeRotationX(bodyPitch))
    .multiply(new THREE.Matrix4().makeRotationZ(bodyRoll));
}

function computeSheathM(
  bodyM: THREE.Matrix4,
  bodyYaw: number,
  sp: SheathPoseParams = SHEATH_REST,
  lagScale = 1.0,
  vib = 0,
  recoil = 0,
): THREE.Matrix4 {
  const lagYaw = -bodyYaw * 0.14 * lagScale;
  const m = bodyM
    .clone()
    .multiply(new THREE.Matrix4().makeTranslation(sp.ox + vib, sp.oy + vib * 0.6, sp.oz))
    .multiply(new THREE.Matrix4().makeRotationY(sp.ry + lagYaw))
    .multiply(new THREE.Matrix4().makeRotationX(sp.rx))
    .multiply(new THREE.Matrix4().makeRotationZ(sp.rz));
  if (recoil !== 0) m.multiply(new THREE.Matrix4().makeTranslation(0, recoil, 0));
  return m;
}

function matrixToHandPose(m: THREE.Matrix4, localGripOffsetY: number): HandPose {
  const pos = new THREE.Vector3(0, localGripOffsetY, 0).applyMatrix4(m);
  const quat = new THREE.Quaternion().setFromRotationMatrix(m);
  return { handPos: pos, quat };
}

/** 精确求取“刀尖对准黄铜鞘口”时的局部握柄位姿（实现 100% 沿空心鞘轨滑动不穿模！） */
function sheathEntryPoseLocal(
  bodyYaw: number,
  bodyPitch: number,
  bodyRoll: number,
  sp: SheathPoseParams,
  lagScale = 0.2,
  insertRatio = 0.0,
): HandPose {
  const bm = computeBodyM(new THREE.Vector3(0, 0, 0), bodyYaw, bodyPitch, bodyRoll);
  const sm = computeSheathM(bm, bodyYaw, sp, lagScale, 0, 0);
  const slideM = sm.multiply(new THREE.Matrix4().makeTranslation(0, -(1 - insertRatio) * SHEATH_SLIDE_DIST, 0));
  return matrixToHandPose(slideM, -BLADE_GRIP_Y);
}

/** 外弧极坐标混合，防止手臂与刀刃穿胸 */
function blendOuterPolar(from: HandPose, to: HandPose, t: number, arcRadius = 0.56): HandPose {
  const u = clamp01(t);
  const a0 = Math.atan2(from.handPos.x, from.handPos.z);
  const a1 = Math.atan2(to.handPos.x, to.handPos.z);
  let da = a1 - a0;
  if (da > Math.PI) da -= Math.PI * 2;
  if (da < -Math.PI) da += Math.PI * 2;
  const a = a0 + da * u;

  const r0 = Math.hypot(from.handPos.x, from.handPos.z);
  const r1 = Math.hypot(to.handPos.x, to.handPos.z);
  const s = Math.sin(u * Math.PI);
  const r = Math.max(lerp(r0, r1, u) + s * 0.14, arcRadius * s + lerp(r0, r1, u) * (1 - s));
  const y = lerp(from.handPos.y, to.handPos.y, u);
  return {
    handPos: new THREE.Vector3(Math.sin(a) * r, y, Math.cos(a) * r),
    quat: from.quat.clone().slerp(to.quat, u),
  };
}

/** 机关鞘弹射刀中段戒备姿态（对齐标杆） */
export function evalKatanaReadyBlade(breath = 0): HandPose {
  const handPos = new THREE.Vector3(-0.36, 0.62 + breath * 0.015, 0.34);
  return {
    handPos,
    quat: dirEdgeToQuat([0.34, 0.56 + breath * 0.03, 0.75], [0.55, -0.70, 0.35]),
  };
}

/** 机关鞘腰挂矩阵（零穿模余量，对齐 SHEATH_REST） */
export function evalKatanaHipSheathMatrix(
  rootPos: THREE.Vector3,
  bodyYaw: number,
  bodyPitch: number,
  bodyRoll: number,
): THREE.Matrix4 {
  const bm = computeBodyM(rootPos, bodyYaw, bodyPitch, bodyRoll);
  return computeSheathM(bm, bodyYaw, SHEATH_REST, 1.0, 0, 0);
}

// ============================================================================
// 一、基础三段拔刀连斩（右斜袈裟 / 左逆风反撩 / 上段纵劈）
// ============================================================================
interface KatanaSlashDef {
  name: string;
  dur: number;
  tWind: number;
  tSlash: number;
  tHold: number;
  plane: SwingPlaneConfig;
  a0: number;
  aPeak: number;
  aEnd: number;
  w0: number;
  wPeak: number;
  wEnd: number;
  tilt0: number;
  tiltPeak: number;
  tiltEnd: number;
  bodyWindYaw: number;
  bodyEndYaw: number;
  bodyLean: number;
  stepBack: number;
  stepFwd: number;
  hopApex: number;
  power: number;
  arcInBase: number;
  arcOutExt: number;
  trailSpan: number;
  palette: SlashPaletteKey;
  holdLabel?: string;
}

const KATANA_SLASH_1: KatanaSlashDef = {
  name: '1段 · 右斜袈裟斩',
  dur: 0.60,
  tWind: 0.16,
  tSlash: 0.28,
  tHold: 0.38,
  plane: { center: [0, 0.78, 0.14], handR: 0.54, roll: -0.38, pitch: 0.07, yaw: 0.0, edgeSign: 1 },
  a0: -2.02,
  aPeak: 1.76,
  aEnd: 1.90,
  w0: -0.50,
  wPeak: 0.26,
  wEnd: 0.16,
  tilt0: 0.18,
  tiltPeak: -0.02,
  tiltEnd: -0.06,
  bodyWindYaw: -0.62,
  bodyEndYaw: 0.58,
  bodyLean: 0.22,
  stepBack: -0.07,
  stepFwd: 0.26,
  hopApex: 0.025,
  power: 1.0,
  arcInBase: 0.12,
  arcOutExt: 1.14,
  trailSpan: 0.148,
  palette: 'katana_amber',
};

const KATANA_SLASH_2: KatanaSlashDef = {
  name: '2段 · 左逆风反撩',
  dur: 0.56,
  tWind: 0.14,
  tSlash: 0.26,
  tHold: 0.36,
  plane: { center: [0, 0.78, 0.15], handR: 0.54, roll: -0.34, pitch: -0.06, yaw: 0.0, edgeSign: -1 },
  a0: 1.94,
  aPeak: -1.78,
  aEnd: -1.92,
  w0: 0.48,
  wPeak: -0.25,
  wEnd: -0.15,
  tilt0: -0.10,
  tiltPeak: 0.10,
  tiltEnd: 0.14,
  bodyWindYaw: 0.76,
  bodyEndYaw: -0.58,
  bodyLean: 0.18,
  stepBack: -0.06,
  stepFwd: 0.26,
  hopApex: 0.055,
  power: 1.06,
  arcInBase: 0.12,
  arcOutExt: 1.16,
  trailSpan: 0.148,
  palette: 'katana_amber',
};

const KATANA_SLASH_3: KatanaSlashDef = {
  name: '3段 · 上段纵劈',
  dur: 0.68,
  tWind: 0.18,
  tSlash: 0.30,
  tHold: 0.43,
  plane: { center: [-0.18, 0.84, 0.18], handR: 0.46, roll: -1.14, pitch: 0.05, yaw: 0.22, edgeSign: 1 },
  a0: -1.78,
  aPeak: 0.44,
  aEnd: 0.50,
  w0: -0.42,
  wPeak: 0.16,
  wEnd: 0.10,
  tilt0: -0.06,
  tiltPeak: 0.0,
  tiltEnd: 0.0,
  bodyWindYaw: -0.34,
  bodyEndYaw: 0.18,
  bodyLean: 0.19,
  stepBack: -0.08,
  stepFwd: 0.32,
  hopApex: 0.045,
  power: 1.28,
  arcInBase: 0.08,
  arcOutExt: 1.24,
  trailSpan: 0.160,
  palette: 'katana_amber',
  holdLabel: '残心 · 万用衔接位',
};

function evalKatanaSlash(s: KatanaSlashDef, t: number): KinematicFrame {
  const ready = evalKatanaReadyBlade(0);
  const windEnd = evalSwingPlane(s.plane, s.a0, s.w0, s.tilt0);
  const holdEnd = evalSwingPlane(s.plane, s.aEnd, s.wEnd, s.tiltEnd);

  let weapon: HandPose;
  let bodyYaw = -0.20;
  let bodyPitch = 0.04;
  let bodyRoll = 0;
  let squash = 1.0;
  let rootZ = 0;
  let rootY = 0;
  let phase = '收势 · 回中预备';
  let phaseKey: KinematicFrame['phaseKey'] = 'rec';
  let slashActive = false;

  if (t < s.tWind) {
    phase = '起势 · 引刀蓄力';
    phaseKey = 'wind';
    const u = easeWindup(t / s.tWind);
    weapon = blendOuterPolar(ready, windEnd, u);
    bodyYaw = lerp(-0.20, s.bodyWindYaw, u);
    bodyPitch = lerp(0.04, -0.09, u);
    bodyRoll = lerp(0, s.bodyWindYaw > 0 ? 0.06 : -0.06, u);
    squash = lerp(1.0, 0.92, Math.sin(u * Math.PI * 0.65));
    rootZ = lerp(0, s.stepBack, u);
  } else if (t < s.tSlash) {
    phase = '斩击 · 机械锋刃';
    phaseKey = 'slash';
    slashActive = true;
    const raw = (t - s.tWind) / (s.tSlash - s.tWind);
    const u = easeSlashWhip(raw);
    weapon = evalSwingPlane(
      s.plane,
      lerp(s.a0, s.aPeak, u),
      lerp(s.w0, s.wPeak, easeOutCubic(raw)),
      lerp(s.tilt0, s.tiltPeak, u),
    );
    bodyYaw = lerp(s.bodyWindYaw, s.bodyEndYaw, easeOutCubic(raw));
    bodyPitch = lerp(-0.09, s.bodyLean, easeOutCubic(raw));
    bodyRoll = lerp(s.bodyWindYaw > 0 ? 0.06 : -0.06, s.bodyEndYaw > 0 ? -0.07 : 0.07, u);
    squash = 1.0 + Math.sin(raw * Math.PI) * 0.07;
    rootZ = lerp(s.stepBack, s.stepFwd, easeOutCubic(raw));
    rootY = Math.sin(raw * Math.PI) * s.hopApex;
  } else if (t < s.tHold) {
    phase = s.holdLabel ?? '顿帧 · 斩停连段窗';
    phaseKey = 'hold';
    const raw = (t - s.tSlash) / (s.tHold - s.tSlash);
    const u = easeOutCubic(raw);
    const vib = Math.sin(raw * Math.PI * 3.5) * Math.exp(-raw * 3.8) * 0.022;
    weapon = evalSwingPlane(
      s.plane,
      lerp(s.aPeak, s.aEnd, u) + vib,
      lerp(s.wPeak, s.wEnd, u),
      lerp(s.tiltPeak, s.tiltEnd, u),
    );
    bodyYaw = s.bodyEndYaw + Math.sin(raw * Math.PI) * (s.bodyEndYaw > 0 ? 0.035 : -0.035);
    bodyPitch = lerp(s.bodyLean, s.bodyLean * 0.76, u);
    bodyRoll = lerp(s.bodyEndYaw > 0 ? -0.07 : 0.07, s.bodyEndYaw > 0 ? -0.03 : 0.03, u);
    squash = lerp(0.955, 1.0, u);
    rootZ = s.stepFwd + Math.sin(raw * Math.PI * 0.5) * 0.012;
  } else {
    phase = '收势 · 回中预备';
    phaseKey = 'rec';
    const raw = (t - s.tHold) / Math.max(0.001, s.dur - s.tHold);
    const u = easeInOutCubic(raw);
    weapon = blendOuterPolar(holdEnd, ready, u);
    bodyYaw = lerp(s.bodyEndYaw, -0.20, u);
    bodyPitch = lerp(s.bodyLean * 0.76, 0.04, u);
    bodyRoll = lerp(s.bodyEndYaw > 0 ? -0.03 : 0.03, 0, u);
    rootZ = lerp(s.stepFwd, 0, u);
  }

  const rootPos = new THREE.Vector3(0, rootY, rootZ);
  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll,
    squash,
    bladeMatrix: composeBladeM(weapon, rootPos),
    sheathMatrix: evalKatanaHipSheathMatrix(rootPos, bodyYaw, bodyPitch, bodyRoll),
    phase,
    phaseKey,
    slashActive,
  };
}

/** 外弧引导对口过渡（先经安全中继点绕开躯干与地面，再丝滑对准黄铜鞘口） */
function blendAlignToSheath(
  from: HandPose,
  entryPose: HandPose,
  u: number,
  midHand: [number, number, number],
  midTipDir: [number, number, number],
  midEdgeDir: [number, number, number],
  arcRadius = 0.56,
): HandPose {
  const midPose: HandPose = {
    handPos: new THREE.Vector3(...midHand),
    quat: dirEdgeToQuat(midTipDir, midEdgeDir),
  };
  if (u < 0.48) {
    return blendOuterPolar(from, midPose, easeOutCubic(u / 0.48), arcRadius);
  }
  const k = easeInOutCubic((u - 0.48) / 0.52);
  return {
    handPos: midPose.handPos.clone().lerp(entryPose.handPos, k),
    quat: midPose.quat.clone().slerp(entryPose.quat, k),
  };
}

// ============================================================================
// 二、四型「收刀斩」（严格对齐 ejector_katana_sheath_slash_preview.html ①②③④）
// ① 待机直接开（斜劈→外绕对口→咔嗒锁止）
// ② 普攻1段后（归左→前向伸臂直劈即停→回拉对口）
// ③ 普攻2段后（顺势上段纵劈→提刃左绕对口）
// ④ 普攻3段后（移至右下→左上反挑→甩刀振刃→左手提鞘高位归鞘）
// ============================================================================
const SHEATH_SLASH_CFG = {
  tWind: 0.17,
  tSlash: 0.29,
  tAlign: 0.48,
  tSlide: 0.65,
  dur: 0.90,
  plane: { center: [-0.02, 0.80, 0.15] as [number, number, number], handR: 0.54, roll: -0.46, pitch: 0.05, yaw: 0.06, edgeSign: 1 as const } satisfies SwingPlaneConfig,
  a0: -1.96,
  aPeak: 1.54,
  w0: -0.48,
  wPeak: 0.22,
  tilt0: 0.16,
  tiltPeak: 0.04,
};

function evalSheathSlash(t: number): KinematicFrame {
  const ready = evalKatanaReadyBlade(0);
  const windEnd = evalSwingPlane(SHEATH_SLASH_CFG.plane, SHEATH_SLASH_CFG.a0, SHEATH_SLASH_CFG.w0, SHEATH_SLASH_CFG.tilt0);
  const slashEnd = evalSwingPlane(SHEATH_SLASH_CFG.plane, SHEATH_SLASH_CFG.aPeak, SHEATH_SLASH_CFG.wPeak, SHEATH_SLASH_CFG.tiltPeak);

  let rootZ = 0;
  let rootY = 0;
  let bodyYaw = -0.20;
  let bodyPitch = 0.04;
  let bodyRoll = 0;
  let squash = 1.0;
  let sheathParams = SHEATH_REST;
  let sheathLag = 1.0;
  let lockKick = 0;
  let sheathInsert = -1;
  let weapon: HandPose = ready;
  let phase = '收刀斩① · 咔嗒锁止';
  let phaseKey: KinematicFrame['phaseKey'] = 'rec';
  let slashActive = false;
  let lockFlash: KinematicFrame['lockFlash'];

  if (t < SHEATH_SLASH_CFG.tWind) {
    phase = '收刀斩① · 高举蓄势';
    phaseKey = 'wind';
    const u = easeWindup(t / SHEATH_SLASH_CFG.tWind);
    weapon = blendOuterPolar(ready, windEnd, u);
    bodyYaw = lerp(-0.20, -0.58, u);
    bodyPitch = lerp(0.04, -0.10, u);
    bodyRoll = lerp(0, -0.07, u);
    squash = lerp(1.0, 0.93, Math.sin(u * Math.PI * 0.65));
    rootZ = lerp(0, -0.07, u);
  } else if (t < SHEATH_SLASH_CFG.tSlash) {
    phase = '收刀斩① · 右上→左下斜劈';
    phaseKey = 'slash';
    slashActive = true;
    const raw = (t - SHEATH_SLASH_CFG.tWind) / (SHEATH_SLASH_CFG.tSlash - SHEATH_SLASH_CFG.tWind);
    const u = easeSlashWhip(raw);
    weapon = evalSwingPlane(
      SHEATH_SLASH_CFG.plane,
      lerp(SHEATH_SLASH_CFG.a0, SHEATH_SLASH_CFG.aPeak, u),
      lerp(SHEATH_SLASH_CFG.w0, SHEATH_SLASH_CFG.wPeak, easeOutCubic(raw)),
      lerp(SHEATH_SLASH_CFG.tilt0, SHEATH_SLASH_CFG.tiltPeak, u),
    );
    bodyYaw = lerp(-0.58, 0.46, easeOutCubic(raw));
    bodyPitch = lerp(-0.10, 0.20, easeOutCubic(raw));
    bodyRoll = lerp(-0.07, 0.08, u);
    squash = 1.0 + Math.sin(raw * Math.PI) * 0.07;
    rootZ = lerp(-0.07, 0.28, easeOutCubic(raw));
    rootY = Math.sin(raw * Math.PI) * 0.03;
  } else if (t < SHEATH_SLASH_CFG.tAlign) {
    phase = '收刀斩① · 顺势引刃对口';
    phaseKey = 'hold';
    const u = clamp01((t - SHEATH_SLASH_CFG.tSlash) / (SHEATH_SLASH_CFG.tAlign - SHEATH_SLASH_CFG.tSlash));
    const eu = easeInOutCubic(u);
    bodyYaw = lerp(0.46, 0.28, eu);
    bodyPitch = lerp(0.20, 0.08, eu);
    bodyRoll = lerp(0.08, 0.0, eu);
    rootZ = 0.28;
    sheathParams = lerpSheath(SHEATH_REST, SHEATH_CATCH_LOW, eu);
    sheathLag = lerp(1.0, 0.15, eu);
    const entryP = sheathEntryPoseLocal(bodyYaw, bodyPitch, bodyRoll, sheathParams, sheathLag, 0);
    weapon = blendAlignToSheath(slashEnd, entryP, u, [0.58, 0.78, 0.42], [0.85, 0.08, -0.52], [0.42, -0.62, 0.66]);
  } else if (t < SHEATH_SLASH_CFG.tSlide) {
    phase = '收刀斩① · 沿空心轨归鞘';
    phaseKey = 'rec';
    const raw = clamp01((t - SHEATH_SLASH_CFG.tAlign) / (SHEATH_SLASH_CFG.tSlide - SHEATH_SLASH_CFG.tAlign));
    sheathInsert = easeSheatheLock(raw);
    bodyYaw = lerp(0.28, 0.20, easeOutCubic(raw));
    bodyPitch = lerp(0.08, 0.04, easeOutCubic(raw));
    rootZ = 0.28;
    sheathParams = lerpSheath(SHEATH_CATCH_LOW, SHEATH_REST, easeInOutCubic(raw));
    sheathLag = 0.15;
  } else {
    phase = '收刀斩① · 咔嗒锁止（已入鞘）';
    phaseKey = 'rec';
    const tSince = t - SHEATH_SLASH_CFG.tSlide;
    const raw = clamp01(tSince / Math.max(0.001, SHEATH_SLASH_CFG.dur - SHEATH_SLASH_CFG.tSlide));
    lockKick = Math.sin(clamp01(tSince / 0.09) * Math.PI) * 0.026 * Math.exp(-tSince * 14);
    bodyYaw = 0.20;
    bodyPitch = 0.04 + Math.sin(clamp01(tSince / 0.14) * Math.PI) * 0.025;
    rootZ = lerp(0.28, 0, easeInOutCubic(clamp01((raw - 0.4) / 0.6)));
    sheathParams = SHEATH_REST;
    sheathLag = 0.15;
    sheathInsert = 1.0;
    const flash = clamp01(1 - tSince / 0.16);
    if (flash > 0.04) lockFlash = { localY: -0.015, intensity: flash };
  }

  const rootPos = new THREE.Vector3(0, rootY, rootZ);
  const bm = computeBodyM(rootPos, bodyYaw, bodyPitch, bodyRoll);
  const sheathMatrix = computeSheathM(bm, bodyYaw, sheathParams, sheathLag, 0, lockKick);
  const bladeMatrix =
    sheathInsert >= 0
      ? sheathMatrix.clone().multiply(new THREE.Matrix4().makeTranslation(0, -(1 - sheathInsert) * SHEATH_SLIDE_DIST, 0))
      : composeBladeM(weapon, rootPos);

  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll,
    squash,
    bladeMatrix,
    sheathMatrix,
    phase,
    phaseKey,
    slashActive,
    lockFlash,
  };
}

/** 带半径覆写的倾斜挥砍平面求值（用于收刀斩②右臂伸直前斩） */
function evalSwingPlaneRadius(
  cfg: SwingPlaneConfig,
  angle: number,
  wristOff: number,
  coneTilt: number,
  handR: number,
): HandPose {
  return evalSwingPlane({ ...cfg, handR }, angle, wristOff, coneTilt);
}

const S2_NOTO_CFG = {
  tTuck: 0.15,
  tSlash: 0.27,
  tStop: 0.37,
  tAlign: 0.54,
  tSlide: 0.72,
  dur: 1.00,
  plane: { center: [0.06, 0.68, 0.08] as [number, number, number], handR: 0.45, roll: -0.14, pitch: -0.02, yaw: 0.0, edgeSign: -1 as const } satisfies SwingPlaneConfig,
  a0: 2.08,
  aPeak: 0.10,
  w0: 0.44,
  wPeak: -0.05,
  r0: 0.45,
  rPeak: 0.65,
};

/** ② 普攻1段后收刀斩：顺势归左蓄刀 → 左侧前斩右臂伸直即停 → 左侧回拉对口 → 咔嗒锁止 */
function evalSheathFromHit1(t: number): KinematicFrame {
  const h1Exit = evalSwingPlane(KATANA_SLASH_1.plane, KATANA_SLASH_1.aEnd, KATANA_SLASH_1.wEnd, KATANA_SLASH_1.tiltEnd);
  const tuckEnd = evalSwingPlaneRadius(S2_NOTO_CFG.plane, S2_NOTO_CFG.a0, S2_NOTO_CFG.w0, -0.04, S2_NOTO_CFG.r0);
  const stopEnd = evalSwingPlaneRadius(S2_NOTO_CFG.plane, S2_NOTO_CFG.aPeak, S2_NOTO_CFG.wPeak, 0.0, S2_NOTO_CFG.rPeak);

  let rootZ = 0;
  let rootY = 0;
  let bodyYaw = KATANA_SLASH_1.bodyEndYaw;
  let bodyPitch = 0.16;
  let bodyRoll = -0.03;
  let squash = 1.0;
  let weapon = h1Exit;
  let sheathParams = SHEATH_REST;
  let sheathLag = 1.0;
  let lockKick = 0;
  let sheathInsert = -1;
  let phase = '收刀斩② · 咔嗒锁止';
  let phaseKey: KinematicFrame['phaseKey'] = 'rec';
  let slashActive = false;
  let lockFlash: KinematicFrame['lockFlash'];

  if (t < S2_NOTO_CFG.tTuck) {
    phase = '收刀斩② · 顺势归左蓄刀';
    phaseKey = 'wind';
    const u = easeWindup(t / S2_NOTO_CFG.tTuck);
    weapon = blendOuterPolar(h1Exit, tuckEnd, u, 0.46);
    bodyYaw = lerp(KATANA_SLASH_1.bodyEndYaw, 0.84, u);
    bodyPitch = lerp(0.16, 0.06, u);
    bodyRoll = lerp(-0.03, 0.07, u);
    squash = lerp(1.0, 0.91, Math.sin(u * Math.PI * 0.7));
    rootZ = lerp(0, -0.05, u);
  } else if (t < S2_NOTO_CFG.tSlash) {
    phase = '收刀斩② · 左侧前斩（伸直即停）';
    phaseKey = 'slash';
    slashActive = true;
    const raw = (t - S2_NOTO_CFG.tTuck) / (S2_NOTO_CFG.tSlash - S2_NOTO_CFG.tTuck);
    const u = easeSlashWhip(raw);
    weapon = evalSwingPlaneRadius(
      S2_NOTO_CFG.plane,
      lerp(S2_NOTO_CFG.a0, S2_NOTO_CFG.aPeak, u),
      lerp(S2_NOTO_CFG.w0, S2_NOTO_CFG.wPeak, easeOutCubic(raw)),
      lerp(-0.04, 0.0, u),
      lerp(S2_NOTO_CFG.r0, S2_NOTO_CFG.rPeak, easeOutCubic(raw)),
    );
    bodyYaw = lerp(0.84, 0.04, easeOutCubic(raw));
    bodyPitch = lerp(0.06, 0.18, easeOutCubic(raw));
    bodyRoll = lerp(0.07, -0.02, u);
    squash = 1.0 + Math.sin(raw * Math.PI) * 0.06;
    rootZ = lerp(-0.05, 0.26, easeOutCubic(raw));
    rootY = Math.sin(raw * Math.PI) * 0.025;
  } else if (t < S2_NOTO_CFG.tStop) {
    phase = '收刀斩② · 右臂伸直定格';
    phaseKey = 'hold';
    const raw = (t - S2_NOTO_CFG.tSlash) / (S2_NOTO_CFG.tStop - S2_NOTO_CFG.tSlash);
    const vib = Math.sin(raw * Math.PI * 4.0) * Math.exp(-raw * 4.5) * 0.014;
    weapon = evalSwingPlaneRadius(S2_NOTO_CFG.plane, S2_NOTO_CFG.aPeak + vib, S2_NOTO_CFG.wPeak, 0, S2_NOTO_CFG.rPeak);
    bodyYaw = 0.04;
    bodyPitch = lerp(0.18, 0.12, easeOutCubic(raw));
    bodyRoll = -0.02;
    rootZ = 0.26;
  } else if (t < S2_NOTO_CFG.tAlign) {
    phase = '收刀斩② · 回拉对鞘口';
    phaseKey = 'rec';
    const raw = clamp01((t - S2_NOTO_CFG.tStop) / (S2_NOTO_CFG.tAlign - S2_NOTO_CFG.tStop));
    const eu = easeInOutCubic(raw);
    bodyYaw = lerp(0.04, 0.24, eu);
    bodyPitch = lerp(0.12, 0.06, eu);
    bodyRoll = 0;
    rootZ = 0.26;
    sheathParams = lerpSheath(SHEATH_REST, SHEATH_CATCH_MID, eu);
    sheathLag = lerp(1.0, 0.15, eu);
    const entryP = sheathEntryPoseLocal(bodyYaw, bodyPitch, bodyRoll, sheathParams, sheathLag, 0);
    weapon = blendAlignToSheath(stopEnd, entryP, raw, [0.54, 0.78, 0.64], [0.80, 0.14, 0.58], [-0.40, -0.78, 0.48]);
  } else if (t < S2_NOTO_CFG.tSlide) {
    phase = '收刀斩② · 归鞘收回';
    phaseKey = 'rec';
    const raw = clamp01((t - S2_NOTO_CFG.tAlign) / (S2_NOTO_CFG.tSlide - S2_NOTO_CFG.tAlign));
    sheathInsert = easeSheatheLock(raw);
    bodyYaw = lerp(0.24, 0.18, easeOutCubic(raw));
    bodyPitch = lerp(0.06, 0.04, easeOutCubic(raw));
    rootZ = 0.26;
    sheathParams = lerpSheath(SHEATH_CATCH_MID, SHEATH_REST, easeInOutCubic(raw));
    sheathLag = 0.15;
  } else {
    phase = '收刀斩② · 咔嗒锁止（已入鞘）';
    phaseKey = 'rec';
    const tSince = t - S2_NOTO_CFG.tSlide;
    const raw = clamp01(tSince / Math.max(0.001, S2_NOTO_CFG.dur - S2_NOTO_CFG.tSlide));
    lockKick = Math.sin(clamp01(tSince / 0.09) * Math.PI) * 0.024 * Math.exp(-tSince * 14);
    bodyYaw = 0.18;
    bodyPitch = 0.04 + Math.sin(clamp01(tSince / 0.14) * Math.PI) * 0.022;
    rootZ = lerp(0.26, 0, easeInOutCubic(clamp01((raw - 0.45) / 0.55)));
    sheathParams = SHEATH_REST;
    sheathLag = 0.15;
    sheathInsert = 1.0;
    const flash = clamp01(1 - tSince / 0.16);
    if (flash > 0.04) lockFlash = { localY: -0.015, intensity: flash };
  }

  const rootPos = new THREE.Vector3(0, rootY, rootZ);
  const bm = computeBodyM(rootPos, bodyYaw, bodyPitch, bodyRoll);
  const sheathMatrix = computeSheathM(bm, bodyYaw, sheathParams, sheathLag, 0, lockKick);
  const bladeMatrix =
    sheathInsert >= 0
      ? sheathMatrix.clone().multiply(new THREE.Matrix4().makeTranslation(0, -(1 - sheathInsert) * SHEATH_SLIDE_DIST, 0))
      : composeBladeM(weapon, rootPos);
  return { rootPos, bodyYaw, bodyPitch, bodyRoll, squash, bladeMatrix, sheathMatrix, phase, phaseKey, slashActive, lockFlash };
}

const S3_NOTO_CFG = {
  tWind: 0.18,
  tSlash: 0.30,
  tHold: 0.38,
  tAlign: 0.55,
  tSlide: 0.72,
  dur: 1.04,
};

/** ③ 普攻2段后收刀斩：顺接第3段上段踏步纵劈 → 劈落后直接引刃对口 → 咔嗒锁止 */
function evalSheathFromHit2(t: number): KinematicFrame {
  const h2Exit = evalSwingPlane(KATANA_SLASH_2.plane, KATANA_SLASH_2.aEnd, KATANA_SLASH_2.wEnd, KATANA_SLASH_2.tiltEnd);
  const windEnd = evalSwingPlane(KATANA_SLASH_3.plane, KATANA_SLASH_3.a0, KATANA_SLASH_3.w0, KATANA_SLASH_3.tilt0);
  const holdEnd = evalSwingPlane(KATANA_SLASH_3.plane, KATANA_SLASH_3.aEnd, KATANA_SLASH_3.wEnd, 0);

  let rootZ = 0;
  let rootY = 0;
  let bodyYaw = KATANA_SLASH_2.bodyEndYaw;
  let bodyPitch = 0.14;
  let bodyRoll = 0.03;
  let squash = 1.0;
  let weapon = h2Exit;
  let sheathParams = SHEATH_REST;
  let sheathLag = 1.0;
  let lockKick = 0;
  let sheathInsert = -1;
  let phase = '收刀斩③ · 咔嗒锁止';
  let phaseKey: KinematicFrame['phaseKey'] = 'rec';
  let slashActive = false;
  let lockFlash: KinematicFrame['lockFlash'];

  if (t < S3_NOTO_CFG.tWind) {
    phase = '收刀斩③ · 顺势上段举刀';
    phaseKey = 'wind';
    const u = easeWindup(t / S3_NOTO_CFG.tWind);
    weapon = blendOuterPolar(h2Exit, windEnd, u);
    bodyYaw = lerp(KATANA_SLASH_2.bodyEndYaw, KATANA_SLASH_3.bodyWindYaw, u);
    bodyPitch = lerp(0.14, -0.09, u);
    bodyRoll = lerp(0.03, -0.06, u);
    squash = lerp(1.0, 0.92, Math.sin(u * Math.PI * 0.65));
    rootZ = lerp(0, KATANA_SLASH_3.stepBack, u);
  } else if (t < S3_NOTO_CFG.tSlash) {
    phase = '收刀斩③ · 踏步纵劈';
    phaseKey = 'slash';
    slashActive = true;
    const raw = (t - S3_NOTO_CFG.tWind) / (S3_NOTO_CFG.tSlash - S3_NOTO_CFG.tWind);
    const u = easeSlashWhip(raw);
    weapon = evalSwingPlane(
      KATANA_SLASH_3.plane,
      lerp(KATANA_SLASH_3.a0, KATANA_SLASH_3.aPeak, u),
      lerp(KATANA_SLASH_3.w0, KATANA_SLASH_3.wPeak, easeOutCubic(raw)),
      lerp(KATANA_SLASH_3.tilt0, 0, u),
    );
    bodyYaw = lerp(KATANA_SLASH_3.bodyWindYaw, KATANA_SLASH_3.bodyEndYaw, easeOutCubic(raw));
    bodyPitch = lerp(-0.09, KATANA_SLASH_3.bodyLean, easeOutCubic(raw));
    bodyRoll = lerp(-0.06, -0.04, u);
    squash = 1.0 + Math.sin(raw * Math.PI) * 0.075;
    rootZ = lerp(KATANA_SLASH_3.stepBack, KATANA_SLASH_3.stepFwd, easeOutCubic(raw));
    rootY = Math.sin(raw * Math.PI) * KATANA_SLASH_3.hopApex;
  } else if (t < S3_NOTO_CFG.tHold) {
    phase = '收刀斩③ · 劈落定锋';
    phaseKey = 'hold';
    const raw = (t - S3_NOTO_CFG.tSlash) / (S3_NOTO_CFG.tHold - S3_NOTO_CFG.tSlash);
    const u = easeOutCubic(raw);
    weapon = evalSwingPlane(
      KATANA_SLASH_3.plane,
      lerp(KATANA_SLASH_3.aPeak, KATANA_SLASH_3.aEnd, u),
      lerp(KATANA_SLASH_3.wPeak, KATANA_SLASH_3.wEnd, u),
      0,
    );
    bodyYaw = KATANA_SLASH_3.bodyEndYaw;
    bodyPitch = lerp(KATANA_SLASH_3.bodyLean, 0.14, u);
    bodyRoll = -0.03;
    rootZ = KATANA_SLASH_3.stepFwd;
  } else if (t < S3_NOTO_CFG.tAlign) {
    phase = '收刀斩③ · 劈后直接引刃对口';
    phaseKey = 'rec';
    const raw = clamp01((t - S3_NOTO_CFG.tHold) / (S3_NOTO_CFG.tAlign - S3_NOTO_CFG.tHold));
    const eu = easeInOutCubic(raw);
    bodyYaw = lerp(KATANA_SLASH_3.bodyEndYaw, 0.24, eu);
    bodyPitch = lerp(0.14, 0.06, eu);
    bodyRoll = lerp(-0.03, 0, eu);
    rootZ = KATANA_SLASH_3.stepFwd;
    sheathParams = lerpSheath(SHEATH_REST, SHEATH_CATCH_MID, eu);
    sheathLag = lerp(1.0, 0.15, eu);
    const entryP = sheathEntryPoseLocal(bodyYaw, bodyPitch, bodyRoll, sheathParams, sheathLag, 0);
    weapon = blendAlignToSheath(holdEnd, entryP, raw, [0.46, 0.84, 0.66], [0.84, 0.06, 0.54], [0.22, -0.94, -0.24]);
  } else if (t < S3_NOTO_CFG.tSlide) {
    phase = '收刀斩③ · 直接归鞘';
    phaseKey = 'rec';
    const raw = clamp01((t - S3_NOTO_CFG.tAlign) / (S3_NOTO_CFG.tSlide - S3_NOTO_CFG.tAlign));
    sheathInsert = easeSheatheLock(raw);
    bodyYaw = lerp(0.24, 0.18, easeOutCubic(raw));
    bodyPitch = lerp(0.06, 0.04, easeOutCubic(raw));
    rootZ = KATANA_SLASH_3.stepFwd;
    sheathParams = lerpSheath(SHEATH_CATCH_MID, SHEATH_REST, easeInOutCubic(raw));
    sheathLag = 0.15;
  } else {
    phase = '收刀斩③ · 咔嗒锁止（已入鞘）';
    phaseKey = 'rec';
    const tSince = t - S3_NOTO_CFG.tSlide;
    const raw = clamp01(tSince / Math.max(0.001, S3_NOTO_CFG.dur - S3_NOTO_CFG.tSlide));
    lockKick = Math.sin(clamp01(tSince / 0.09) * Math.PI) * 0.026 * Math.exp(-tSince * 14);
    bodyYaw = 0.18;
    bodyPitch = 0.04 + Math.sin(clamp01(tSince / 0.14) * Math.PI) * 0.025;
    rootZ = lerp(KATANA_SLASH_3.stepFwd, 0, easeInOutCubic(clamp01((raw - 0.45) / 0.55)));
    sheathParams = SHEATH_REST;
    sheathLag = 0.15;
    sheathInsert = 1.0;
    const flash = clamp01(1 - tSince / 0.16);
    if (flash > 0.04) lockFlash = { localY: -0.015, intensity: flash };
  }

  const rootPos = new THREE.Vector3(0, rootY, rootZ);
  const bm = computeBodyM(rootPos, bodyYaw, bodyPitch, bodyRoll);
  const sheathMatrix = computeSheathM(bm, bodyYaw, sheathParams, sheathLag, 0, lockKick);
  const bladeMatrix =
    sheathInsert >= 0
      ? sheathMatrix.clone().multiply(new THREE.Matrix4().makeTranslation(0, -(1 - sheathInsert) * SHEATH_SLIDE_DIST, 0))
      : composeBladeM(weapon, rootPos);
  return { rootPos, bodyYaw, bodyPitch, bodyRoll, squash, bladeMatrix, sheathMatrix, phase, phaseKey, slashActive, lockFlash };
}

// ============================================================================
// 三、气动弹射「拔刀斩①」&「突进拔刀斩②」（对齐 ejector_katana_draw_and_bash_preview.html）
// 握柄解锁闪芒 → 整鞘高压震颤蓄能 → 弹簧气动直出空心轨 + 鞘体后坐力 → 左下向右上爆发拔刀斩！
// ============================================================================
const DRAW_PLANE: SwingPlaneConfig = {
  center: [0.02, 0.78, 0.16],
  handR: 0.50,
  roll: -0.52,
  pitch: -0.04,
  yaw: 0.0,
  edgeSign: -1,
};

interface DrawSlashDef {
  isDash: boolean;
  tGrip: number;
  tCharge: number;
  tEject: number;
  tSlash: number;
  tHold: number;
  dur: number;
  dashDist: number;
  a0: number;
  aPeak: number;
  aEnd: number;
  w0: number;
  wPeak: number;
  wEnd: number;
  power: number;
  arcOutExt: number;
  arcInBase: number;
  trailSpan: number;
}

const DRAW_NORMAL: DrawSlashDef = {
  isDash: false,
  tGrip: 0.11,
  tCharge: 0.29,
  tEject: 0.34,
  tSlash: 0.46,
  tHold: 0.66,
  dur: 0.90,
  dashDist: 0.46,
  a0: 1.74,
  aPeak: -1.76,
  aEnd: -1.88,
  w0: 0.36,
  wPeak: -0.24,
  wEnd: -0.14,
  power: 1.28,
  arcOutExt: 1.28,
  arcInBase: 0.08,
  trailSpan: 0.185,
};

const DRAW_DASH: DrawSlashDef = {
  isDash: true,
  tGrip: 0.10,
  tCharge: 0.28,
  tEject: 0.33,
  tSlash: 0.47,
  tHold: 0.68,
  dur: 0.94,
  dashDist: 1.95,
  a0: 1.78,
  aPeak: -1.82,
  aEnd: -1.94,
  w0: 0.38,
  wPeak: -0.26,
  wEnd: -0.15,
  power: 1.42,
  arcOutExt: 1.36,
  arcInBase: 0.06,
  trailSpan: 0.205,
};

const DRAW_DASH_PATH_SCARS = [
  { x: -0.06, y: 0.74, z: 0.34, roll: -0.52, yaw: 0.14, tAt: 0.345, rad: 1.05 },
  { x: 0.08, y: 0.86, z: 0.78, roll: 0.46, yaw: -0.18, tAt: 0.372, rad: 1.15 },
  { x: -0.05, y: 0.78, z: 1.22, roll: -0.34, yaw: 0.10, tAt: 0.398, rad: 1.22 },
  { x: 0.06, y: 0.92, z: 1.66, roll: 0.62, yaw: -0.14, tAt: 0.425, rad: 1.18 },
  { x: -0.02, y: 0.84, z: 2.04, roll: -0.58, yaw: 0.08, tAt: 0.452, rad: 1.32 },
] as const;

function evalDrawSlash(cfg: DrawSlashDef, t: number): KinematicFrame {
  let rootZ = 0;
  let rootY = 0;
  let bodyYaw = 0.20;
  let bodyPitch = 0.04;
  let bodyRoll = 0;
  let squash = 1.0;
  let sheathParams = SHEATH_REST;
  let sheathLag = 0.2;
  let sheathVib = 0;
  let sheathRecoil = 0;
  let sheathInsert = 1.0;
  let weapon: HandPose = evalKatanaReadyBlade(0);
  let phase = '拔刀斩 · 残心';
  let phaseKey: KinematicFrame['phaseKey'] = 'rec';
  let slashActive = false;
  let sheathEnergy = 0;
  let gripFlash: KinematicFrame['gripFlash'];
  let ejectExhaust: KinematicFrame['ejectExhaust'];

  if (t < cfg.tGrip) {
    phase = cfg.isDash ? '突进拔刀斩 · 握柄解锁' : '拔刀斩 · 握柄解锁';
    phaseKey = 'wind';
    const u = easeOutCubic(t / cfg.tGrip);
    bodyYaw = lerp(0.20, 0.48, u);
    bodyPitch = lerp(0.04, 0.16, u);
    bodyRoll = lerp(0, 0.06, u);
    squash = lerp(1.0, 0.91, u);
    sheathParams = lerpSheath(SHEATH_REST, SHEATH_IAIDO, u);
    sheathInsert = 1.0;
    sheathEnergy = u * 0.25;
    const glint = Math.sin(clamp01((t - 0.01) / (cfg.tGrip - 0.01)) * Math.PI);
    if (glint > 0.03) gripFlash = { localY: -0.10, intensity: glint };
  } else if (t < cfg.tCharge) {
    phase = cfg.isDash ? '突进拔刀斩 · 整鞘过载蓄能' : '拔刀斩 · 整鞘高压蓄能';
    phaseKey = 'wind';
    const u = clamp01((t - cfg.tGrip) / (cfg.tCharge - cfg.tGrip));
    const eu = easeOutCubic(u);
    bodyYaw = lerp(0.48, cfg.isDash ? 0.68 : 0.58, eu);
    bodyPitch = lerp(0.16, cfg.isDash ? 0.28 : 0.20, eu);
    bodyRoll = 0.07;
    squash = lerp(0.91, cfg.isDash ? 0.82 : 0.87, eu);
    rootZ = lerp(0, cfg.isDash ? -0.14 : -0.06, eu);
    sheathParams = SHEATH_IAIDO;
    sheathVib = Math.sin(t * 95.0) * 0.008 * u * (cfg.isDash ? 1.3 : 1.0);
    sheathInsert = 1.0;
    sheathEnergy = lerp(0.25, cfg.isDash ? 1.15 : 0.95, eu);
    const gf = Math.max(0, 1 - u * 4.0) * 0.35;
    if (gf > 0.04) gripFlash = { localY: -0.10, intensity: gf };
  } else if (t < cfg.tEject) {
    phase = cfg.isDash ? '突进拔刀斩 · 机关弹射爆发！' : '拔刀斩 · 气动弹射出鞘！';
    phaseKey = 'slash';
    slashActive = true;
    const u = easeOutCubic(clamp01((t - cfg.tCharge) / (cfg.tEject - cfg.tCharge)));
    const baseBack = cfg.isDash ? -0.14 : -0.06;
    rootZ = lerp(baseBack, baseBack + (cfg.isDash ? 0.34 : 0.10), u);
    rootY = Math.sin(u * Math.PI * 0.5) * (cfg.isDash ? 0.04 : 0.02);
    bodyYaw = lerp(cfg.isDash ? 0.68 : 0.58, 0.35, u);
    bodyPitch = lerp(cfg.isDash ? 0.28 : 0.20, 0.26, u);
    bodyRoll = 0.07;
    squash = lerp(0.84, 1.08, u);
    sheathParams = SHEATH_IAIDO;
    sheathRecoil = Math.sin(u * Math.PI) * 0.065;
    sheathInsert = lerp(1.0, 0.02, u);
    sheathEnergy = lerp(1.0, 0.55, u);
    ejectExhaust = { localY: 1.03, intensity: 1.0 - u * 0.35 };
  } else if (t < cfg.tSlash) {
    phase = cfg.isDash ? '突进拔刀斩 · 疾影右上裂空斩' : '拔刀斩 · 左下→右上爆发斩';
    phaseKey = 'slash';
    slashActive = true;
    const raw = clamp01((t - cfg.tEject) / (cfg.tSlash - cfg.tEject));
    const u = easeSlashWhip(raw);
    const startZ = cfg.isDash ? -0.14 + 0.34 : -0.06 + 0.10;
    rootZ = lerp(startZ, cfg.dashDist, cfg.isDash ? easeOutExpo(raw) : easeOutCubic(raw));
    rootY = Math.sin(raw * Math.PI) * (cfg.isDash ? 0.08 : 0.045);
    bodyYaw = lerp(0.35, -0.56, easeOutCubic(raw));
    bodyPitch = lerp(0.26, -0.06, easeOutCubic(raw));
    bodyRoll = lerp(0.07, -0.09, u);
    squash = 1.0 + Math.sin(raw * Math.PI) * (cfg.isDash ? 0.10 : 0.07);
    sheathParams = lerpSheath(SHEATH_IAIDO, SHEATH_REST, easeOutCubic(raw));
    sheathLag = 1.0;
    sheathInsert = -1;
    sheathEnergy = Math.max(0, 0.55 * (1 - raw * 1.6));
    const eb = Math.max(0, 0.65 * (1 - raw * 2.2));
    if (eb > 0.04) ejectExhaust = { localY: 1.03, intensity: eb };

    const sw = evalSwingPlane(
      DRAW_PLANE,
      lerp(cfg.a0, cfg.aPeak, u),
      lerp(cfg.w0, cfg.wPeak, easeOutCubic(raw)),
      lerp(0.06, 0.14, u),
    );
    if (raw < 0.18) {
      const ejPose = sheathEntryPoseLocal(0.35, 0.26, 0.07, SHEATH_IAIDO, 0.2, 0.02);
      const b = easeOutCubic(raw / 0.18);
      weapon = {
        handPos: ejPose.handPos.clone().lerp(sw.handPos, b),
        quat: ejPose.quat.clone().slerp(sw.quat, b),
      };
    } else {
      weapon = sw;
    }
  } else if (t < cfg.tHold) {
    phase = cfg.isDash ? '突进拔刀斩 · 残心定锋' : '拔刀斩 · 斩停残心';
    phaseKey = 'hold';
    const raw = clamp01((t - cfg.tSlash) / (cfg.tHold - cfg.tSlash));
    const u = easeOutCubic(clamp01(raw * 2.2));
    const vib = Math.sin(raw * Math.PI * 5.0) * Math.exp(-raw * 4.5) * 0.022;
    rootZ = cfg.dashDist + Math.sin(clamp01(raw * 3) * Math.PI * 0.5) * 0.03;
    bodyYaw = -0.56;
    bodyPitch = lerp(-0.06, 0.02, u);
    bodyRoll = lerp(-0.09, -0.04, u);
    sheathParams = SHEATH_REST;
    sheathLag = 1.0;
    sheathInsert = -1;
    weapon = evalSwingPlane(DRAW_PLANE, lerp(cfg.aPeak, cfg.aEnd, u) + vib, lerp(cfg.wPeak, cfg.wEnd, u), 0.14);
  } else {
    phase = '收势 · 回归中段预备';
    phaseKey = 'rec';
    const raw = clamp01((t - cfg.tHold) / Math.max(0.001, cfg.dur - cfg.tHold));
    const u = easeInOutCubic(raw);
    rootZ = lerp(cfg.dashDist + 0.03, 0, u);
    bodyYaw = lerp(-0.56, -0.20, u);
    bodyPitch = lerp(0.02, 0.04, u);
    bodyRoll = lerp(-0.04, 0, u);
    sheathParams = SHEATH_REST;
    sheathLag = 1.0;
    sheathInsert = -1;
    const endW = evalSwingPlane(DRAW_PLANE, cfg.aEnd, cfg.wEnd, 0.14);
    weapon = blendOuterPolar(endW, evalKatanaReadyBlade(0), u, 0.54);
  }

  let dashPathScars: KinematicFrame['dashPathScars'];
  let sonicRings: KinematicFrame['sonicRings'];
  if (cfg.isDash) {
    const scars = DRAW_DASH_PATH_SCARS.map((sc) => ({
      pos: new THREE.Vector3(sc.x, sc.y, sc.z),
      roll: sc.roll,
      yaw: sc.yaw,
      age: (t - sc.tAt) / 0.58,
      rad: sc.rad,
    })).filter((s) => s.age > 0 && s.age < 1);
    if (scars.length > 0) dashPathScars = scars;

    const rings = [
      { pos: new THREE.Vector3(0, 0.76, 0.45), age: (t - 0.355) / 0.22 },
      { pos: new THREE.Vector3(0, 0.76, 1.28), age: (t - 0.405) / 0.22 },
    ].filter((r) => r.age > 0 && r.age < 1);
    if (rings.length > 0) sonicRings = rings;
  }

  const rootPos = new THREE.Vector3(0, rootY, rootZ);
  const bm = computeBodyM(rootPos, bodyYaw, bodyPitch, bodyRoll);
  const sheathMatrix = computeSheathM(bm, bodyYaw, sheathParams, sheathLag, sheathVib, sheathRecoil);
  const bladeMatrix =
    sheathInsert >= 0
      ? sheathMatrix.clone().multiply(new THREE.Matrix4().makeTranslation(0, -(1 - sheathInsert) * SHEATH_SLIDE_DIST, 0))
      : composeBladeM(weapon, rootPos);

  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll,
    squash,
    bladeMatrix,
    sheathMatrix,
    phase,
    phaseKey,
    slashActive,
    sheathEnergy,
    bladeEnergy: sheathEnergy * 0.35,
    energyColorHex: '#24CCFF',
    gripFlash,
    ejectExhaust,
    dashPathScars,
    sonicRings,
  };
}

// ============================================================================
// 四、双手合握鞘击 · 左上重砸（对齐 ejector_katana_draw_and_bash_preview.html PART B）
// ============================================================================
const BASH1_PLANE: SwingPlaneConfig = {
  center: [0.0, 0.86, 0.34],
  handR: 0.54,
  roll: 0.58,
  pitch: 0.04,
  yaw: 0.0,
  edgeSign: -1,
};
const BASH1_CFG = {
  tWind: 0.22,
  tSmash: 0.36,
  tHold: 0.50,
  dur: 0.84,
  a0: 1.52,
  aPeak: -1.16,
  aEnd: -1.24,
  w0: 0.26,
  wPeak: -0.10,
  wEnd: -0.06,
  stepBack: -0.08,
  stepFwd: 0.30,
};

function evalKatanaSheathBash(t: number): KinematicFrame {
  const startBody = computeBodyM(new THREE.Vector3(0, 0, 0), 0.20, 0.04, 0);
  const startSheath = computeSheathM(startBody, 0.20, SHEATH_REST, 0.2, 0, 0);
  const startPose = matrixToHandPose(startSheath, TWO_HAND_PIVOT_Y);
  const windW = evalSwingPlane(BASH1_PLANE, BASH1_CFG.a0, BASH1_CFG.w0, 0.10);
  const holdW = evalSwingPlane(BASH1_PLANE, BASH1_CFG.aEnd, BASH1_CFG.wEnd, 0.06);

  let rootZ = 0;
  let rootY = 0;
  let bodyYaw = 0.20;
  let bodyPitch = 0.04;
  let bodyRoll = 0;
  let squash = 1.0;
  let handPos = startPose.handPos.clone();
  let quat = startPose.quat.clone();
  let phase = '鞘击 · 收回腰际';
  let phaseKey: KinematicFrame['phaseKey'] = 'rec';
  let slashActive = false;
  let smashSpikes: KinematicFrame['smashSpikes'];

  if (t < BASH1_CFG.tWind) {
    phase = '鞘击 · 双手合握高举（左上）';
    phaseKey = 'wind';
    const u = easeOutCubic(t / BASH1_CFG.tWind);
    bodyYaw = lerp(0.20, 0.54, u);
    bodyPitch = lerp(0.04, -0.09, u);
    bodyRoll = lerp(0, 0.07, u);
    squash = lerp(1.0, 0.92, Math.sin(u * Math.PI * 0.7));
    rootZ = lerp(0, BASH1_CFG.stepBack, u);
    const mid = new THREE.Vector3(0.56, 0.90, 0.56);
    handPos = u < 0.5 ? startPose.handPos.clone().lerp(mid, u * 2) : mid.clone().lerp(windW.handPos, (u - 0.5) * 2);
    quat = startPose.quat.clone().slerp(windW.quat, u);
  } else if (t < BASH1_CFG.tSmash) {
    phase = '鞘击 · 左上→右下重砸！';
    phaseKey = 'slash';
    slashActive = true;
    const raw = (t - BASH1_CFG.tWind) / (BASH1_CFG.tSmash - BASH1_CFG.tWind);
    const u = easeHeavySmash(raw);
    const w = evalSwingPlane(BASH1_PLANE, lerp(BASH1_CFG.a0, BASH1_CFG.aPeak, u), lerp(BASH1_CFG.w0, BASH1_CFG.wPeak, u), lerp(0.10, 0.05, u));
    handPos = w.handPos;
    quat = w.quat;
    bodyYaw = lerp(0.54, -0.48, u);
    bodyPitch = lerp(-0.09, 0.22, u);
    bodyRoll = lerp(0.07, -0.08, u);
    squash = raw < 0.7 ? 1.0 + Math.sin(raw * Math.PI) * 0.07 : lerp(1.04, 0.89, (raw - 0.7) / 0.3);
    rootZ = lerp(BASH1_CFG.stepBack, BASH1_CFG.stepFwd, u);
    rootY = Math.sin(raw * Math.PI) * 0.045;
  } else if (t < BASH1_CFG.tHold) {
    phase = '鞘击 · 砸落震荡破防';
    phaseKey = 'hold';
    const raw = (t - BASH1_CFG.tSmash) / (BASH1_CFG.tHold - BASH1_CFG.tSmash);
    const u = easeOutCubic(raw);
    const vib = Math.sin(raw * Math.PI * 4.0) * Math.exp(-raw * 4.5) * 0.024;
    const w = evalSwingPlane(BASH1_PLANE, lerp(BASH1_CFG.aPeak, BASH1_CFG.aEnd, u) + vib, lerp(BASH1_CFG.wPeak, BASH1_CFG.wEnd, u), 0.06);
    handPos = w.handPos;
    quat = w.quat;
    bodyYaw = -0.48;
    bodyPitch = lerp(0.22, 0.16, u);
    bodyRoll = lerp(-0.08, -0.04, u);
    squash = lerp(0.89, 0.99, u);
    rootZ = BASH1_CFG.stepFwd;
    smashSpikes = {
      pos: new THREE.Vector3(-0.18, 0.05, rootZ + 0.95),
      progress: raw,
      colorHex: '#FFD479',
      maxRadius: 1.38,
    };
  } else {
    phase = '鞘击 · 收回腰际';
    phaseKey = 'rec';
    const u = easeInOutCubic((t - BASH1_CFG.tHold) / Math.max(0.001, BASH1_CFG.dur - BASH1_CFG.tHold));
    bodyYaw = lerp(-0.48, 0.20, u);
    bodyPitch = lerp(0.16, 0.04, u);
    bodyRoll = lerp(-0.04, 0, u);
    rootZ = lerp(BASH1_CFG.stepFwd, 0, u);
    const endBody = computeBodyM(new THREE.Vector3(0, 0, 0), bodyYaw, bodyPitch, bodyRoll);
    const endHip = matrixToHandPose(computeSheathM(endBody, bodyYaw, SHEATH_REST, 0.2, 0, 0), TWO_HAND_PIVOT_Y);
    const blended = blendOuterPolar(holdW, endHip, u, 0.64);
    handPos = blended.handPos;
    quat = blended.quat;
  }

  const rootPos = new THREE.Vector3(0, rootY, rootZ);
  // 刀完整锁在鞘中，二者刚体同步挥动！
  const sheathMatrix = new THREE.Matrix4()
    .compose(handPos.clone().add(rootPos), quat, new THREE.Vector3(1, 1, 1))
    .multiply(new THREE.Matrix4().makeTranslation(0, -TWO_HAND_PIVOT_Y, 0));
  const bladeMatrix = sheathMatrix.clone();

  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll,
    squash,
    bladeMatrix,
    sheathMatrix,
    phase,
    phaseKey,
    slashActive,
    smashSpikes,
  };
}

const SHEATH_LIFTED: SheathPoseParams = { ox: 0.42, oy: 0.72, oz: 0.12, ry: 0.24, rx: -1.64, rz: -0.10 };

const S4_UPPER_CFG = {
  tMoveR: 0.15,
  tUpper: 0.27,
  tFlick: 0.43,
  tFlickHold: 0.50,
  tLiftAlign: 0.68,
  tSlide: 0.84,
  dur: 1.06,
  plane: { center: [0.0, 0.80, 0.15] as [number, number, number], handR: 0.48, roll: 0.56, pitch: -0.05, yaw: 0.0, edgeSign: 1 as const } satisfies SwingPlaneConfig,
  a0: -1.58,
  aPeak: 1.56,
  w0: -0.32,
  wPeak: 0.22,
  tilt0: 0.26,
  tiltPeak: 0.08,
};

const S4_FLICK_MID: HandPose = {
  handPos: new THREE.Vector3(0.50, 1.04, 0.40),
  quat: dirEdgeToQuat([0.92, 0.22, 0.32], [-0.20, -0.88, 0.42]),
};
const S4_FLICK_END: HandPose = {
  handPos: new THREE.Vector3(0.56, 0.92, 0.56),
  quat: dirEdgeToQuat([0.82, -0.26, -0.50], [0.24, -0.78, 0.58]),
};

/** ④ 普攻3段后收刀斩 & Q强化收刀斩共用核心评估器（右下→左上反手上挑 → 甩刀振刃 → 左手提鞘高位归鞘咔嗒锁止） */
function evalReverseUppercutNoto(
  t: number,
  opts: { startFromHit3: boolean; lungeFwd: number; labelPrefix: string },
): KinematicFrame {
  const startPose = opts.startFromHit3
    ? evalSwingPlane(KATANA_SLASH_3.plane, KATANA_SLASH_3.aEnd, KATANA_SLASH_3.wEnd, 0)
    : evalKatanaReadyBlade(0);
  const startRightW = evalSwingPlane(S4_UPPER_CFG.plane, S4_UPPER_CFG.a0, S4_UPPER_CFG.w0, S4_UPPER_CFG.tilt0);
  const upperPeakW = evalSwingPlane(S4_UPPER_CFG.plane, S4_UPPER_CFG.aPeak, S4_UPPER_CFG.wPeak, S4_UPPER_CFG.tiltPeak);

  let rootZ = 0;
  let rootY = 0;
  let bodyYaw = opts.startFromHit3 ? KATANA_SLASH_3.bodyEndYaw : -0.20;
  let bodyPitch = opts.startFromHit3 ? 0.15 : 0.04;
  let bodyRoll = opts.startFromHit3 ? -0.03 : 0;
  let squash = 1.0;
  let sheathParams = SHEATH_REST;
  let sheathLag = 1.0;
  let lockKick = 0;
  let sheathInsert = -1;
  let weapon: HandPose = startPose;
  let phase = `${opts.labelPrefix} · 咔嗒锁止`;
  let phaseKey: KinematicFrame['phaseKey'] = 'rec';
  let slashActive = false;
  let lockFlash: KinematicFrame['lockFlash'];

  if (t < S4_UPPER_CFG.tMoveR) {
    phase = `${opts.labelPrefix} · 反手蓄挑`;
    phaseKey = 'wind';
    const u = easeWindup(t / S4_UPPER_CFG.tMoveR);
    weapon = blendOuterPolar(startPose, startRightW, u, 0.52);
    bodyYaw = lerp(opts.startFromHit3 ? KATANA_SLASH_3.bodyEndYaw : -0.20, -0.66, u);
    bodyPitch = lerp(opts.startFromHit3 ? 0.15 : 0.04, 0.10, u);
    bodyRoll = lerp(opts.startFromHit3 ? -0.03 : 0, -0.09, u);
    squash = lerp(1.0, 0.90, Math.sin(u * Math.PI * 0.7));
    rootZ = lerp(0, -0.08, u);
  } else if (t < S4_UPPER_CFG.tUpper) {
    phase = `${opts.labelPrefix} · 右下→左上反挑`;
    phaseKey = 'slash';
    slashActive = true;
    const raw = (t - S4_UPPER_CFG.tMoveR) / (S4_UPPER_CFG.tUpper - S4_UPPER_CFG.tMoveR);
    const u = easeSlashWhip(raw);
    weapon = evalSwingPlane(
      S4_UPPER_CFG.plane,
      lerp(S4_UPPER_CFG.a0, S4_UPPER_CFG.aPeak, u),
      lerp(S4_UPPER_CFG.w0, S4_UPPER_CFG.wPeak, easeOutCubic(raw)),
      lerp(S4_UPPER_CFG.tilt0, S4_UPPER_CFG.tiltPeak, u),
    );
    bodyYaw = lerp(-0.66, 0.52, easeOutCubic(raw));
    bodyPitch = lerp(0.10, -0.06, easeOutCubic(raw));
    bodyRoll = lerp(-0.09, 0.07, u);
    squash = 1.0 + Math.sin(raw * Math.PI) * 0.09;
    rootZ = lerp(-0.08, opts.lungeFwd, easeOutCubic(raw));
    rootY = Math.sin(raw * Math.PI) * 0.065;
  } else if (t < S4_UPPER_CFG.tFlick) {
    phase = `${opts.labelPrefix} · 甩刀振刃`;
    phaseKey = 'hold';
    const raw = clamp01((t - S4_UPPER_CFG.tUpper) / (S4_UPPER_CFG.tFlick - S4_UPPER_CFG.tUpper));
    if (raw < 0.48) {
      const u = easeOutCubic(raw / 0.48);
      weapon = {
        handPos: upperPeakW.handPos.clone().lerp(S4_FLICK_MID.handPos, u),
        quat: upperPeakW.quat.clone().slerp(S4_FLICK_MID.quat, u),
      };
    } else {
      const u = easeOutCubic((raw - 0.48) / 0.52);
      weapon = {
        handPos: S4_FLICK_MID.handPos.clone().lerp(S4_FLICK_END.handPos, u),
        quat: S4_FLICK_MID.quat.clone().slerp(S4_FLICK_END.quat, u),
      };
    }
    bodyYaw = lerp(0.52, 0.34, easeOutCubic(raw));
    bodyPitch = lerp(-0.06, 0.02, easeOutCubic(raw));
    bodyRoll = lerp(0.07, 0.02, easeOutCubic(raw));
    rootZ = opts.lungeFwd;
    const preLift = clamp01((raw - 0.45) / 0.55);
    sheathParams = lerpSheath(SHEATH_REST, SHEATH_LIFTED, preLift * 0.45);
    sheathLag = lerp(1.0, 0.20, preLift);
  } else if (t < S4_UPPER_CFG.tLiftAlign) {
    phase = `${opts.labelPrefix} · 左手提鞘对口`;
    phaseKey = 'rec';
    const u = clamp01((t - S4_UPPER_CFG.tFlick) / (S4_UPPER_CFG.tLiftAlign - S4_UPPER_CFG.tFlick));
    const eu = easeInOutCubic(u);
    bodyYaw = lerp(0.34, 0.24, eu);
    bodyPitch = lerp(0.02, 0.05, eu);
    bodyRoll = lerp(0.02, 0, eu);
    rootZ = opts.lungeFwd;
    sheathParams = lerpSheath(SHEATH_REST, SHEATH_LIFTED, lerp(0.45, 1.0, eu));
    sheathLag = 0.16;
    const entryP = sheathEntryPoseLocal(bodyYaw, bodyPitch, bodyRoll, sheathParams, sheathLag, 0);
    weapon = {
      handPos: S4_FLICK_END.handPos.clone().lerp(entryP.handPos, eu),
      quat: S4_FLICK_END.quat.clone().slerp(entryP.quat, eu),
    };
  } else if (t < S4_UPPER_CFG.tSlide) {
    phase = `${opts.labelPrefix} · 高位滑入归鞘`;
    phaseKey = 'rec';
    const raw = clamp01((t - S4_UPPER_CFG.tLiftAlign) / (S4_UPPER_CFG.tSlide - S4_UPPER_CFG.tLiftAlign));
    sheathInsert = easeSheatheLock(raw);
    bodyYaw = lerp(0.24, 0.20, easeOutCubic(raw));
    bodyPitch = 0.04;
    rootZ = opts.lungeFwd;
    sheathParams = lerpSheath(SHEATH_LIFTED, SHEATH_REST, easeInOutCubic(raw));
    sheathLag = 0.16;
  } else {
    phase = `${opts.labelPrefix} · 咔嗒锁止（已入鞘）`;
    phaseKey = 'rec';
    const tSince = t - S4_UPPER_CFG.tSlide;
    const raw = clamp01(tSince / Math.max(0.001, S4_UPPER_CFG.dur - S4_UPPER_CFG.tSlide));
    lockKick = Math.sin(clamp01(tSince / 0.09) * Math.PI) * 0.030 * Math.exp(-tSince * 14);
    bodyYaw = 0.20;
    bodyPitch = 0.04 + Math.sin(clamp01(tSince / 0.14) * Math.PI) * 0.03;
    rootZ = lerp(opts.lungeFwd, 0, easeInOutCubic(clamp01((raw - 0.35) / 0.65)));
    sheathParams = SHEATH_REST;
    sheathLag = 0.16;
    sheathInsert = 1.0;
    const flash = clamp01(1 - tSince / 0.17);
    if (flash > 0.04) lockFlash = { localY: -0.015, intensity: flash };
  }

  const rootPos = new THREE.Vector3(0, rootY, rootZ);
  const bm = computeBodyM(rootPos, bodyYaw, bodyPitch, bodyRoll);
  const sheathMatrix = computeSheathM(bm, bodyYaw, sheathParams, sheathLag, 0, lockKick);
  const bladeMatrix =
    sheathInsert >= 0
      ? sheathMatrix.clone().multiply(new THREE.Matrix4().makeTranslation(0, -(1 - sheathInsert) * SHEATH_SLIDE_DIST, 0))
      : composeBladeM(weapon, rootPos);

  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll,
    squash,
    bladeMatrix,
    sheathMatrix,
    phase,
    phaseKey,
    slashActive,
    lockFlash,
  };
}

function evalSheathFromHit3(t: number): KinematicFrame {
  return evalReverseUppercutNoto(t, { startFromHit3: true, lungeFwd: 0.22, labelPrefix: '收刀斩④' });
}

/** 强化收刀斩（右下→左上反手上挑 → 甩刀振刃 → 左手提鞘精准入鞘咔嗒锁止！） */
function evalKatanaSheathSlashUppercut(t: number): KinematicFrame {
  return evalReverseUppercutNoto(t, { startFromHit3: false, lungeFwd: 0.42, labelPrefix: '强化收刀斩' });
}

// ============================================================================
// 四、双手合握鞘击 · 1段左上重砸 & 2段右侧直线前刺（对齐 draw_and_bash PART B）
// ============================================================================
const BASH2_CFG = {
  tCock: 0.16,
  tThrust: 0.27,
  tHold: 0.43,
  dur: 0.76,
  stepBack: -0.10,
  stepFwd: 0.52,
};
const BASH2_COCK: HandPose = {
  handPos: new THREE.Vector3(-0.50, 0.76, 0.04),
  quat: dirEdgeToQuat([0.04, 0.04, 0.998], [0.99, 0.10, -0.04]),
};
const BASH2_PEAK: HandPose = {
  handPos: new THREE.Vector3(-0.38, 0.74, 0.86),
  quat: dirEdgeToQuat([0.02, 0.02, 0.999], [0.99, 0.08, -0.02]),
};

function evalKatanaSheathBash2(t: number): KinematicFrame {
  const startBody = computeBodyM(new THREE.Vector3(0, 0, 0), 0.20, 0.04, 0);
  const startHip = matrixToHandPose(computeSheathM(startBody, 0.20, SHEATH_REST, 0.2, 0, 0), TWO_HAND_PIVOT_Y);

  let rootZ = 0;
  let rootY = 0;
  let bodyYaw = 0.20;
  let bodyPitch = 0.04;
  let bodyRoll = 0;
  let squash = 1.0;
  let handPos = startHip.handPos.clone();
  let quat = startHip.quat.clone();
  let phase = '鞘击2段 · 收回腰际';
  let phaseKey: KinematicFrame['phaseKey'] = 'rec';
  let slashActive = false;
  let sheathThrustBurst: KinematicFrame['sheathThrustBurst'];

  if (t < BASH2_CFG.tCock) {
    phase = '鞘击2段 · 右侧架平蓄刺';
    phaseKey = 'wind';
    const u = easeOutCubic(t / BASH2_CFG.tCock);
    bodyYaw = lerp(0.20, -0.68, u);
    bodyPitch = lerp(0.04, 0.10, u);
    bodyRoll = lerp(0, -0.06, u);
    squash = lerp(1.0, 0.90, Math.sin(u * Math.PI * 0.7));
    rootZ = lerp(0, BASH2_CFG.stepBack, u);
    const blended = blendOuterPolar(startHip, BASH2_COCK, u, 0.66);
    handPos = blended.handPos;
    quat = blended.quat;
  } else if (t < BASH2_CFG.tThrust) {
    phase = '鞘击2段 · 右侧直线前刺！';
    phaseKey = 'slash';
    slashActive = true;
    const raw = (t - BASH2_CFG.tCock) / (BASH2_CFG.tThrust - BASH2_CFG.tCock);
    const u = easeOutExpo(raw);
    handPos = BASH2_COCK.handPos.clone().lerp(BASH2_PEAK.handPos, u);
    quat = BASH2_COCK.quat.clone().slerp(BASH2_PEAK.quat, u);
    bodyYaw = lerp(-0.68, 0.10, easeOutCubic(raw));
    bodyPitch = lerp(0.10, 0.20, easeOutCubic(raw));
    bodyRoll = lerp(-0.06, 0.03, u);
    squash = 1.0 + Math.sin(raw * Math.PI) * 0.07;
    rootZ = lerp(BASH2_CFG.stepBack, BASH2_CFG.stepFwd, easeOutCubic(raw));
    rootY = Math.sin(raw * Math.PI) * 0.025;
    sheathThrustBurst = { localTipY: 1.18, progress: clamp01(raw) };
  } else if (t < BASH2_CFG.tHold) {
    phase = '鞘击2段 · 贯穿震退';
    phaseKey = 'hold';
    const raw = (t - BASH2_CFG.tThrust) / (BASH2_CFG.tHold - BASH2_CFG.tThrust);
    const vib = Math.sin(raw * Math.PI * 5.0) * Math.exp(-raw * 5.0) * 0.024;
    handPos = BASH2_PEAK.handPos.clone().add(new THREE.Vector3(0, 0, vib));
    quat = BASH2_PEAK.quat.clone();
    bodyYaw = 0.10;
    bodyPitch = lerp(0.20, 0.12, easeOutCubic(raw));
    rootZ = BASH2_CFG.stepFwd;
    sheathThrustBurst = { localTipY: 1.18, progress: 1.0 + raw * 0.72 };
  } else {
    phase = '鞘击2段 · 收回左腰';
    phaseKey = 'rec';
    const u = easeInOutCubic((t - BASH2_CFG.tHold) / Math.max(0.001, BASH2_CFG.dur - BASH2_CFG.tHold));
    bodyYaw = lerp(0.10, 0.20, u);
    bodyPitch = lerp(0.12, 0.04, u);
    rootZ = lerp(BASH2_CFG.stepFwd, 0, u);
    const endBody = computeBodyM(new THREE.Vector3(0, 0, 0), bodyYaw, bodyPitch, 0);
    const endHip = matrixToHandPose(computeSheathM(endBody, bodyYaw, SHEATH_REST, 0.2, 0, 0), TWO_HAND_PIVOT_Y);
    const blended = blendOuterPolar(BASH2_PEAK, endHip, u, 0.68);
    handPos = blended.handPos;
    quat = blended.quat;
  }

  const rootPos = new THREE.Vector3(0, rootY, rootZ);
  const sheathMatrix = new THREE.Matrix4()
    .compose(handPos.clone().add(rootPos), quat, new THREE.Vector3(1, 1, 1))
    .multiply(new THREE.Matrix4().makeTranslation(0, -TWO_HAND_PIVOT_Y, 0));
  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll,
    squash,
    bladeMatrix: sheathMatrix.clone(),
    sheathMatrix,
    phase,
    phaseKey,
    slashActive,
    sheathThrustBurst,
  };
}

// ============================================================================
// 五、大招「出鞘闪」（对齐 ejector_katana_draw_and_bash_preview.html PART C）
// 握柄蓄压 → 极速闪刃出鞘 90% → 瞬收归鞘咔嗒锁止 → 前方爆发巨大空间裂隙斩击！
// ============================================================================
const ULT_FLASH = {
  tGrip: 0.14,
  tCharge: 0.36,
  tFlashOut: 0.44,
  tFlashHold: 0.50,
  tReSheath: 0.62,
  tDetEnd: 1.24,
  dur: 1.50,
};

const ULT_SCAR_CENTER = new THREE.Vector3(0, 1.02, 3.60);
const ULT_SCAR_DIR = new THREE.Vector3(-0.90, 0.42, -0.14).normalize();
const ULT_SCAR_HALF_LEN = 2.85;

function evalUltSheathFlash(t: number): KinematicFrame {
  let rootZ = 0;
  let rootY = 0;
  let bodyYaw = 0.20;
  let bodyPitch = 0.04;
  let bodyRoll = 0;
  let squash = 1.0;
  let sheathParams = SHEATH_REST;
  let sheathVib = 0;
  let sheathRecoil = 0;
  let sheathInsert = 1.0;
  let sheathEnergy = 0;
  let phase = '大招·出鞘闪 · 残心';
  let phaseKey: KinematicFrame['phaseKey'] = 'rec';
  let slashActive = false;
  let gripFlash: KinematicFrame['gripFlash'];
  let lockFlash: KinematicFrame['lockFlash'];
  let bladeFlashGlint: KinematicFrame['bladeFlashGlint'];
  let ejectExhaust: KinematicFrame['ejectExhaust'];

  if (t < ULT_FLASH.tGrip) {
    phase = '大招·出鞘闪 · 握柄解锁蓄压';
    phaseKey = 'wind';
    const u = easeOutCubic(t / ULT_FLASH.tGrip);
    bodyYaw = lerp(0.20, 0.52, u);
    bodyPitch = lerp(0.04, 0.18, u);
    bodyRoll = lerp(0, 0.06, u);
    squash = lerp(1.0, 0.90, u);
    sheathParams = lerpSheath(SHEATH_REST, SHEATH_IAIDO, u);
    sheathEnergy = u * 0.35;
    const gf = Math.sin(clamp01((t - 0.02) / (ULT_FLASH.tGrip - 0.02)) * Math.PI);
    if (gf > 0.03) gripFlash = { localY: -0.10, intensity: gf };
  } else if (t < ULT_FLASH.tCharge) {
    phase = '大招·出鞘闪 · 机关鞘过载蓄能';
    phaseKey = 'wind';
    const u = clamp01((t - ULT_FLASH.tGrip) / (ULT_FLASH.tCharge - ULT_FLASH.tGrip));
    const eu = easeOutCubic(u);
    bodyYaw = lerp(0.52, 0.62, eu);
    bodyPitch = lerp(0.18, 0.24, eu);
    bodyRoll = 0.07;
    squash = lerp(0.90, 0.82, eu);
    rootZ = lerp(0, -0.10, eu);
    sheathParams = SHEATH_IAIDO;
    sheathVib = Math.sin(t * 110.0) * 0.009 * u;
    sheathEnergy = lerp(0.35, 1.45, eu);
  } else if (t < ULT_FLASH.tFlashOut) {
    phase = '大招·出鞘闪 · 短暂一闪拔刀！';
    phaseKey = 'slash';
    slashActive = true;
    const raw = clamp01((t - ULT_FLASH.tCharge) / (ULT_FLASH.tFlashOut - ULT_FLASH.tCharge));
    const u = easeOutExpo(raw);
    rootZ = lerp(-0.10, 0.18, u);
    rootY = Math.sin(raw * Math.PI) * 0.03;
    bodyYaw = lerp(0.62, -0.18, u);
    bodyPitch = lerp(0.24, 0.14, u);
    bodyRoll = lerp(0.07, -0.05, u);
    squash = lerp(0.82, 1.06, u);
    sheathParams = lerpSheath(SHEATH_IAIDO, SHEATH_ULT_FLASH, u);
    sheathRecoil = Math.sin(raw * Math.PI) * 0.055;
    sheathInsert = lerp(1.0, 0.10, u);
    sheathEnergy = lerp(1.45, 0.85, u);
    ejectExhaust = { localY: 1.03, intensity: 1.0 - raw * 0.35 };
    if (raw > 0.05) bladeFlashGlint = { localPos: new THREE.Vector3(0.02, 0.56, 0), intensity: raw };
  } else if (t < ULT_FLASH.tFlashHold) {
    phase = '大招·出鞘闪 · 寒芒闪刃（直斩刀线）';
    phaseKey = 'slash';
    slashActive = true;
    const raw = clamp01((t - ULT_FLASH.tFlashOut) / (ULT_FLASH.tFlashHold - ULT_FLASH.tFlashOut));
    rootZ = 0.18;
    bodyYaw = -0.18;
    bodyPitch = 0.14;
    bodyRoll = -0.05;
    squash = 1.02;
    sheathParams = SHEATH_ULT_FLASH;
    sheathInsert = 0.10;
    sheathEnergy = lerp(0.85, 0.55, raw);
    const eb = Math.max(0, 0.65 * (1 - raw));
    if (eb > 0.04) ejectExhaust = { localY: 1.03, intensity: eb };
    bladeFlashGlint = { localPos: new THREE.Vector3(0.02, 0.56, 0), intensity: 1.0 };
  } else if (t < ULT_FLASH.tReSheath) {
    phase = '大招·出鞘闪 · 极速收回鞘中';
    phaseKey = 'hold';
    const raw = clamp01((t - ULT_FLASH.tFlashHold) / (ULT_FLASH.tReSheath - ULT_FLASH.tFlashHold));
    sheathInsert = raw < 0.7 ? lerp(0.10, 0.82, raw / 0.7) : lerp(0.82, 1.0, Math.pow((raw - 0.7) / 0.3, 2.2));
    rootZ = 0.18;
    bodyYaw = lerp(-0.18, 0.18, easeOutCubic(raw));
    bodyPitch = lerp(0.14, 0.03, easeOutCubic(raw));
    bodyRoll = lerp(-0.05, 0.0, easeOutCubic(raw));
    squash = lerp(1.02, 1.0, raw);
    sheathParams = lerpSheath(SHEATH_ULT_FLASH, SHEATH_REST, easeInOutCubic(raw));
    sheathEnergy = lerp(0.55, 0.15, raw);
    const bfg = Math.max(0, 1 - raw * 3.0);
    if (bfg > 0.05) bladeFlashGlint = { localPos: new THREE.Vector3(0.02, 0.56, 0), intensity: bfg };
  } else if (t < ULT_FLASH.tDetEnd) {
    phase = '大招·出鞘闪 · 咔嗒归鞘 → 巨大直痕爆发！';
    phaseKey = 'slash';
    slashActive = true;
    const tSince = t - ULT_FLASH.tReSheath;
    sheathRecoil = Math.sin(clamp01(tSince / 0.10) * Math.PI) * 0.035 * Math.exp(-tSince * 14);
    rootZ = 0.18;
    bodyYaw = 0.18;
    bodyPitch = 0.03 + Math.sin(clamp01(tSince / 0.16) * Math.PI) * 0.03;
    sheathParams = SHEATH_REST;
    sheathInsert = 1.0;
    sheathEnergy = Math.max(0, 0.45 * (1 - tSince / 0.30));
    const lf = clamp01(1 - tSince / 0.20);
    if (lf > 0.04) lockFlash = { localY: -0.02, intensity: lf };
  } else {
    phase = '大招·出鞘闪 · 残心收势';
    phaseKey = 'rec';
    const raw = clamp01((t - ULT_FLASH.tDetEnd) / Math.max(0.001, ULT_FLASH.dur - ULT_FLASH.tDetEnd));
    rootZ = lerp(0.18, 0, easeInOutCubic(raw));
    bodyYaw = 0.18;
    bodyPitch = 0.03;
    sheathParams = SHEATH_REST;
    sheathInsert = 1.0;
  }

  let straightBladeScar: KinematicFrame['straightBladeScar'];
  if (t > ULT_FLASH.tCharge + 0.02 && t < ULT_FLASH.tReSheath) {
    straightBladeScar = {
      center: ULT_SCAR_CENTER.clone(),
      dir: ULT_SCAR_DIR.clone(),
      halfLen: ULT_SCAR_HALF_LEN,
      phase: 'telegraph',
      progress: clamp01((t - ULT_FLASH.tFlashOut) / Math.max(0.001, ULT_FLASH.tReSheath - ULT_FLASH.tFlashOut)),
    };
  } else if (t >= ULT_FLASH.tReSheath && t < ULT_FLASH.tReSheath + 0.78) {
    straightBladeScar = {
      center: ULT_SCAR_CENTER.clone(),
      dir: ULT_SCAR_DIR.clone(),
      halfLen: ULT_SCAR_HALF_LEN,
      phase: 'detonate',
      progress: clamp01((t - ULT_FLASH.tReSheath) / 0.78),
    };
  }

  const rootPos = new THREE.Vector3(0, rootY, rootZ);
  const bm = computeBodyM(rootPos, bodyYaw, bodyPitch, bodyRoll);
  const sheathMatrix = computeSheathM(bm, bodyYaw, sheathParams, 0.18, sheathVib, sheathRecoil);
  const bladeMatrix = sheathMatrix
    .clone()
    .multiply(new THREE.Matrix4().makeTranslation(0, -(1 - sheathInsert) * SHEATH_SLIDE_DIST, 0));

  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll,
    squash,
    bladeMatrix,
    sheathMatrix,
    phase,
    phaseKey,
    slashActive,
    sheathEnergy,
    bladeEnergy: sheathEnergy * 0.35,
    energyColorHex: '#24CCFF',
    gripFlash,
    lockFlash,
    bladeFlashGlint,
    ejectExhaust,
    straightBladeScar,
  };
}

// ============================================================================
// 辅助构造函数 & 导出完整机关鞘弹射刀招式集
// ============================================================================
function makeKatanaSlashFx(s: KatanaSlashDef): SlashEffectWindow {
  return {
    start: 0,
    tWind: s.tWind,
    tSlash: s.tSlash,
    tHold: s.tHold,
    trailSpan: s.trailSpan,
    power: s.power,
    arcInBase: s.arcInBase,
    arcOutExt: s.arcOutExt,
    palette: s.palette,
    source: 'blade',
    renderStyle: 'cel_scar',
    hueSlot: 'slash_primary',
    sampleMatrix: (ts) => evalKatanaSlash(s, ts).bladeMatrix,
  };
}

function makeKatanaSectorHit(
  id: string,
  tStart: number,
  tEnd: number,
  maxReach: number,
  arcHalf: number,
  impulse: number,
  penetration: number,
): HitWindowSpec {
  return {
    id,
    tStart,
    tEnd,
    geometry: {
      shape: 'annular_sector',
      frame: 'actor_facing',
      minReach: 0.28,
      maxReach,
      arcStartRad: -arcHalf,
      arcEndRad: arcHalf,
      verticalPlane: 'mid',
      checkWallClank: true,
    },
    sweetSpot: { idealMin: maxReach * 0.45, idealMax: maxReach * 0.96, sweetBonus: 1.24, innerEfficiency: 0.78 },
    math: {
      domainLayer: 'momentum',
      dynamics: { impulse, penetration, initiative: 1.32, guardBreakBias: 1.15 },
      shaping: { balanceDelta: -0.30, forceRetreat: 0.58, pushAngleRad: -0.2, guardDisrupt: 0.36 },
      sensitivity: {
        balanceDeficit: 1.2,
        freedomDeficit: 1.0,
        guardExposure: 1.32,
        recoveryWindow: 1.24,
        prepAbsence: 0.85,
        cognitiveDisrupt: 0.7,
      },
    },
  };
}

export const EJECTOR_KATANA_MOVESET: KinematicMoveSpec[] = [
  {
    id: 'katana_hit1',
    name: '1段 · 右斜袈裟斩',
    subtitle: '高速起手右斜斩 · 炽橙机械锋刃',
    weaponKey: 'ejector_katana',
    dur: KATANA_SLASH_1.dur,
    segments: [
      { len: KATANA_SLASH_1.tWind, key: 'wind' },
      { len: KATANA_SLASH_1.tSlash - KATANA_SLASH_1.tWind, key: 'slash' },
      { len: KATANA_SLASH_1.tHold - KATANA_SLASH_1.tSlash, key: 'hold' },
      { len: KATANA_SLASH_1.dur - KATANA_SLASH_1.tHold, key: 'rec' },
    ],
    slashWindows: [makeKatanaSlashFx(KATANA_SLASH_1)],
    hitWindows: [makeKatanaSectorHit('katana_kesa', KATANA_SLASH_1.tWind, KATANA_SLASH_1.tSlash, 2.25, 1.15, 0.95, 1.22)],
    echoAt: KATANA_SLASH_1.tSlash - 0.02,
    echoColorHex: '#FF9A44',
    evalFrame: (t) => evalKatanaSlash(KATANA_SLASH_1, t),
  },
  {
    id: 'katana_hit2',
    name: '2段 · 左逆风反撩',
    subtitle: '紧凑衔接反手斜挑 · 压制防线',
    weaponKey: 'ejector_katana',
    dur: KATANA_SLASH_2.dur,
    segments: [
      { len: KATANA_SLASH_2.tWind, key: 'wind' },
      { len: KATANA_SLASH_2.tSlash - KATANA_SLASH_2.tWind, key: 'slash' },
      { len: KATANA_SLASH_2.tHold - KATANA_SLASH_2.tSlash, key: 'hold' },
      { len: KATANA_SLASH_2.dur - KATANA_SLASH_2.tHold, key: 'rec' },
    ],
    slashWindows: [makeKatanaSlashFx(KATANA_SLASH_2)],
    hitWindows: [makeKatanaSectorHit('katana_reverse', KATANA_SLASH_2.tWind, KATANA_SLASH_2.tSlash, 2.28, 1.15, 1.02, 1.26)],
    echoAt: KATANA_SLASH_2.tSlash - 0.02,
    echoColorHex: '#FF9A44',
    evalFrame: (t) => evalKatanaSlash(KATANA_SLASH_2, t),
  },
  {
    id: 'katana_hit3',
    name: '3段 · 上段纵劈',
    subtitle: '上段踏步重劈 · 收至中下段万用残心位',
    weaponKey: 'ejector_katana',
    dur: KATANA_SLASH_3.dur,
    segments: [
      { len: KATANA_SLASH_3.tWind, key: 'wind' },
      { len: KATANA_SLASH_3.tSlash - KATANA_SLASH_3.tWind, key: 'slash' },
      { len: KATANA_SLASH_3.tHold - KATANA_SLASH_3.tSlash, key: 'hold' },
      { len: KATANA_SLASH_3.dur - KATANA_SLASH_3.tHold, key: 'rec' },
    ],
    slashWindows: [makeKatanaSlashFx(KATANA_SLASH_3)],
    hitWindows: [makeKatanaSectorHit('katana_overhead', KATANA_SLASH_3.tWind, KATANA_SLASH_3.tSlash, 2.38, 0.88, 1.38, 1.34)],
    echoAt: KATANA_SLASH_3.tSlash - 0.02,
    echoColorHex: '#FF7628',
    evalFrame: (t) => evalKatanaSlash(KATANA_SLASH_3, t),
  },
  {
    id: 'katana_sheath_slash',
    name: '收刀斩 · 斜劈归鞘',
    subtitle: '右上斜劈 → 引刃对口 → 精准滑入空心鞘咔嗒锁止',
    weaponKey: 'ejector_katana',
    dur: SHEATH_SLASH_CFG.dur,
    segments: [
      { len: SHEATH_SLASH_CFG.tWind, key: 'wind' },
      { len: SHEATH_SLASH_CFG.tSlash - SHEATH_SLASH_CFG.tWind, key: 'slash' },
      { len: SHEATH_SLASH_CFG.tAlign - SHEATH_SLASH_CFG.tSlash, key: 'hold' },
      { len: SHEATH_SLASH_CFG.dur - SHEATH_SLASH_CFG.tAlign, key: 'rec' },
    ],
    slashWindows: [
      {
        start: 0,
        tWind: SHEATH_SLASH_CFG.tWind,
        tSlash: SHEATH_SLASH_CFG.tSlash,
        tHold: SHEATH_SLASH_CFG.tAlign,
        trailSpan: 0.16,
        power: 1.24,
        arcInBase: 0.10,
        arcOutExt: 1.20,
        palette: 'katana_sheath_cyan',
        source: 'blade',
        renderStyle: 'cel_scar',
        hueSlot: 'slash_arc',
        sampleMatrix: (ts) => evalSheathSlash(ts).bladeMatrix,
      },
    ],
    hitWindows: [makeKatanaSectorHit('katana_noto_slash', SHEATH_SLASH_CFG.tWind, SHEATH_SLASH_CFG.tSlash, 2.32, 1.15, 1.26, 1.38)],
    echoAt: SHEATH_SLASH_CFG.tSlash - 0.02,
    echoColorHex: '#14DCFF',
    evalFrame: (t) => evalSheathSlash(t),
  },
  {
    id: 'katana_sheath_slash_after1',
    name: '收刀斩 · 伸臂前斩',
    subtitle: '接1段后顺势归左前斩伸直即停 → 回拉归鞘咔嗒锁止',
    weaponKey: 'ejector_katana',
    dur: S2_NOTO_CFG.dur,
    segments: [
      { len: S2_NOTO_CFG.tTuck, key: 'wind' },
      { len: S2_NOTO_CFG.tSlash - S2_NOTO_CFG.tTuck, key: 'slash' },
      { len: S2_NOTO_CFG.tAlign - S2_NOTO_CFG.tSlash, key: 'hold' },
      { len: S2_NOTO_CFG.dur - S2_NOTO_CFG.tAlign, key: 'rec' },
    ],
    slashWindows: [
      {
        start: 0,
        tWind: S2_NOTO_CFG.tTuck,
        tSlash: S2_NOTO_CFG.tSlash,
        tHold: S2_NOTO_CFG.tStop,
        trailSpan: 0.145,
        power: 1.24,
        arcInBase: 0.10,
        arcOutExt: 1.18,
        palette: 'katana_sheath_cyan',
        source: 'blade',
        renderStyle: 'cel_scar',
        hueSlot: 'slash_arc',
        sampleMatrix: (ts) => evalSheathFromHit1(ts).bladeMatrix,
      },
    ],
    hitWindows: [makeKatanaSectorHit('katana_noto_slash_1', S2_NOTO_CFG.tTuck, S2_NOTO_CFG.tSlash, 2.42, 0.85, 1.30, 1.42)],
    echoAt: S2_NOTO_CFG.tSlash - 0.02,
    echoColorHex: '#14DCFF',
    evalFrame: (t) => evalSheathFromHit1(t),
  },
  {
    id: 'katana_sheath_slash_after2',
    name: '收刀斩 · 踏步纵劈',
    subtitle: '接2段后顺势上段纵劈 → 提刃左绕精准入鞘锁止',
    weaponKey: 'ejector_katana',
    dur: S3_NOTO_CFG.dur,
    segments: [
      { len: S3_NOTO_CFG.tWind, key: 'wind' },
      { len: S3_NOTO_CFG.tSlash - S3_NOTO_CFG.tWind, key: 'slash' },
      { len: S3_NOTO_CFG.tAlign - S3_NOTO_CFG.tSlash, key: 'hold' },
      { len: S3_NOTO_CFG.dur - S3_NOTO_CFG.tAlign, key: 'rec' },
    ],
    slashWindows: [
      {
        start: 0,
        tWind: S3_NOTO_CFG.tWind,
        tSlash: S3_NOTO_CFG.tSlash,
        tHold: S3_NOTO_CFG.tHold,
        trailSpan: 0.165,
        power: 1.32,
        arcInBase: 0.08,
        arcOutExt: 1.26,
        palette: 'katana_sheath_cyan',
        source: 'blade',
        renderStyle: 'cel_scar',
        hueSlot: 'slash_arc',
        sampleMatrix: (ts) => evalSheathFromHit2(ts).bladeMatrix,
      },
    ],
    hitWindows: [makeKatanaSectorHit('katana_noto_slash_2', S3_NOTO_CFG.tWind, S3_NOTO_CFG.tSlash, 2.48, 0.92, 1.42, 1.46)],
    echoAt: S3_NOTO_CFG.tSlash - 0.02,
    echoColorHex: '#14DCFF',
    evalFrame: (t) => evalSheathFromHit2(t),
  },
  {
    id: 'katana_sheath_slash_after3',
    name: '收刀斩 · 甩刀逆挑',
    subtitle: '接3段后反手逆挑 → 甩刀振刃 → 左手提鞘高位锁止',
    weaponKey: 'ejector_katana',
    dur: S4_UPPER_CFG.dur,
    segments: [
      { len: S4_UPPER_CFG.tMoveR, key: 'wind' },
      { len: S4_UPPER_CFG.tUpper - S4_UPPER_CFG.tMoveR, key: 'slash' },
      { len: S4_UPPER_CFG.tFlick - S4_UPPER_CFG.tUpper, key: 'hold' },
      { len: S4_UPPER_CFG.dur - S4_UPPER_CFG.tFlick, key: 'rec' },
    ],
    slashWindows: [
      {
        start: 0,
        tWind: S4_UPPER_CFG.tMoveR,
        tSlash: S4_UPPER_CFG.tUpper,
        tHold: S4_UPPER_CFG.tFlick,
        trailSpan: 0.155,
        power: 1.28,
        arcInBase: 0.10,
        arcOutExt: 1.22,
        palette: 'katana_sheath_cyan',
        source: 'blade',
        renderStyle: 'cel_scar',
        hueSlot: 'slash_arc',
        sampleMatrix: (ts) => evalSheathFromHit3(ts).bladeMatrix,
      },
      {
        start: 0,
        tWind: S4_UPPER_CFG.tUpper,
        tSlash: S4_UPPER_CFG.tFlick,
        tHold: S4_UPPER_CFG.tFlickHold,
        trailSpan: 0.11,
        power: 0.90,
        arcInBase: 0.42,
        arcOutExt: 1.08,
        palette: 'katana_chiburi_silver',
        source: 'blade',
        renderStyle: 'chiburi_whip',
        sampleMatrix: (ts) => evalSheathFromHit3(ts).bladeMatrix,
      },
    ],
    hitWindows: [makeKatanaSectorHit('katana_noto_slash_3', S4_UPPER_CFG.tMoveR, S4_UPPER_CFG.tUpper, 2.50, 1.22, 1.44, 1.48)],
    echoAt: S4_UPPER_CFG.tUpper - 0.02,
    echoColorHex: '#14DCFF',
    evalFrame: (t) => evalSheathFromHit3(t),
  },
  {
    id: 'katana_draw_slash',
    name: '重击 · 弹射拔刀斩',
    subtitle: '握柄解锁 → 整鞘高压震颤 → 气动弹射直出空心轨右上爆发斩',
    weaponKey: 'ejector_katana',
    dur: DRAW_NORMAL.dur,
    segments: [
      { len: DRAW_NORMAL.tCharge, key: 'wind' },
      { len: DRAW_NORMAL.tSlash - DRAW_NORMAL.tCharge, key: 'slash' },
      { len: DRAW_NORMAL.tHold - DRAW_NORMAL.tSlash, key: 'hold' },
      { len: DRAW_NORMAL.dur - DRAW_NORMAL.tHold, key: 'rec' },
    ],
    slashWindows: [
      {
        start: 0,
        tWind: DRAW_NORMAL.tEject,
        tSlash: DRAW_NORMAL.tSlash,
        tHold: DRAW_NORMAL.tHold,
        trailSpan: DRAW_NORMAL.trailSpan,
        power: DRAW_NORMAL.power,
        arcInBase: DRAW_NORMAL.arcInBase,
        arcOutExt: DRAW_NORMAL.arcOutExt,
        palette: 'katana_draw_blue',
        source: 'blade',
        renderStyle: 'fractured_draw',
        hueSlot: 'slash_heavy',
        sampleMatrix: (ts) => evalDrawSlash(DRAW_NORMAL, ts).bladeMatrix,
      },
    ],
    hitWindows: [makeKatanaSectorHit('katana_draw_iaido', DRAW_NORMAL.tEject, DRAW_NORMAL.tSlash, 2.68, 1.40, 1.56, 1.55)],
    echoAt: DRAW_NORMAL.tSlash - 0.02,
    echoColorHex: '#5BE6FF',
    evalFrame: (t) => evalDrawSlash(DRAW_NORMAL, t),
  },
  {
    id: 'katana_draw_dash',
    name: '战技 · 疾影突进拔刀',
    subtitle: '气动弹射高速疾影突进 · 裂空宽幅拔刀斩',
    weaponKey: 'ejector_katana',
    dur: DRAW_DASH.dur,
    segments: [
      { len: DRAW_DASH.tCharge, key: 'wind' },
      { len: DRAW_DASH.tSlash - DRAW_DASH.tCharge, key: 'slash' },
      { len: DRAW_DASH.tHold - DRAW_DASH.tSlash, key: 'hold' },
      { len: DRAW_DASH.dur - DRAW_DASH.tHold, key: 'rec' },
    ],
    slashWindows: [
      {
        start: 0,
        tWind: DRAW_DASH.tEject,
        tSlash: DRAW_DASH.tSlash,
        tHold: DRAW_DASH.tHold,
        trailSpan: DRAW_DASH.trailSpan,
        power: DRAW_DASH.power,
        arcInBase: DRAW_DASH.arcInBase,
        arcOutExt: DRAW_DASH.arcOutExt,
        palette: 'katana_draw_blue',
        source: 'blade',
        renderStyle: 'fractured_draw',
        hueSlot: 'slash_heavy',
        sampleMatrix: (ts) => evalDrawSlash(DRAW_DASH, ts).bladeMatrix,
      },
    ],
    hitWindows: [
      {
        id: 'katana_dash_cut',
        tStart: DRAW_DASH.tEject,
        tEnd: DRAW_DASH.tSlash,
        geometry: {
          shape: 'annular_sector',
          frame: 'actor_facing',
          minReach: 0.25,
          maxReach: 2.90,
          arcStartRad: -1.35,
          arcEndRad: 1.35,
          verticalPlane: 'mid',
          checkWallClank: false,
        },
        sweetSpot: { idealMin: 1.15, idealMax: 2.82, sweetBonus: 1.32, innerEfficiency: 0.80 },
        math: {
          domainLayer: 'momentum',
          dynamics: { impulse: 1.48, penetration: 1.62, initiative: 1.52, guardBreakBias: 1.32 },
          shaping: { balanceDelta: -0.36, forceRetreat: 0.72, pushAngleRad: 0.15, guardDisrupt: 0.44 },
          sensitivity: {
            balanceDeficit: 1.35,
            freedomDeficit: 1.25,
            guardExposure: 1.45,
            recoveryWindow: 1.35,
            prepAbsence: 1.15,
            cognitiveDisrupt: 1.0,
          },
        },
      },
    ],
    echoAt: DRAW_DASH.tSlash - 0.02,
    echoColorHex: '#5BE6FF',
    evalFrame: (t) => evalDrawSlash(DRAW_DASH, t),
  },
  {
    id: 'katana_sheath_bash',
    name: '鞘击 · 合握重砸',
    subtitle: '刀锁鞘内双手合握高举重砸 · 鎏金钝击震荡破防',
    weaponKey: 'ejector_katana',
    dur: BASH1_CFG.dur,
    segments: [
      { len: BASH1_CFG.tWind, key: 'wind' },
      { len: BASH1_CFG.tSmash - BASH1_CFG.tWind, key: 'slash' },
      { len: BASH1_CFG.tHold - BASH1_CFG.tSmash, key: 'hold' },
      { len: BASH1_CFG.dur - BASH1_CFG.tHold, key: 'rec' },
    ],
    slashWindows: [
      {
        start: 0,
        tWind: BASH1_CFG.tWind,
        tSlash: BASH1_CFG.tSmash,
        tHold: BASH1_CFG.tHold,
        trailSpan: 0.155,
        power: 1.25,
        arcInBase: 0.14,
        arcOutExt: 1.02,
        palette: 'sheath_gold',
        source: 'sheath',
        renderStyle: 'blunt_smash',
        hueSlot: 'slash_offhand',
        sampleMatrix: (ts) => evalKatanaSheathBash(ts).sheathMatrix,
      },
    ],
    hitWindows: [makeKatanaSectorHit('katana_bash_smash', BASH1_CFG.tWind, BASH1_CFG.tSmash, 1.95, 1.05, 1.65, 0.72)],
    echoAt: BASH1_CFG.tSmash - 0.02,
    echoColorHex: '#FFD479',
    evalFrame: (t) => evalKatanaSheathBash(t),
  },
  {
    id: 'katana_sheath_slash_upper',
    name: '战技 · 返鞘破空挑斩',
    subtitle: '右下→左上反手上挑 → 甩刀振刃 → 左手提鞘精准归鞘锁止',
    weaponKey: 'ejector_katana',
    dur: S4_UPPER_CFG.dur,
    segments: [
      { len: S4_UPPER_CFG.tMoveR, key: 'wind' },
      { len: S4_UPPER_CFG.tUpper - S4_UPPER_CFG.tMoveR, key: 'slash' },
      { len: S4_UPPER_CFG.tFlick - S4_UPPER_CFG.tUpper, key: 'hold' },
      { len: S4_UPPER_CFG.dur - S4_UPPER_CFG.tFlick, key: 'rec' },
    ],
    slashWindows: [
      {
        start: 0,
        tWind: S4_UPPER_CFG.tMoveR,
        tSlash: S4_UPPER_CFG.tUpper,
        tHold: S4_UPPER_CFG.tFlick,
        trailSpan: 0.175,
        power: 1.34,
        arcInBase: 0.08,
        arcOutExt: 1.28,
        palette: 'katana_sheath_cyan',
        source: 'blade',
        renderStyle: 'cel_scar',
        hueSlot: 'slash_arc',
        sampleMatrix: (ts) => evalKatanaSheathSlashUppercut(ts).bladeMatrix,
      },
      {
        start: 0,
        tWind: S4_UPPER_CFG.tUpper,
        tSlash: S4_UPPER_CFG.tFlick,
        tHold: S4_UPPER_CFG.tFlickHold,
        trailSpan: 0.11,
        power: 0.90,
        arcInBase: 0.42,
        arcOutExt: 1.08,
        palette: 'katana_chiburi_silver',
        source: 'blade',
        renderStyle: 'chiburi_whip',
        sampleMatrix: (ts) => evalKatanaSheathSlashUppercut(ts).bladeMatrix,
      },
    ],
    hitWindows: [makeKatanaSectorHit('katana_noto_upper', S4_UPPER_CFG.tMoveR, S4_UPPER_CFG.tUpper, 2.55, 1.28, 1.48, 1.52)],
    echoAt: S4_UPPER_CFG.tUpper - 0.02,
    echoColorHex: '#14DCFF',
    evalFrame: (t) => evalKatanaSheathSlashUppercut(t),
  },
  {
    id: 'katana_sheath_bash_2',
    name: '鞘击2段 · 右侧直刺',
    subtitle: '刀锁鞘内右侧架平高速直线前刺 · 破防贯穿',
    weaponKey: 'ejector_katana',
    dur: BASH2_CFG.dur,
    segments: [
      { len: BASH2_CFG.tCock, key: 'wind' },
      { len: BASH2_CFG.tThrust - BASH2_CFG.tCock, key: 'slash' },
      { len: BASH2_CFG.tHold - BASH2_CFG.tThrust, key: 'hold' },
      { len: BASH2_CFG.dur - BASH2_CFG.tHold, key: 'rec' },
    ],
    slashWindows: [],
    hitWindows: [
      {
        id: 'katana_bash_thrust',
        tStart: BASH2_CFG.tCock,
        tEnd: BASH2_CFG.tThrust,
        geometry: {
          shape: 'capsule_sweep',
          frame: 'actor_facing',
          minReach: 0.25,
          maxReach: 2.35,
          width: 0.42,
          verticalPlane: 'mid',
          checkWallClank: false,
        },
        sweetSpot: { idealMin: 1.0, idealMax: 2.28, sweetBonus: 1.24, innerEfficiency: 0.80 },
        math: {
          domainLayer: 'momentum',
          dynamics: { impulse: 1.58, penetration: 0.92, initiative: 1.38, guardBreakBias: 1.55 },
          shaping: { balanceDelta: -0.44, forceRetreat: 0.85, pushAngleRad: 0, guardDisrupt: 0.56 },
          sensitivity: {
            balanceDeficit: 1.15,
            freedomDeficit: 1.15,
            guardExposure: 1.15,
            recoveryWindow: 1.20,
            prepAbsence: 0.75,
            cognitiveDisrupt: 0.65,
          },
        },
      },
    ],
    echoAt: BASH2_CFG.tThrust - 0.02,
    echoColorHex: '#FFD479',
    evalFrame: (t) => evalKatanaSheathBash2(t),
  },
  {
    id: 'katana_ult_flash',
    name: '大招 · 出鞘闪',
    subtitle: '过载蓄压 → 一闪拔刃 90% → 瞬收咔嗒归鞘 → 裂空巨斩爆发',
    weaponKey: 'ejector_katana',
    dur: ULT_FLASH.dur,
    segments: [
      { len: ULT_FLASH.tCharge, key: 'wind' },
      { len: ULT_FLASH.tReSheath - ULT_FLASH.tCharge, key: 'slash' },
      { len: ULT_FLASH.tDetEnd - ULT_FLASH.tReSheath, key: 'hold' },
      { len: ULT_FLASH.dur - ULT_FLASH.tDetEnd, key: 'rec' },
    ],
    slashWindows: [],
    hitWindows: [
      {
        id: 'ult_flash_detonate',
        tStart: ULT_FLASH.tReSheath,
        tEnd: ULT_FLASH.tReSheath + 0.24,
        geometry: {
          shape: 'transverse_line',
          frame: 'actor_facing',
          offsetForward: 3.60,
          minReach: 3.12,
          maxReach: 4.08,
          width: 5.70,
          radius: 0.42,
          verticalPlane: 'all',
          checkWallClank: false,
        },
        sweetSpot: { idealMin: 0.0, idealMax: 1.35, sweetBonus: 1.40, innerEfficiency: 1.0 },
        math: {
          domainLayer: 'momentum',
          dynamics: { impulse: 1.9, penetration: 1.9, initiative: 1.8, guardBreakBias: 1.8 },
          shaping: { balanceDelta: -0.6, forceRetreat: 1.2, pushAngleRad: 0, guardDisrupt: 0.8 },
          sensitivity: {
            balanceDeficit: 1.4,
            freedomDeficit: 1.3,
            guardExposure: 1.5,
            recoveryWindow: 1.5,
            prepAbsence: 1.3,
            cognitiveDisrupt: 1.2,
          },
        },
      },
    ],
    echoAt: ULT_FLASH.tFlashOut,
    echoColorHex: '#FF4E3A',
    evalFrame: (t) => evalUltSheathFlash(t),
  },
  {
    id: 'katana_idle',
    name: '中段居合待机',
    subtitle: '持刀戒备 · 自然呼吸 · 机械机关鞘垂腰',
    weaponKey: 'ejector_katana',
    dur: 2.0,
    segments: [{ len: 2.0, key: 'rec' }],
    slashWindows: [],
    hitWindows: [],
    echoAt: 0.5,
    echoColorHex: '#FF9A44',
    evalFrame: (t) => {
      const b = Math.sin((t / 2.0) * Math.PI * 2);
      const blade = evalKatanaReadyBlade(b);
      const rootPos = new THREE.Vector3(0, 0, 0);
      const bodyYaw = -0.20 + b * 0.025;
      const bodyPitch = 0.04 + b * 0.012;
      return {
        rootPos,
        bodyYaw,
        bodyPitch,
        bodyRoll: 0,
        squash: 1.0 + b * 0.012,
        bladeMatrix: composeBladeM(blade, rootPos),
        sheathMatrix: evalKatanaHipSheathMatrix(rootPos, bodyYaw, bodyPitch, 0),
        phase: '已出鞘 · 中段居合预备',
        phaseKey: 'rec',
        slashActive: false,
      };
    },
  },
];
