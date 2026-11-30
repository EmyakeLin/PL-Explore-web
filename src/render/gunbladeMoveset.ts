/**
 * 枪刃（gunblade.glb）高保真 3渲2 实战动作与机械演出模组
 *
 * 严格对齐设计规格书（docs/weapon_designs/gunblade.md）与实模尺寸：
 * - gunblade.glb 原生模型沿 +X 伸展（下主刃 tip = 0.89m，枪口 muzzle = 0.768m，下主刃沿 -Y，上副刃/瞄具沿 +Y）；
 * - composeGunbladeMatrix 内置 makeRotationZ(Math.PI / 2) 对齐，使 +Y 对应枪口/刃尖，+X 对应下主刃切割面，-X 对应上副刃；
 * - 普攻 3 段纯剑术（右斜压刃斩 / 逆手上刃挑撩 / 踏步大横扫），间隙枪口自然前指；
 * - 特殊攻击双弹路（4+4）超速弹 / 爆散弹 & 显式退匣装弹 + C 键切弹；
 * - 战技 Q「穿刺爆散」（贯刺 + 体内爆散弹无视护盾 + 76° 立枪 -1.62m 巨额后坐力跃退）；
 * - 大招 R「斜斩 · 四方蓝晶封锁」（cast 类远程、右上→左下钴蓝冰白斜斩、无效化偏转护盾、7 根蓝色晶刺封锁目标 0.50s）。
 */

import * as THREE from 'three';
import type { HitWindowSpec } from './actionTypes.js';
import {
  basisToQuaternion,
  blendWeaponPolar,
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
  type SwingPlaneConfig,
} from './swingRig.js';

const GUNBLADE_GRIP_Y = 0.08;
const GUNBLADE_ARC_IN = 0.16;
const GUNBLADE_ARC_OUT = 0.96;

const easeOutExpo = (t: number): number => {
  const u = clamp01(t);
  return u >= 1 ? 1 : 1 - Math.pow(2, -10 * u);
};

export function composeGunbladeMatrix(pose: HandPose, rootPos: THREE.Vector3): THREE.Matrix4 {
  return new THREE.Matrix4()
    .compose(pose.handPos.clone().add(rootPos), pose.quat, new THREE.Vector3(1, 1, 1))
    .multiply(new THREE.Matrix4().makeTranslation(0, GUNBLADE_GRIP_Y, 0))
    .multiply(new THREE.Matrix4().makeRotationZ(Math.PI / 2));
}

function dirEdgeToPoseGunblade(
  handArr: [number, number, number],
  tipArr: [number, number, number],
  rawEdgeArr: [number, number, number],
): HandPose {
  const tipDir = new THREE.Vector3(...tipArr).normalize();
  const rawEdge = new THREE.Vector3(...rawEdgeArr).normalize();
  const edgeDir = rawEdge.clone().addScaledVector(tipDir, -rawEdge.dot(tipDir)).normalize();
  const zAxis = new THREE.Vector3().crossVectors(edgeDir, tipDir).normalize();
  return { handPos: new THREE.Vector3(...handArr), quat: basisToQuaternion(edgeDir, tipDir, zAxis) };
}

export function evalGunbladeReadyPose(breath = 0, _ammoType = 'cyan'): HandPose {
  return dirEdgeToPoseGunblade(
    [-0.36, 0.86 + breath * 0.016, 0.24],
    [0.14, 0.14 + breath * 0.02, 0.98],
    [0.36, -0.92, 0.10],
  );
}

export function evalGunbladeLocomotion(params: {
  state: 'idle' | 'move' | 'guard' | 'evade' | 'hitstun' | 'stagger' | 'dead';
  ammoType: 'cyan' | 'orange';
  time: number;
  stateTime: number;
  moveSpeedNorm: number;
  moveLocalX: number;
  moveLocalZ: number;
  evadeDirLocalX: number;
  evadeDirLocalZ: number;
}): KinematicFrame {
  const { state, ammoType, time, stateTime, moveSpeedNorm, moveLocalX, moveLocalZ, evadeDirLocalX, evadeDirLocalZ } = params;
  const breath = Math.sin(time * 3.1);
  const ready = evalGunbladeReadyPose(breath, ammoType);
  const rootPos = new THREE.Vector3(0, 0, 0);
  const glowColor = ammoType === 'orange' ? '#FF8C32' : '#38F2FF';

  let bodyYaw = -0.18 + breath * 0.018;
  let bodyPitch = 0.04 + breath * 0.010;
  let bodyRoll = 0;
  let squash = 1.0 + breath * 0.011;
  let pose = ready;
  let phase = ammoType === 'orange' ? '爆散战备戒备' : '超速战备戒备';

  if (state === 'move') {
    const cyc = time * 10.5;
    const bob = Math.abs(Math.sin(cyc));
    rootPos.y = bob * 0.05 * moveSpeedNorm;
    bodyPitch = 0.05 + moveLocalZ * 0.17 * moveSpeedNorm;
    bodyRoll = -moveLocalX * 0.13 * moveSpeedNorm;
    bodyYaw = -0.16 * (1 - moveSpeedNorm * 0.5) + Math.sin(cyc) * 0.06 * moveSpeedNorm;
    squash = 1.0 + (bob - 0.45) * 0.055 * moveSpeedNorm;
    const runPose = dirEdgeToPoseGunblade([-0.42, 0.72, 0.16], [0.24, -0.05, 0.96], [0.35, -0.92, 0.08]);
    pose = blendWeaponPolar(ready, runPose, clamp01(moveSpeedNorm * 0.72), 0.40);
    phase = '踏步据枪游走';
  } else if (state === 'guard') {
    const brace = Math.min(1, stateTime / 0.09);
    const guardPose = dirEdgeToPoseGunblade([-0.22, 0.76, 0.44], [0.68, 0.66, 0.30], [0.05, 0.25, 0.96]);
    pose = blendWeaponPolar(ready, guardPose, brace, 0.36);
    bodyYaw = lerp(-0.18, 0.26, brace);
    bodyPitch = lerp(0.04, 0.10, brace);
    squash = lerp(1.0, 0.92, brace);
    phase = '双锋横架防御';
  } else if (state === 'evade') {
    const u = clamp01(stateTime / 0.28);
    const arch = Math.sin(u * Math.PI);
    rootPos.y = arch * 0.09;
    bodyPitch = evadeDirLocalZ * 0.30 * arch + 0.07;
    bodyRoll = -evadeDirLocalX * 0.32 * arch;
    bodyYaw = -0.18 - evadeDirLocalX * 0.42 * arch;
    squash = 1.0 - arch * 0.12;
    const evadePose = dirEdgeToPoseGunblade([-0.44, 0.74, 0.10], [0.20, 0.12, 0.97], [0.3, -0.94, 0.05]);
    pose = blendWeaponPolar(ready, evadePose, arch * 0.88, 0.40);
    phase = '战术垫步';
  } else if (state === 'hitstun') {
    const u = clamp01(stateTime / 0.26);
    const recoil = Math.sin(u * Math.PI);
    bodyPitch = -0.32 * recoil;
    bodyRoll = 0.16 * recoil;
    bodyYaw = -0.32 * recoil;
    squash = 1.0 - recoil * 0.13;
    const stunPose = dirEdgeToPoseGunblade([-0.48, 0.56, 0.18], [-0.58, -0.38, 0.72], [0.4, 0.8, 0.3]);
    pose = blendWeaponPolar(ready, stunPose, recoil, 0.36);
    phase = '受击硬直';
  } else if (state === 'stagger') {
    const wobble = Math.sin(stateTime * 10.5);
    bodyPitch = -0.38 + Math.sin(stateTime * 6.2) * 0.11;
    bodyRoll = wobble * 0.26;
    bodyYaw = wobble * 0.32;
    squash = 0.82 + Math.abs(wobble) * 0.04;
    pose = dirEdgeToPoseGunblade([-0.46 + wobble * 0.05, 0.50, 0.18], [-0.62, -0.42, 0.66], [0.4, 0.8, 0.3]);
    phase = '架势崩防';
  } else if (state === 'dead') {
    const fall = clamp01(stateTime / 0.55);
    const e = 1 - Math.pow(1 - fall, 3);
    rootPos.y = lerp(0, -0.05, e);
    bodyPitch = lerp(0, -1.42, e);
    bodyRoll = lerp(0, 0.45, e);
    squash = lerp(1.0, 0.86, e);
    pose = dirEdgeToPoseGunblade([-0.50, 0.44, 0.18], [-0.60, -0.40, 0.68], [0.4, 0.8, 0.3]);
    phase = '战败倒地';
  }

  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll,
    squash,
    bladeMatrix: composeGunbladeMatrix(pose, rootPos),
    sheathMatrix: new THREE.Matrix4(),
    bladeEnergy: 0.42,
    energyColorHex: glowColor,
    phase,
    phaseKey: 'rec',
    slashActive: false,
  };
}

interface GunbladeSlashCfg {
  id: string;
  name: string;
  subtitle: string;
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
  coneTilt: number;
  bodyWindYaw: number;
  bodyEndYaw: number;
  bodyLean: number;
  stepFwd: number;
  power: number;
  trailSpan: number;
  windLabel: string;
  slashLabel: string;
}

const GB_HIT1: GunbladeSlashCfg = {
  id: 'gunblade_hit1',
  name: '1段 · 右斜压刃斩',
  subtitle: '纯剑术起手：下主刃右上 → 左下斜压切斩，收势枪口前指',
  dur: 0.54,
  tWind: 0.13,
  tSlash: 0.27,
  tHold: 0.36,
  plane: { center: [0.02, 0.94, 0.18], handR: 0.46, roll: -0.38, pitch: 0.06, yaw: 0.04, edgeSign: 1 },
  a0: -1.62,
  aPeak: 1.18,
  aEnd: 1.28,
  w0: -0.26,
  wPeak: 0.18,
  wEnd: 0.10,
  coneTilt: 0.06,
  bodyWindYaw: -0.44,
  bodyEndYaw: 0.36,
  bodyLean: 0.14,
  stepFwd: 0.26,
  power: 1.0,
  trailSpan: 0.16,
  windLabel: '右架引刃',
  slashLabel: '1段 · 右斜压刃斩',
};

const GB_HIT2: GunbladeSlashCfg = {
  id: 'gunblade_hit2',
  name: '2段 · 逆手上刃挑撩',
  subtitle: '纯剑术二段：顺低势不翻腕以上副刃左下 → 右上挑撩',
  dur: 0.54,
  tWind: 0.12,
  tSlash: 0.26,
  tHold: 0.36,
  plane: { center: [0.0, 0.96, 0.20], handR: 0.46, roll: -0.28, pitch: -0.05, yaw: -0.04, edgeSign: -1 },
  a0: 1.48,
  aPeak: -1.36,
  aEnd: -1.44,
  w0: 0.24,
  wPeak: -0.18,
  wEnd: -0.10,
  coneTilt: -0.05,
  bodyWindYaw: 0.42,
  bodyEndYaw: -0.40,
  bodyLean: 0.12,
  stepFwd: 0.24,
  power: 1.08,
  trailSpan: 0.16,
  windLabel: '低势蓄挑',
  slashLabel: '2段 · 逆手上刃挑撩',
};

const GB_HIT3: GunbladeSlashCfg = {
  id: 'gunblade_hit3',
  name: '3段 · 踏步大横扫',
  subtitle: '纯剑术终段：250° 大幅水平拧腰甩身横扫，同向视线锁敌',
  dur: 0.72,
  tWind: 0.16,
  tSlash: 0.35,
  tHold: 0.48,
  plane: { center: [0.0, 0.90, 0.16], handR: 0.48, roll: -0.04, pitch: 0.02, yaw: 0.0, edgeSign: 1 },
  a0: -1.92,
  aPeak: 2.18,
  aEnd: 2.28,
  w0: -0.32,
  wPeak: 0.22,
  wEnd: 0.14,
  coneTilt: 0.02,
  bodyWindYaw: -1.16,
  bodyEndYaw: 1.18,
  bodyLean: 0.18,
  stepFwd: 0.42,
  power: 1.28,
  trailSpan: 0.21,
  windLabel: '大蓄腰旋',
  slashLabel: '3段 · 踏步大横扫',
};

function evalGunbladeSlashCfg(c: GunbladeSlashCfg, t: number): KinematicFrame {
  const ready = evalGunbladeReadyPose(0);
  const startPose = evalSwingPlane(c.plane, c.a0, c.w0, c.coneTilt);
  const endPose = evalSwingPlane(c.plane, c.aEnd, c.wEnd, c.coneTilt);
  let pose: HandPose;
  let bodyYaw: number;
  let bodyPitch: number;
  let bodyRoll = 0;
  let squash = 1.0;
  let rootZ = 0;
  let phase = c.slashLabel;
  let phaseKey: KinematicFrame['phaseKey'] = 'rec';
  let slashActive = false;

  if (t < c.tWind) {
    phase = c.windLabel;
    phaseKey = 'wind';
    const u = easeWindup(t / c.tWind);
    pose = blendWeaponPolar(ready, startPose, u, 0.44);
    bodyYaw = lerp(-0.18, c.bodyWindYaw, u);
    bodyPitch = lerp(0.04, -0.06, u);
    bodyRoll = lerp(0, c.bodyWindYaw > 0 ? 0.05 : -0.05, u);
    squash = lerp(1.0, 0.94, u);
    rootZ = lerp(0, -0.06, u);
  } else if (t < c.tSlash) {
    phase = c.slashLabel;
    phaseKey = 'slash';
    slashActive = true;
    const raw = (t - c.tWind) / Math.max(0.001, c.tSlash - c.tWind);
    const u = easeSlashWhip(raw);
    pose = evalSwingPlane(c.plane, lerp(c.a0, c.aPeak, u), lerp(c.w0, c.wPeak, easeOutCubic(raw)), c.coneTilt);
    bodyYaw = lerp(c.bodyWindYaw, c.bodyEndYaw, easeOutCubic(raw));
    bodyPitch = lerp(-0.06, c.bodyLean, easeOutCubic(raw));
    bodyRoll = lerp(c.bodyWindYaw > 0 ? 0.05 : -0.05, -c.bodyEndYaw * 0.08, u);
    squash = 1.0 + Math.sin(raw * Math.PI) * 0.05;
    rootZ = lerp(-0.06, c.stepFwd, easeOutCubic(raw));
  } else if (t < c.tHold) {
    phase = '收势指枪';
    phaseKey = 'hold';
    const raw = (t - c.tSlash) / Math.max(0.001, c.tHold - c.tSlash);
    pose = evalSwingPlane(c.plane, lerp(c.aPeak, c.aEnd, easeOutCubic(raw)), lerp(c.wPeak, c.wEnd, easeOutCubic(raw)), c.coneTilt);
    bodyYaw = c.bodyEndYaw;
    bodyPitch = lerp(c.bodyLean, c.bodyLean * 0.7, raw);
    rootZ = c.stepFwd;
  } else {
    phase = '枪口回指戒备';
    phaseKey = 'rec';
    const raw = (t - c.tHold) / Math.max(0.001, c.dur - c.tHold);
    const u = easeInOutCubic(raw);
    pose = blendWeaponPolar(endPose, ready, u, 0.44);
    bodyYaw = lerp(c.bodyEndYaw, -0.18, u);
    bodyPitch = lerp(c.bodyLean * 0.7, 0.04, u);
    rootZ = lerp(c.stepFwd, 0, u);
  }

  const rootPos = new THREE.Vector3(0, 0, rootZ);
  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll,
    squash,
    bladeMatrix: composeGunbladeMatrix(pose, rootPos),
    sheathMatrix: new THREE.Matrix4(),
    phase,
    phaseKey,
    slashActive,
  };
}

function makeGunbladeSlashSpec(c: GunbladeSlashCfg, arcStart: number, arcEnd: number): KinematicMoveSpec {
  return {
    id: c.id,
    name: c.name,
    subtitle: c.subtitle,
    weaponKey: 'gunblade',
    dur: c.dur,
    segments: [
      { len: c.tWind, key: 'wind' },
      { len: c.tSlash - c.tWind, key: 'slash' },
      { len: c.tHold - c.tSlash, key: 'hold' },
      { len: c.dur - c.tHold, key: 'rec' },
    ],
    slashWindows: [
      {
        start: 0,
        tWind: c.tWind,
        tSlash: c.tSlash,
        tHold: c.tHold,
        trailSpan: c.trailSpan,
        power: c.power,
        arcInBase: GUNBLADE_ARC_IN,
        arcOutExt: GUNBLADE_ARC_OUT,
        palette: 'gunblade_cyan_steel',
        source: 'blade',
        renderStyle: 'cel_scar',
        hueSlot: c.power >= 1.2 ? 'slash_heavy' : 'slash_primary',
        sampleMatrix: (ts) => evalGunbladeSlashCfg(c, ts).bladeMatrix,
      },
    ],
    hitWindows: [
      {
        id: `${c.id}_hw`,
        tStart: c.tWind + 0.02,
        tEnd: c.tSlash + 0.03,
        geometry: {
          shape: 'annular_sector',
          frame: 'actor_facing',
          minReach: 0.25,
          maxReach: 2.20,
          arcStartRad: arcStart,
          arcEndRad: arcEnd,
          verticalPlane: 'all',
          checkWallClank: c.id === 'gunblade_hit3',
        },
        sweetSpot: { idealMin: 1.0, idealMax: 2.15, sweetBonus: 1.15, innerEfficiency: 0.90 },
        math: {
          domainLayer: 'momentum',
          dynamics: { impulse: 0.42 + (c.power - 1) * 0.65, penetration: 1.08, initiative: 0.56, guardBreakBias: 0.14 },
          shaping: { balanceDelta: 0.22, forceRetreat: 0.15, pushAngleRad: 0 },
          sensitivity: { balanceDeficit: 1.0, freedomDeficit: 1.0, guardExposure: 1.0, recoveryWindow: 0.9, prepAbsence: 0.85, cognitiveDisrupt: 0.35 },
        },
      },
    ],
    echoAt: c.tSlash - 0.015,
    echoColorHex: '#38F2FF',
    evalFrame: (t) => evalGunbladeSlashCfg(c, t),
  };
}

// ===== 特殊攻击 1：青路 · 超速弹 (0.36s 高速据枪瞬发) =====
function evalGunbladeShotCyan(t: number): KinematicFrame {
  const ready = evalGunbladeReadyPose(0, 'cyan');
  const aimPose = dirEdgeToPoseGunblade([-0.24, 1.04, 0.36], [0.02, 0.03, 1.0], [0.05, -0.99, 0.03]);
  const recoilPose = dirEdgeToPoseGunblade([-0.26, 1.10, 0.24], [0.04, 0.28, 0.96], [0.05, -0.96, 0.28]);
  let pose: HandPose;
  let bodyYaw = -0.10;
  let bodyPitch = 0.04;
  let rootZ = 0;
  let phase = '青路 · 据枪瞬射';
  let phaseKey: KinematicFrame['phaseKey'] = 'slash';
  let muzzleShotBeam: KinematicFrame['muzzleShotBeam'];

  if (t < 0.08) {
    phase = '超速弹 · 抵肩瞄准';
    phaseKey = 'wind';
    pose = blendWeaponPolar(ready, aimPose, easeOutCubic(t / 0.08), 0.35);
    bodyYaw = lerp(-0.18, -0.06, t / 0.08);
  } else if (t < 0.20) {
    phase = '青路 · 超速穿甲击发！';
    phaseKey = 'slash';
    const raw = (t - 0.08) / 0.12;
    pose = blendWeaponPolar(aimPose, recoilPose, Math.sin(raw * Math.PI) * 0.85, 0.32);
    bodyPitch = lerp(0.04, -0.08, Math.sin(raw * Math.PI));
    rootZ = lerp(0, -0.10, easeOutCubic(raw));
    muzzleShotBeam = {
      origin: new THREE.Vector3(-0.22, 1.07, 1.12),
      dir: new THREE.Vector3(0, 0.01, 1).normalize(),
      length: 5.8,
      width: 0.085,
      progress: raw,
      colorHex: '#38F2FF',
      coreHex: '#FFFFFF',
    };
  } else {
    phase = '超速弹 · 复进就绪';
    phaseKey = 'rec';
    const u = easeInOutCubic((t - 0.20) / 0.16);
    pose = blendWeaponPolar(recoilPose, ready, u, 0.35);
    bodyYaw = lerp(-0.06, -0.18, u);
    rootZ = lerp(-0.10, 0, u);
  }

  const rootPos = new THREE.Vector3(0, 0, rootZ);
  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll: 0,
    squash: 1.0,
    bladeMatrix: composeGunbladeMatrix(pose, rootPos),
    sheathMatrix: new THREE.Matrix4(),
    bladeEnergy: 0.92,
    energyColorHex: '#38F2FF',
    phase,
    phaseKey,
    slashActive: t >= 0.08 && t <= 0.18,
    muzzleShotBeam,
  };
}

// ===== 特殊攻击 2：橙路 · 爆散弹 (0.54s 低腰炽橙爆焰扇射 + 后坐滑退) =====
function evalGunbladeShotOrange(t: number): KinematicFrame {
  const ready = evalGunbladeReadyPose(0, 'orange');
  const bracePose = dirEdgeToPoseGunblade([-0.26, 0.82, 0.34], [0.02, 0.05, 0.99], [0.08, -0.99, 0.05]);
  const kickPose = dirEdgeToPoseGunblade([-0.32, 0.94, 0.14], [0.08, 0.42, 0.90], [0.08, -0.90, 0.42]);
  let pose: HandPose;
  let bodyYaw = -0.16;
  let bodyPitch = 0.08;
  let rootZ = 0;
  let phase = '橙路 · 爆散弹轰击';
  let phaseKey: KinematicFrame['phaseKey'] = 'slash';
  let muzzleShotBeam: KinematicFrame['muzzleShotBeam'];

  if (t < 0.12) {
    phase = '爆散弹 · 低腰稳枪';
    phaseKey = 'wind';
    pose = blendWeaponPolar(ready, bracePose, easeOutCubic(t / 0.12), 0.35);
    bodyPitch = lerp(0.04, 0.10, t / 0.12);
  } else if (t < 0.32) {
    phase = '橙路 · 炽橙爆散齐射！';
    phaseKey = 'slash';
    const raw = (t - 0.12) / 0.20;
    pose = blendWeaponPolar(bracePose, kickPose, easeOutExpo(Math.min(1, raw * 1.4)), 0.35);
    bodyPitch = lerp(0.10, -0.14, Math.sin(raw * Math.PI));
    rootZ = lerp(0, -0.44, easeOutCubic(raw));
    muzzleShotBeam = {
      origin: new THREE.Vector3(-0.24, 0.88, 1.02 + rootZ),
      dir: new THREE.Vector3(0, 0.02, 1).normalize(),
      length: 3.4,
      width: 0.26,
      progress: raw,
      colorHex: '#FF7B24',
      coreHex: '#FFF6DC',
    };
  } else {
    phase = '爆散弹 · 制动回位';
    phaseKey = 'rec';
    const u = easeInOutCubic((t - 0.32) / 0.22);
    pose = blendWeaponPolar(kickPose, ready, u, 0.36);
    rootZ = lerp(-0.44, 0, u);
  }

  const rootPos = new THREE.Vector3(0, 0, rootZ);
  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll: 0,
    squash: 1.0,
    bladeMatrix: composeGunbladeMatrix(pose, rootPos),
    sheathMatrix: new THREE.Matrix4(),
    bladeEnergy: 1.05,
    energyColorHex: '#FF7B24',
    phase,
    phaseKey,
    slashActive: t >= 0.12 && t <= 0.28,
    muzzleShotBeam,
  };
}

// ===== 辅助动作 1：双弹路切换 (C 键，0.32s) =====
function evalGunbladeSwitchAmmo(t: number): KinematicFrame {
  const ready = evalGunbladeReadyPose(0);
  const flipPose = dirEdgeToPoseGunblade([-0.30, 0.96, 0.30], [0.42, 0.54, 0.72], [0.68, -0.68, 0.24]);
  const arc = Math.sin(clamp01(t / 0.32) * Math.PI);
  const pose = blendWeaponPolar(ready, flipPose, arc, 0.32);
  const rootPos = new THREE.Vector3(0, 0, 0);
  return {
    rootPos,
    bodyYaw: -0.18 + arc * 0.12,
    bodyPitch: 0.04,
    bodyRoll: arc * -0.05,
    squash: 1.0 - arc * 0.04,
    bladeMatrix: composeGunbladeMatrix(pose, rootPos),
    sheathMatrix: new THREE.Matrix4(),
    bladeEnergy: 0.9 + arc * 0.6,
    energyColorHex: '#FFE478',
    phase: '拨片切弹 · 青 ↔ 橙',
    phaseKey: 'hold',
    slashActive: false,
    celStarGlints: arc > 0.3 ? [{ pos: new THREE.Vector3(-0.28, 1.02, 0.36), size: 0.34 * arc, rot: t * 6, colorHex: '#FFE478' }] : [],
  };
}

// ===== 辅助动作 2：显式退匣换弹 (右键空弹或 X 键，1.04s) =====
function evalGunbladeReload(t: number): KinematicFrame {
  const ready = evalGunbladeReadyPose(0);
  const ejectPose = dirEdgeToPoseGunblade([-0.34, 0.88, 0.24], [0.35, -0.45, 0.82], [-0.45, -0.78, -0.42]);
  const lockPose = dirEdgeToPoseGunblade([-0.26, 0.96, 0.34], [0.10, 0.24, 0.96], [0.32, -0.94, 0.08]);
  let pose: HandPose;
  let rootZ = 0;
  let bodyYaw = -0.18;
  let bodyPitch = 0.04;
  let phase = '换弹 · 退去空弹匣';
  let phaseKey: KinematicFrame['phaseKey'] = 'wind';
  const celStarGlints: KinematicFrame['celStarGlints'] = [];

  if (t < 0.32) {
    const u = easeOutCubic(t / 0.32);
    pose = blendWeaponPolar(ready, ejectPose, u, 0.32);
    rootZ = lerp(0, -0.16, u);
    bodyYaw = lerp(-0.18, -0.32, u);
  } else if (t < 0.72) {
    phase = '换弹 · 拍入新 4+4 弹匣';
    phaseKey = 'hold';
    const u = easeInOutCubic((t - 0.32) / 0.40);
    pose = blendWeaponPolar(ejectPose, lockPose, u, 0.34);
    rootZ = -0.16;
    if (u > 0.68) {
      celStarGlints.push({ pos: new THREE.Vector3(-0.26, 0.98, 0.34 + rootZ), size: 0.44 * Math.sin(((u - 0.68) / 0.32) * Math.PI), rot: t * 5, colorHex: '#5BE6FF' });
    }
  } else {
    phase = '换弹 · 拉机柄闭锁上膛';
    phaseKey = 'rec';
    const u = easeOutCubic((t - 0.72) / 0.32);
    pose = blendWeaponPolar(lockPose, ready, u, 0.32);
    rootZ = lerp(-0.16, 0, u);
    bodyYaw = lerp(-0.32, -0.18, u);
    bodyPitch = 0.04 - Math.sin(u * Math.PI) * 0.06;
  }

  const rootPos = new THREE.Vector3(0, 0, rootZ);
  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll: 0,
    squash: 1.0,
    bladeMatrix: composeGunbladeMatrix(pose, rootPos),
    sheathMatrix: new THREE.Matrix4(),
    bladeEnergy: t > 0.65 ? 1.0 : 0.25,
    energyColorHex: '#5BE6FF',
    phase,
    phaseKey,
    slashActive: false,
    celStarGlints,
  };
}

// ===== 战技 Q：穿刺爆散 (突进刺入 + 体内爆散弹 + 76° 立枪 -1.62m 腾跃滑退) =====
function evalGunbladePierceBlast(t: number, withBlast: boolean): KinematicFrame {
  const ready = evalGunbladeReadyPose(0, 'orange');
  const crouchPose = dirEdgeToPoseGunblade([-0.38, 0.78, 0.06], [0.02, 0.04, 1.0], [0.08, -0.99, 0.04]);
  const piercePose = dirEdgeToPoseGunblade([-0.14, 0.96, 0.62], [0.0, 0.02, 1.0], [0.06, -0.99, 0.02]);
  // ~76° 枪口高高竖起后坐姿态
  const verticalRecoilPose = dirEdgeToPoseGunblade([-0.32, 1.24, 0.16], [0.06, 0.97, 0.24], [0.99, -0.06, 0.02]);

  let pose: HandPose;
  let bodyYaw = -0.14;
  let bodyPitch = 0.04;
  let rootZ = 0;
  let rootY = 0;
  let squash = 1.0;
  let phase = '穿刺爆散 · 凝轴蓄刺';
  let phaseKey: KinematicFrame['phaseKey'] = 'wind';
  let slashActive = false;
  let celExplosionBurst: KinematicFrame['celExplosionBurst'];
  let thrustLance: KinematicFrame['thrustLance'];

  if (t < 0.16) {
    const u = easeOutCubic(t / 0.16);
    pose = blendWeaponPolar(ready, crouchPose, u, 0.36);
    squash = lerp(1.0, 0.90, u);
    rootZ = lerp(0, -0.10, u);
  } else if (t < 0.32) {
    phase = '战技 · 下主刃凝轴贯刺！';
    phaseKey = 'slash';
    slashActive = true;
    const raw = (t - 0.16) / 0.16;
    const u = easeOutExpo(raw);
    pose = blendWeaponPolar(crouchPose, piercePose, u, 0.32);
    bodyYaw = lerp(-0.14, 0.08, u);
    bodyPitch = lerp(0.04, 0.22, u);
    squash = 1.06;
    rootZ = lerp(-0.10, 1.25, u);
    thrustLance = {
      origin: new THREE.Vector3(-0.12, 0.94, 0.68),
      dir: new THREE.Vector3(0, 0.02, 1).normalize(),
      length: 1.55,
      progress: clamp01(raw),
      decay: clamp01(Math.max(0, raw - 0.5) * 1.8),
    };
  } else if (t < 0.68) {
    phase = withBlast ? '战技 · 体内爆散轰开 & 76° 后坐跃退！' : '战技 · 刺入抽刀退步';
    phaseKey = 'hold';
    const raw = (t - 0.32) / 0.36;
    const u = easeOutCubic(raw);
    pose = blendWeaponPolar(piercePose, verticalRecoilPose, easeOutExpo(Math.min(1, raw * 1.45)), 0.42);
    bodyYaw = lerp(0.08, -0.32, u);
    bodyPitch = lerp(0.22, -0.22, easeOutCubic(Math.min(1, raw * 1.4)));
    // 巨额后坐力跃退约 1.62m (+1.25 -> -0.37m)!
    rootZ = lerp(1.25, withBlast ? -0.37 : 0.45, easeOutCubic(raw));
    rootY = withBlast ? Math.sin(raw * Math.PI) * 0.18 : 0;
    if (withBlast && raw < 0.78) {
      celExplosionBurst = {
        pos: new THREE.Vector3(0, 0.98, 1.65),
        dir: new THREE.Vector3(0, 0.06, 1).normalize(),
        progress: raw / 0.78,
        scale: 1.15,
        colorHex: '#FF6B1A',
      };
    }
  } else {
    phase = '制动压枪戒备';
    phaseKey = 'rec';
    const raw = (t - 0.68) / 0.28;
    const u = easeInOutCubic(raw);
    pose = blendWeaponPolar(verticalRecoilPose, ready, u, 0.38);
    bodyYaw = lerp(-0.32, -0.18, u);
    bodyPitch = lerp(-0.22, 0.04, u);
    rootZ = lerp(withBlast ? -0.37 : 0.45, 0, u);
  }

  const rootPos = new THREE.Vector3(0, rootY, rootZ);
  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll: 0,
    squash,
    bladeMatrix: composeGunbladeMatrix(pose, rootPos),
    sheathMatrix: new THREE.Matrix4(),
    bladeEnergy: 1.1,
    energyColorHex: '#FF6B1A',
    phase,
    phaseKey,
    slashActive,
    celExplosionBurst,
    thrustLance,
  };
}

// ===== 大招 R：斜斩 · 四方蓝晶封锁 (0.94s，cast 类远程 + 无效化偏转护盾 + 7 根蓝晶锁死 0.50s) =====
const ULT_GB_CFG: GunbladeSlashCfg = {
  id: 'gunblade_ult_crystal_lock',
  name: '大招 · 四方蓝晶封锁',
  subtitle: 'cast 类远程斜斩破盾：右上→左下钴蓝斩唤起 7 根蓝色晶刺钉锁对手 0.50s，同时无效化其偏转护盾',
  dur: 0.94,
  tWind: 0.20,
  tSlash: 0.38,
  tHold: 0.56,
  plane: { center: [0.02, 1.02, 0.22], handR: 0.50, roll: -0.44, pitch: 0.06, yaw: 0.02, edgeSign: 1 },
  a0: -1.86,
  aPeak: 1.48,
  aEnd: 1.56,
  w0: -0.32,
  wPeak: 0.24,
  wEnd: 0.14,
  coneTilt: 0.05,
  bodyWindYaw: -0.52,
  bodyEndYaw: 0.44,
  bodyLean: 0.14,
  stepFwd: 0.22,
  power: 1.42,
  trailSpan: 0.26,
  windLabel: '终结 · 钴蓝凝刃',
  slashLabel: '终结 · 四方蓝晶封锁！',
};

function evalGunbladeUltLock(t: number): KinematicFrame {
  const f = evalGunbladeSlashCfg(ULT_GB_CFG, t);
  const celGroundRings: KinematicFrame['celGroundRings'] = [];
  const celStarGlints: KinematicFrame['celStarGlints'] = [];
  if (t >= 0.16 && t <= 0.68) {
    const p = (t - 0.16) / 0.52;
    celGroundRings.push({
      center: new THREE.Vector3(0, 0.04, 2.8),
      progress: p,
      maxRadius: 2.35,
      thin: false,
      inward: false,
      grand: true,
      colorHex: '#38B6FF',
    });
    if (t <= 0.42) {
      celStarGlints.push({
        pos: new THREE.Vector3(0, 1.06, 2.8),
        size: 0.75 * Math.sin(clamp01((t - 0.16) / 0.26) * Math.PI),
        rot: t * 3.5,
        colorHex: '#6EEBFF',
      });
    }
  }
  return {
    ...f,
    bladeEnergy: 1.25,
    energyColorHex: '#38B6FF',
    celGroundRings,
    celStarGlints,
  };
}

export const GUNBLADE_MOVESET: KinematicMoveSpec[] = [
  makeGunbladeSlashSpec(GB_HIT1, -1.15, 1.05),
  makeGunbladeSlashSpec(GB_HIT2, -1.05, 1.15),
  makeGunbladeSlashSpec(GB_HIT3, -1.65, 1.65),
  {
    id: 'gunblade_shot_cyan',
    name: '青路 · 超速弹',
    subtitle: '超高速极细青白穿甲弹道线（4 发弹路），适合中远距连续压制或连招间隙穿插',
    weaponKey: 'gunblade',
    dur: 0.36,
    segments: [
      { len: 0.08, key: 'wind' },
      { len: 0.12, key: 'slash' },
      { len: 0.16, key: 'rec' },
    ],
    slashWindows: [],
    hitWindows: [
      {
        id: 'gunblade_cyan_proj_hw',
        tStart: 0.08,
        tEnd: 0.16,
        geometry: { shape: 'projectile', frame: 'actor_facing', minReach: 0.5, maxReach: 10.5, projectileSpeed: 44, verticalPlane: 'all', checkWallClank: false },
        sweetSpot: { idealMin: 1.5, idealMax: 10.5, sweetBonus: 1.12, innerEfficiency: 0.95 },
        math: {
          domainLayer: 'momentum',
          dynamics: { impulse: 0.52, penetration: 1.38, initiative: 0.72, guardBreakBias: 0.22 },
          shaping: { balanceDelta: 0.24, forceRetreat: 0.22, pushAngleRad: 0 },
          sensitivity: { balanceDeficit: 1.0, freedomDeficit: 1.0, guardExposure: 0.9, recoveryWindow: 1.1, prepAbsence: 0.9, cognitiveDisrupt: 0.5 },
        },
      },
    ],
    echoAt: 0.11,
    echoColorHex: '#38F2FF',
    evalFrame: (t) => evalGunbladeShotCyan(t),
  },
  {
    id: 'gunblade_shot_orange',
    name: '橙路 · 爆散弹',
    subtitle: '近距炽橙扇形高爆霰弹齐射（4 发弹路），伴随强劲后坐滑退',
    weaponKey: 'gunblade',
    dur: 0.54,
    segments: [
      { len: 0.12, key: 'wind' },
      { len: 0.20, key: 'slash' },
      { len: 0.22, key: 'rec' },
    ],
    slashWindows: [],
    hitWindows: [
      {
        id: 'gunblade_orange_proj_hw',
        tStart: 0.12,
        tEnd: 0.22,
        geometry: { shape: 'projectile', frame: 'actor_facing', minReach: 0.4, maxReach: 4.8, projectileSpeed: 26, verticalPlane: 'all', checkWallClank: false },
        sweetSpot: { idealMin: 0.8, idealMax: 3.4, sweetBonus: 1.25, innerEfficiency: 1.0 },
        math: {
          domainLayer: 'momentum',
          dynamics: { impulse: 0.82, penetration: 1.18, initiative: 0.65, guardBreakBias: 0.35 },
          shaping: { balanceDelta: 0.35, forceRetreat: 0.35, pushAngleRad: 0 },
          sensitivity: { balanceDeficit: 1.0, freedomDeficit: 1.0, guardExposure: 1.0, recoveryWindow: 1.0, prepAbsence: 1.0, cognitiveDisrupt: 0.4 },
        },
      },
    ],
    echoAt: 0.16,
    echoColorHex: '#FF7B24',
    evalFrame: (t) => evalGunbladeShotOrange(t),
  },
  {
    id: 'gunblade_switch_ammo',
    name: '拨片 · 切换弹路',
    subtitle: '拨动顶部双路切换片：青路超速弹 ↔ 橙路爆散弹',
    weaponKey: 'gunblade',
    dur: 0.32,
    segments: [
      { len: 0.12, key: 'wind' },
      { len: 0.20, key: 'rec' },
    ],
    slashWindows: [],
    hitWindows: [],
    echoAt: 0.16,
    echoColorHex: '#FFE478',
    evalFrame: (t) => evalGunbladeSwitchAmmo(t),
  },
  {
    id: 'gunblade_reload',
    name: '装弹 · 退匣补满',
    subtitle: '显式退去空弹匣并拍入满载 4+4 双排短弹匣，恢复双路满弹药',
    weaponKey: 'gunblade',
    dur: 1.04,
    segments: [
      { len: 0.32, key: 'wind' },
      { len: 0.40, key: 'hold' },
      { len: 0.32, key: 'rec' },
    ],
    slashWindows: [],
    hitWindows: [],
    echoAt: 0.65,
    echoColorHex: '#5BE6FF',
    evalFrame: (t) => evalGunbladeReload(t),
  },
  {
    id: 'gunblade_skill_pierce_blast',
    name: '战技 · 穿刺爆散',
    subtitle: '直线突进贯刺后零帧在体内击发爆散弹，完全无视偏转护盾并巨额后坐力跃退',
    weaponKey: 'gunblade',
    dur: 0.96,
    segments: [
      { len: 0.16, key: 'wind' },
      { len: 0.16, key: 'slash' },
      { len: 0.36, key: 'hold' },
      { len: 0.28, key: 'rec' },
    ],
    slashWindows: [],
    hitWindows: [
      {
        id: 'gunblade_pierce_hw',
        tStart: 0.16,
        tEnd: 0.32,
        geometry: { shape: 'capsule_sweep', frame: 'actor_facing', minReach: 0.25, maxReach: 3.15, width: 0.56, verticalPlane: 'all', checkWallClank: false },
        sweetSpot: { idealMin: 1.0, idealMax: 3.10, sweetBonus: 1.24, innerEfficiency: 0.92 },
        math: {
          domainLayer: 'material',
          poiseDamage: 10,
          dynamics: { impulse: 1.04, penetration: 1.56, initiative: 0.85, guardBreakBias: 0.62 },
          shaping: { balanceDelta: 0.48, forceRetreat: 0.46, pushAngleRad: 0 },
          sensitivity: { balanceDeficit: 1.1, freedomDeficit: 1.0, guardExposure: 1.2, recoveryWindow: 1.1, prepAbsence: 1.1, cognitiveDisrupt: 0.5 },
        },
      },
      {
        id: 'gunblade_blast_hw',
        tStart: 0.32,
        tEnd: 0.46,
        geometry: { shape: 'capsule_sweep', frame: 'actor_facing', minReach: 0.25, maxReach: 3.25, width: 0.72, verticalPlane: 'all', checkWallClank: false },
        sweetSpot: { idealMin: 0.8, idealMax: 3.20, sweetBonus: 1.28, innerEfficiency: 1.0 },
        math: {
          domainLayer: 'material',
          poiseDamage: 13,
          dynamics: { impulse: 1.15, penetration: 1.65, initiative: 0.88, guardBreakBias: 0.72 },
          shaping: { balanceDelta: 0.58, forceRetreat: 0.52, pushAngleRad: 0 },
          sensitivity: { balanceDeficit: 1.2, freedomDeficit: 1.1, guardExposure: 1.2, recoveryWindow: 1.2, prepAbsence: 1.1, cognitiveDisrupt: 0.6 },
        },
      },
    ],
    echoAt: 0.34,
    echoColorHex: '#FF6B1A',
    evalFrame: (t) => evalGunbladePierceBlast(t, true),
  },
  {
    id: 'gunblade_skill_dry_thrust',
    name: '战技 · 凝轴贯刺',
    subtitle: '橙路爆散弹空仓时的纯物理贯刺突进（无体内爆散；按 X/右键装弹后恢复全威力）',
    weaponKey: 'gunblade',
    dur: 0.96,
    segments: [
      { len: 0.16, key: 'wind' },
      { len: 0.16, key: 'slash' },
      { len: 0.36, key: 'hold' },
      { len: 0.28, key: 'rec' },
    ],
    slashWindows: [],
    hitWindows: [
      {
        id: 'gunblade_dry_pierce_hw',
        tStart: 0.16,
        tEnd: 0.34,
        geometry: { shape: 'capsule_sweep', frame: 'actor_facing', minReach: 0.25, maxReach: 3.10, width: 0.56, verticalPlane: 'all', checkWallClank: false },
        sweetSpot: { idealMin: 1.0, idealMax: 3.05, sweetBonus: 1.18, innerEfficiency: 0.90 },
        math: {
          domainLayer: 'momentum',
          dynamics: { impulse: 0.88, penetration: 1.42, initiative: 0.78, guardBreakBias: 0.42 },
          shaping: { balanceDelta: 0.36, forceRetreat: 0.34, pushAngleRad: 0 },
          sensitivity: { balanceDeficit: 1.0, freedomDeficit: 1.0, guardExposure: 1.1, recoveryWindow: 1.0, prepAbsence: 1.0, cognitiveDisrupt: 0.4 },
        },
      },
    ],
    echoAt: 0.26,
    echoColorHex: '#5BE6FF',
    evalFrame: (t) => evalGunbladePierceBlast(t, false),
  },
  {
    id: 'gunblade_ult_crystal_lock',
    name: '大招 · 蓝晶封锁',
    subtitle: 'cast 类远程斜斩：7 根蓝色晶刺穿盾定锁目标 0.50s 并叠加「晶锁」，无直接 HP 伤害且不破盾',
    weaponKey: 'gunblade',
    dur: ULT_GB_CFG.dur,
    segments: [
      { len: ULT_GB_CFG.tWind, key: 'wind' },
      { len: ULT_GB_CFG.tSlash - ULT_GB_CFG.tWind, key: 'slash' },
      { len: ULT_GB_CFG.tHold - ULT_GB_CFG.tSlash, key: 'hold' },
      { len: ULT_GB_CFG.dur - ULT_GB_CFG.tHold, key: 'rec' },
    ],
    slashWindows: [
      {
        start: 0,
        tWind: ULT_GB_CFG.tWind,
        tSlash: ULT_GB_CFG.tSlash,
        tHold: ULT_GB_CFG.tHold,
        trailSpan: ULT_GB_CFG.trailSpan,
        power: ULT_GB_CFG.power,
        arcInBase: GUNBLADE_ARC_IN,
        arcOutExt: GUNBLADE_ARC_OUT,
        palette: 'gunblade_cobalt',
        source: 'blade',
        renderStyle: 'cel_scar',
        hueSlot: 'slash_heavy',
        sampleMatrix: (ts) => evalGunbladeUltLock(ts).bladeMatrix,
      },
    ],
    hitWindows: [
      {
        id: 'gunblade_ult_cast_hw',
        tStart: ULT_GB_CFG.tWind + 0.04,
        tEnd: ULT_GB_CFG.tHold,
        geometry: {
          shape: 'annular_sector',
          frame: 'actor_facing',
          minReach: 0.45,
          maxReach: 5.80,
          arcStartRad: -0.78,
          arcEndRad: 0.78,
          verticalPlane: 'all',
          checkWallClank: false,
        },
        sweetSpot: { idealMin: 1.0, idealMax: 5.8, sweetBonus: 1.22, innerEfficiency: 1.0 },
        math: {
          domainLayer: 'cognitive',
          dynamics: { impulse: 0.96, penetration: 1.50, initiative: 0.92, guardBreakBias: 0.75 },
          shaping: { balanceDelta: 0.55, forceRetreat: 0.0, pushAngleRad: 0 },
          sensitivity: { balanceDeficit: 1.2, freedomDeficit: 1.1, guardExposure: 1.1, recoveryWindow: 1.2, prepAbsence: 1.1, cognitiveDisrupt: 0.8 },
        },
      },
    ],
    echoAt: ULT_GB_CFG.tSlash - 0.015,
    echoColorHex: '#38B6FF',
    evalFrame: (t) => evalGunbladeUltLock(t),
  },
];
