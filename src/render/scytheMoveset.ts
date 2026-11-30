/**
 * 战镰（scythe.glb）高保真 3渲2 实战动作模组
 *
 * 严格对齐两份预览标杆文件及设计文档（docs/skills_and_mechanics/scythe.md）：
 * 1) scythe_basic_attack_preview.html — 持镰待机 · 紫月静候、五拍圆舞 5 段同侧无缝连斩；
 * 2) scythe_skills_preview.html       — 特色技「步月退割」/「勾月曳拉」、战技「滑步挑月」（含 3 道飞射紫月剑气波）、大招「紫月终章」；
 *
 * 核心运动学亮点：
 * - evalScythePlane + blendScythePolar：1.95m 折弯战杆 × 1.30m 弦月主刃全程切线滑绕躯干外侧，零穿模零扫地；
 * - bladeLocalOrigin + bladeLocalDir：刀光严格绕 GRIP_LOCAL -> TIP_LOCAL [1.23, 0.605, 0] 弯月尖端采样，还原贵族紫月残响色板；
 * - 大招结束赋予黑板状态 hookReady: true，令下一次特殊攻击转为「勾月曳拉」（反向钩拉 pushAngleRad = Math.PI）。
 */

import * as THREE from 'three';
import type { HitWindowSpec } from './actionTypes.js';
import {
  basisToQuaternion,
  clamp01,
  easeInOutCubic,
  easeOutCubic,
  lerp,
  type HandPose,
  type KinematicFrame,
  type KinematicMoveSpec,
  type SlashEffectWindow,
} from './swingRig.js';

export const SCYTHE_GRIP_SHIFT_Y = 0.18;
const TIP_LOCAL = new THREE.Vector3(1.23, 0.605, 0);
const GRIP_LOCAL = new THREE.Vector3(0, -SCYTHE_GRIP_SHIFT_Y, 0);
const TIP_VEC = TIP_LOCAL.clone().sub(GRIP_LOCAL);
const SCYTHE_TIP_DIST = Math.hypot(TIP_VEC.x, TIP_VEC.y);
const SCYTHE_BLADE_RAY_ARR: [number, number, number] = [
  TIP_VEC.x / SCYTHE_TIP_DIST,
  TIP_VEC.y / SCYTHE_TIP_DIST,
  0,
];

const SCYTHE_ARC_IN = SCYTHE_TIP_DIST - 0.14;
const SCYTHE_ARC_OUT = SCYTHE_TIP_DIST + 0.04;

const easeInExpo = (t: number): number => {
  const u = clamp01(t);
  return u <= 0 ? 0 : Math.pow(2, 10 * (u - 1));
};
const easeOutExpo = (t: number): number => {
  const u = clamp01(t);
  return u >= 1 ? 1 : 1 - Math.pow(2, -10 * u);
};
const easeScytheWindup = (t: number): number => 1 - Math.pow(1 - clamp01(t), 2.3);
const easeWaltzSlash = (t: number): number => {
  const u = clamp01(t);
  return u < 0.15 ? (u / 0.15) * (u / 0.15) * 0.21 : 0.21 + 0.79 * (1 - Math.pow(1 - (u - 0.15) / 0.85, 3.0));
};
const easeSnapBurst = (t: number): number => {
  const u = clamp01(t);
  return u < 0.10 ? (u / 0.10) * (u / 0.10) * 0.26 : 0.26 + 0.74 * (1 - Math.pow(1 - (u - 0.10) / 0.90, 3.8));
};
const easePirouette = (t: number): number => {
  const u = clamp01(t);
  return u < 0.18 ? 0.19 * Math.pow(u / 0.18, 1.65) : 0.19 + 0.81 * (1 - Math.pow(1 - (u - 0.18) / 0.82, 2.4));
};
const normAngle = (a: number): number => ((((a + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) - Math.PI;

export function composeScytheMatrix(pose: HandPose, rootPos: THREE.Vector3): THREE.Matrix4 {
  return new THREE.Matrix4()
    .compose(pose.handPos.clone().add(rootPos), pose.quat, new THREE.Vector3(1, 1, 1))
    .multiply(new THREE.Matrix4().makeTranslation(0, SCYTHE_GRIP_SHIFT_Y, 0));
}

function dirBladeToPose(handArr: [number, number, number], shaftArr: [number, number, number], bladeArr: [number, number, number]): HandPose {
  const shaftDir = new THREE.Vector3(...shaftArr).normalize();
  const rawB = new THREE.Vector3(...bladeArr).normalize();
  const bladeDir = rawB.clone().addScaledVector(shaftDir, -rawB.dot(shaftDir)).normalize();
  const zAxis = new THREE.Vector3().crossVectors(bladeDir, shaftDir).normalize();
  return { handPos: new THREE.Vector3(...handArr), quat: basisToQuaternion(bladeDir, shaftDir, zAxis) };
}

export interface ScythePlaneCfg {
  center: [number, number, number];
  handR: number;
  roll: number;
  pitch: number;
  yaw: number;
  edgeSign: 1 | -1;
}

export function evalScythePlane(
  cfg: ScythePlaneCfg,
  angle: number,
  wristOff = 0,
  coneTilt = 0,
  shaftLag = 0.94,
  handROverride: number | null = null,
): HandPose {
  const P = new THREE.Matrix4()
    .makeRotationY(cfg.yaw || 0)
    .multiply(new THREE.Matrix4().makeRotationX(cfg.pitch || 0))
    .multiply(new THREE.Matrix4().makeRotationZ(cfg.roll || 0));

  const uRight = new THREE.Vector3(-1, 0, 0).applyMatrix4(P).normalize();
  const uFwd = new THREE.Vector3(0, 0, 1).applyMatrix4(P).normalize();
  const uNorm = new THREE.Vector3(0, 1, 0).applyMatrix4(P).normalize();

  const hR = handROverride !== null ? handROverride : cfg.handR;
  const handPos = new THREE.Vector3(...cfg.center)
    .addScaledVector(uRight, Math.sin(-angle) * hR)
    .addScaledVector(uFwd, Math.cos(angle) * hR);

  const es = cfg.edgeSign || 1;
  const ba = angle + wristOff;
  const sa = ba - shaftLag * es;

  const shaftDir = uRight.clone().multiplyScalar(Math.sin(-sa)).addScaledVector(uFwd, Math.cos(sa));
  if (coneTilt !== 0) shaftDir.addScaledVector(uNorm, coneTilt);
  shaftDir.normalize();

  const bladeDir = uRight
    .clone()
    .multiplyScalar(-Math.cos(sa) * es)
    .addScaledVector(uFwd, -Math.sin(sa) * es);
  bladeDir.addScaledVector(shaftDir, -bladeDir.dot(shaftDir)).normalize();

  const zAxis = new THREE.Vector3().crossVectors(bladeDir, shaftDir).normalize();
  return { handPos, quat: basisToQuaternion(bladeDir, shaftDir, zAxis) };
}

export function evalScytheIdleStance(breath = 0, sway = 0): HandPose {
  return dirBladeToPose(
    [-0.48 + sway * 0.014, 0.96 + breath * 0.022, 0.08 + sway * 0.010],
    [-0.24 + sway * 0.022, 0.78 + breath * 0.02, -0.58],
    [0.30, -0.18 + breath * 0.015, 0.94],
  );
}

/** 战镰外弧球面插值器（确保 1.95m 战杆与弦月刃永不穿过躯干/地面） */
export function blendScythePolar(from: HandPose, to: HandPose, t: number, arcRadius = 0.74): HandPose {
  const u = clamp01(t);
  const a0 = Math.atan2(from.handPos.x, from.handPos.z);
  const a1 = Math.atan2(to.handPos.x, to.handPos.z);
  let da = a1 - a0;
  if (da > Math.PI) da -= Math.PI * 2;
  if (da < -Math.PI) da += Math.PI * 2;
  if (Math.abs(da) > 1.55 && Math.cos(a0 + da * 0.5) < 0.0) {
    da = da > 0 ? da - Math.PI * 2 : da + Math.PI * 2;
  }
  const a = a0 + da * u;

  const r0 = Math.hypot(from.handPos.x, from.handPos.z);
  const r1 = Math.hypot(to.handPos.x, to.handPos.z);
  const s = Math.sin(u * Math.PI);
  const sEarly = Math.pow(s, 0.68);
  const outBoost = Math.abs(da) > 1.2 ? 0.34 : 0.22;
  const r = Math.max(lerp(r0, r1, u) + sEarly * outBoost, arcRadius * sEarly + lerp(r0, r1, u) * (1 - sEarly));
  const y = lerp(from.handPos.y, to.handPos.y, u) + (Math.abs(da) > 1.2 ? 0.14 : 0.08) * s;
  const handPos = new THREE.Vector3(Math.sin(a) * r, y, Math.cos(a) * r);

  const m0 = new THREE.Matrix4().makeRotationFromQuaternion(from.quat);
  const m1 = new THREE.Matrix4().makeRotationFromQuaternion(to.quat);
  const x0 = new THREE.Vector3().setFromMatrixColumn(m0, 0);
  const y0 = new THREE.Vector3().setFromMatrixColumn(m0, 1);
  const x1 = new THREE.Vector3().setFromMatrixColumn(m1, 0);
  const y1 = new THREE.Vector3().setFromMatrixColumn(m1, 1);

  const radOut = new THREE.Vector3(Math.sin(a), 0, Math.cos(a));
  const tanSide = new THREE.Vector3(-Math.cos(a), 0, Math.sin(a));
  const shaftSum = y0.clone().multiplyScalar(1 - u).addScaledVector(y1, u);
  if (shaftSum.length() < 0.25) shaftSum.addScaledVector(tanSide, 0.8);
  const shaftDir = shaftSum.normalize();
  const radDot = shaftDir.dot(radOut);
  if (Math.abs(radDot) > 0.12) {
    const tanSign = shaftDir.dot(tanSide) >= 0 ? 1 : -1;
    const push = (Math.abs(radDot) - 0.12) * sEarly;
    const signR = radDot >= 0 ? 1 : -1;
    shaftDir
      .addScaledVector(radOut, -signR * push * 1.35)
      .addScaledVector(tanSide, tanSign * push * 0.95)
      .add(new THREE.Vector3(0, push * 0.35, 0))
      .normalize();
  }

  let px0 = x0.clone().addScaledVector(shaftDir, -x0.dot(shaftDir));
  let px1 = x1.clone().addScaledVector(shaftDir, -x1.dot(shaftDir));
  if (px0.length() < 0.08) px0 = new THREE.Vector3(0, 1, 0).cross(shaftDir);
  if (px1.length() < 0.08) px1 = new THREE.Vector3(0, 1, 0).cross(shaftDir);
  px0.normalize();
  px1.normalize();

  const bladeSum = px0.clone().multiplyScalar(1 - u).addScaledVector(px1, u);
  if (px0.dot(px1) < -0.25 || bladeSum.length() < 0.35) {
    const upRef = new THREE.Vector3(0, 0.88, 0).addScaledVector(radOut, 0.48).normalize();
    let upPerp = upRef.clone().addScaledVector(shaftDir, -upRef.dot(shaftDir));
    if (upPerp.length() < 0.1) upPerp = shaftDir.clone().cross(new THREE.Vector3(0, 0, 1));
    bladeSum.addScaledVector(upPerp.normalize(), s * 1.15);
  }
  const bladeDir = bladeSum.addScaledVector(shaftDir, -bladeSum.dot(shaftDir)).normalize();
  const zAxis = new THREE.Vector3().crossVectors(bladeDir, shaftDir).normalize();
  return { handPos, quat: basisToQuaternion(bladeDir, shaftDir, zAxis) };
}

/** 战镰非攻击状态（优雅指挥家持镰待机 / 滑步 / 格挡 / 闪避 / 受击 / 倒地） */
export function evalScytheLocomotion(params: {
  state: 'idle' | 'move' | 'guard' | 'evade' | 'hitstun' | 'stagger' | 'dead';
  time: number;
  stateTime: number;
  moveSpeedNorm: number;
  moveLocalX: number;
  moveLocalZ: number;
  evadeDirLocalX: number;
  evadeDirLocalZ: number;
}): KinematicFrame {
  const { state, time, stateTime, moveSpeedNorm, moveLocalX, moveLocalZ, evadeDirLocalX, evadeDirLocalZ } = params;
  const u = (time / 2.6) * Math.PI * 2;
  const breath = Math.sin(u);
  const sway = Math.sin(u * 0.5 + 0.4) * Math.cos(u * 0.5);
  const idleW = evalScytheIdleStance(breath, sway);

  const rootPos = new THREE.Vector3(0, 0, 0);
  let bodyYaw = -0.26 + breath * 0.022;
  let bodyPitch = 0.02 + breath * 0.010;
  let bodyRoll = sway * 0.014;
  let squash = 1.0 + breath * 0.010;
  let weapon = idleW;
  let phase = '持镰待机 · 紫月静候';

  if (state === 'move') {
    const cyc = time * 9.5;
    const bob = Math.abs(Math.sin(cyc));
    rootPos.y = bob * 0.045 * moveSpeedNorm;
    bodyPitch = 0.04 + moveLocalZ * 0.14 * moveSpeedNorm;
    bodyRoll = -moveLocalX * 0.12 * moveSpeedNorm;
    bodyYaw = -0.24 * (1 - moveSpeedNorm * 0.45) + Math.sin(cyc) * 0.06 * moveSpeedNorm;
    squash = 1.0 + (bob - 0.45) * 0.05 * moveSpeedNorm;
    const runPose = dirBladeToPose([-0.54, 0.94, -0.04], [-0.30, 0.66, -0.68], [0.28, -0.24, 0.92]);
    weapon = blendScythePolar(idleW, runPose, clamp01(moveSpeedNorm * 0.72), 0.72);
    phase = '华尔兹滑步';
  } else if (state === 'guard') {
    const brace = Math.min(1, stateTime / 0.09);
    const guardPose = dirBladeToPose([-0.24, 0.88, 0.48], [0.76, 0.54, 0.32], [-0.35, 0.78, 0.52]);
    weapon = blendScythePolar(idleW, guardPose, brace, 0.74);
    bodyYaw = lerp(-0.26, 0.22, brace);
    bodyPitch = lerp(0.02, 0.08, brace);
    squash = lerp(1.0, 0.93, brace);
    phase = '斜镰架势防御';
  } else if (state === 'evade') {
    const eu = clamp01(stateTime / 0.28);
    const arch = Math.sin(eu * Math.PI);
    rootPos.y = arch * 0.10;
    bodyPitch = evadeDirLocalZ * 0.28 * arch + 0.06;
    bodyRoll = -evadeDirLocalX * 0.30 * arch;
    bodyYaw = -0.26 - evadeDirLocalX * 0.42 * arch;
    squash = 1.0 - arch * 0.10;
    const evadePose = dirBladeToPose([-0.56, 0.98, -0.10], [-0.34, 0.64, -0.68], [0.22, -0.28, 0.92]);
    weapon = blendScythePolar(idleW, evadePose, arch * 0.88, 0.74);
    phase = '轻盈滑步闪避';
  } else if (state === 'hitstun') {
    const hu = clamp01(stateTime / 0.26);
    const recoil = Math.sin(hu * Math.PI);
    bodyPitch = -0.32 * recoil;
    bodyRoll = 0.16 * recoil;
    bodyYaw = -0.32 * recoil;
    squash = 1.0 - recoil * 0.13;
    const stunPose = dirBladeToPose([-0.58, 0.76, -0.14], [-0.42, 0.52, -0.74], [0.22, 0.45, 0.86]);
    weapon = blendScythePolar(idleW, stunPose, recoil, 0.72);
    phase = '受击退势';
  } else if (state === 'stagger') {
    const wobble = Math.sin(stateTime * 10.5);
    bodyPitch = -0.38 + Math.sin(stateTime * 6.2) * 0.10;
    bodyRoll = wobble * 0.26;
    bodyYaw = wobble * 0.32;
    squash = 0.82 + Math.abs(wobble) * 0.04;
    weapon = dirBladeToPose([-0.58 + wobble * 0.06, 0.72, 0.02], [-0.46, 0.45, -0.76], [0.3, 0.5, 0.8]);
    phase = '失衡崩防';
  } else if (state === 'dead') {
    const fall = clamp01(stateTime / 0.55);
    const e = 1 - Math.pow(1 - fall, 3);
    rootPos.y = lerp(0, -0.05, e);
    bodyPitch = lerp(0, -1.42, e);
    bodyRoll = lerp(0, 0.42, e);
    squash = lerp(1.0, 0.86, e);
    weapon = dirBladeToPose([-0.62, 0.44, 0.10], [-0.55, 0.25, -0.78], [0.4, 0.4, 0.8]);
    phase = '终章落幕';
  }

  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll,
    squash,
    bladeMatrix: composeScytheMatrix(weapon, rootPos),
    sheathMatrix: new THREE.Matrix4(),
    phase,
    phaseKey: 'rec',
    slashActive: false,
  };
}

interface ScytheHitCfg {
  id: string;
  name: string;
  subtitle: string;
  dur: number;
  tWind: number;
  tSlash: number;
  tHold: number;
  isSpin?: boolean;
  isDash?: boolean;
  snap?: boolean;
  plane: ScythePlaneCfg;
  a0: number;
  aPeak: number;
  aEnd: number;
  w0: number;
  wPeak: number;
  wEnd: number;
  tilt0: number;
  tiltPeak: number;
  tiltEnd: number;
  lag0: number;
  lagPeak: number;
  lagEnd: number;
  bodyWindYaw: number;
  bodyEndYaw: number;
  bodyLean: number;
  bodyRollPeak: number;
  stepBack: number;
  stepFwd: number;
  hopApex: number;
  power: number;
  trailSpan: number;
  windLabel: string;
  slashLabel: string;
  holdLabel: string;
}

const HIT_1: ScytheHitCfg = {
  id: 'scythe_hit1',
  name: '1段 · 斜月引斩',
  subtitle: '序拍：右上 → 左下舒展大斜弦月弧',
  dur: 0.68,
  tWind: 0.17,
  tSlash: 0.31,
  tHold: 0.43,
  plane: { center: [0.0, 1.00, 0.14], handR: 0.60, roll: -0.20, pitch: 0.04, yaw: 0.0, edgeSign: 1 },
  a0: -1.84,
  aPeak: 1.66,
  aEnd: 1.82,
  w0: -0.30,
  wPeak: 0.20,
  wEnd: 0.12,
  tilt0: 0.10,
  tiltPeak: -0.02,
  tiltEnd: -0.04,
  lag0: 0.92,
  lagPeak: 0.96,
  lagEnd: 0.94,
  bodyWindYaw: -0.50,
  bodyEndYaw: 0.46,
  bodyLean: 0.12,
  bodyRollPeak: -0.06,
  stepBack: -0.05,
  stepFwd: 0.24,
  hopApex: 0.025,
  power: 1.0,
  trailSpan: 0.185,
  windLabel: '起拍 · 舒展引镰',
  slashLabel: '1段 · 斜月引斩',
  holdLabel: '残响 · 左下余韵',
};

const HIT_2: ScytheHitCfg = {
  id: 'scythe_hit2',
  name: '2段 · 逆风回撩',
  subtitle: '承拍：左下 → 右上流畅华尔兹反撩绕防盲区',
  dur: 0.64,
  tWind: 0.14,
  tSlash: 0.28,
  tHold: 0.39,
  plane: { center: [0.0, 1.02, 0.16], handR: 0.60, roll: -0.18, pitch: -0.04, yaw: 0.0, edgeSign: -1 },
  a0: 1.84,
  aPeak: -1.68,
  aEnd: -1.84,
  w0: 0.28,
  wPeak: -0.20,
  wEnd: -0.12,
  tilt0: -0.06,
  tiltPeak: 0.10,
  tiltEnd: 0.12,
  lag0: 0.92,
  lagPeak: 0.96,
  lagEnd: 0.94,
  bodyWindYaw: 0.54,
  bodyEndYaw: -0.52,
  bodyLean: 0.10,
  bodyRollPeak: 0.06,
  stepBack: -0.04,
  stepFwd: 0.24,
  hopApex: 0.045,
  power: 1.05,
  trailSpan: 0.185,
  windLabel: '承拍 · 翻腕兜月',
  slashLabel: '2段 · 逆风回撩',
  holdLabel: '残响 · 高位悬刃',
};

const HIT_3: ScytheHitCfg = {
  id: 'scythe_hit3',
  name: '3段 · 旋身满月',
  subtitle: '旋拍：足尖自转 360° 离心周天大横掠',
  dur: 0.78,
  tWind: 0.14,
  tSlash: 0.39,
  tHold: 0.51,
  isSpin: true,
  plane: { center: [0.0, 0.96, 0.12], handR: 0.62, roll: -0.04, pitch: 0.02, yaw: 0.0, edgeSign: 1 },
  a0: -1.86,
  aPeak: 4.18,
  aEnd: 4.42,
  w0: -0.24,
  wPeak: 0.18,
  wEnd: 0.10,
  tilt0: 0.06,
  tiltPeak: 0.02,
  tiltEnd: 0.02,
  lag0: 0.95,
  lagPeak: 1.00,
  lagEnd: 0.96,
  bodyWindYaw: -0.55,
  bodyEndYaw: 5.73,
  bodyLean: 0.08,
  bodyRollPeak: -0.04,
  stepBack: -0.03,
  stepFwd: 0.30,
  hopApex: 0.055,
  power: 1.18,
  trailSpan: 0.23,
  windLabel: '旋拍 · 足尖蓄势',
  slashLabel: '3段 · 旋身满月',
  holdLabel: '残响 · 旋止定步',
};

const HIT_4: ScytheHitCfg = {
  id: 'scythe_hit4',
  name: '4段 · 轻跃悬挑',
  subtitle: '扬拍：轻盈跃空 0.22m 右下 → 左上扬月挑割',
  dur: 0.70,
  tWind: 0.15,
  tSlash: 0.30,
  tHold: 0.43,
  plane: { center: [0.06, 1.12, 0.18], handR: 0.66, roll: 0.44, pitch: -0.04, yaw: -0.08, edgeSign: 1 },
  a0: -1.64,
  aPeak: 1.36,
  aEnd: 1.52,
  w0: -0.24,
  wPeak: 0.18,
  wEnd: 0.10,
  tilt0: -0.04,
  tiltPeak: 0.08,
  tiltEnd: 0.06,
  lag0: 0.94,
  lagPeak: 0.98,
  lagEnd: 0.96,
  bodyWindYaw: -0.46,
  bodyEndYaw: 0.42,
  bodyLean: -0.04,
  bodyRollPeak: -0.07,
  stepBack: -0.05,
  stepFwd: 0.22,
  hopApex: 0.22,
  power: 1.12,
  trailSpan: 0.19,
  windLabel: '扬拍 · 踏风轻跃',
  slashLabel: '4段 · 轻跃悬挑',
  holdLabel: '残响 · 凌空高扬',
};

const HIT_5: ScytheHitCfg = {
  id: 'scythe_hit5',
  name: '5段 · 残响终割',
  subtitle: '终拍：左上高位长踏步回割收尾，仪式感定锋',
  dur: 0.96,
  tWind: 0.22,
  tSlash: 0.39,
  tHold: 0.62,
  plane: { center: [-0.02, 1.06, 0.18], handR: 0.64, roll: 0.26, pitch: 0.06, yaw: 0.04, edgeSign: -1 },
  a0: 1.98,
  aPeak: -1.94,
  aEnd: -2.10,
  w0: 0.34,
  wPeak: -0.24,
  wEnd: -0.14,
  tilt0: 0.12,
  tiltPeak: -0.04,
  tiltEnd: -0.06,
  lag0: 0.94,
  lagPeak: 1.02,
  lagEnd: 0.98,
  bodyWindYaw: 0.62,
  bodyEndYaw: -0.54,
  bodyLean: 0.16,
  bodyRollPeak: 0.07,
  stepBack: -0.08,
  stepFwd: 0.40,
  hopApex: 0.065,
  power: 1.38,
  trailSpan: 0.25,
  windLabel: '终拍 · 高扬长吟',
  slashLabel: '5段 · 残响终割',
  holdLabel: '残响 · 乐章定格',
};

function evalPlaneHit(
  s: ScytheHitCfg,
  t: number,
  opts: {
    entryWeapon?: HandPose;
    entryYaw?: number;
    baseZ?: number;
    returnToOrigin?: boolean;
    returnToIdle?: boolean;
  } = {},
): KinematicFrame {
  const startW = opts.entryWeapon ?? evalScytheIdleStance(0, 0);
  const startYaw = opts.entryYaw ?? -0.26;
  const baseZ = opts.baseZ ?? 0;
  const returnToOrigin = opts.returnToOrigin !== false;
  const returnToIdle = opts.returnToIdle !== false;

  const windEndW = evalScythePlane(s.plane, s.a0, s.w0, s.tilt0, s.lag0);
  const holdEndW = evalScythePlane(s.plane, s.aEnd, s.wEnd, s.tiltEnd, s.lagEnd);
  const idleW = evalScytheIdleStance(0, 0);

  let weapon: HandPose;
  let bodyYaw: number;
  let bodyPitch: number;
  let bodyRoll: number;
  let squash = 1.0;
  let rootZ = baseZ;
  let rootY = 0;
  let phase = '收势 · 优雅归位';
  let phaseKey: KinematicFrame['phaseKey'] = 'rec';
  let slashActive = false;

  if (t < s.tWind) {
    phase = s.windLabel;
    phaseKey = 'wind';
    const u = easeScytheWindup(t / s.tWind);
    weapon = blendScythePolar(startW, windEndW, u, 0.70);
    bodyYaw = lerp(startYaw, s.bodyWindYaw, u);
    bodyPitch = lerp(0.02, -0.08, u);
    bodyRoll = lerp(0, s.bodyWindYaw > 0 ? 0.05 : -0.05, u);
    squash = lerp(1.0, 0.94, Math.sin(u * Math.PI * 0.65));
    rootZ = baseZ + lerp(0, s.stepBack, u);
  } else if (t < s.tSlash) {
    phase = s.slashLabel;
    phaseKey = 'slash';
    slashActive = true;
    const raw = (t - s.tWind) / Math.max(0.001, s.tSlash - s.tWind);
    const u = s.isSpin ? easePirouette(raw) : s.snap ? easeSnapBurst(raw) : easeWaltzSlash(raw);
    const moveEase = s.isDash ? easeOutExpo(raw) : easeOutCubic(raw);
    const a = lerp(s.a0, s.aPeak, u);
    const w = lerp(s.w0, s.wPeak, easeOutCubic(raw));
    const tilt = lerp(s.tilt0, s.tiltPeak, u);
    const lag = lerp(s.lag0, s.lagPeak, Math.sin(raw * Math.PI));
    const hR = s.plane.handR + Math.sin(raw * Math.PI) * (s.power >= 1.3 ? 0.065 : 0.035);
    weapon = evalScythePlane(s.plane, a, w, tilt, lag, hR);
    bodyYaw = lerp(s.bodyWindYaw, s.bodyEndYaw, s.isSpin ? u : easeOutCubic(raw));
    bodyPitch = lerp(-0.08, s.bodyLean, easeOutCubic(raw));
    bodyRoll = lerp(s.bodyWindYaw > 0 ? 0.05 : -0.05, s.bodyRollPeak, u);
    squash = 1.0 + Math.sin(raw * Math.PI) * 0.058;
    rootZ = baseZ + lerp(s.stepBack, s.stepFwd, moveEase);
    rootY = Math.sin(raw * Math.PI) * s.hopApex;
  } else if (t < s.tHold) {
    phase = s.holdLabel;
    phaseKey = 'hold';
    const raw = (t - s.tSlash) / Math.max(0.001, s.tHold - s.tSlash);
    const u = easeOutCubic(raw);
    const vib = Math.sin(raw * Math.PI * 3.0) * Math.exp(-raw * 4.2) * 0.016;
    weapon = evalScythePlane(
      s.plane,
      lerp(s.aPeak, s.aEnd, u) + vib,
      lerp(s.wPeak, s.wEnd, u),
      lerp(s.tiltPeak, s.tiltEnd, u),
      lerp(s.lagPeak, s.lagEnd, u),
    );
    bodyYaw = s.bodyEndYaw + Math.sin(raw * Math.PI) * (s.plane.edgeSign > 0 ? 0.025 : -0.025);
    bodyPitch = lerp(s.bodyLean, s.bodyLean * 0.72, u);
    bodyRoll = lerp(s.bodyRollPeak, s.bodyRollPeak * 0.45, u);
    squash = lerp(0.96, 1.0, u);
    rootZ = baseZ + s.stepFwd + Math.sin(raw * Math.PI) * (s.isDash ? 0.032 : 0.014);
    rootY = s.hopApex > 0.12 ? Math.max(0, (1 - easeOutCubic(raw)) * s.hopApex * 0.32) : 0;
  } else {
    phase = '收势 · 归位待命';
    phaseKey = 'rec';
    const raw = (t - s.tHold) / Math.max(0.001, s.dur - s.tHold);
    const u = easeInOutCubic(raw);
    const endYawNorm = normAngle(s.bodyEndYaw);
    weapon = returnToIdle ? blendScythePolar(holdEndW, idleW, u, 0.70) : holdEndW;
    bodyYaw = returnToIdle ? lerp(endYawNorm, -0.26, u) : s.bodyEndYaw;
    bodyPitch = returnToIdle ? lerp(s.bodyLean * 0.72, 0.02, u) : s.bodyLean * 0.72;
    bodyRoll = returnToIdle ? lerp(s.bodyRollPeak * 0.45, 0, u) : 0;
    rootZ = returnToOrigin ? lerp(baseZ + s.stepFwd, 0, u) : baseZ + s.stepFwd;
  }

  const rootPos = new THREE.Vector3(0, rootY, rootZ);
  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll,
    squash,
    bladeMatrix: composeScytheMatrix(weapon, rootPos),
    sheathMatrix: new THREE.Matrix4(),
    phase,
    phaseKey,
    slashActive,
  };
}

function makeScytheHitSpec(
  cfg: ScytheHitCfg,
  arcStart: number,
  arcEnd: number,
  opts?: { pushAngleRad?: number; verticalPlane?: 'low' | 'mid' | 'high' | 'all' },
): KinematicMoveSpec {
  const pushAng = opts?.pushAngleRad ?? 0;
  const vp = opts?.verticalPlane ?? 'all';
  return {
    id: cfg.id,
    name: cfg.name,
    subtitle: cfg.subtitle,
    weaponKey: 'scythe',
    dur: cfg.dur,
    segments: [
      { len: cfg.tWind, key: 'wind' },
      { len: cfg.tSlash - cfg.tWind, key: 'slash' },
      { len: cfg.tHold - cfg.tSlash, key: 'hold' },
      { len: cfg.dur - cfg.tHold, key: 'rec' },
    ],
    slashWindows: [
      {
        start: 0,
        tWind: cfg.tWind,
        tSlash: cfg.tSlash,
        tHold: cfg.tHold,
        trailSpan: cfg.trailSpan,
        power: cfg.power,
        arcInBase: SCYTHE_ARC_IN,
        arcOutExt: SCYTHE_ARC_OUT,
        palette: 'scythe_violet',
        source: 'blade',
        renderStyle: 'cel_scar',
        hueSlot: cfg.power >= 1.25 ? 'slash_heavy' : 'slash_primary',
        bladeLocalOrigin: [0, -SCYTHE_GRIP_SHIFT_Y, 0],
        bladeLocalDir: SCYTHE_BLADE_RAY_ARR,
        sampleMatrix: (ts) => evalPlaneHit(cfg, ts).bladeMatrix,
      },
    ],
    hitWindows: [
      {
        id: `${cfg.id}_hw`,
        tStart: cfg.tWind + 0.02,
        tEnd: cfg.tSlash + 0.04,
        geometry: {
          shape: 'annular_sector',
          frame: 'actor_facing',
          minReach: 0.45,
          maxReach: 3.25,
          arcStartRad: arcStart,
          arcEndRad: arcEnd,
          verticalPlane: vp,
          checkWallClank: true,
        },
        sweetSpot: { idealMin: 1.95, idealMax: 3.35, sweetBonus: 1.28, innerEfficiency: 0.36 },
        math: {
          domainLayer: 'momentum',
          dynamics: { impulse: 0.44 + cfg.power * 0.14, penetration: 1.15, initiative: 0.56, guardBreakBias: 0.18 },
          shaping: { balanceDelta: 0.22, forceRetreat: 0.16, pushAngleRad: pushAng },
          sensitivity: { balanceDeficit: 1.0, freedomDeficit: 1.0, guardExposure: 1.0, recoveryWindow: 0.9, prepAbsence: 0.9, cognitiveDisrupt: 0.4 },
        },
      },
    ],
    echoAt: Math.max(0.05, cfg.tSlash - 0.02),
    echoColorHex: '#BD57FF',
    evalFrame: (t) => evalPlaneHit(cfg, t),
  };
}

// ===== 特色技：步月退割 (常规特攻) =====
const BACKSTEP_CFG: ScytheHitCfg = {
  id: 'scythe_backstep_reap',
  name: '特攻 · 步月退割',
  subtitle: '优雅芭蕾式后跃滑撤 -0.78m，低中位宽弧阻断追击并重回 2.2m+ 外圈甜点',
  dur: 0.88,
  tWind: 0.16,
  tSlash: 0.36,
  tHold: 0.54,
  plane: { center: [0.0, 0.90, 0.16], handR: 0.64, roll: 0.12, pitch: -0.02, yaw: 0.0, edgeSign: -1 },
  a0: 1.84,
  aPeak: -1.86,
  aEnd: -2.02,
  w0: 0.28,
  wPeak: -0.22,
  wEnd: -0.14,
  tilt0: -0.04,
  tiltPeak: 0.06,
  tiltEnd: 0.06,
  lag0: 0.92,
  lagPeak: 1.00,
  lagEnd: 0.96,
  bodyWindYaw: 0.52,
  bodyEndYaw: -0.58,
  bodyLean: -0.08,
  bodyRollPeak: 0.07,
  stepBack: 0.06,
  stepFwd: -0.78,
  hopApex: 0.15,
  power: 1.16,
  trailSpan: 0.21,
  windLabel: '起势 · 蓄步沉刃',
  slashLabel: '退割 · 步月外掠',
  holdLabel: '残响 · 控距定步',
};

// ===== 特色技：勾月曳拉 (大招放完之后的第一次特攻) =====
const HOOK_CFG = {
  tReach: 0.23,
  tLock: 0.35,
  tPull: 0.59,
  tHold: 0.78,
  dur: 1.06,
  reachPose: dirBladeToPose([-0.54, 1.06, 0.88], [0.06, 0.08, 0.99], [0.98, -0.08, -0.05]),
  lockPose: dirBladeToPose([-0.52, 1.04, 1.02], [-0.04, 0.06, 0.99], [0.99, -0.06, 0.06]),
  pullPlane: { center: [-0.06, 0.98, 0.14], handR: 0.64, roll: -0.08, pitch: 0.02, yaw: 0.0, edgeSign: -1 } as ScythePlaneCfg,
  aPullStart: -0.18,
  aPullEnd: -2.02,
  aHoldEnd: -2.14,
};

function evalScytheHookPull(t: number): KinematicFrame {
  const idleW = evalScytheIdleStance(0, 0);
  const holdEndW = evalScythePlane(HOOK_CFG.pullPlane, HOOK_CFG.aHoldEnd, -0.12, 0.06, 0.94);

  let weapon: HandPose;
  let bodyYaw: number;
  let bodyPitch: number;
  let bodyRoll: number;
  let squash = 1.0;
  let rootZ = 0;
  let rootY = 0;
  let phase = '收势 · 优雅归位';
  let phaseKey: KinematicFrame['phaseKey'] = 'rec';
  let slashActive = false;
  const celStarGlints: KinematicFrame['celStarGlints'] = [];
  const celGroundRings: KinematicFrame['celGroundRings'] = [];
  let pullStreams: KinematicFrame['pullStreams'];

  if (t < HOOK_CFG.tReach) {
    phase = '起势 · 长送探月';
    phaseKey = 'wind';
    const u = easeOutCubic(t / HOOK_CFG.tReach);
    const bw = blendScythePolar(idleW, HOOK_CFG.reachPose, u, 0.68);
    weapon = {
      handPos: new THREE.Vector3(bw.handPos.x, bw.handPos.y + Math.sin(u * Math.PI) * 0.16, bw.handPos.z),
      quat: bw.quat,
    };
    bodyYaw = lerp(-0.26, -0.14, u);
    bodyPitch = lerp(0.02, 0.14, u);
    bodyRoll = lerp(0, -0.04, u);
    squash = lerp(1.0, 1.04, Math.sin(u * Math.PI));
    rootZ = lerp(0, 0.34, u);
  } else if (t < HOOK_CFG.tLock) {
    phase = '锁刃 · 紫星扣咬';
    phaseKey = 'hold';
    const raw = (t - HOOK_CFG.tReach) / (HOOK_CFG.tLock - HOOK_CFG.tReach);
    const u = easeOutCubic(raw);
    weapon = blendScythePolar(HOOK_CFG.reachPose, HOOK_CFG.lockPose, u, 0.68);
    bodyYaw = lerp(-0.14, -0.22, u);
    bodyPitch = lerp(0.14, 0.10, u);
    bodyRoll = -0.04;
    squash = lerp(1.0, 0.93, Math.sin(raw * Math.PI));
    rootZ = lerp(0.34, 0.38, u);
    const wm = composeScytheMatrix(weapon, new THREE.Vector3(0, 0, rootZ));
    const tipW = TIP_LOCAL.clone().applyMatrix4(wm);
    celStarGlints.push({ pos: tipW, size: 0.72 * Math.sin(raw * Math.PI), rot: raw * 0.65, colorHex: '#BD57FF' });
    celGroundRings.push({ center: new THREE.Vector3(tipW.x, 0.03, tipW.z), progress: raw, maxRadius: 0.95, thin: true, colorHex: '#BD57FF' });
  } else if (t < HOOK_CFG.tPull) {
    phase = '曳拉 · 回勾破势';
    phaseKey = 'slash';
    slashActive = true;
    const raw = (t - HOOK_CFG.tLock) / (HOOK_CFG.tPull - HOOK_CFG.tLock);
    const u = easeSnapBurst(raw);
    const pullArcW = evalScythePlane(
      HOOK_CFG.pullPlane,
      lerp(HOOK_CFG.aPullStart, HOOK_CFG.aPullEnd, u),
      lerp(0.20, -0.20, easeOutCubic(raw)),
      lerp(0.02, 0.06, u),
      lerp(0.84, 0.98, u),
      lerp(0.76, 0.64, u),
    );
    weapon = raw < 0.18 ? blendScythePolar(HOOK_CFG.lockPose, pullArcW, easeOutCubic(raw / 0.18), 0.72) : pullArcW;
    bodyYaw = lerp(-0.22, -0.64, easeOutCubic(raw));
    bodyPitch = lerp(0.10, -0.10, easeOutCubic(raw));
    bodyRoll = lerp(-0.04, 0.07, u);
    squash = 1.0 + Math.sin(raw * Math.PI) * 0.06;
    rootZ = lerp(0.38, -0.36, easeOutCubic(raw));
    rootY = Math.sin(raw * Math.PI) * 0.035;
    pullStreams = { fromZ: 2.75, toZ: rootZ + 0.45, y: 0.96, progress: raw, colorHex: '#BD57FF' };
  } else if (t < HOOK_CFG.tHold) {
    phase = '残响 · 牵引得势';
    phaseKey = 'hold';
    const raw = (t - HOOK_CFG.tPull) / (HOOK_CFG.tHold - HOOK_CFG.tPull);
    const u = easeOutCubic(raw);
    const vib = Math.sin(raw * Math.PI * 3.0) * Math.exp(-raw * 4.2) * 0.015;
    weapon = evalScythePlane(HOOK_CFG.pullPlane, lerp(HOOK_CFG.aPullEnd, HOOK_CFG.aHoldEnd, u) + vib, lerp(-0.20, -0.12, u), 0.06, 0.94);
    bodyYaw = -0.64 - Math.sin(raw * Math.PI) * 0.025;
    bodyPitch = lerp(-0.10, -0.05, u);
    bodyRoll = lerp(0.07, 0.03, u);
    rootZ = -0.36 - Math.sin(raw * Math.PI) * 0.015;
    if (raw < 0.45) {
      pullStreams = { fromZ: 2.40, toZ: rootZ + 0.35, y: 0.96, progress: 0.75 + raw * 0.55, colorHex: '#BD57FF' };
    }
  } else {
    phase = '收势 · 优雅归位';
    phaseKey = 'rec';
    const raw = (t - HOOK_CFG.tHold) / Math.max(0.001, HOOK_CFG.dur - HOOK_CFG.tHold);
    const u = easeInOutCubic(raw);
    weapon = blendScythePolar(holdEndW, idleW, u, 0.68);
    bodyYaw = lerp(-0.64, -0.26, u);
    bodyPitch = lerp(-0.05, 0.02, u);
    bodyRoll = lerp(0.03, 0, u);
    rootZ = lerp(-0.36, 0, u);
  }

  const rootPos = new THREE.Vector3(0, rootY, rootZ);
  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll,
    squash,
    bladeMatrix: composeScytheMatrix(weapon, rootPos),
    sheathMatrix: new THREE.Matrix4(),
    phase,
    phaseKey,
    slashActive,
    celStarGlints,
    celGroundRings,
    pullStreams,
  };
}

// ===== 战技 Q：滑步挑月 (滑步斜斩 + 左侧80°升月三连紫月剑气波) =====
const ART_DASH: ScytheHitCfg = {
  id: 'scythe_art_dash',
  name: '战技Ⅰ·滑步斩',
  subtitle: '',
  dur: 0.48,
  tWind: 0.20,
  tSlash: 0.40,
  tHold: 0.48,
  isDash: true,
  plane: { center: [0.0, 0.96, 0.18], handR: 0.64, roll: -0.26, pitch: 0.06, yaw: -0.04, edgeSign: 1 },
  a0: -2.14,
  aPeak: 1.82,
  aEnd: 1.92,
  w0: -0.34,
  wPeak: 0.22,
  wEnd: 0.14,
  tilt0: 0.14,
  tiltPeak: -0.04,
  tiltEnd: -0.04,
  lag0: 0.94,
  lagPeak: 1.02,
  lagEnd: 0.96,
  bodyWindYaw: -0.66,
  bodyEndYaw: 0.54,
  bodyLean: 0.18,
  bodyRollPeak: -0.08,
  stepBack: -0.16,
  stepFwd: 1.18,
  hopApex: 0.05,
  power: 1.24,
  trailSpan: 0.22,
  windLabel: '战技Ⅰ · 拖镰凝势',
  slashLabel: '战技Ⅰ · 残响滑步斩',
  holdLabel: '战技Ⅰ · 沉锋蓄挑',
};

const ART_RISE: ScytheHitCfg = {
  id: 'scythe_art_rise',
  name: '战技Ⅱ·升月剑气',
  subtitle: '',
  dur: 0.95,
  tWind: 0.11,
  tSlash: 0.31,
  tHold: 0.64,
  snap: true,
  plane: { center: [0.50, 1.36, 0.36], handR: 0.48, roll: -1.38, pitch: 0.04, yaw: 0.0, edgeSign: -1 },
  a0: 0.28,
  aPeak: -1.54,
  aEnd: -1.68,
  w0: 0.10,
  wPeak: -0.20,
  wEnd: -0.12,
  tilt0: 0.06,
  tiltPeak: -0.04,
  tiltEnd: -0.02,
  lag0: 0.80,
  lagPeak: 0.92,
  lagEnd: 0.90,
  bodyWindYaw: 0.50,
  bodyEndYaw: -0.18,
  bodyLean: -0.10,
  bodyRollPeak: -0.06,
  stepBack: -0.03,
  stepFwd: 0.24,
  hopApex: 0.16,
  power: 1.40,
  trailSpan: 0.255,
  windLabel: '战技Ⅱ · 左侧沉锋蓄挑',
  slashLabel: '战技Ⅱ · 80°升月三连剑气',
  holdLabel: '战技 · 紫月余韵定格',
};

const artDashExit = evalScythePlane(ART_DASH.plane, ART_DASH.aEnd, ART_DASH.wEnd, ART_DASH.tiltEnd, ART_DASH.lagEnd);
const ART_DUR = ART_DASH.dur + ART_RISE.dur; // 1.43s

function evalScytheSlideUppercut(t: number): KinematicFrame {
  if (t < ART_DASH.dur) {
    return evalPlaneHit(ART_DASH, t, { baseZ: 0, returnToOrigin: false, returnToIdle: false });
  }
  const lt = t - ART_DASH.dur;
  const f = evalPlaneHit(ART_RISE, lt, {
    entryWeapon: artDashExit,
    entryYaw: ART_DASH.bodyEndYaw,
    baseZ: ART_DASH.stepFwd,
    returnToOrigin: true,
    returnToIdle: true,
  });
  const launchBase = ART_RISE.tWind + 0.05;
  const launchZ = ART_DASH.stepFwd + 0.58;
  const celStarGlints: KinematicFrame['celStarGlints'] = [];
  if (lt > launchBase && lt < launchBase + 0.18) {
    const gp = (lt - launchBase) / 0.18;
    celStarGlints.push({
      pos: new THREE.Vector3(0.28, 1.12, launchZ + 0.45),
      size: 0.72 * Math.sin(gp * Math.PI),
      rot: gp * 0.8,
      colorHex: '#BD57FF',
    });
  }
  return { ...f, celStarGlints };
}

// ===== 大招 R：紫月终章 (2.46s 四拍高张力交响终结技) =====
const ULT_B1_END = 0.44;
const ULT_S1: ScytheHitCfg = {
  id: 'scythe_ult_s1',
  name: '终章Ⅱ·上切',
  subtitle: '',
  dur: 0.22,
  tWind: 0.04,
  tSlash: 0.19,
  tHold: 0.22,
  snap: true,
  plane: { center: [0.06, 1.04, 0.18], handR: 0.66, roll: 0.36, pitch: -0.04, yaw: -0.04, edgeSign: 1 },
  a0: -1.86,
  aPeak: 1.56,
  aEnd: 1.64,
  w0: -0.28,
  wPeak: 0.20,
  wEnd: 0.14,
  tilt0: -0.04,
  tiltPeak: 0.08,
  tiltEnd: 0.06,
  lag0: 0.94,
  lagPeak: 1.00,
  lagEnd: 0.96,
  bodyWindYaw: -0.58,
  bodyEndYaw: 0.52,
  bodyLean: 0.14,
  bodyRollPeak: -0.07,
  stepBack: 0,
  stepFwd: 0.72,
  hopApex: 0.06,
  power: 1.28,
  trailSpan: 0.28,
  windLabel: '终章Ⅱ · 迅雷启奏',
  slashLabel: '终章Ⅱ · 闪切交响（上）',
  holdLabel: '终章Ⅱ · 瞬转',
};
const ULT_S2: ScytheHitCfg = {
  id: 'scythe_ult_s2',
  name: '终章Ⅱ·下断',
  subtitle: '',
  dur: 0.24,
  tWind: 0.05,
  tSlash: 0.20,
  tHold: 0.24,
  snap: true,
  plane: { center: [-0.02, 1.06, 0.18], handR: 0.66, roll: 0.28, pitch: 0.06, yaw: 0.04, edgeSign: -1 },
  a0: 1.96,
  aPeak: -1.86,
  aEnd: -1.96,
  w0: 0.32,
  wPeak: -0.22,
  wEnd: -0.14,
  tilt0: 0.12,
  tiltPeak: -0.04,
  tiltEnd: -0.04,
  lag0: 0.94,
  lagPeak: 1.02,
  lagEnd: 0.96,
  bodyWindYaw: 0.58,
  bodyEndYaw: -0.56,
  bodyLean: 0.16,
  bodyRollPeak: 0.08,
  stepBack: 0,
  stepFwd: 0.44,
  hopApex: 0.04,
  power: 1.36,
  trailSpan: 0.30,
  windLabel: '终章Ⅱ · 瞬翻',
  slashLabel: '终章Ⅱ · 闪切交响（下）',
  holdLabel: '终章Ⅱ · 蓄跃',
};

const ULT_S3_START = ULT_B1_END + ULT_S1.dur + ULT_S2.dur; // 0.90
const ULT_APEX_END = ULT_S3_START + 0.48; // 1.38
const ULT_FINALE_CFG = {
  tDrop: 0.10,
  tSlash: 0.42,
  tHold: 0.78,
  dur: 1.08,
  plane: { center: [0.0, 0.96, 0.14] as [number, number, number], handR: 0.70, roll: -0.06, pitch: 0.02, yaw: 0.0, edgeSign: 1 as const },
  a0: -2.02,
  aPeak: 4.22,
  aEnd: 4.42,
  w0: -0.32,
  wPeak: 0.26,
  wEnd: 0.14,
  tilt0: 0.08,
  tiltPeak: 0.00,
  tiltEnd: 0.00,
  lag0: 0.96,
  lagPeak: 1.06,
  lagEnd: 0.98,
  bodyWindYaw: -0.64,
  bodyEndYaw: 5.72,
  power: 1.62,
  trailSpan: 0.36,
};
const ULT_DUR = ULT_APEX_END + ULT_FINALE_CFG.dur; // 2.46s

const ultPoisePose = evalScythePlane(ULT_S1.plane, ULT_S1.a0, ULT_S1.w0, ULT_S1.tilt0, ULT_S1.lag0);
const ultS1Exit = evalScythePlane(ULT_S1.plane, ULT_S1.aEnd, ULT_S1.wEnd, ULT_S1.tiltEnd, ULT_S1.lagEnd);
const ultS2Exit = evalScythePlane(ULT_S2.plane, ULT_S2.aEnd, ULT_S2.wEnd, ULT_S2.tiltEnd, ULT_S2.lagEnd);
const ultApexPose = dirBladeToPose([-0.58, 1.30, -0.06], [-0.30, 0.84, -0.45], [0.76, 0.44, 0.48]);
const ultFinaleStartPose = evalScythePlane(
  ULT_FINALE_CFG.plane,
  ULT_FINALE_CFG.a0,
  ULT_FINALE_CFG.w0,
  ULT_FINALE_CFG.tilt0,
  ULT_FINALE_CFG.lag0,
);
const ultFinaleHoldPose = evalScythePlane(
  ULT_FINALE_CFG.plane,
  ULT_FINALE_CFG.aEnd,
  ULT_FINALE_CFG.wEnd,
  ULT_FINALE_CFG.tiltEnd,
  ULT_FINALE_CFG.lagEnd,
);

function evalScytheUltimate(t: number): KinematicFrame {
  const idleW = evalScytheIdleStance(0, 0);
  let weapon: HandPose;
  let bodyYaw: number;
  let bodyPitch: number;
  let bodyRoll: number;
  let squash = 1.0;
  let rootZ = 0;
  let rootY = 0;
  let phase = '收势 · 从容归位';
  let phaseKey: KinematicFrame['phaseKey'] = 'rec';
  let slashActive = false;
  const celStarGlints: KinematicFrame['celStarGlints'] = [];
  const celGroundRings: KinematicFrame['celGroundRings'] = [];

  if (t < ULT_B1_END) {
    phase = '终章Ⅰ · 屏息凝响';
    phaseKey = 'wind';
    const raw = t / ULT_B1_END;
    const u = easeInOutCubic(raw);
    const vib = raw > 0.55 ? Math.sin(raw * 52) * 0.008 * (raw - 0.55) : 0;
    weapon = blendScythePolar(idleW, ultPoisePose, u, 0.72);
    bodyYaw = lerp(-0.26, -0.58, u);
    bodyPitch = lerp(0.02, -0.11, u);
    bodyRoll = lerp(0, -0.06, u);
    squash = lerp(1.0, 0.90, easeOutCubic(raw)) + vib;
    rootZ = lerp(0, -0.22, u);
    celGroundRings.push({ center: new THREE.Vector3(0, 0.03, rootZ), progress: 1.0 - raw, maxRadius: 2.15, thin: true, inward: true, colorHex: '#BD57FF' });
    if (raw > 0.35) {
      const wm = composeScytheMatrix(weapon, new THREE.Vector3(0, 0, rootZ));
      celStarGlints.push({
        pos: TIP_LOCAL.clone().applyMatrix4(wm),
        size: 0.42 * Math.sin(((raw - 0.35) / 0.65) * Math.PI),
        rot: raw * 1.4,
        colorHex: '#BD57FF',
      });
    }
  } else if (t < ULT_B1_END + ULT_S1.dur) {
    return evalPlaneHit(ULT_S1, t - ULT_B1_END, {
      entryWeapon: ultPoisePose,
      entryYaw: -0.58,
      baseZ: -0.22,
      returnToOrigin: false,
      returnToIdle: false,
    });
  } else if (t < ULT_S3_START) {
    return evalPlaneHit(ULT_S2, t - (ULT_B1_END + ULT_S1.dur), {
      entryWeapon: ultS1Exit,
      entryYaw: ULT_S1.bodyEndYaw,
      baseZ: -0.22 + ULT_S1.stepFwd,
      returnToOrigin: false,
      returnToIdle: false,
    });
  } else if (t < ULT_APEX_END) {
    const lt = t - ULT_S3_START;
    const baseZ = -0.22 + ULT_S1.stepFwd + ULT_S2.stepFwd;
    const tRise = 0.24;
    if (lt < tRise) {
      phase = '终章Ⅲ · 凌空腾跃';
      phaseKey = 'wind';
      const u = easeOutCubic(lt / tRise);
      weapon = blendScythePolar(ultS2Exit, ultApexPose, u, 0.74);
      bodyYaw = lerp(ULT_S2.bodyEndYaw, -0.44, u);
      bodyPitch = lerp(0.14, -0.14, u);
      bodyRoll = lerp(0.05, -0.08, u);
      squash = lerp(1.06, 0.96, u);
      rootZ = lerp(baseZ, baseZ + 0.16, u);
      rootY = lerp(0, 0.62, u);
    } else {
      phase = '终章Ⅲ · 悬月静滞';
      phaseKey = 'hold';
      const raw = (lt - tRise) / (0.48 - tRise);
      const hover = Math.sin(raw * Math.PI) * 0.03;
      weapon = {
        handPos: new THREE.Vector3(ultApexPose.handPos.x, ultApexPose.handPos.y + hover, ultApexPose.handPos.z),
        quat: ultApexPose.quat,
      };
      bodyYaw = -0.44 - raw * 0.18;
      bodyPitch = -0.14;
      bodyRoll = -0.08;
      squash = lerp(0.96, 0.90, raw);
      rootZ = baseZ + 0.16;
      rootY = 0.62 + hover;
      const wm = composeScytheMatrix(weapon, new THREE.Vector3(0, rootY, rootZ));
      const tipW = TIP_LOCAL.clone().applyMatrix4(wm);
      celStarGlints.push({ pos: tipW, size: 0.95 * Math.pow(Math.sin(raw * Math.PI), 0.55), rot: raw * 0.9, colorHex: '#BD57FF' });
      celGroundRings.push({ center: new THREE.Vector3(0, 0.03, rootZ), progress: 1.0 - raw, maxRadius: 2.40, thin: true, inward: true, colorHex: '#BD57FF' });
    }
  } else {
    const lt = t - ULT_APEX_END;
    const baseZ = -0.22 + ULT_S1.stepFwd + ULT_S2.stepFwd + 0.16;
    const F = ULT_FINALE_CFG;
    if (lt < F.tDrop) {
      phase = '终章Ⅳ · 落幕俯冲';
      phaseKey = 'wind';
      const u = easeInExpo(lt / F.tDrop);
      weapon = blendScythePolar(ultApexPose, ultFinaleStartPose, u, 0.72);
      bodyYaw = lerp(-0.62, F.bodyWindYaw, u);
      bodyPitch = lerp(-0.14, 0.18, u);
      bodyRoll = lerp(-0.08, -0.05, u);
      squash = lerp(0.90, 1.12, u);
      rootZ = lerp(baseZ, baseZ + 0.14, u);
      rootY = lerp(0.62, 0.0, u);
    } else if (lt < F.tSlash) {
      phase = '终章Ⅳ · 紫月裂空裁决';
      phaseKey = 'slash';
      slashActive = true;
      const raw = (lt - F.tDrop) / (F.tSlash - F.tDrop);
      const u = easePirouette(raw);
      const a = lerp(F.a0, F.aPeak, u);
      const w = lerp(F.w0, F.wPeak, easeOutCubic(raw));
      const tilt = lerp(F.tilt0, F.tiltPeak, u);
      const lag = lerp(F.lag0, F.lagPeak, Math.sin(raw * Math.PI));
      const hR = F.plane.handR + Math.sin(raw * Math.PI) * 0.09;
      weapon = evalScythePlane(F.plane, a, w, tilt, lag, hR);
      bodyYaw = lerp(F.bodyWindYaw, F.bodyEndYaw, u);
      bodyPitch = lerp(0.18, 0.12, easeOutCubic(raw));
      bodyRoll = lerp(-0.05, -0.07, u);
      squash = raw < 0.18 ? lerp(0.84, 1.08, raw / 0.18) : 1.0 + Math.sin(raw * Math.PI) * 0.05;
      rootZ = baseZ + 0.14 + lerp(0, 0.18, easeOutCubic(raw));
      rootY = Math.sin(raw * Math.PI) * 0.04;
    } else if (lt < F.tHold) {
      phase = '终章 · 残响谢幕定锋';
      phaseKey = 'hold';
      const raw = (lt - F.tSlash) / (F.tHold - F.tSlash);
      const u = easeOutCubic(raw);
      const vib = Math.sin(raw * Math.PI * 4.0) * Math.exp(-raw * 4.5) * 0.018;
      weapon = evalScythePlane(F.plane, lerp(F.aPeak, F.aEnd, u) + vib, lerp(F.wPeak, F.wEnd, u), 0, lerp(F.lagPeak, F.lagEnd, u));
      bodyYaw = F.bodyEndYaw + Math.sin(raw * Math.PI) * 0.025;
      bodyPitch = lerp(0.12, 0.05, u);
      bodyRoll = lerp(-0.07, -0.02, u);
      squash = lerp(0.95, 1.0, u);
      rootZ = baseZ + 0.32 + Math.sin(raw * Math.PI) * 0.015;
    } else {
      phase = '收势 · 从容归位';
      phaseKey = 'rec';
      const raw = (t - ULT_APEX_END - F.tHold) / Math.max(0.001, F.dur - F.tHold);
      const u = easeInOutCubic(raw);
      weapon = blendScythePolar(ultFinaleHoldPose, idleW, u, 0.72);
      bodyYaw = lerp(normAngle(F.bodyEndYaw), -0.26, u);
      bodyPitch = lerp(0.05, 0.02, u);
      bodyRoll = lerp(-0.02, 0, u);
      rootZ = lerp(baseZ + 0.32, 0, u);
    }

    const tBurst = lt - (F.tDrop + 0.04);
    if (tBurst > 0 && tBurst < 0.72) {
      const bp = tBurst / 0.72;
      const cz = baseZ + 0.24;
      celGroundRings.push({ center: new THREE.Vector3(0, 0.03, cz), progress: bp, maxRadius: 3.55, thin: false, grand: true, colorHex: '#BD57FF' });
      if (tBurst > 0.08 && tBurst < 0.62) {
        celGroundRings.push({ center: new THREE.Vector3(0, 0.05, cz), progress: (tBurst - 0.08) / 0.54, maxRadius: 2.70, thin: true, colorHex: '#FAF2FF' });
      }
    }
  }

  const rootPos = new THREE.Vector3(0, rootY, rootZ);
  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll,
    squash,
    bladeMatrix: composeScytheMatrix(weapon, rootPos),
    sheathMatrix: new THREE.Matrix4(),
    phase,
    phaseKey,
    slashActive,
    celStarGlints,
    celGroundRings,
  };
}

function makeScytheSlashWindow(
  start: number,
  cfg: Pick<ScytheHitCfg, 'tWind' | 'tSlash' | 'tHold' | 'trailSpan' | 'power'>,
  sampleMatrix: (ts: number) => THREE.Matrix4,
): SlashEffectWindow {
  return {
    start,
    tWind: cfg.tWind,
    tSlash: cfg.tSlash,
    tHold: cfg.tHold,
    trailSpan: cfg.trailSpan,
    power: cfg.power,
    arcInBase: SCYTHE_ARC_IN,
    arcOutExt: SCYTHE_ARC_OUT,
    palette: 'scythe_violet',
    source: 'blade',
    renderStyle: 'cel_scar',
    hueSlot: cfg.power >= 1.25 ? 'slash_heavy' : 'slash_primary',
    bladeLocalOrigin: [0, -SCYTHE_GRIP_SHIFT_Y, 0],
    bladeLocalDir: SCYTHE_BLADE_RAY_ARR,
    sampleMatrix,
  };
}

export const SCYTHE_MOVESET: KinematicMoveSpec[] = [
  makeScytheHitSpec(HIT_1, -1.25, 1.20),
  makeScytheHitSpec(HIT_2, -1.20, 1.25),
  makeScytheHitSpec(HIT_3, -Math.PI, Math.PI),
  makeScytheHitSpec(HIT_4, -1.05, 1.15, { verticalPlane: 'mid' }),
  makeScytheHitSpec(HIT_5, -1.35, 1.35),
  makeScytheHitSpec(BACKSTEP_CFG, -1.45, 1.45, { verticalPlane: 'low' }),
  {
    id: 'scythe_hook_pull',
    name: '特攻 · 勾月曳拉',
    subtitle: '大招后首记特攻强化：探刃锁芒 → 回勾强力反向曳拉入怀（pushAngleRad = π）',
    weaponKey: 'scythe',
    dur: HOOK_CFG.dur,
    segments: [
      { len: HOOK_CFG.tReach, key: 'wind' },
      { len: HOOK_CFG.tLock - HOOK_CFG.tReach, key: 'hold' },
      { len: HOOK_CFG.tPull - HOOK_CFG.tLock, key: 'slash' },
      { len: HOOK_CFG.tHold - HOOK_CFG.tPull, key: 'hold' },
      { len: HOOK_CFG.dur - HOOK_CFG.tHold, key: 'rec' },
    ],
    slashWindows: [
      makeScytheSlashWindow(0, { tWind: 0.04, tSlash: HOOK_CFG.tReach, tHold: HOOK_CFG.tLock, trailSpan: 0.11, power: 0.72 }, (ts) => evalScytheHookPull(ts).bladeMatrix),
      makeScytheSlashWindow(0, { tWind: HOOK_CFG.tLock, tSlash: HOOK_CFG.tPull, tHold: HOOK_CFG.tHold, trailSpan: 0.24, power: 1.32 }, (ts) => evalScytheHookPull(ts).bladeMatrix),
    ],
    hitWindows: [
      {
        id: 'scythe_hook_pull_hw',
        tStart: HOOK_CFG.tLock,
        tEnd: HOOK_CFG.tPull + 0.04,
        geometry: {
          shape: 'annular_sector',
          frame: 'actor_facing',
          minReach: 0.65,
          maxReach: 3.65,
          arcStartRad: -0.95,
          arcEndRad: 0.95,
          verticalPlane: 'all',
          checkWallClank: true,
        },
        sweetSpot: { idealMin: 1.85, idealMax: 3.65, sweetBonus: 1.28, innerEfficiency: 0.45 },
        math: {
          domainLayer: 'spacetime',
          dynamics: { impulse: 0.86, penetration: 1.24, initiative: 0.72, guardBreakBias: 0.42 },
          shaping: { balanceDelta: 0.42, forceRetreat: 0.35, pushAngleRad: Math.PI },
          sensitivity: { balanceDeficit: 1.1, freedomDeficit: 1.2, guardExposure: 1.0, recoveryWindow: 1.0, prepAbsence: 0.9, cognitiveDisrupt: 0.5 },
        },
      },
    ],
    echoAt: HOOK_CFG.tPull - 0.02,
    echoColorHex: '#BD57FF',
    evalFrame: (t) => evalScytheHookPull(t),
  },
  {
    id: 'scythe_slide_uppercut',
    name: '战技 · 滑步挑月',
    subtitle: '长滑步切入斜斩 → 80° 升月狂挑并齐射 3 道紫月剑气波',
    weaponKey: 'scythe',
    dur: ART_DUR,
    segments: [
      { len: ART_DASH.tWind, key: 'wind' },
      { len: ART_DASH.tSlash - ART_DASH.tWind, key: 'slash' },
      { len: ART_DASH.dur - ART_DASH.tSlash, key: 'hold' },
      { len: ART_RISE.tWind, key: 'wind' },
      { len: ART_RISE.tSlash - ART_RISE.tWind, key: 'slash' },
      { len: ART_RISE.tHold - ART_RISE.tSlash, key: 'hold' },
      { len: ART_RISE.dur - ART_RISE.tHold, key: 'rec' },
    ],
    slashWindows: [
      makeScytheSlashWindow(0, ART_DASH, (ts) => evalPlaneHit(ART_DASH, ts, { baseZ: 0, returnToOrigin: false, returnToIdle: false }).bladeMatrix),
      makeScytheSlashWindow(ART_DASH.dur, ART_RISE, (ts) =>
        evalPlaneHit(ART_RISE, ts, { entryWeapon: artDashExit, entryYaw: ART_DASH.bodyEndYaw, baseZ: ART_DASH.stepFwd, returnToOrigin: true, returnToIdle: true }).bladeMatrix,
      ),
    ],
    hitWindows: [
      {
        id: 'scythe_art_dash_hw',
        tStart: ART_DASH.tWind + 0.02,
        tEnd: ART_DASH.tSlash + 0.04,
        geometry: {
          shape: 'annular_sector',
          frame: 'actor_facing',
          minReach: 0.55,
          maxReach: 3.15,
          arcStartRad: -1.15,
          arcEndRad: 1.15,
          verticalPlane: 'all',
          checkWallClank: false,
        },
        sweetSpot: { idealMin: 1.75, idealMax: 3.15, sweetBonus: 1.24, innerEfficiency: 0.45 },
        math: {
          domainLayer: 'momentum',
          damage: 10,
          poiseDamage: 10,
          dynamics: { impulse: 0.78, penetration: 1.22, initiative: 0.74, guardBreakBias: 0.36 },
          shaping: { balanceDelta: 0.34, forceRetreat: 0.30, pushAngleRad: 0 },
          sensitivity: { balanceDeficit: 1.0, freedomDeficit: 1.0, guardExposure: 1.1, recoveryWindow: 1.0, prepAbsence: 1.0, cognitiveDisrupt: 0.4 },
        },
      },
      {
        id: 'scythe_art_rise_hw',
        tStart: ART_DASH.dur + ART_RISE.tWind + 0.01,
        tEnd: ART_DASH.dur + ART_RISE.tSlash + 0.04,
        geometry: {
          shape: 'annular_sector',
          frame: 'actor_facing',
          minReach: 0.45,
          maxReach: 3.05,
          arcStartRad: -0.92,
          arcEndRad: 0.92,
          verticalPlane: 'all',
          checkWallClank: false,
        },
        sweetSpot: { idealMin: 1.65, idealMax: 3.05, sweetBonus: 1.30, innerEfficiency: 0.55 },
        math: {
          domainLayer: 'momentum',
          damage: 20,
          poiseDamage: 12,
          dynamics: { impulse: 0.92, penetration: 1.35, initiative: 0.78, guardBreakBias: 0.48 },
          shaping: { balanceDelta: 0.44, forceRetreat: 0.36, pushAngleRad: 0 },
          sensitivity: { balanceDeficit: 1.1, freedomDeficit: 1.0, guardExposure: 1.2, recoveryWindow: 1.1, prepAbsence: 1.0, cognitiveDisrupt: 0.5 },
        },
      },
      {
        id: 'scythe_art_waves_hw',
        tStart: ART_DASH.dur + ART_RISE.tWind + 0.05,
        tEnd: ART_DASH.dur + ART_RISE.tSlash + 0.05,
        geometry: { shape: 'projectile', frame: 'actor_facing', minReach: 0.8, maxReach: 7.4, verticalPlane: 'all', checkWallClank: false },
        sweetSpot: { idealMin: 2.0, idealMax: 7.0, sweetBonus: 1.15, innerEfficiency: 1.0 },
        math: {
          domainLayer: 'spacetime',
          damage: 2,
          poiseDamage: 3,
          dynamics: { impulse: 0.68, penetration: 1.20, initiative: 0.60, guardBreakBias: 0.30 },
          shaping: { balanceDelta: 0.28, forceRetreat: 0.25, pushAngleRad: 0 },
          sensitivity: { balanceDeficit: 1.0, freedomDeficit: 1.0, guardExposure: 1.0, recoveryWindow: 1.0, prepAbsence: 1.0, cognitiveDisrupt: 0.4 },
        },
        spawnProjectiles: {
          speed: 11.8,
          maxRange: 7.2,
          radius: 0.52,
          spawnForward: 0.95,
          spawnHeight: 1.02,
          colorHex: '#BD57FF',
          visualStyle: 'crescent_wave',
          fanAnglesRad: [0, -0.28, 0.28],
          fanRollsRad: [-0.17, -0.26, -0.08],
          waveRadius: 0.94,
          waveSpanRad: 1.54,
          rangedShieldPenetration: 0.42,
        },
      },
    ],
    echoAt: ART_DASH.dur + ART_RISE.tSlash - 0.02,
    echoColorHex: '#BD57FF',
    evalFrame: (t) => evalScytheSlideUppercut(t),
  },
  {
    id: 'scythe_ult_purple_moon',
    name: '大招 · 紫月终章',
    subtitle: '屏息凝响 → 迅雷交叉双斩 → 高空悬月静滞 → 360° 紫月裂空裁决（结束后勾月就绪）',
    weaponKey: 'scythe',
    dur: ULT_DUR,
    segments: [
      { len: ULT_B1_END, key: 'wind' },
      { len: ULT_S1.tWind, key: 'wind' },
      { len: ULT_S1.tSlash - ULT_S1.tWind, key: 'slash' },
      { len: ULT_S1.dur - ULT_S1.tSlash, key: 'hold' },
      { len: ULT_S2.tWind, key: 'wind' },
      { len: ULT_S2.tSlash - ULT_S2.tWind, key: 'slash' },
      { len: ULT_S2.dur - ULT_S2.tSlash, key: 'hold' },
      { len: 0.24, key: 'wind' },
      { len: 0.24, key: 'hold' },
      { len: ULT_FINALE_CFG.tDrop, key: 'wind' },
      { len: ULT_FINALE_CFG.tSlash - ULT_FINALE_CFG.tDrop, key: 'slash' },
      { len: ULT_FINALE_CFG.tHold - ULT_FINALE_CFG.tSlash, key: 'hold' },
      { len: ULT_FINALE_CFG.dur - ULT_FINALE_CFG.tHold, key: 'rec' },
    ],
    slashWindows: [
      makeScytheSlashWindow(ULT_B1_END, ULT_S1, (ts) =>
        evalPlaneHit(ULT_S1, ts, { entryWeapon: ultPoisePose, entryYaw: -0.58, baseZ: -0.22, returnToOrigin: false, returnToIdle: false }).bladeMatrix,
      ),
      makeScytheSlashWindow(ULT_B1_END + ULT_S1.dur, ULT_S2, (ts) =>
        evalPlaneHit(ULT_S2, ts, { entryWeapon: ultS1Exit, entryYaw: ULT_S1.bodyEndYaw, baseZ: -0.22 + ULT_S1.stepFwd, returnToOrigin: false, returnToIdle: false }).bladeMatrix,
      ),
      makeScytheSlashWindow(ULT_APEX_END, { tWind: ULT_FINALE_CFG.tDrop, tSlash: ULT_FINALE_CFG.tSlash, tHold: ULT_FINALE_CFG.tHold, trailSpan: ULT_FINALE_CFG.trailSpan, power: ULT_FINALE_CFG.power }, (ts) =>
        evalScytheUltimate(ULT_APEX_END + ts).bladeMatrix,
      ),
    ],
    hitWindows: [
      {
        id: 'scythe_ult_hw1',
        tStart: ULT_B1_END + ULT_S1.tWind,
        tEnd: ULT_B1_END + ULT_S1.tSlash + 0.03,
        geometry: { shape: 'annular_sector', frame: 'actor_facing', minReach: 0.45, maxReach: 3.15, arcStartRad: -1.15, arcEndRad: 1.15, verticalPlane: 'all', checkWallClank: false },
        sweetSpot: { idealMin: 1.75, idealMax: 3.15, sweetBonus: 1.24, innerEfficiency: 0.55 },
        math: {
          domainLayer: 'momentum',
          damage: 8,
          poiseDamage: 6,
          dynamics: { impulse: 0.85, penetration: 1.25, initiative: 0.8, guardBreakBias: 0.4 },
          shaping: { balanceDelta: 0.35, forceRetreat: 0.3, pushAngleRad: 0 },
          sensitivity: { balanceDeficit: 1.0, freedomDeficit: 1.0, guardExposure: 1.0, recoveryWindow: 1.0, prepAbsence: 1.0, cognitiveDisrupt: 0.5 },
        },
      },
      {
        id: 'scythe_ult_hw2',
        tStart: ULT_B1_END + ULT_S1.dur + ULT_S2.tWind,
        tEnd: ULT_S3_START + 0.02,
        geometry: { shape: 'annular_sector', frame: 'actor_facing', minReach: 0.45, maxReach: 3.25, arcStartRad: -1.20, arcEndRad: 1.20, verticalPlane: 'all', checkWallClank: false },
        sweetSpot: { idealMin: 1.75, idealMax: 3.25, sweetBonus: 1.26, innerEfficiency: 0.55 },
        math: {
          domainLayer: 'momentum',
          damage: 8,
          poiseDamage: 7,
          dynamics: { impulse: 0.90, penetration: 1.30, initiative: 0.8, guardBreakBias: 0.45 },
          shaping: { balanceDelta: 0.38, forceRetreat: 0.32, pushAngleRad: 0 },
          sensitivity: { balanceDeficit: 1.0, freedomDeficit: 1.0, guardExposure: 1.0, recoveryWindow: 1.0, prepAbsence: 1.0, cognitiveDisrupt: 0.5 },
        },
      },
      {
        id: 'scythe_ult_finale_hw',
        tStart: ULT_APEX_END + ULT_FINALE_CFG.tDrop,
        tEnd: ULT_APEX_END + ULT_FINALE_CFG.tSlash + 0.05,
        geometry: { shape: 'annular_sector', frame: 'actor_facing', minReach: 0.2, maxReach: 3.55, arcStartRad: -Math.PI, arcEndRad: Math.PI, verticalPlane: 'all', checkWallClank: false },
        sweetSpot: { idealMin: 1.85, idealMax: 3.55, sweetBonus: 1.35, innerEfficiency: 0.72 },
        math: {
          domainLayer: 'spacetime',
          damage: 20,
          poiseDamage: 14,
          dynamics: { impulse: 1.30, penetration: 1.56, initiative: 0.95, guardBreakBias: 0.82 },
          shaping: { balanceDelta: 0.72, forceRetreat: 0.65, pushAngleRad: 0 },
          sensitivity: { balanceDeficit: 1.3, freedomDeficit: 1.2, guardExposure: 1.3, recoveryWindow: 1.2, prepAbsence: 1.2, cognitiveDisrupt: 0.6 },
        },
      },
      {
        id: 'scythe_ult_waves_hw',
        tStart: ULT_APEX_END + ULT_FINALE_CFG.tDrop + 0.04,
        tEnd: ULT_APEX_END + ULT_FINALE_CFG.tSlash + 0.04,
        geometry: { shape: 'projectile', frame: 'actor_facing', minReach: 0.8, maxReach: 6.4, verticalPlane: 'all', checkWallClank: false },
        sweetSpot: { idealMin: 2.0, idealMax: 6.0, sweetBonus: 1.15, innerEfficiency: 1.0 },
        math: {
          domainLayer: 'spacetime',
          damage: 4,
          poiseDamage: 3,
          dynamics: { impulse: 0.80, penetration: 1.30, initiative: 0.75, guardBreakBias: 0.45 },
          shaping: { balanceDelta: 0.35, forceRetreat: 0.35, pushAngleRad: 0 },
          sensitivity: { balanceDeficit: 1.1, freedomDeficit: 1.1, guardExposure: 1.1, recoveryWindow: 1.0, prepAbsence: 1.0, cognitiveDisrupt: 0.5 },
        },
        spawnProjectiles: {
          speed: 9.8,
          maxRange: 5.8,
          radius: 0.56,
          spawnForward: 1.15,
          spawnHeight: 0.94,
          colorHex: '#BD57FF',
          visualStyle: 'crescent_wave',
          fanAnglesRad: [-0.62, 0, 0.62],
          fanRollsRad: [Math.PI * 0.5 - 0.14, Math.PI * 0.5, Math.PI * 0.5 + 0.14],
          waveRadius: 1.05,
          waveSpanRad: 1.45,
          rangedShieldPenetration: 0.48,
        },
      },
    ],
    echoAt: ULT_APEX_END + ULT_FINALE_CFG.tSlash - 0.03,
    echoColorHex: '#BD57FF',
    evalFrame: (t) => evalScytheUltimate(t),
  },
];
