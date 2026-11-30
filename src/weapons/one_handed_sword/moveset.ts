/**
 * 单手剑（有鞘）高水准 3渲2 解剖学肩臂动力学攻击模组
 * 严格对齐最新标杆（one_handed_sword_attack_preview.html）与实模 one_handed_sword.glb / character_raw.glb：
 *
 * 核心升级：
 * - 右肩中心 [-0.22, 0.82, 0.02] / 左肩中心 [+0.22, 0.82, 0.02] 解剖学约束，零穿胸、零穿头、零缠腰；
 * - 精准 -SHEATH_GRIP_Y 逆补偿腰挂红金剑鞘，起鞘/收鞘 100% 零瞬移；
 * - C0 连续四段欧式/日系骑士连携（1段寒银袈裟 → 2段逆风反撩 → 3段斩铁横扫 → 4段贯日决刺）；
 * - 完整覆盖 9 项动作：四段连携 / 1段寒银袈裟 / 2段逆风反撩 / 3段斩铁横扫 / 4段贯日决刺 /
 *   鞘鸣破防横撞 / 双星金银十字（含交汇闪芒） / 苍穹踏跃断岳（后仰避头 + 重力加速斩落） / 持剑待机。
 */

import * as THREE from 'three';
import type { HitWindowSpec } from '../../render/actionTypes.js';
import {
  basisToQuaternion,
  clamp01,
  easeInCubic,
  easeInOutCubic,
  easeOutCubic,
  easeSlashWhip,
  easeWindup,
  evalSwingPlane,
  lerp,
  smoothSquashArc,
  type HandPose,
  type KinematicFrame,
  type KinematicMoveSpec,
  type SlashEffectWindow,
  type SwingPlaneConfig,
} from '../../render/swingRig.js';
import type { SlashPaletteKey } from '../../render/vfxSystem.js';

const BLADE_GRIP_Y = 0.15;
const SHEATH_GRIP_Y = -0.18;

function composeBladeMatrix(pose: HandPose, rootPos: THREE.Vector3): THREE.Matrix4 {
  const m = new THREE.Matrix4().compose(pose.handPos.clone().add(rootPos), pose.quat, new THREE.Vector3(1, 1, 1));
  return m.multiply(new THREE.Matrix4().makeTranslation(0, BLADE_GRIP_Y, 0));
}

function composeSheathMatrix(pose: HandPose, rootPos: THREE.Vector3): THREE.Matrix4 {
  const m = new THREE.Matrix4().compose(pose.handPos.clone().add(rootPos), pose.quat, new THREE.Vector3(1, 1, 1));
  return m.multiply(new THREE.Matrix4().makeTranslation(0, SHEATH_GRIP_Y, 0));
}

/** 胸前外弧极坐标插值（确保持械手始终绕胸前外侧过渡，绝不切穿胸腔或脊柱） */
function blendFrontPolar(from: HandPose, to: HandPose, t: number, arcPush = 0.10): HandPose {
  const u = clamp01(t);
  const a0 = Math.atan2(from.handPos.x, from.handPos.z);
  const a1 = Math.atan2(to.handPos.x, to.handPos.z);
  let da = a1 - a0;
  if (da > Math.PI) da -= Math.PI * 2;
  if (da < -Math.PI) da += Math.PI * 2;
  const a = a0 + da * u;
  const r0 = Math.hypot(from.handPos.x, from.handPos.z);
  const r1 = Math.hypot(to.handPos.x, to.handPos.z);
  const r = lerp(r0, r1, u) + arcPush * Math.sin(u * Math.PI);
  const y = lerp(from.handPos.y, to.handPos.y, u);
  return {
    handPos: new THREE.Vector3(Math.sin(a) * r, y, Math.cos(a) * r),
    quat: from.quat.clone().slerp(to.quat, u),
  };
}

/** 骑士中段戒备姿态（右前自然微屈肘，完全远离躯干） */
export function evalKnightReadyBlade(breath = 0): HandPose {
  const handPos = new THREE.Vector3(-0.32, 0.68 + breath * 0.014, 0.34);
  const tipDir = new THREE.Vector3(0.22, 0.52 + breath * 0.03, 0.82).normalize();
  const rawEdge = new THREE.Vector3(0.55, -0.68, 0.32).normalize();
  const edgeDir = rawEdge.clone().addScaledVector(tipDir, -rawEdge.dot(tipDir)).normalize();
  const zAxis = new THREE.Vector3().crossVectors(edgeDir, tipDir).normalize();
  return { handPos, quat: basisToQuaternion(edgeDir, tipDir, zAxis) };
}

/** 左手出鞘撞击时，右手直剑安全护在右侧（零缠腰穿模） */
function evalRightGuardBlade(): HandPose {
  const handPos = new THREE.Vector3(-0.42, 0.66, 0.14);
  const tipDir = new THREE.Vector3(-0.36, 0.24, 0.90).normalize();
  const rawEdge = new THREE.Vector3(0.65, -0.62, 0.42).normalize();
  const edgeDir = rawEdge.clone().addScaledVector(tipDir, -rawEdge.dot(tipDir)).normalize();
  const zAxis = new THREE.Vector3().crossVectors(edgeDir, tipDir).normalize();
  return { handPos, quat: basisToQuaternion(edgeDir, tipDir, zAxis) };
}

/** 左腰自然斜挂红金剑鞘（含精确 -SHEATH_GRIP_Y 逆补偿，起鞘/收鞘零瞬移！） */
export function evalKnightHipSheathPose(bodyYaw: number, bodyPitch = 0.04, bodyRoll = 0): HandPose {
  const lagYaw = -bodyYaw * 0.14;
  const m = new THREE.Matrix4()
    .makeRotationY(bodyYaw)
    .multiply(new THREE.Matrix4().makeRotationX(bodyPitch))
    .multiply(new THREE.Matrix4().makeRotationZ(bodyRoll))
    .multiply(new THREE.Matrix4().makeTranslation(0.35, 0.42, -0.10))
    .multiply(new THREE.Matrix4().makeRotationY(0.28 + lagYaw))
    .multiply(new THREE.Matrix4().makeRotationX(-2.14))
    .multiply(new THREE.Matrix4().makeRotationZ(-0.24))
    .multiply(new THREE.Matrix4().makeTranslation(0, -SHEATH_GRIP_Y, 0));

  const handPos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  m.decompose(handPos, quat, scale);
  return { handPos, quat };
}

export function evalKnightHipSheathMatrix(
  rootPos: THREE.Vector3,
  bodyYaw: number,
  bodyPitch = 0.04,
  bodyRoll = 0,
): THREE.Matrix4 {
  return composeSheathMatrix(evalKnightHipSheathPose(bodyYaw, bodyPitch, bodyRoll), rootPos);
}

interface ChainEntryState {
  blade: HandPose;
  sheath: HandPose;
  bodyYaw: number;
  bodyPitch: number;
  bodyRoll: number;
  squash: number;
  rootX: number;
  rootZ: number;
}

function createDefaultEntry(): ChainEntryState {
  return {
    blade: evalKnightReadyBlade(0),
    sheath: evalKnightHipSheathPose(-0.18, 0.04, 0),
    bodyYaw: -0.18,
    bodyPitch: 0.04,
    bodyRoll: 0,
    squash: 1.0,
    rootX: 0,
    rootZ: 0,
  };
}

interface SingleSlashDef {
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
  swayX: number;
  stepBack: number;
  stepFwd: number;
  hopApex: number;
  power: number;
  arcInBase: number;
  arcOutExt: number;
  trailSpan: number;
  palette: SlashPaletteKey;
  source: 'blade' | 'sheath';
  holdLabel?: string;
  impactAtSlash?: boolean;
  isVault?: boolean;
}

const OHS_1: SingleSlashDef = {
  name: '1段 · 寒银袈裟',
  dur: 0.62,
  tWind: 0.16,
  tSlash: 0.28,
  tHold: 0.38,
  plane: { center: [-0.06, 0.78, 0.18], handR: 0.38, roll: -0.46, pitch: 0.06, yaw: 0.0, edgeSign: 1 },
  a0: -1.42,
  aPeak: 0.96,
  aEnd: 1.04,
  w0: -0.58,
  wPeak: 0.52,
  wEnd: 0.44,
  tilt0: 0.14,
  tiltPeak: -0.04,
  tiltEnd: -0.06,
  bodyWindYaw: -0.46,
  bodyEndYaw: 0.44,
  bodyLean: 0.18,
  swayX: 0.045,
  stepBack: -0.05,
  stepFwd: 0.24,
  hopApex: 0.022,
  power: 1.04,
  arcInBase: 0.24,
  arcOutExt: 1.07,
  trailSpan: 0.148,
  palette: 'sword_silver',
  source: 'blade',
};

const OHS_2: SingleSlashDef = {
  name: '2段 · 逆风反撩',
  dur: 0.58,
  tWind: 0.14,
  tSlash: 0.26,
  tHold: 0.36,
  plane: { center: [-0.08, 0.76, 0.22], handR: 0.36, roll: -0.40, pitch: -0.08, yaw: 0.0, edgeSign: -1 },
  a0: 0.88,
  aPeak: -1.32,
  aEnd: -1.40,
  w0: 0.58,
  wPeak: -0.48,
  wEnd: -0.38,
  tilt0: -0.10,
  tiltPeak: 0.12,
  tiltEnd: 0.14,
  bodyWindYaw: 0.46,
  bodyEndYaw: -0.44,
  bodyLean: 0.16,
  swayX: -0.045,
  stepBack: -0.05,
  stepFwd: 0.26,
  hopApex: 0.045,
  power: 1.08,
  arcInBase: 0.24,
  arcOutExt: 1.08,
  trailSpan: 0.148,
  palette: 'sword_silver',
  source: 'blade',
};

const OHS_3: SingleSlashDef = {
  name: '3段 · 斩铁横扫',
  dur: 0.62,
  tWind: 0.15,
  tSlash: 0.27,
  tHold: 0.39,
  plane: { center: [-0.06, 0.74, 0.19], handR: 0.39, roll: 0.06, pitch: 0.02, yaw: 0.0, edgeSign: 1 },
  a0: -1.48,
  aPeak: 1.00,
  aEnd: 1.08,
  w0: -0.62,
  wPeak: 0.58,
  wEnd: 0.48,
  tilt0: 0.02,
  tiltPeak: 0.04,
  tiltEnd: 0.05,
  bodyWindYaw: -0.54,
  bodyEndYaw: 0.48,
  bodyLean: 0.20,
  swayX: 0.055,
  stepBack: -0.05,
  stepFwd: 0.28,
  hopApex: 0.028,
  power: 1.15,
  arcInBase: 0.23,
  arcOutExt: 1.10,
  trailSpan: 0.156,
  palette: 'sword_silver',
  source: 'blade',
};

const OHS_SHEATH_BASH: SingleSlashDef = {
  name: '鞘鸣 · 破防横撞',
  dur: 0.58,
  tWind: 0.14,
  tSlash: 0.25,
  tHold: 0.37,
  plane: { center: [0.08, 0.74, 0.20], handR: 0.36, roll: 0.14, pitch: 0.04, yaw: 0.0, edgeSign: -1 },
  a0: 1.36,
  aPeak: -0.68,
  aEnd: -0.76,
  w0: 0.44,
  wPeak: -0.44,
  wEnd: -0.36,
  tilt0: -0.06,
  tiltPeak: 0.04,
  tiltEnd: 0.05,
  bodyWindYaw: 0.48,
  bodyEndYaw: -0.36,
  bodyLean: 0.20,
  swayX: -0.045,
  stepBack: -0.04,
  stepFwd: 0.26,
  hopApex: 0.020,
  power: 1.12,
  arcInBase: 0.22,
  arcOutExt: 1.04,
  trailSpan: 0.142,
  palette: 'sheath_gold',
  source: 'sheath',
  holdLabel: '鞘鸣震荡 · 破防抢势',
  impactAtSlash: true,
};

const OHS_VAULT: SingleSlashDef = {
  name: '苍穹 · 踏跃断岳',
  dur: 0.88,
  tWind: 0.32,
  tSlash: 0.45,
  tHold: 0.62,
  plane: { center: [-0.22, 0.84, 0.16], handR: 0.34, roll: -1.24, pitch: 0.04, yaw: 0.10, edgeSign: 1 },
  a0: -1.46,
  aPeak: 0.62,
  aEnd: 0.68,
  w0: -0.58,
  wPeak: 0.34,
  wEnd: 0.26,
  tilt0: -0.04,
  tiltPeak: 0.0,
  tiltEnd: 0.0,
  bodyWindYaw: -0.24,
  bodyEndYaw: 0.16,
  bodyLean: 0.26,
  swayX: 0.03,
  stepBack: -0.05,
  stepFwd: 0.76,
  hopApex: 0.62,
  power: 1.26,
  arcInBase: 0.22,
  arcOutExt: 1.12,
  trailSpan: 0.165,
  palette: 'plunge_sovereign',
  source: 'blade',
  holdLabel: '断岳砸地 · 破盾残心',
  impactAtSlash: true,
  isVault: true,
};

interface SingleEvalOpts {
  entry?: ChainEntryState;
  isChained?: boolean;
  returnToOrigin?: boolean;
  returnToReady?: boolean;
}

interface SlashEvalResult {
  frame: KinematicFrame;
  exitState: ChainEntryState;
}

function evalSlashMoveInternal(s: SingleSlashDef, t: number, opts: SingleEvalOpts = {}): SlashEvalResult {
  const entry = opts.entry ?? createDefaultEntry();
  const isChained = Boolean(opts.isChained);
  const returnToOrigin = opts.returnToOrigin !== false;
  const returnToReady = opts.returnToReady !== false;

  const readyBlade = evalKnightReadyBlade(0);
  const rightGuardBlade = evalRightGuardBlade();
  const windPose = evalSwingPlane(s.plane, s.a0, s.w0, s.tilt0);
  const holdPose = evalSwingPlane(s.plane, s.aEnd, s.wEnd, s.tiltEnd);

  const stepBack = isChained ? 0.02 : s.stepBack;
  const baseZ = entry.rootZ;
  const baseX = entry.rootX;
  const windPitch = s.isVault ? -0.18 : -0.09;
  const windRoll = s.bodyWindYaw > 0 ? 0.06 : -0.06;
  const slashEndRoll = s.bodyEndYaw > 0 ? -0.07 : 0.07;
  const holdEndRoll = s.bodyEndYaw > 0 ? -0.03 : 0.03;
  const holdEndPitch = s.bodyLean * 0.74;
  const holdDriftZ = 0.014;
  const windSquashEnd = s.isVault ? 1.04 : 0.92;
  const slashEndSquash = s.isVault ? 0.90 : 0.955;

  let activePose: HandPose;
  let bodyYaw = entry.bodyYaw;
  let bodyPitch = entry.bodyPitch;
  let bodyRoll = entry.bodyRoll;
  let squash = 1.0;
  let rootX = baseX;
  let rootZ = baseZ;
  let rootY = 0;
  let phase = '收势 · 骑士残心';
  let phaseKey: KinematicFrame['phaseKey'] = 'rec';
  let slashActive = false;

  if (t < s.tWind) {
    phase = s.isVault ? '起势 · 踏跃悬滞蓄势' : s.source === 'sheath' ? '起势 · 敛剑提鞘' : '起势 · 引剑蓄力';
    phaseKey = 'wind';
    const raw = clamp01(t / s.tWind);
    const u = easeWindup(raw);
    const startRef = s.source === 'sheath' ? entry.sheath : entry.blade;
    activePose = blendFrontPolar(startRef, windPose, u, 0.08);
    bodyYaw = lerp(entry.bodyYaw, s.bodyWindYaw, u);
    bodyPitch = lerp(entry.bodyPitch, windPitch, u);
    bodyRoll = lerp(entry.bodyRoll, windRoll, u);
    if (s.isVault) {
      const jumpU = raw < 0.62 ? easeOutCubic(raw / 0.62) : 1.0 - Math.pow((raw - 0.62) / 0.38, 2) * 0.03;
      rootY = jumpU * s.hopApex;
      rootZ = baseZ + lerp(0, s.stepFwd * 0.55, easeOutCubic(raw));
      squash =
        raw < 0.24
          ? lerp(entry.squash, 0.88, easeOutCubic(raw / 0.24))
          : lerp(0.88, windSquashEnd, easeInOutCubic((raw - 0.24) / 0.76));
    } else {
      rootZ = baseZ + lerp(0, stepBack, u);
      rootX = lerp(baseX, -s.swayX * 0.4, u);
      squash = lerp(entry.squash, windSquashEnd, easeInOutCubic(raw));
    }
  } else if (t < s.tSlash) {
    phase = s.source === 'sheath' ? '鞘击 · 破防撞击' : s.isVault ? '纵劈 · 断岳斩落' : '斩击 · 有效判定';
    phaseKey = 'slash';
    slashActive = true;
    const raw = clamp01((t - s.tWind) / (s.tSlash - s.tWind));
    const u = easeSlashWhip(raw);
    activePose = evalSwingPlane(
      s.plane,
      lerp(s.a0, s.aPeak, u),
      lerp(s.w0, s.wPeak, easeOutCubic(raw)),
      lerp(s.tilt0, s.tiltPeak, u),
    );
    bodyYaw = lerp(s.bodyWindYaw, s.bodyEndYaw, easeOutCubic(raw));
    bodyPitch = lerp(windPitch, s.bodyLean, easeOutCubic(raw));
    bodyRoll = lerp(windRoll, slashEndRoll, u);
    if (s.isVault) {
      rootY = s.hopApex * 0.97 * (1 - easeInCubic(raw));
      rootZ = baseZ + lerp(s.stepFwd * 0.55, s.stepFwd, easeOutCubic(raw));
      rootX = lerp(baseX, s.swayX, easeOutCubic(raw));
      squash = smoothSquashArc(windSquashEnd, 1.09, slashEndSquash, raw);
    } else {
      rootZ = baseZ + lerp(stepBack, s.stepFwd, easeOutCubic(raw));
      rootX = lerp(-s.swayX * 0.4, s.swayX, easeOutCubic(raw));
      rootY = Math.sin(raw * Math.PI) * s.hopApex;
      squash = smoothSquashArc(windSquashEnd, 1.06, slashEndSquash, raw);
    }
  } else if (t < s.tHold) {
    phase = s.holdLabel ?? '顿帧 · 斩停连段窗';
    phaseKey = 'hold';
    const raw = clamp01((t - s.tSlash) / (s.tHold - s.tSlash));
    const u = easeOutCubic(raw);
    const vib = Math.sin(raw * Math.PI * 3.8) * Math.exp(-raw * 4.2) * (s.isVault ? 0.022 : 0.016);
    activePose = evalSwingPlane(
      s.plane,
      lerp(s.aPeak, s.aEnd, u) + vib,
      lerp(s.wPeak, s.wEnd, u),
      lerp(s.tiltPeak, s.tiltEnd, u),
    );
    bodyYaw = s.bodyEndYaw + Math.sin(raw * Math.PI) * (s.bodyEndYaw > 0 ? 0.025 : -0.025);
    bodyPitch = lerp(s.bodyLean, holdEndPitch, u);
    bodyRoll = lerp(slashEndRoll, holdEndRoll, u);
    squash = s.isVault
      ? raw < 0.25
        ? lerp(slashEndSquash, 0.85, easeOutCubic(raw / 0.25))
        : lerp(0.85, 1.0, easeInOutCubic((raw - 0.25) / 0.75))
      : lerp(slashEndSquash, 1.0, u);
    rootZ = baseZ + s.stepFwd + Math.sin(raw * Math.PI * 0.5) * holdDriftZ;
    rootX = lerp(s.swayX, s.swayX * 0.55, u);
  } else {
    phase = '收势 · 回归中段预备';
    phaseKey = 'rec';
    const raw = clamp01((t - s.tHold) / Math.max(0.001, s.dur - s.tHold));
    const u = easeInOutCubic(raw);
    bodyYaw = returnToReady ? lerp(s.bodyEndYaw, -0.18, u) : s.bodyEndYaw;
    bodyPitch = returnToReady ? lerp(holdEndPitch, 0.04, u) : holdEndPitch;
    bodyRoll = returnToReady ? lerp(holdEndRoll, 0, u) : holdEndRoll;
    squash = 1.0;
    rootZ = returnToOrigin ? lerp(baseZ + s.stepFwd + holdDriftZ, 0, u) : baseZ + s.stepFwd + holdDriftZ;
    rootX = returnToOrigin ? lerp(s.swayX * 0.55, 0, u) : s.swayX * 0.55;
    const recTarget = s.source === 'sheath' ? evalKnightHipSheathPose(bodyYaw, bodyPitch, bodyRoll) : readyBlade;
    activePose = returnToReady ? blendFrontPolar(holdPose, recTarget, u, 0.08) : holdPose;
  }

  const rootPos = new THREE.Vector3(rootX, rootY, rootZ);
  let bladePose: HandPose;
  let sheathPose: HandPose;

  if (s.source === 'blade') {
    bladePose = activePose;
    sheathPose = evalKnightHipSheathPose(bodyYaw, bodyPitch, bodyRoll);
  } else {
    sheathPose = activePose;
    if (t < s.tWind) {
      bladePose = blendFrontPolar(entry.blade, rightGuardBlade, easeOutCubic(clamp01(t / s.tWind)), 0.06);
    } else if (t < s.tHold) {
      bladePose = rightGuardBlade;
    } else {
      const u = easeInOutCubic(clamp01((t - s.tHold) / Math.max(0.001, s.dur - s.tHold)));
      bladePose = returnToReady ? blendFrontPolar(rightGuardBlade, readyBlade, u, 0.06) : rightGuardBlade;
    }
  }

  let impactShock: KinematicFrame['impactShock'];
  if (s.impactAtSlash && t >= s.tSlash - 0.015 && t <= s.tSlash + 0.28) {
    const prog = clamp01((t - (s.tSlash - 0.015)) / 0.295);
    impactShock = {
      pos:
        s.source === 'sheath'
          ? new THREE.Vector3(rootX, 0.74, rootZ + 0.96)
          : new THREE.Vector3(rootX, 0.03, rootZ + 1.12),
      progress: prog,
      colorHex: '#FFD479',
      maxRadius: s.isVault ? 1.50 : 0.88,
    };
  }

  return {
    frame: {
      rootPos,
      bodyYaw,
      bodyPitch,
      bodyRoll,
      squash,
      bladeMatrix: composeBladeMatrix(bladePose, rootPos),
      sheathMatrix: composeSheathMatrix(sheathPose, rootPos),
      phase,
      phaseKey,
      slashActive,
      impactShock,
    },
    exitState: {
      blade: bladePose,
      sheath: sheathPose,
      bodyYaw,
      bodyPitch,
      bodyRoll,
      squash,
      rootX,
      rootZ,
    },
  };
}

/**
 * 4段终结技：「贯日 · 骑士突刺」
 * 右手收至右肋外侧（x = -0.30, z = +0.06，绝不穿胸！），左手扶腰侧红金剑鞘稳重心，随后全速踏步贯刺！
 */
function evalSovereignPierce(t: number, opts: SingleEvalOpts = {}): KinematicFrame {
  const dur = 0.78;
  const tWind = 0.22;
  const tThrust = 0.33;
  const tHold = 0.50;

  const entry = opts.entry ?? createDefaultEntry();
  const isChained = Boolean(opts.isChained);
  const returnToOrigin = opts.returnToOrigin !== false;
  const returnToReady = opts.returnToReady !== false;

  const readyBlade = evalKnightReadyBlade(0);
  const chargeDir = new THREE.Vector3(0.08, 0.02, 0.996).normalize();
  const chargeRight = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), chargeDir).normalize();
  const chargeBladeQuat = basisToQuaternion(new THREE.Vector3(0, 1, 0), chargeDir, chargeRight);
  const spinBladeQuat = basisToQuaternion(
    new THREE.Vector3(0.707, 0.707, 0),
    new THREE.Vector3(0, 0, 1),
    new THREE.Vector3(0.707, -0.707, 0),
  );

  const chargeBlade: HandPose = { handPos: new THREE.Vector3(-0.30, 0.74, 0.06), quat: chargeBladeQuat };
  const peakBlade: HandPose = { handPos: new THREE.Vector3(-0.14, 0.76, 0.62), quat: spinBladeQuat };

  const braceSheathQuat = basisToQuaternion(
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(0.16, -0.22, 0.96).normalize(),
    new THREE.Vector3(0.96, 0.04, -0.16).normalize(),
  );
  const braceSheath: HandPose = { handPos: new THREE.Vector3(0.34, 0.62, 0.16), quat: braceSheathQuat };

  const baseZ = entry.rootZ;
  const baseX = entry.rootX;
  const stepBack = isChained ? -0.04 : -0.12;
  const stepFwd = 0.68;

  let bladePose: HandPose;
  let sheathPose: HandPose;
  let bodyYaw = entry.bodyYaw;
  let bodyPitch = entry.bodyPitch;
  let bodyRoll = entry.bodyRoll;
  let squash = 1.0;
  let rootX = baseX;
  let rootZ = baseZ;
  let rootY = 0;
  let phase = '收势 · 归位残心';
  let phaseKey: KinematicFrame['phaseKey'] = 'rec';
  let slashActive = false;
  let chargeGlint: KinematicFrame['chargeGlint'];
  let thrustLance: KinematicFrame['thrustLance'];

  if (t < tWind) {
    phase = '起势 · 收腰架剑蓄势';
    phaseKey = 'wind';
    const raw = clamp01(t / tWind);
    const u = easeWindup(raw);
    bladePose = blendFrontPolar(entry.blade, chargeBlade, u, 0.14);
    sheathPose = blendFrontPolar(entry.sheath, braceSheath, u, 0.06);
    bodyYaw = lerp(entry.bodyYaw, -0.34, u);
    bodyPitch = lerp(entry.bodyPitch, -0.10, u);
    bodyRoll = lerp(entry.bodyRoll, -0.05, u);
    squash = lerp(entry.squash, 0.91, easeInOutCubic(raw));
    rootZ = baseZ + lerp(0, stepBack, u);
    rootX = lerp(baseX, -0.03, u);
    if (raw > 0.34) {
      chargeGlint = {
        pos: new THREE.Vector3(rootX - 0.22, 0.76, rootZ + 0.78),
        intensity: Math.sin(((raw - 0.34) / 0.66) * Math.PI) * 1.25,
        colorHex: '#FFE894',
      };
    }
  } else if (t < tThrust) {
    phase = '贯日 · 踏步穿心决刺';
    phaseKey = 'slash';
    slashActive = true;
    const raw = clamp01((t - tWind) / (tThrust - tWind));
    const u = easeSlashWhip(raw);
    const uRec = easeOutCubic(raw);
    bladePose = {
      handPos: chargeBlade.handPos.clone().lerp(peakBlade.handPos, u),
      quat: chargeBlade.quat.clone().slerp(peakBlade.quat, u),
    };
    bodyYaw = lerp(-0.34, 0.24, uRec);
    bodyPitch = lerp(-0.10, 0.24, uRec);
    bodyRoll = lerp(-0.05, 0.04, uRec);
    sheathPose = blendFrontPolar(braceSheath, evalKnightHipSheathPose(bodyYaw, bodyPitch, bodyRoll), uRec, 0.04);
    squash = smoothSquashArc(0.91, 1.08, 0.94, raw);
    rootZ = baseZ + lerp(stepBack, stepFwd, uRec);
    rootX = lerp(-0.03, 0.0, uRec);
    rootY = Math.sin(raw * Math.PI) * 0.035;
    thrustLance = {
      origin: new THREE.Vector3(rootX - 0.14, 0.76 + rootY, rootZ + 0.36),
      dir: new THREE.Vector3(0, 0, 1),
      length: 2.25,
      progress: raw,
      decay: 0,
    };
  } else if (t < tHold) {
    phase = '顿帧 · 贯日残心收束';
    phaseKey = 'hold';
    const raw = clamp01((t - tThrust) / (tHold - tThrust));
    const u = easeOutCubic(raw);
    const vib = Math.sin(raw * Math.PI * 4.5) * Math.exp(-raw * 4.2) * 0.020;
    bladePose = {
      handPos: peakBlade.handPos.clone().add(new THREE.Vector3(0, 0, vib)),
      quat: peakBlade.quat.clone(),
    };
    bodyYaw = 0.24;
    bodyPitch = lerp(0.24, 0.16, u);
    bodyRoll = lerp(0.04, 0.02, u);
    sheathPose = evalKnightHipSheathPose(bodyYaw, bodyPitch, bodyRoll);
    squash = lerp(0.94, 1.0, u);
    rootZ = baseZ + stepFwd;
    rootX = 0;
    if (raw < 0.74) {
      thrustLance = {
        origin: new THREE.Vector3(-0.14, 0.76, rootZ + 0.40),
        dir: new THREE.Vector3(0, 0, 1),
        length: 2.25,
        progress: 1,
        decay: raw / 0.74,
      };
    }
  } else {
    phase = '收势 · 归位预备';
    phaseKey = 'rec';
    const raw = clamp01((t - tHold) / Math.max(0.001, dur - tHold));
    const u = easeInOutCubic(raw);
    bodyYaw = returnToReady ? lerp(0.24, -0.18, u) : 0.24;
    bodyPitch = returnToReady ? lerp(0.16, 0.04, u) : 0.16;
    bodyRoll = returnToReady ? lerp(0.02, 0, u) : 0.02;
    squash = 1.0;
    rootZ = returnToOrigin ? lerp(baseZ + stepFwd, 0, u) : baseZ + stepFwd;
    rootX = 0;
    bladePose = returnToReady ? blendFrontPolar(peakBlade, readyBlade, u, 0.06) : peakBlade;
    sheathPose = evalKnightHipSheathPose(bodyYaw, bodyPitch, bodyRoll);
  }

  const rootPos = new THREE.Vector3(rootX, rootY, rootZ);
  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll,
    squash,
    bladeMatrix: composeBladeMatrix(bladePose, rootPos),
    sheathMatrix: composeSheathMatrix(sheathPose, rootPos),
    phase,
    phaseKey,
    slashActive,
    chargeGlint,
    thrustLance,
  };
}

/**
 * 招牌双段帅招：「双星 · 金银十字」
 * 左肩前侧剑鞘斜上挑金弧 × 右肩外侧蓄劲交叉下劈银弧 + 交汇星芒闪耀！
 */
const CROSS_SHEATH_PLANE: SwingPlaneConfig = {
  center: [0.08, 0.76, 0.20],
  handR: 0.35,
  roll: 0.54,
  pitch: -0.05,
  yaw: 0.0,
  edgeSign: -1,
};
const CROSS_BLADE_PLANE: SwingPlaneConfig = {
  center: [-0.06, 0.80, 0.20],
  handR: 0.38,
  roll: -0.54,
  pitch: 0.06,
  yaw: 0.0,
  edgeSign: 1,
};

function evalTwilightCross(t: number): KinematicFrame {
  const dur = 0.80;
  const tW1 = 0.15;
  const tS1 = 0.26;
  const tS2 = 0.38;
  const tHold = 0.54;

  const readyBlade = evalKnightReadyBlade(0);
  const hipStart = evalKnightHipSheathPose(-0.18, 0.04, 0);

  const shA0 = 1.32;
  const shAPeak = -0.64;
  const blA0a = -1.10;
  const blA0b = -1.44;
  const blAPeak = 0.96;
  const blAEnd = 1.04;

  const shStart = evalSwingPlane(CROSS_SHEATH_PLANE, shA0, 0.44, -0.06);
  const shEnd = evalSwingPlane(CROSS_SHEATH_PLANE, shAPeak, -0.42, 0.08);
  const blCoil1 = evalSwingPlane(CROSS_BLADE_PLANE, blA0a, -0.44, 0.10);
  const blHoldEnd = evalSwingPlane(CROSS_BLADE_PLANE, blAEnd, 0.44, -0.05);

  let bladePose: HandPose;
  let sheathPose: HandPose;
  let bodyYaw = -0.18;
  let bodyPitch = 0.04;
  let bodyRoll = 0;
  let squash = 1.0;
  let rootX = 0;
  let rootZ = 0;
  let rootY = 0;
  let phase = '收势 · 回归预备';
  let phaseKey: KinematicFrame['phaseKey'] = 'rec';
  let slashActive = false;
  let chargeGlint: KinematicFrame['chargeGlint'];

  if (t < tW1) {
    phase = '起势 · 双持蓄势';
    phaseKey = 'wind';
    const raw = clamp01(t / tW1);
    const u = easeWindup(raw);
    sheathPose = blendFrontPolar(hipStart, shStart, u, 0.08);
    bladePose = blendFrontPolar(readyBlade, blCoil1, u, 0.06);
    bodyYaw = lerp(-0.18, 0.44, u);
    bodyPitch = lerp(0.04, -0.09, u);
    bodyRoll = lerp(0, 0.05, u);
    squash = lerp(1.0, 0.92, easeInOutCubic(raw));
    rootZ = lerp(0, -0.05, u);
    rootX = lerp(0, 0.03, u);
  } else if (t < tS1) {
    phase = '双星 1拍 · 鎏金鞘挑破防';
    phaseKey = 'slash';
    slashActive = true;
    const raw = clamp01((t - tW1) / (tS1 - tW1));
    const u = easeSlashWhip(raw);
    sheathPose = evalSwingPlane(
      CROSS_SHEATH_PLANE,
      lerp(shA0, shAPeak, u),
      lerp(0.44, -0.42, easeOutCubic(raw)),
      lerp(-0.06, 0.08, u),
    );
    bladePose = evalSwingPlane(
      CROSS_BLADE_PLANE,
      lerp(blA0a, blA0b, easeOutCubic(raw)),
      lerp(-0.44, -0.58, raw),
      lerp(0.10, 0.14, raw),
    );
    bodyYaw = lerp(0.44, -0.40, easeOutCubic(raw));
    bodyPitch = lerp(-0.09, 0.12, easeOutCubic(raw));
    bodyRoll = lerp(0.05, -0.06, u);
    squash = smoothSquashArc(0.92, 1.05, 0.94, raw);
    rootZ = lerp(-0.05, 0.22, easeOutCubic(raw));
    rootX = lerp(0.03, -0.04, easeOutCubic(raw));
    rootY = Math.sin(raw * Math.PI) * 0.04;
  } else if (t < tS2) {
    phase = '双星 2拍 · 寒银交叉斩';
    phaseKey = 'slash';
    slashActive = true;
    const raw = clamp01((t - tS1) / (tS2 - tS1));
    const u = easeSlashWhip(raw);
    bladePose = evalSwingPlane(
      CROSS_BLADE_PLANE,
      lerp(blA0b, blAPeak, u),
      lerp(-0.58, 0.52, easeOutCubic(raw)),
      lerp(0.14, -0.04, u),
    );
    bodyYaw = lerp(-0.40, 0.46, easeOutCubic(raw));
    bodyPitch = lerp(0.12, 0.22, easeOutCubic(raw));
    bodyRoll = lerp(-0.06, 0.07, u);
    const liveHip = evalKnightHipSheathPose(bodyYaw, bodyPitch, bodyRoll);
    sheathPose = blendFrontPolar(shEnd, liveHip, easeOutCubic(raw) * 0.65, 0.08);
    squash = smoothSquashArc(0.94, 1.08, 0.95, raw);
    rootZ = lerp(0.22, 0.52, easeOutCubic(raw));
    rootX = lerp(-0.04, 0.05, easeOutCubic(raw));
    rootY = Math.sin(raw * Math.PI) * 0.048;
    if (raw > 0.26 && raw < 0.88) {
      const fi = Math.sin(((raw - 0.26) / 0.62) * Math.PI);
      chargeGlint = {
        pos: new THREE.Vector3(rootX + 0.02, 0.84, rootZ + 1.02),
        intensity: fi * 1.40,
        colorHex: '#FFF2C7',
      };
    }
  } else if (t < tHold) {
    phase = '顿帧 · 金银十字绽放';
    phaseKey = 'hold';
    const raw = clamp01((t - tS2) / (tHold - tS2));
    const u = easeOutCubic(raw);
    const vib = Math.sin(raw * Math.PI * 3.8) * Math.exp(-raw * 4.0) * 0.016;
    bladePose = evalSwingPlane(
      CROSS_BLADE_PLANE,
      lerp(blAPeak, blAEnd, u) + vib,
      lerp(0.52, 0.44, u),
      lerp(-0.04, -0.05, u),
    );
    bodyYaw = 0.46;
    bodyPitch = lerp(0.22, 0.16, u);
    bodyRoll = lerp(0.07, 0.03, u);
    const liveHip = evalKnightHipSheathPose(bodyYaw, bodyPitch, bodyRoll);
    sheathPose = blendFrontPolar(shEnd, liveHip, 0.65 + u * 0.35, 0.08);
    squash = lerp(0.95, 1.0, u);
    rootZ = 0.52;
    rootX = lerp(0.05, 0.025, u);
  } else {
    phase = '收势 · 回归中段预备';
    phaseKey = 'rec';
    const raw = clamp01((t - tHold) / Math.max(0.001, dur - tHold));
    const u = easeInOutCubic(raw);
    bodyYaw = lerp(0.46, -0.18, u);
    bodyPitch = lerp(0.16, 0.04, u);
    bodyRoll = lerp(0.03, 0, u);
    squash = 1.0;
    rootZ = lerp(0.52, 0, u);
    rootX = lerp(0.025, 0, u);
    bladePose = blendFrontPolar(blHoldEnd, readyBlade, u, 0.08);
    sheathPose = evalKnightHipSheathPose(bodyYaw, bodyPitch, bodyRoll);
  }

  const rootPos = new THREE.Vector3(rootX, rootY, rootZ);
  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll,
    squash,
    bladeMatrix: composeBladeMatrix(bladePose, rootPos),
    sheathMatrix: composeSheathMatrix(sheathPose, rootPos),
    phase,
    phaseKey,
    slashActive,
    chargeGlint,
  };
}

// ============================================================================
// 辅助构造 SlashEffectWindow 与 HitWindowSpec
// ============================================================================
function makeSlashFx(start: number, s: SingleSlashDef, opts: SingleEvalOpts = {}): SlashEffectWindow {
  return {
    start,
    tWind: s.tWind,
    tSlash: s.tSlash,
    tHold: s.tHold,
    trailSpan: s.trailSpan,
    power: s.power,
    arcInBase: s.arcInBase,
    arcOutExt: s.arcOutExt,
    palette: s.palette,
    source: s.source,
    sampleMatrix: (ts) => {
      const f = evalSlashMoveInternal(s, ts, opts).frame;
      return s.source === 'sheath' ? f.sheathMatrix : f.bladeMatrix;
    },
  };
}

function makeSectorHit(
  id: string,
  tStart: number,
  tEnd: number,
  maxReach: number,
  idealMin: number,
  idealMax: number,
  plane: 'low' | 'mid' | 'high' | 'all',
  opts: {
    damage: number;
    poiseDamage: number;
    guardDamage: number;
    knockback: number;
    impulse: number;
    penetration: number;
    guardBreakBias: number;
    overloadMult?: number;
    forcesRetreat?: boolean;
    pushAngleRad: number;
    checkWallClank: boolean;
  },
): HitWindowSpec {
  return {
    id,
    tStart,
    tEnd,
    geometry: {
      shape: 'annular_sector',
      frame: 'actor_facing',
      minReach: 0.30,
      maxReach,
      arcStartRad: -1.12,
      arcEndRad: 1.12,
      verticalPlane: plane,
      checkWallClank: opts.checkWallClank,
    },
    sweetSpot: { idealMin, idealMax, sweetBonus: 1.22, innerEfficiency: 0.78 },
    math: {
      domainLayer: 'momentum',
      damage: opts.damage,
      poiseDamage: opts.poiseDamage,
      guardDamage: opts.guardDamage,
      knockback: opts.knockback,
      forcesRetreat: opts.forcesRetreat,
      dynamics: {
        impulse: opts.impulse,
        penetration: opts.penetration,
        initiative: 1.25,
        guardBreakBias: opts.guardBreakBias,
      },
      shaping: { balanceDelta: -0.32, forceRetreat: 0.65, pushAngleRad: opts.pushAngleRad, guardDisrupt: 0.38 },
      sensitivity: {
        balanceDeficit: 1.15,
        freedomDeficit: 0.95,
        guardExposure: 1.25,
        recoveryWindow: 1.15,
        prepAbsence: 0.72,
        cognitiveDisrupt: 0.65,
      },
      shieldRules: opts.overloadMult ? { overloadMult: opts.overloadMult } : undefined,
    },
  };
}

function makeThrustHit(id: string, tStart: number, tEnd: number): HitWindowSpec {
  return {
    id,
    tStart,
    tEnd,
    geometry: {
      shape: 'capsule_sweep',
      frame: 'actor_facing',
      minReach: 0.30,
      maxReach: 2.75,
      width: 0.34,
      verticalPlane: 'mid',
      checkWallClank: false,
    },
    sweetSpot: { idealMin: 1.35, idealMax: 2.68, sweetBonus: 1.30, innerEfficiency: 0.62 },
    math: {
      domainLayer: 'momentum',
      damage: 28,
      poiseDamage: 13,
      guardDamage: 28,
      knockback: 5.2,
      forcesRetreat: true,
      dynamics: { impulse: 0.86, penetration: 1.56, initiative: 1.35, guardBreakBias: 0.45 },
      shaping: { balanceDelta: -0.28, forceRetreat: 0.58, pushAngleRad: 0.0, guardDisrupt: 0.35 },
      sensitivity: {
        balanceDeficit: 1.35,
        freedomDeficit: 1.25,
        guardExposure: 1.42,
        recoveryWindow: 1.30,
        prepAbsence: 1.12,
        cognitiveDisrupt: 0.95,
      },
      shieldRules: { overloadMult: 1.22 },
    },
  };
}

// ============================================================================
// 预计算精确 C0 连续四段连携状态（1段寒银袈裟 → 2段逆风反撩 → 3段斩铁横扫 → 4段贯日决刺）
// ============================================================================
const C_T1 = OHS_1.tHold;
const C_T2 = OHS_2.tHold;
const C_T3 = OHS_3.tHold;
const C_T4 = 0.78;
const COMBO_DUR = C_T1 + C_T2 + C_T3 + C_T4;

const cOpts1: SingleEvalOpts = { entry: createDefaultEntry(), isChained: false, returnToOrigin: false, returnToReady: false };
const cExit1 = evalSlashMoveInternal(OHS_1, C_T1 - 1e-5, cOpts1).exitState;
const cOpts2: SingleEvalOpts = { entry: cExit1, isChained: true, returnToOrigin: false, returnToReady: false };
const cExit2 = evalSlashMoveInternal(OHS_2, C_T2 - 1e-5, cOpts2).exitState;
const cOpts3: SingleEvalOpts = { entry: cExit2, isChained: true, returnToOrigin: false, returnToReady: false };
const cExit3 = evalSlashMoveInternal(OHS_3, C_T3 - 1e-5, cOpts3).exitState;
const cOpts4: SingleEvalOpts = { entry: cExit3, isChained: true, returnToOrigin: true, returnToReady: true };

export const ONE_HANDED_SWORD_MOVESET: KinematicMoveSpec[] = [
  {
    id: 'ohs_combo_4',
    name: '四段骑士连携',
    subtitle: '寒银袈裟 → 逆风反撩 → 斩铁横扫 → 贯日决刺（C0 连续零穿模）',
    weaponKey: 'one_handed_sword',
    dur: COMBO_DUR,
    segments: [
      { len: OHS_1.tWind, key: 'wind' },
      { len: OHS_1.tSlash - OHS_1.tWind, key: 'slash' },
      { len: C_T1 - OHS_1.tSlash, key: 'hold' },
      { len: OHS_2.tWind, key: 'wind' },
      { len: OHS_2.tSlash - OHS_2.tWind, key: 'slash' },
      { len: C_T2 - OHS_2.tSlash, key: 'hold' },
      { len: OHS_3.tWind, key: 'wind' },
      { len: OHS_3.tSlash - OHS_3.tWind, key: 'slash' },
      { len: C_T3 - OHS_3.tSlash, key: 'hold' },
      { len: 0.22, key: 'wind' },
      { len: 0.11, key: 'slash' },
      { len: 0.17, key: 'hold' },
      { len: C_T4 - 0.50, key: 'rec' },
    ],
    slashWindows: [
      makeSlashFx(0, OHS_1, cOpts1),
      makeSlashFx(C_T1, OHS_2, cOpts2),
      makeSlashFx(C_T1 + C_T2, OHS_3, cOpts3),
    ],
    hitWindows: [
      makeSectorHit('combo_1_kesa', OHS_1.tWind, OHS_1.tSlash, 2.15, 0.95, 2.08, 'mid', {
        damage: 14,
        poiseDamage: 7,
        guardDamage: 17,
        knockback: 2.5,
        impulse: 0.40,
        penetration: 1.04,
        guardBreakBias: 0.15,
        pushAngleRad: -0.25,
        checkWallClank: true,
      }),
      makeSectorHit('combo_2_rebound', C_T1 + OHS_2.tWind, C_T1 + OHS_2.tSlash, 2.18, 0.95, 2.10, 'mid', {
        damage: 15,
        poiseDamage: 8,
        guardDamage: 19,
        knockback: 2.8,
        impulse: 0.44,
        penetration: 1.08,
        guardBreakBias: 0.18,
        pushAngleRad: 0.35,
        checkWallClank: true,
      }),
      makeSectorHit('combo_3_sweep', C_T1 + C_T2 + OHS_3.tWind, C_T1 + C_T2 + OHS_3.tSlash, 2.26, 1.05, 2.18, 'mid', {
        damage: 18,
        poiseDamage: 12,
        guardDamage: 24,
        knockback: 3.4,
        impulse: 0.74,
        penetration: 1.15,
        guardBreakBias: 0.42,
        forcesRetreat: true,
        pushAngleRad: -0.42,
        checkWallClank: true,
      }),
      makeThrustHit('combo_4_sovereign', C_T1 + C_T2 + C_T3 + 0.22, C_T1 + C_T2 + C_T3 + 0.33),
    ],
    echoAt: C_T1 + C_T2 + C_T3 + 0.30,
    echoColorHex: '#9BE7FF',
    evalFrame: (t) => {
      if (t < C_T1) {
        const f = evalSlashMoveInternal(OHS_1, t, cOpts1).frame;
        f.phase = `1段 · ${f.phase}`;
        return f;
      }
      if (t < C_T1 + C_T2) {
        const f = evalSlashMoveInternal(OHS_2, t - C_T1, cOpts2).frame;
        f.phase = `2段 · ${f.phase}`;
        return f;
      }
      if (t < C_T1 + C_T2 + C_T3) {
        const f = evalSlashMoveInternal(OHS_3, t - C_T1 - C_T2, cOpts3).frame;
        f.phase = `3段 · ${f.phase}`;
        return f;
      }
      const f = evalSovereignPierce(t - C_T1 - C_T2 - C_T3, cOpts4);
      f.phase = `4段 · ${f.phase}`;
      return f;
    },
  },
  {
    id: 'ohs_hit1',
    name: '1段 · 寒银袈裟',
    subtitle: '右高向左前下斜斩 · 右肩解剖学圆弧 + 冰银弯月',
    weaponKey: 'one_handed_sword',
    dur: OHS_1.dur,
    segments: [
      { len: OHS_1.tWind, key: 'wind' },
      { len: OHS_1.tSlash - OHS_1.tWind, key: 'slash' },
      { len: OHS_1.tHold - OHS_1.tSlash, key: 'hold' },
      { len: OHS_1.dur - OHS_1.tHold, key: 'rec' },
    ],
    slashWindows: [makeSlashFx(0, OHS_1)],
    hitWindows: [
      makeSectorHit('silver_kesa', OHS_1.tWind, OHS_1.tSlash, 2.15, 0.95, 2.08, 'mid', {
        damage: 14,
        poiseDamage: 7,
        guardDamage: 17,
        knockback: 2.5,
        impulse: 0.40,
        penetration: 1.04,
        guardBreakBias: 0.15,
        pushAngleRad: -0.25,
        checkWallClank: true,
      }),
    ],
    echoAt: OHS_1.tSlash - 0.02,
    echoColorHex: '#9BE7FF',
    evalFrame: (t) => evalSlashMoveInternal(OHS_1, t).frame,
  },
  {
    id: 'ohs_hit2',
    name: '2段 · 逆风反撩',
    subtitle: '承接左前下收势反撩右高 · 灵动上挑冰银弧',
    weaponKey: 'one_handed_sword',
    dur: OHS_2.dur,
    segments: [
      { len: OHS_2.tWind, key: 'wind' },
      { len: OHS_2.tSlash - OHS_2.tWind, key: 'slash' },
      { len: OHS_2.tHold - OHS_2.tSlash, key: 'hold' },
      { len: OHS_2.dur - OHS_2.tHold, key: 'rec' },
    ],
    slashWindows: [makeSlashFx(0, OHS_2)],
    hitWindows: [
      makeSectorHit('wind_rebound', OHS_2.tWind, OHS_2.tSlash, 2.18, 0.95, 2.10, 'mid', {
        damage: 15,
        poiseDamage: 8,
        guardDamage: 19,
        knockback: 2.8,
        impulse: 0.44,
        penetration: 1.08,
        guardBreakBias: 0.18,
        pushAngleRad: 0.35,
        checkWallClank: true,
      }),
    ],
    echoAt: OHS_2.tSlash - 0.02,
    echoColorHex: '#9BE7FF',
    evalFrame: (t) => evalSlashMoveInternal(OHS_2, t).frame,
  },
  {
    id: 'ohs_hit3',
    name: '3段 · 斩铁横扫',
    subtitle: '沉肘平扫大弧 · 强力横斩压制防线',
    weaponKey: 'one_handed_sword',
    dur: OHS_3.dur,
    segments: [
      { len: OHS_3.tWind, key: 'wind' },
      { len: OHS_3.tSlash - OHS_3.tWind, key: 'slash' },
      { len: OHS_3.tHold - OHS_3.tSlash, key: 'hold' },
      { len: OHS_3.dur - OHS_3.tHold, key: 'rec' },
    ],
    slashWindows: [makeSlashFx(0, OHS_3)],
    hitWindows: [
      makeSectorHit('iron_sweep', OHS_3.tWind, OHS_3.tSlash, 2.26, 1.05, 2.18, 'mid', {
        damage: 18,
        poiseDamage: 12,
        guardDamage: 24,
        knockback: 3.4,
        impulse: 0.74,
        penetration: 1.15,
        guardBreakBias: 0.42,
        forcesRetreat: true,
        pushAngleRad: -0.42,
        checkWallClank: true,
      }),
    ],
    echoAt: OHS_3.tSlash - 0.02,
    echoColorHex: '#9BE7FF',
    evalFrame: (t) => evalSlashMoveInternal(OHS_3, t).frame,
  },
  {
    id: 'ohs_sovereign_pierce',
    name: '4段 · 贯日决刺',
    subtitle: '右肋外侧收腰架剑蓄势 · 踏步白金穿心光枪',
    weaponKey: 'one_handed_sword',
    dur: 0.78,
    segments: [
      { len: 0.22, key: 'wind' },
      { len: 0.11, key: 'slash' },
      { len: 0.17, key: 'hold' },
      { len: 0.28, key: 'rec' },
    ],
    slashWindows: [],
    hitWindows: [makeThrustHit('sovereign_pierce', 0.22, 0.33)],
    echoAt: 0.31,
    echoColorHex: '#FFE89A',
    evalFrame: (t) => evalSovereignPierce(t),
  },
  {
    id: 'ohs_sheath_bash',
    name: '鞘鸣 · 破防横撞',
    subtitle: '左肩前侧黑铁金鞘横撞破防 · 右手直剑护侧待发',
    weaponKey: 'one_handed_sword',
    dur: OHS_SHEATH_BASH.dur,
    segments: [
      { len: OHS_SHEATH_BASH.tWind, key: 'wind' },
      { len: OHS_SHEATH_BASH.tSlash - OHS_SHEATH_BASH.tWind, key: 'slash' },
      { len: OHS_SHEATH_BASH.tHold - OHS_SHEATH_BASH.tSlash, key: 'hold' },
      { len: OHS_SHEATH_BASH.dur - OHS_SHEATH_BASH.tHold, key: 'rec' },
    ],
    slashWindows: [makeSlashFx(0, OHS_SHEATH_BASH)],
    hitWindows: [
      makeSectorHit('sheath_bash', OHS_SHEATH_BASH.tWind, OHS_SHEATH_BASH.tSlash, 1.72, 0.65, 1.62, 'mid', {
        damage: 16,
        poiseDamage: 16,
        guardDamage: 38,
        knockback: 4.4,
        impulse: 0.86,
        penetration: 0.72,
        guardBreakBias: 0.85,
        overloadMult: 1.58,
        forcesRetreat: true,
        pushAngleRad: 0.42,
        checkWallClank: false,
      }),
    ],
    echoAt: OHS_SHEATH_BASH.tSlash - 0.02,
    echoColorHex: '#FFD479',
    evalFrame: (t) => evalSlashMoveInternal(OHS_SHEATH_BASH, t).frame,
  },
  {
    id: 'ohs_twilight_cross',
    name: '双星 · 金银十字',
    subtitle: '左肩鞘挑金弧 × 右肩剑劈银弧 · 空中星芒交织双色十字',
    weaponKey: 'one_handed_sword',
    dur: 0.80,
    segments: [
      { len: 0.15, key: 'wind' },
      { len: 0.11, key: 'slash' },
      { len: 0.12, key: 'slash' },
      { len: 0.16, key: 'hold' },
      { len: 0.26, key: 'rec' },
    ],
    slashWindows: [
      {
        start: 0,
        tWind: 0.15,
        tSlash: 0.26,
        tHold: 0.36,
        trailSpan: 0.24,
        power: 1.12,
        arcInBase: 0.22,
        arcOutExt: 1.04,
        palette: 'sheath_gold',
        source: 'sheath',
        sampleMatrix: (ts) => evalTwilightCross(ts).sheathMatrix,
      },
      {
        start: 0,
        tWind: 0.26,
        tSlash: 0.38,
        tHold: 0.54,
        trailSpan: 0.19,
        power: 1.16,
        arcInBase: 0.24,
        arcOutExt: 1.09,
        palette: 'sword_silver',
        source: 'blade',
        sampleMatrix: (ts) => evalTwilightCross(ts).bladeMatrix,
      },
    ],
    hitWindows: [
      makeSectorHit('sheath_pry_up', 0.15, 0.26, 1.75, 0.75, 1.65, 'mid', {
        damage: 14,
        poiseDamage: 12,
        guardDamage: 30,
        knockback: 2.8,
        impulse: 0.86,
        penetration: 0.68,
        guardBreakBias: 0.75,
        overloadMult: 1.50,
        forcesRetreat: true,
        pushAngleRad: 0.35,
        checkWallClank: false,
      }),
      makeSectorHit('blade_cross_rend', 0.26, 0.38, 2.20, 1.05, 2.12, 'mid', {
        damage: 22,
        poiseDamage: 11,
        guardDamage: 26,
        knockback: 4.0,
        impulse: 0.90,
        penetration: 1.38,
        guardBreakBias: 0.55,
        overloadMult: 1.20,
        forcesRetreat: true,
        pushAngleRad: -0.25,
        checkWallClank: true,
      }),
    ],
    echoAt: 0.36,
    echoColorHex: '#9BE7FF',
    evalFrame: (t) => evalTwilightCross(t),
  },
  {
    id: 'ohs_vault_plunge',
    name: '苍穹 · 踏跃断岳',
    subtitle: '后仰腾空避头蓄势 · 重力加速过顶纵劈 + 双层金环震荡',
    weaponKey: 'one_handed_sword',
    dur: OHS_VAULT.dur,
    segments: [
      { len: OHS_VAULT.tWind, key: 'wind' },
      { len: OHS_VAULT.tSlash - OHS_VAULT.tWind, key: 'slash' },
      { len: OHS_VAULT.tHold - OHS_VAULT.tSlash, key: 'hold' },
      { len: OHS_VAULT.dur - OHS_VAULT.tHold, key: 'rec' },
    ],
    slashWindows: [makeSlashFx(0, OHS_VAULT)],
    hitWindows: [
      {
        id: 'plunge_cleave',
        tStart: OHS_VAULT.tWind,
        tEnd: OHS_VAULT.tSlash,
        geometry: {
          shape: 'capsule_sweep',
          frame: 'actor_facing',
          minReach: 0.30,
          maxReach: 2.35,
          width: 0.62,
          verticalPlane: 'all',
          checkWallClank: false,
        },
        sweetSpot: { idealMin: 1.15, idealMax: 2.28, sweetBonus: 1.28, innerEfficiency: 0.74 },
        math: {
          domainLayer: 'momentum',
          damage: 40,
          poiseDamage: 30,
          guardDamage: 60,
          knockback: 6.4,
          forcesRetreat: true,
          dynamics: { impulse: 1.22, penetration: 1.48, initiative: 0.85, guardBreakBias: 0.96 },
          shaping: { balanceDelta: -0.44, forceRetreat: 0.88, pushAngleRad: 0.0, guardDisrupt: 0.52 },
          sensitivity: {
            balanceDeficit: 1.18,
            freedomDeficit: 1.10,
            guardExposure: 1.05,
            recoveryWindow: 0.90,
            prepAbsence: 0.75,
            cognitiveDisrupt: 0.50,
          },
          shieldRules: { overloadMult: 1.65 },
        },
      },
    ],
    echoAt: OHS_VAULT.tSlash - 0.02,
    echoColorHex: '#FFD479',
    evalFrame: (t) => evalSlashMoveInternal(OHS_VAULT, t).frame,
  },
  {
    id: 'ohs_idle',
    name: '持剑待机',
    subtitle: '中段骑士戒备 · 自然呼吸 · 红金剑鞘垂挂左腰',
    weaponKey: 'one_handed_sword',
    dur: 2.0,
    segments: [{ len: 2.0, key: 'rec' }],
    slashWindows: [],
    hitWindows: [],
    echoAt: 0.5,
    echoColorHex: '#9BE7FF',
    evalFrame: (t) => {
      const b = Math.sin((t / 2.0) * Math.PI * 2);
      const bladePose = evalKnightReadyBlade(b);
      const bodyYaw = -0.18 + b * 0.022;
      const bodyPitch = 0.04 + b * 0.012;
      const rootPos = new THREE.Vector3(0, 0, 0);
      return {
        rootPos,
        bodyYaw,
        bodyPitch,
        bodyRoll: 0,
        squash: 1.0 + b * 0.012,
        bladeMatrix: composeBladeMatrix(bladePose, rootPos),
        sheathMatrix: evalKnightHipSheathMatrix(rootPos, bodyYaw, bodyPitch, 0),
        phase: '已出鞘 · 中段骑士预备',
        phaseKey: 'rec',
        slashActive: false,
      };
    },
  },
];
