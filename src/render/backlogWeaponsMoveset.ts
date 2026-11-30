/**
 * 其余 4 把既有建模武器（双手巨剑 / 刺剑带鞘 / 手枪 / 长弓）的 3渲2 动作演出与招式集
 *
 * 严格对齐：
 * - models/weapons/{greatsword,rapier,pistol,longbow}.glb 实测几何尺寸与轴向；
 * - src/engine/weapons.ts 中的招式设定与节奏参数；
 * - 统一 3渲2 渲染管线（evalSwingPlane / blendWeaponPolar / cel_ribbon / thrustLance / muzzleShotBeam / impactShock）。
 */

import * as THREE from 'three';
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
  smoothSquashArc,
  type HandPose,
  type KinematicFrame,
  type KinematicMoveSpec,
  type SwingPlaneConfig,
} from './swingRig.js';
import { EJECTOR_KATANA_MOVESET } from './ejectorKatanaMoveset.js';
import { SCYTHE_MOVESET } from './scytheMoveset.js';
import { GUNBLADE_MOVESET } from './gunbladeMoveset.js';
import { ONE_HANDED_SWORD_MOVESET } from '../weapons/one_handed_sword/moveset.js';

function dirEdgeToPose(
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

function composeAxisYMatrix(pose: HandPose, rootPos: THREE.Vector3, gripOffsetY = 0): THREE.Matrix4 {
  const m = new THREE.Matrix4().compose(pose.handPos.clone().add(rootPos), pose.quat, new THREE.Vector3(1, 1, 1));
  if (gripOffsetY !== 0) m.multiply(new THREE.Matrix4().makeTranslation(0, gripOffsetY, 0));
  return m;
}

function composeAxisXMatrix(pose: HandPose, rootPos: THREE.Vector3, gripOffsetX = 0): THREE.Matrix4 {
  const m = new THREE.Matrix4().compose(pose.handPos.clone().add(rootPos), pose.quat, new THREE.Vector3(1, 1, 1));
  if (gripOffsetX !== 0) m.multiply(new THREE.Matrix4().makeTranslation(0, gripOffsetX, 0));
  return m.multiply(new THREE.Matrix4().makeRotationZ(Math.PI / 2));
}

const IDENTITY_SHEATH = new THREE.Matrix4();

// ============================================================================
// 1. 双手巨剑 (greatsword.glb): y ∈ [-0.655, 1.46], x ∈ [-0.307, 0.307]
// ============================================================================
function gsReadyPose(breath = 0): HandPose {
  return dirEdgeToPose(
    [-0.36, 0.80 + breath * 0.015, 0.30],
    [0.36, 0.68 + breath * 0.02, 0.64],
    [0.52, -0.58, 0.62],
  );
}

const GS_WIDE_PLANE: SwingPlaneConfig = {
  center: [0, 0.56, 0.14],
  handR: 0.48,
  roll: 0.14,
  pitch: 0.06,
  yaw: 0,
  edgeSign: 1,
};

export const GREATSWORD_MOVESET: KinematicMoveSpec[] = [
  {
    id: 'gs_idle',
    name: '重岳沉肩待机',
    subtitle: '双手巨剑斜悬外侧戒备 · 2.11m 巨刃稳立重势',
    weaponKey: 'greatsword',
    dur: 2.2,
    segments: [{ len: 2.2, key: 'rec' }],
    slashWindows: [],
    hitWindows: [],
    echoAt: 0.6,
    echoColorHex: '#FFA94D',
    evalFrame: (t) => {
      const b = Math.sin((t / 2.2) * Math.PI * 2);
      const rootPos = new THREE.Vector3(0, 0, 0);
      return {
        rootPos,
        bodyYaw: -0.26 + b * 0.02,
        bodyPitch: 0.05 + b * 0.01,
        bodyRoll: 0,
        squash: 1.0 + b * 0.01,
        bladeMatrix: composeAxisYMatrix(gsReadyPose(b), rootPos, 0),
        sheathMatrix: IDENTITY_SHEATH.clone(),
        phase: '重岳戒备',
        phaseKey: 'rec',
        slashActive: false,
      };
    },
  },
  {
    id: 'gs_overhead_crush',
    name: '泰山压顶劈',
    subtitle: '高动量重劈 · 砸崩重心并强力迫退 1.9s',
    weaponKey: 'greatsword',
    dur: 1.02,
    segments: [
      { len: 0.38, key: 'wind' },
      { len: 0.16, key: 'slash' },
      { len: 0.22, key: 'hold' },
      { len: 0.26, key: 'rec' },
    ],
    slashWindows: [
      {
        start: 0,
        tWind: 0.38,
        tSlash: 0.54,
        tHold: 0.76,
        trailSpan: 0.24,
        power: 1.45,
        arcInBase: 0.18,
        arcOutExt: 1.45,
        palette: 'plunge_sovereign',
        source: 'blade',
        hueSlot: 'slash_heavy',
        sampleMatrix: (ts) => evalGsOverhead(ts).bladeMatrix,
      },
    ],
    hitWindows: [
      {
        id: 'gs_overhead_hw',
        tStart: 0.38,
        tEnd: 0.54,
        geometry: {
          shape: 'capsule_sweep',
          frame: 'actor_facing',
          minReach: 0.35,
          maxReach: 2.70,
          width: 0.72,
          verticalPlane: 'all',
          checkWallClank: false,
        },
        sweetSpot: { idealMin: 1.35, idealMax: 2.65, sweetBonus: 1.15, innerEfficiency: 0.70 },
        math: {
          domainLayer: 'momentum',
          damage: 34,
          poiseDamage: 28,
          guardDamage: 56,
          dynamics: { impulse: 1.15, penetration: 0.85, initiative: 0.42, guardBreakBias: 0.6 },
          shaping: { balanceDelta: -0.72, forceRetreat: 1.9, pushAngleRad: 0 },
          sensitivity: { balanceDeficit: 0.65, freedomDeficit: 0.95, guardExposure: 0.7, recoveryWindow: 0.5, prepAbsence: 0.55, cognitiveDisrupt: 0.4 },
        },
      },
    ],
    echoAt: 0.52,
    echoColorHex: '#FFB347',
    evalFrame: (t) => evalGsOverhead(t),
  },
  {
    id: 'gs_wide_cleave',
    name: '断岳横扫',
    subtitle: '低位 2.35 rad 超宽弧封路横扫 · 窄地易弹刀 / 可短跳规避',
    weaponKey: 'greatsword',
    dur: 0.96,
    segments: [
      { len: 0.34, key: 'wind' },
      { len: 0.18, key: 'slash' },
      { len: 0.20, key: 'hold' },
      { len: 0.24, key: 'rec' },
    ],
    slashWindows: [
      {
        start: 0,
        tWind: 0.34,
        tSlash: 0.52,
        tHold: 0.72,
        trailSpan: 0.26,
        power: 1.4,
        arcInBase: 0.16,
        arcOutExt: 1.44,
        palette: 'katana_amber',
        source: 'blade',
        hueSlot: 'slash_primary',
        sampleMatrix: (ts) => evalGsWideCleave(ts).bladeMatrix,
      },
    ],
    hitWindows: [
      {
        id: 'gs_wide_hw',
        tStart: 0.34,
        tEnd: 0.52,
        geometry: {
          shape: 'annular_sector',
          frame: 'actor_facing',
          minReach: 0.55,
          maxReach: 2.80,
          arcStartRad: -1.18,
          arcEndRad: 1.18,
          verticalPlane: 'low',
          checkWallClank: true,
        },
        sweetSpot: { idealMin: 1.35, idealMax: 2.75, sweetBonus: 1.15, innerEfficiency: 0.70 },
        math: {
          domainLayer: 'momentum',
          damage: 30,
          poiseDamage: 24,
          guardDamage: 46,
          dynamics: { impulse: 0.95, penetration: 0.78, initiative: 0.5, guardBreakBias: 0.4 },
          shaping: { balanceDelta: -0.52, forceRetreat: 1.0, pushAngleRad: 0.7 },
          sensitivity: { balanceDeficit: 1.0, freedomDeficit: 0.95, guardExposure: 0.75, recoveryWindow: 0.65, prepAbsence: 0.7, cognitiveDisrupt: 0.5 },
        },
      },
    ],
    echoAt: 0.48,
    echoColorHex: '#FF8C42',
    evalFrame: (t) => evalGsWideCleave(t),
  },
  {
    id: 'gs_pommel_check',
    name: '剑柄近身撞',
    subtitle: '0.14s 快起手贴身冲撞 · 专治突脸并打乱重心',
    weaponKey: 'greatsword',
    dur: 0.46,
    segments: [
      { len: 0.14, key: 'wind' },
      { len: 0.10, key: 'slash' },
      { len: 0.22, key: 'rec' },
    ],
    slashWindows: [],
    hitWindows: [
      {
        id: 'gs_pommel_hw',
        tStart: 0.14,
        tEnd: 0.24,
        geometry: {
          shape: 'annular_sector',
          frame: 'actor_facing',
          minReach: 0.20,
          maxReach: 1.45,
          arcStartRad: -0.45,
          arcEndRad: 0.45,
          verticalPlane: 'mid',
          checkWallClank: false,
        },
        sweetSpot: { idealMin: 0.45, idealMax: 1.35, sweetBonus: 1.1, innerEfficiency: 0.92 },
        math: {
          domainLayer: 'momentum',
          damage: 16,
          poiseDamage: 22,
          guardDamage: 38,
          dynamics: { impulse: 0.65, penetration: 0.25, initiative: 0.78, guardBreakBias: 0.2 },
          shaping: { balanceDelta: -0.42, forceRetreat: 1.0, pushAngleRad: 0 },
          sensitivity: { balanceDeficit: 0.35, freedomDeficit: 0.25, guardExposure: 0.45, recoveryWindow: 0.85, prepAbsence: 0.2, cognitiveDisrupt: 0.3 },
        },
      },
    ],
    echoAt: 0.22,
    echoColorHex: '#FFD166',
    evalFrame: (t) => {
      const ready = gsReadyPose(0);
      const windPose = dirEdgeToPose([-0.38, 0.72, -0.08], [0.55, 0.65, -0.52], [0.6, -0.3, 0.7]);
      const hitPose = dirEdgeToPose([-0.14, 0.76, 0.64], [-0.42, 0.68, -0.60], [0.2, 0.5, 0.84]);
      const rootPos = new THREE.Vector3(0, 0, 0);
      let pose = ready;
      let bodyYaw = -0.26;
      let bodyPitch = 0.05;
      let squash = 1.0;
      let phase = '蓄势收柄';
      let phaseKey: KinematicFrame['phaseKey'] = 'wind';
      let impactShock: KinematicFrame['impactShock'];
      let smashSpikes: KinematicFrame['smashSpikes'];

      if (t < 0.14) {
        const u = easeWindup(t / 0.14);
        pose = blendWeaponPolar(ready, windPose, u, 0.38);
        bodyYaw = lerp(-0.26, -0.42, u);
        bodyPitch = lerp(0.05, -0.10, u);
        squash = lerp(1.0, 0.91, u);
      } else if (t < 0.24) {
        const u = easeOutCubic((t - 0.14) / 0.10);
        pose = blendWeaponPolar(windPose, hitPose, u, 0.42);
        rootPos.z = lerp(0, 0.48, u);
        bodyYaw = lerp(-0.42, 0.18, u);
        bodyPitch = lerp(-0.10, 0.24, u);
        squash = lerp(0.91, 1.08, u);
        phase = '剑柄震撞';
        phaseKey = 'slash';
        if (u > 0.35) {
          const p = clamp01((u - 0.35) / 0.65);
          impactShock = { pos: new THREE.Vector3(0, 0.04, rootPos.z + 0.82), progress: p, colorHex: '#FFB347', maxRadius: 1.45 };
          smashSpikes = { pos: new THREE.Vector3(-0.08, 0.78, rootPos.z + 0.78), progress: p };
        }
      } else {
        const u = easeInOutCubic((t - 0.24) / 0.22);
        pose = blendWeaponPolar(hitPose, ready, u, 0.38);
        rootPos.z = lerp(0.48, 0.36, u);
        bodyYaw = lerp(0.18, -0.26, u);
        bodyPitch = lerp(0.24, 0.05, u);
        squash = lerp(1.08, 1.0, u);
        phase = '收势归位';
        phaseKey = 'rec';
      }
      return {
        rootPos,
        bodyYaw,
        bodyPitch,
        bodyRoll: 0,
        squash,
        bladeMatrix: composeAxisYMatrix(pose, rootPos, 0),
        sheathMatrix: IDENTITY_SHEATH.clone(),
        phase,
        phaseKey,
        slashActive: phaseKey === 'slash',
        impactShock,
        smashSpikes,
      };
    },
  },
];

function evalGsOverhead(t: number): KinematicFrame {
  const ready = gsReadyPose(0);
  const apexPose = dirEdgeToPose([-0.24, 1.38, -0.14], [0.10, 0.56, -0.82], [0.05, -0.82, -0.56]);
  const slamPose = dirEdgeToPose([-0.04, 0.62, 0.62], [0.04, -0.26, 0.96], [0.02, -0.96, -0.26]);
  const rootPos = new THREE.Vector3(0, 0, 0);
  let pose = ready;
  let bodyYaw = -0.26;
  let bodyPitch = 0.05;
  let squash = 1.0;
  let phase = '过顶蓄重';
  let phaseKey: KinematicFrame['phaseKey'] = 'wind';
  let impactShock: KinematicFrame['impactShock'];
  let smashSpikes: KinematicFrame['smashSpikes'];
  let chargeGlint: KinematicFrame['chargeGlint'];

  if (t < 0.38) {
    const u = easeWindup(t / 0.38);
    pose = blendWeaponPolar(ready, apexPose, u, 0.44);
    rootPos.z = lerp(0, -0.14, u);
    rootPos.y = Math.sin(u * Math.PI) * 0.08;
    bodyYaw = lerp(-0.26, -0.12, u);
    bodyPitch = lerp(0.05, -0.22, u);
    squash = smoothSquashArc(1.0, 1.08, 0.92, u);
    if (u > 0.45) {
      chargeGlint = { pos: new THREE.Vector3(-0.16, 1.48, -0.35), intensity: (u - 0.45) / 0.55, colorHex: '#FFB347' };
    }
  } else if (t < 0.54) {
    const u = easeSlashWhip((t - 0.38) / 0.16);
    pose = blendWeaponPolar(apexPose, slamPose, u, 0.52);
    rootPos.z = lerp(-0.14, 0.85, u);
    bodyYaw = lerp(-0.12, 0.08, u);
    bodyPitch = lerp(-0.22, 0.32, u);
    squash = smoothSquashArc(0.92, 1.12, 0.82, u);
    phase = '泰山砸落';
    phaseKey = 'slash';
  } else if (t < 0.76) {
    const u = (t - 0.54) / 0.22;
    pose = slamPose;
    rootPos.z = 0.85;
    bodyYaw = 0.08;
    bodyPitch = lerp(0.32, 0.22, u);
    squash = lerp(0.82, 0.94, easeOutCubic(u));
    phase = '重震顿锋';
    phaseKey = 'hold';
    impactShock = { pos: new THREE.Vector3(0, 0.03, 1.42), progress: clamp01(u * 1.15), colorHex: '#FFB347', maxRadius: 2.35 };
    smashSpikes = { pos: new THREE.Vector3(0.02, 0.35, 1.45), progress: clamp01(u * 1.3) };
  } else {
    const u = easeInOutCubic((t - 0.76) / 0.26);
    pose = blendWeaponPolar(slamPose, ready, u, 0.48);
    rootPos.z = lerp(0.85, 0.68, u);
    bodyYaw = lerp(0.08, -0.26, u);
    bodyPitch = lerp(0.22, 0.05, u);
    squash = lerp(0.94, 1.0, u);
    phase = '沉剑收势';
    phaseKey = 'rec';
  }

  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll: 0,
    squash,
    bladeMatrix: composeAxisYMatrix(pose, rootPos, 0),
    sheathMatrix: IDENTITY_SHEATH.clone(),
    phase,
    phaseKey,
    slashActive: phaseKey === 'slash',
    impactShock,
    smashSpikes,
    chargeGlint,
  };
}

function evalGsWideCleave(t: number): KinematicFrame {
  const ready = gsReadyPose(0);
  const startPose = evalSwingPlane(GS_WIDE_PLANE, -1.62, -0.32, 0.08);
  const endPose = evalSwingPlane(GS_WIDE_PLANE, 1.56, 0.22, -0.04);
  const rootPos = new THREE.Vector3(0, 0, 0);
  let pose = ready;
  let bodyYaw = -0.26;
  let bodyPitch = 0.05;
  let bodyRoll = 0;
  let squash = 1.0;
  let phase = '低势蓄扫';
  let phaseKey: KinematicFrame['phaseKey'] = 'wind';

  if (t < 0.34) {
    const u = easeWindup(t / 0.34);
    pose = blendWeaponPolar(ready, startPose, u, 0.48);
    bodyYaw = lerp(-0.26, -0.78, u);
    bodyPitch = lerp(0.05, 0.14, u);
    bodyRoll = lerp(0, -0.14, u);
    squash = lerp(1.0, 0.88, u);
  } else if (t < 0.52) {
    const u = easeSlashWhip((t - 0.34) / 0.18);
    const angle = lerp(-1.62, 1.56, u);
    const wrist = lerp(-0.32, 0.22, u);
    pose = evalSwingPlane(GS_WIDE_PLANE, angle, wrist, lerp(0.08, -0.04, u));
    rootPos.z = lerp(0, 0.50, u);
    bodyYaw = lerp(-0.78, 0.92, u);
    bodyPitch = lerp(0.14, 0.22, u);
    bodyRoll = lerp(-0.14, 0.16, u);
    squash = smoothSquashArc(0.88, 0.85, 0.96, u);
    phase = '断岳低扫';
    phaseKey = 'slash';
  } else if (t < 0.72) {
    pose = endPose;
    rootPos.z = 0.50;
    bodyYaw = 0.92;
    bodyPitch = 0.18;
    bodyRoll = 0.14;
    squash = 0.96;
    phase = '过冲定锋';
    phaseKey = 'hold';
  } else {
    const u = easeInOutCubic((t - 0.72) / 0.24);
    pose = blendWeaponPolar(endPose, ready, u, 0.50);
    rootPos.z = lerp(0.50, 0.40, u);
    bodyYaw = lerp(0.92, -0.26, u);
    bodyPitch = lerp(0.18, 0.05, u);
    bodyRoll = lerp(0.14, 0, u);
    squash = lerp(0.96, 1.0, u);
    phase = '收剑归位';
    phaseKey = 'rec';
  }

  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll,
    squash,
    bladeMatrix: composeAxisYMatrix(pose, rootPos, 0),
    sheathMatrix: IDENTITY_SHEATH.clone(),
    phase,
    phaseKey,
    slashActive: phaseKey === 'slash',
  };
}

// ============================================================================
// 2. 刺剑（带鞘）(rapier.glb): Blade y ∈ [-0.316, 1.19], Sheath y ∈ [0, 1.235]
// ============================================================================
function rapierReadyBlade(breath = 0): HandPose {
  return dirEdgeToPose(
    [-0.30, 0.78 + breath * 0.012, 0.42],
    [0.10, 0.20 + breath * 0.02, 0.97],
    [0.92, -0.35, -0.08],
  );
}

function rapierHipSheathMatrix(rootPos: THREE.Vector3, bodyYaw: number, bodyPitch = 0.04): THREE.Matrix4 {
  const m = new THREE.Matrix4()
    .makeTranslation(rootPos.x, rootPos.y, rootPos.z)
    .multiply(new THREE.Matrix4().makeRotationY(bodyYaw))
    .multiply(new THREE.Matrix4().makeRotationX(bodyPitch))
    .multiply(new THREE.Matrix4().makeTranslation(0.35, 0.46, -0.06))
    .multiply(new THREE.Matrix4().makeRotationY(0.24 - bodyYaw * 0.12))
    .multiply(new THREE.Matrix4().makeRotationX(-2.12))
    .multiply(new THREE.Matrix4().makeRotationZ(-0.20));
  return m;
}

export const RAPIER_MOVESET: KinematicMoveSpec[] = [
  {
    id: 'rapier_idle',
    name: '礼仪持剑待机',
    subtitle: '极高先机剑姿 · 独立细鞘垂腰',
    weaponKey: 'rapier',
    dur: 2.0,
    segments: [{ len: 2.0, key: 'rec' }],
    slashWindows: [],
    hitWindows: [],
    echoAt: 0.5,
    echoColorHex: '#A5F3FC',
    evalFrame: (t) => {
      const b = Math.sin((t / 2.0) * Math.PI * 2);
      const rootPos = new THREE.Vector3(0, 0, 0);
      const bodyYaw = -0.32 + b * 0.02;
      const bodyPitch = 0.04 + b * 0.01;
      return {
        rootPos,
        bodyYaw,
        bodyPitch,
        bodyRoll: 0,
        squash: 1.0 + b * 0.01,
        bladeMatrix: composeAxisYMatrix(rapierReadyBlade(b), rootPos, 0),
        sheathMatrix: rapierHipSheathMatrix(rootPos, bodyYaw, bodyPitch),
        phase: '刺剑戒备',
        phaseKey: 'rec',
        slashActive: false,
      };
    },
  },
  {
    id: 'rapier_feint_jab',
    name: '点刺试探',
    subtitle: '0.11s 超快先机点刺 · 微幅拨偏防线且窄地绝不弹刀',
    weaponKey: 'rapier',
    dur: 0.37,
    segments: [
      { len: 0.11, key: 'wind' },
      { len: 0.10, key: 'slash' },
      { len: 0.16, key: 'rec' },
    ],
    slashWindows: [],
    hitWindows: [
      {
        id: 'rapier_jab_hw',
        tStart: 0.11,
        tEnd: 0.21,
        geometry: { shape: 'capsule_sweep', frame: 'actor_facing', minReach: 0.35, maxReach: 2.35, width: 0.24, verticalPlane: 'mid', checkWallClank: false },
        sweetSpot: { idealMin: 1.25, idealMax: 2.35, sweetBonus: 1.12, innerEfficiency: 0.78 },
        math: {
          domainLayer: 'momentum',
          damage: 14,
          poiseDamage: 8,
          guardDamage: 16,
          dynamics: { impulse: 0.25, penetration: 0.48, initiative: 0.94, guardBreakBias: 0.15 },
          shaping: { balanceDelta: -0.15, forceRetreat: 0.2, pushAngleRad: 0, guardDisrupt: 0.25 },
          sensitivity: { balanceDeficit: 0.3, freedomDeficit: 0.2, guardExposure: 0.6, recoveryWindow: 0.8, prepAbsence: 0.3, cognitiveDisrupt: 0.45 },
        },
      },
    ],
    echoAt: 0.18,
    echoColorHex: '#7DD3FC',
    evalFrame: (t) => {
      const ready = rapierReadyBlade(0);
      const coil = dirEdgeToPose([-0.34, 0.76, 0.14], [0.06, 0.10, 0.99], [0.95, -0.25, -0.05]);
      const poke = dirEdgeToPose([-0.08, 0.84, 0.80], [0.02, 0.04, 1.00], [0.98, 0.0, 0.0]);
      const rootPos = new THREE.Vector3(0, 0, 0);
      let pose = ready;
      let bodyYaw = -0.32;
      let bodyPitch = 0.04;
      let phase = '点刺蓄势';
      let phaseKey: KinematicFrame['phaseKey'] = 'wind';
      let thrustLance: KinematicFrame['thrustLance'];

      if (t < 0.11) {
        const u = easeWindup(t / 0.11);
        pose = blendWeaponPolar(ready, coil, u, 0.32);
        bodyYaw = lerp(-0.32, -0.45, u);
      } else if (t < 0.21) {
        const u = easeOutCubic((t - 0.11) / 0.10);
        pose = blendWeaponPolar(coil, poke, u, 0.28);
        rootPos.z = lerp(0, 0.28, u);
        bodyYaw = lerp(-0.45, -0.20, u);
        bodyPitch = lerp(0.04, 0.16, u);
        phase = '针锋快刺';
        phaseKey = 'slash';
        thrustLance = {
          origin: new THREE.Vector3(-0.06, 0.86, rootPos.z + 0.95),
          dir: new THREE.Vector3(0.02, 0.04, 1).normalize(),
          length: 1.55,
          progress: u,
          decay: Math.max(0, u - 0.5) * 1.4,
        };
      } else {
        const u = easeInOutCubic((t - 0.21) / 0.16);
        pose = blendWeaponPolar(poke, ready, u, 0.32);
        rootPos.z = lerp(0.28, 0.20, u);
        bodyYaw = lerp(-0.20, -0.32, u);
        bodyPitch = lerp(0.16, 0.04, u);
        phase = '回撤归位';
        phaseKey = 'rec';
      }
      return {
        rootPos,
        bodyYaw,
        bodyPitch,
        bodyRoll: 0,
        squash: 1.0,
        bladeMatrix: composeAxisYMatrix(pose, rootPos, 0),
        sheathMatrix: rapierHipSheathMatrix(rootPos, bodyYaw, bodyPitch),
        phase,
        phaseKey,
        slashActive: phaseKey === 'slash',
        thrustLance,
      };
    },
  },
  {
    id: 'rapier_sheath_parry',
    name: '剑鞘偏转拨挡',
    subtitle: '左手独立剑鞘极速横拨 · 授予「鞘拨反刺先机」',
    weaponKey: 'rapier',
    dur: 0.47,
    segments: [
      { len: 0.06, key: 'wind' },
      { len: 0.28, key: 'slash' },
      { len: 0.13, key: 'rec' },
    ],
    slashWindows: [
      {
        start: 0,
        tWind: 0.04,
        tSlash: 0.20,
        tHold: 0.32,
        trailSpan: 0.18,
        power: 0.95,
        arcInBase: 0.10,
        arcOutExt: 1.18,
        palette: 'sheath_gold',
        source: 'sheath',
        hueSlot: 'slash_offhand',
        sampleMatrix: (ts) => evalRapierParry(ts).sheathMatrix,
      },
    ],
    hitWindows: [],
    echoAt: 0.16,
    echoColorHex: '#FDE047',
    evalFrame: (t) => evalRapierParry(t),
  },
  {
    id: 'rapier_heart_lunge',
    name: '贯心长突刺',
    subtitle: '1.75m 爆发突进 × 3.0m 超高穿透白金光枪穿心',
    weaponKey: 'rapier',
    dur: 0.66,
    segments: [
      { len: 0.15, key: 'wind' },
      { len: 0.12, key: 'slash' },
      { len: 0.13, key: 'hold' },
      { len: 0.26, key: 'rec' },
    ],
    slashWindows: [],
    hitWindows: [
      {
        id: 'rapier_lunge_hw',
        tStart: 0.15,
        tEnd: 0.27,
        geometry: { shape: 'capsule_sweep', frame: 'actor_facing', minReach: 0.35, maxReach: 3.0, width: 0.28, verticalPlane: 'mid', checkWallClank: false },
        sweetSpot: { idealMin: 1.45, idealMax: 2.95, sweetBonus: 1.24, innerEfficiency: 0.72 },
        math: {
          domainLayer: 'momentum',
          damage: 32,
          poiseDamage: 16,
          guardDamage: 32,
          dynamics: { impulse: 0.48, penetration: 0.95, initiative: 0.9, guardBreakBias: 0.35 },
          shaping: { balanceDelta: -0.28, forceRetreat: 0.6, pushAngleRad: 0 },
          sensitivity: { balanceDeficit: 0.85, freedomDeficit: 0.75, guardExposure: 1.15, recoveryWindow: 1.1, prepAbsence: 0.85, cognitiveDisrupt: 0.85 },
        },
      },
    ],
    echoAt: 0.25,
    echoColorHex: '#E0F2FE',
    evalFrame: (t) => evalRapierHeartLunge(t),
  },
];

function evalRapierParry(t: number): KinematicFrame {
  const rootPos = new THREE.Vector3(0, 0, 0);
  const ready = rapierReadyBlade(0);
  const bladeGuard = dirEdgeToPose([-0.42, 0.72, 0.12], [-0.45, 0.55, 0.70], [0.8, 0.4, 0.4]);
  const hipSheath = new THREE.Matrix4()
    .makeTranslation(0.35, 0.46, -0.06)
    .multiply(new THREE.Matrix4().makeRotationY(0.24))
    .multiply(new THREE.Matrix4().makeRotationX(-2.12))
    .multiply(new THREE.Matrix4().makeRotationZ(-0.20));
  const parrySheath = new THREE.Matrix4()
    .makeTranslation(-0.18, 0.76, 0.52)
    .multiply(new THREE.Matrix4().makeRotationY(-0.92))
    .multiply(new THREE.Matrix4().makeRotationX(-0.95))
    .multiply(new THREE.Matrix4().makeRotationZ(0.35));

  const u = t < 0.08 ? easeOutCubic(t / 0.08) : t < 0.34 ? 1 : 1 - easeInOutCubic((t - 0.34) / 0.13);
  const bodyYaw = lerp(-0.32, 0.26, u);
  const bodyPitch = lerp(0.04, 0.12, u);
  const bladePose = blendWeaponPolar(ready, bladeGuard, u, 0.35);

  const q0 = new THREE.Quaternion().setFromRotationMatrix(hipSheath);
  const q1 = new THREE.Quaternion().setFromRotationMatrix(parrySheath);
  const p0 = new THREE.Vector3().setFromMatrixPosition(hipSheath);
  const p1 = new THREE.Vector3().setFromMatrixPosition(parrySheath);
  const sheathMatrix = new THREE.Matrix4().compose(
    p0.lerp(p1, u),
    q0.slerp(q1, u),
    new THREE.Vector3(1, 1, 1),
  );

  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll: 0,
    squash: lerp(1.0, 0.91, u),
    bladeMatrix: composeAxisYMatrix(bladePose, rootPos, 0),
    sheathMatrix,
    phase: t < 0.34 ? '剑鞘偏转架招' : '收鞘归位',
    phaseKey: t < 0.06 ? 'wind' : t < 0.34 ? 'slash' : 'rec',
    slashActive: t >= 0.06 && t < 0.34,
    celStarGlints: t >= 0.08 && t <= 0.28 ? [{ pos: new THREE.Vector3(0.05, 0.92, 0.56), size: 0.28, colorHex: '#FDE047' }] : undefined,
  };
}

function evalRapierHeartLunge(t: number): KinematicFrame {
  const ready = rapierReadyBlade(0);
  const coil = dirEdgeToPose([-0.36, 0.72, -0.18], [0.05, 0.08, 0.99], [0.98, -0.15, 0]);
  const thrust = dirEdgeToPose([-0.04, 0.84, 0.88], [0.0, 0.02, 1.0], [1, 0, 0]);
  const rootPos = new THREE.Vector3(0, 0, 0);
  let pose = ready;
  let bodyYaw = -0.32;
  let bodyPitch = 0.04;
  let squash = 1.0;
  let phase = '深蹲蓄刺';
  let phaseKey: KinematicFrame['phaseKey'] = 'wind';
  let chargeGlint: KinematicFrame['chargeGlint'];
  let thrustLance: KinematicFrame['thrustLance'];
  let impactShock: KinematicFrame['impactShock'];

  if (t < 0.15) {
    const u = easeWindup(t / 0.15);
    pose = blendWeaponPolar(ready, coil, u, 0.36);
    rootPos.z = lerp(0, -0.18, u);
    bodyYaw = lerp(-0.32, -0.58, u);
    bodyPitch = lerp(0.04, 0.16, u);
    squash = lerp(1.0, 0.84, u);
    chargeGlint = { pos: new THREE.Vector3(-0.34, 0.78, 0.40), intensity: u, colorHex: '#E0F2FE' };
  } else if (t < 0.27) {
    const u = easeSlashWhip((t - 0.15) / 0.12);
    pose = blendWeaponPolar(coil, thrust, u, 0.28);
    rootPos.z = lerp(-0.18, 1.75, u);
    bodyYaw = lerp(-0.58, -0.16, u);
    bodyPitch = lerp(0.16, 0.30, u);
    squash = lerp(0.84, 1.10, u);
    phase = '贯心长突刺';
    phaseKey = 'slash';
    thrustLance = {
      origin: new THREE.Vector3(-0.02, 0.85, rootPos.z + 0.92),
      dir: new THREE.Vector3(0, 0.02, 1).normalize(),
      length: 2.55,
      progress: u,
      decay: 0,
    };
  } else if (t < 0.40) {
    const u = (t - 0.27) / 0.13;
    pose = thrust;
    rootPos.z = 1.75;
    bodyYaw = -0.16;
    bodyPitch = lerp(0.30, 0.18, u);
    squash = lerp(1.10, 0.96, u);
    phase = '贯心残心';
    phaseKey = 'hold';
    thrustLance = {
      origin: new THREE.Vector3(-0.02, 0.85, rootPos.z + 0.92),
      dir: new THREE.Vector3(0, 0.02, 1).normalize(),
      length: 2.55,
      progress: 1,
      decay: u,
    };
    impactShock = { pos: new THREE.Vector3(0, 0.04, rootPos.z + 1.45), progress: u, colorHex: '#BAE6FD', maxRadius: 1.65 };
  } else {
    const u = easeInOutCubic((t - 0.40) / 0.26);
    pose = blendWeaponPolar(thrust, ready, u, 0.35);
    rootPos.z = lerp(1.75, 1.45, u);
    bodyYaw = lerp(-0.16, -0.32, u);
    bodyPitch = lerp(0.18, 0.04, u);
    squash = lerp(0.96, 1.0, u);
    phase = '收剑回正';
    phaseKey = 'rec';
  }

  return {
    rootPos,
    bodyYaw,
    bodyPitch,
    bodyRoll: 0,
    squash,
    bladeMatrix: composeAxisYMatrix(pose, rootPos, 0),
    sheathMatrix: rapierHipSheathMatrix(rootPos, bodyYaw, bodyPitch),
    phase,
    phaseKey,
    slashActive: phaseKey === 'slash',
    chargeGlint,
    thrustLance,
    impactShock,
  };
}

// ============================================================================
// 3. 手枪 (pistol.glb): x ∈ [-0.181, 0.213], y ∈ [-0.24, 0.094], 原生 +X
// ============================================================================
function pistolReadyPose(breath = 0): HandPose {
  return dirEdgeToPose(
    [-0.32, 0.86 + breath * 0.014, 0.42],
    [0.04, 0.02 + breath * 0.01, 0.999],
    [0, -1, 0],
  );
}

export const PISTOL_MOVESET: KinematicMoveSpec[] = [
  {
    id: 'pistol_idle',
    name: '战术点射戒备',
    subtitle: '高机动单手据枪待机 · 0.35m 战术半自动手枪',
    weaponKey: 'pistol',
    dur: 2.0,
    segments: [{ len: 2.0, key: 'rec' }],
    slashWindows: [],
    hitWindows: [],
    echoAt: 0.5,
    echoColorHex: '#38BDF8',
    evalFrame: (t) => {
      const b = Math.sin((t / 2.0) * Math.PI * 2);
      const rootPos = new THREE.Vector3(0, 0, 0);
      return {
        rootPos,
        bodyYaw: -0.22 + b * 0.02,
        bodyPitch: 0.04 + b * 0.01,
        bodyRoll: 0,
        squash: 1.0 + b * 0.01,
        bladeMatrix: composeAxisXMatrix(pistolReadyPose(b), rootPos, 0),
        sheathMatrix: IDENTITY_SHEATH.clone(),
        phase: '手枪戒备',
        phaseKey: 'rec',
        slashActive: false,
      };
    },
  },
  {
    id: 'pistol_snap_shot',
    name: '快拔点射',
    subtitle: '0.10s 极速快拔点射 · 9.5m 高机动中远距打断',
    weaponKey: 'pistol',
    dur: 0.36,
    segments: [
      { len: 0.10, key: 'wind' },
      { len: 0.08, key: 'slash' },
      { len: 0.18, key: 'rec' },
    ],
    slashWindows: [],
    hitWindows: [
      {
        id: 'pistol_snap_hw',
        tStart: 0.10,
        tEnd: 0.16,
        geometry: { shape: 'projectile', frame: 'actor_facing', minReach: 0.5, maxReach: 9.5, verticalPlane: 'mid', checkWallClank: false },
        sweetSpot: { idealMin: 2.5, idealMax: 8.5, sweetBonus: 1.08, innerEfficiency: 0.65 },
        math: {
          domainLayer: 'momentum',
          damage: 18,
          poiseDamage: 10,
          guardDamage: 18,
          dynamics: { impulse: 0.35, penetration: 0.65, initiative: 0.95, guardBreakBias: 0.2 },
          shaping: { balanceDelta: -0.28, forceRetreat: 0.25, pushAngleRad: 0, guardDisrupt: 0.55 },
          sensitivity: { balanceDeficit: 0.6, freedomDeficit: 0.75, guardExposure: 0.85, recoveryWindow: 0.95, prepAbsence: 0.65, cognitiveDisrupt: 0.55 },
        },
      },
    ],
    echoAt: 0.13,
    echoColorHex: '#38F2FF',
    evalFrame: (t) => {
      const ready = pistolReadyPose(0);
      const aimPose = dirEdgeToPose([-0.24, 0.90, 0.52], [0.02, 0.04, 1.0], [0, -1, 0]);
      const recoilPose = dirEdgeToPose([-0.25, 0.95, 0.44], [0.02, 0.28, 0.96], [0, -0.96, 0.28]);
      const rootPos = new THREE.Vector3(0, 0, 0);
      let pose = ready;
      let muzzleShotBeam: KinematicFrame['muzzleShotBeam'];
      let celStarGlints: KinematicFrame['celStarGlints'];
      let phase = '快拔瞄准';
      let phaseKey: KinematicFrame['phaseKey'] = 'wind';

      if (t < 0.10) {
        pose = blendWeaponPolar(ready, aimPose, easeOutCubic(t / 0.10), 0.26);
      } else if (t < 0.18) {
        const u = clamp01((t - 0.10) / 0.08);
        pose = blendWeaponPolar(aimPose, recoilPose, Math.sin(u * Math.PI), 0.2);
        phase = '点射开火';
        phaseKey = 'slash';
        muzzleShotBeam = {
          origin: new THREE.Vector3(-0.24, 0.92, 0.74),
          dir: new THREE.Vector3(0.02, 0.04, 1).normalize(),
          length: 8.0,
          width: 0.14,
          progress: u,
          colorHex: '#38F2FF',
          coreHex: '#FFFFFF',
        };
        celStarGlints = [{ pos: new THREE.Vector3(-0.24, 0.92, 0.74), size: 0.34 * (1 - u * 0.6), colorHex: '#38F2FF' }];
      } else {
        pose = blendWeaponPolar(aimPose, ready, easeInOutCubic((t - 0.18) / 0.18), 0.26);
        phase = '回正戒备';
        phaseKey = 'rec';
      }
      return {
        rootPos,
        bodyYaw: -0.22,
        bodyPitch: t >= 0.10 && t < 0.18 ? -0.05 : 0.04,
        bodyRoll: 0,
        squash: 1.0,
        bladeMatrix: composeAxisXMatrix(pose, rootPos, 0),
        sheathMatrix: IDENTITY_SHEATH.clone(),
        phase,
        phaseKey,
        slashActive: phaseKey === 'slash',
        muzzleShotBeam,
        celStarGlints,
      };
    },
  },
  {
    id: 'pistol_fan_suppress',
    name: '压制连射',
    subtitle: '横移双发连射 · 强迫退路封锁与防线偏转',
    weaponKey: 'pistol',
    dur: 0.63,
    segments: [
      { len: 0.15, key: 'wind' },
      { len: 0.18, key: 'slash' },
      { len: 0.30, key: 'rec' },
    ],
    slashWindows: [],
    hitWindows: [
      {
        id: 'pistol_fan_hw',
        tStart: 0.15,
        tEnd: 0.33,
        geometry: { shape: 'projectile', frame: 'actor_facing', minReach: 0.5, maxReach: 8.5, verticalPlane: 'mid', checkWallClank: false },
        sweetSpot: { idealMin: 2.5, idealMax: 8.0, sweetBonus: 1.12, innerEfficiency: 0.65 },
        math: {
          domainLayer: 'momentum',
          damage: 26,
          poiseDamage: 16,
          guardDamage: 28,
          dynamics: { impulse: 0.62, penetration: 0.72, initiative: 0.88, guardBreakBias: 0.3 },
          shaping: { balanceDelta: -0.44, forceRetreat: 1.3, pushAngleRad: 0, guardDisrupt: 0.75 },
          sensitivity: { balanceDeficit: 0.85, freedomDeficit: 0.95, guardExposure: 0.85, recoveryWindow: 0.8, prepAbsence: 0.7, cognitiveDisrupt: 0.5 },
        },
      },
    ],
    echoAt: 0.24,
    echoColorHex: '#FF8C32',
    evalFrame: (t) => {
      const ready = pistolReadyPose(0);
      const aimPose = dirEdgeToPose([-0.26, 0.88, 0.50], [0.02, 0.02, 1.0], [0.35, -0.94, 0]);
      const rootPos = new THREE.Vector3(lerp(0, 0.42, clamp01(t / 0.45)), 0, 0);
      let pose = ready;
      let muzzleShotBeam: KinematicFrame['muzzleShotBeam'];
      let celStarGlints: KinematicFrame['celStarGlints'];
      let phase = '侧移据枪';
      let phaseKey: KinematicFrame['phaseKey'] = 'wind';

      if (t < 0.15) {
        pose = blendWeaponPolar(ready, aimPose, easeOutCubic(t / 0.15), 0.28);
      } else if (t < 0.33) {
        const local = t - 0.15;
        const shotIdx = local < 0.09 ? 0 : 1;
        const u = (local - shotIdx * 0.09) / 0.09;
        const kick = Math.sin(u * Math.PI) * 0.22;
        pose = dirEdgeToPose([-0.26, 0.88 + kick * 0.14, 0.50 - kick * 0.18], [0.02, 0.02 + kick, 1.0], [0.35, -0.94, 0]);
        phase = shotIdx === 0 ? '压制连射 · 第1发' : '压制连射 · 第2发';
        phaseKey = 'slash';
        const col = shotIdx === 0 ? '#FF8C32' : '#38F2FF';
        muzzleShotBeam = {
          origin: new THREE.Vector3(rootPos.x - 0.26, 0.90, 0.72),
          dir: new THREE.Vector3((shotIdx === 0 ? -0.04 : 0.05), 0.02, 1).normalize(),
          length: 7.8,
          width: 0.16,
          progress: u,
          colorHex: col,
          coreHex: '#FFFBEB',
        };
        celStarGlints = [{ pos: new THREE.Vector3(rootPos.x - 0.26, 0.90, 0.72), size: 0.38 * (1 - u * 0.5), colorHex: col }];
      } else {
        pose = blendWeaponPolar(aimPose, ready, easeInOutCubic((t - 0.33) / 0.30), 0.28);
        phase = '连射收势';
        phaseKey = 'rec';
      }

      return {
        rootPos,
        bodyYaw: -0.20,
        bodyPitch: 0.04,
        bodyRoll: t < 0.36 ? -0.14 : lerp(-0.14, 0, (t - 0.36) / 0.27),
        squash: 1.0,
        bladeMatrix: composeAxisXMatrix(pose, rootPos, 0),
        sheathMatrix: IDENTITY_SHEATH.clone(),
        phase,
        phaseKey,
        slashActive: phaseKey === 'slash',
        muzzleShotBeam,
        celStarGlints,
      };
    },
  },
  {
    id: 'pistol_reload',
    name: '退步换弹',
    subtitle: '后撤 1.3m 脱离近压并战术装填弹匣',
    weaponKey: 'pistol',
    dur: 0.52,
    segments: [
      { len: 0.20, key: 'wind' },
      { len: 0.12, key: 'hold' },
      { len: 0.20, key: 'rec' },
    ],
    slashWindows: [],
    hitWindows: [],
    echoAt: 0.26,
    echoColorHex: '#5BE6FF',
    evalFrame: (t) => {
      const ready = pistolReadyPose(0);
      const tilt = dirEdgeToPose([-0.22, 0.76, 0.32], [-0.45, 0.65, 0.60], [0.75, -0.55, 0.35]);
      const rootPos = new THREE.Vector3(0, 0, lerp(0, -1.10, easeOutCubic(clamp01(t / 0.38))));
      const u = t < 0.20 ? easeOutCubic(t / 0.20) : t < 0.32 ? 1 : 1 - easeInOutCubic((t - 0.32) / 0.20);
      const pose = blendWeaponPolar(ready, tilt, u, 0.26);
      const glint = t >= 0.20 && t <= 0.34 ? [{ pos: new THREE.Vector3(-0.22, 0.74, rootPos.z + 0.35), size: 0.28, colorHex: '#5BE6FF' }] : undefined;
      return {
        rootPos,
        bodyYaw: lerp(-0.22, 0.15, u),
        bodyPitch: lerp(0.04, -0.10, u),
        bodyRoll: 0,
        squash: lerp(1.0, 0.92, u),
        bladeMatrix: composeAxisXMatrix(pose, rootPos, 0),
        sheathMatrix: IDENTITY_SHEATH.clone(),
        phase: t < 0.20 ? '退步退匣' : t < 0.32 ? '拍匣锁紧' : '上膛回正',
        phaseKey: t < 0.20 ? 'wind' : t < 0.32 ? 'hold' : 'rec',
        slashActive: false,
        celStarGlints: glint,
      };
    },
  },
];

// ============================================================================
// 4. 长弓 (longbow.glb): x ∈ [-0.181, 0.897], y ∈ [-0.852, 0.852], 原生 +X
// ============================================================================
function bowReadyPose(breath = 0): HandPose {
  return dirEdgeToPose(
    [0.36, 0.96 + breath * 0.015, 0.36],
    [-0.18, -0.10 + breath * 0.02, 0.97],
    [0.62, -0.78, 0.06],
  );
}

export const LONGBOW_MOVESET: KinematicMoveSpec[] = [
  {
    id: 'bow_idle',
    name: '游走持弓戒备',
    subtitle: '1.60m 复合长弓侧倾携行 · 随时半身转体开弓',
    weaponKey: 'longbow',
    dur: 2.2,
    segments: [{ len: 2.2, key: 'rec' }],
    slashWindows: [],
    hitWindows: [],
    echoAt: 0.6,
    echoColorHex: '#5CE6FF',
    evalFrame: (t) => {
      const b = Math.sin((t / 2.2) * Math.PI * 2);
      const rootPos = new THREE.Vector3(0, 0, 0);
      return {
        rootPos,
        bodyYaw: 0.32 + b * 0.02,
        bodyPitch: 0.04 + b * 0.01,
        bodyRoll: 0,
        squash: 1.0 + b * 0.01,
        bladeMatrix: composeAxisXMatrix(bowReadyPose(b), rootPos, 0),
        sheathMatrix: IDENTITY_SHEATH.clone(),
        phase: '持弓游走',
        phaseKey: 'rec',
        slashActive: false,
      };
    },
  },
  {
    id: 'bow_draw',
    name: '张弓满弦',
    subtitle: '转体立弓蓄势 · 授予 6.0s「满弦蓄势」预备与脉冲充能',
    weaponKey: 'longbow',
    dur: 0.42,
    segments: [
      { len: 0.18, key: 'wind' },
      { len: 0.14, key: 'hold' },
      { len: 0.10, key: 'rec' },
    ],
    slashWindows: [],
    hitWindows: [],
    echoAt: 0.26,
    echoColorHex: '#67E8F9',
    evalFrame: (t) => {
      const ready = bowReadyPose(0);
      const drawn = dirEdgeToPose([0.30, 1.02, 0.44], [-0.08, 0.04, 0.996], [0.22, -0.975, 0.02]);
      const u = t < 0.20 ? easeOutCubic(t / 0.20) : 1;
      const rootPos = new THREE.Vector3(0, 0, 0);
      const pose = blendWeaponPolar(ready, drawn, u, 0.32);
      return {
        rootPos,
        bodyYaw: lerp(0.32, 0.68, u),
        bodyPitch: lerp(0.04, 0.06, u),
        bodyRoll: 0,
        squash: lerp(1.0, 0.93, u),
        bladeMatrix: composeAxisXMatrix(pose, rootPos, 0),
        sheathMatrix: IDENTITY_SHEATH.clone(),
        phase: t < 0.20 ? '抬弓拉弦' : '满弦蓄势',
        phaseKey: t < 0.20 ? 'wind' : 'hold',
        slashActive: false,
        bladeEnergy: u * 0.85,
        energyColorHex: '#5CE6FF',
        chargeGlint: u > 0.4 ? { pos: new THREE.Vector3(0.24, 1.06, 0.98), intensity: u, colorHex: '#5CE6FF' } : undefined,
      };
    },
  },
  {
    id: 'bow_pinning_arrow',
    name: '逼位重箭',
    subtitle: '14.0m 超远穿透矢 · 强迫防线偏转 1.15 rad 并封锁空间自由度',
    weaponKey: 'longbow',
    dur: 0.56,
    segments: [
      { len: 0.18, key: 'wind' },
      { len: 0.10, key: 'slash' },
      { len: 0.28, key: 'rec' },
    ],
    slashWindows: [],
    hitWindows: [
      {
        id: 'bow_pinning_hw',
        tStart: 0.18,
        tEnd: 0.28,
        geometry: { shape: 'projectile', frame: 'actor_facing', minReach: 1.0, maxReach: 14.0, verticalPlane: 'mid', checkWallClank: false },
        sweetSpot: { idealMin: 4.5, idealMax: 13.0, sweetBonus: 1.18, innerEfficiency: 0.45 },
        math: {
          domainLayer: 'momentum',
          damage: 34,
          poiseDamage: 18,
          guardDamage: 42,
          dynamics: { impulse: 0.76, penetration: 0.82, initiative: 0.84, guardBreakBias: 0.35 },
          shaping: { balanceDelta: -0.42, forceRetreat: 1.2, pushAngleRad: 0, guardDisrupt: 1.15 },
          sensitivity: { balanceDeficit: 0.85, freedomDeficit: 1.0, guardExposure: 0.95, recoveryWindow: 0.85, prepAbsence: 0.8, cognitiveDisrupt: 0.6 },
        },
      },
    ],
    echoAt: 0.22,
    echoColorHex: '#5CE6FF',
    evalFrame: (t) => {
      const ready = bowReadyPose(0);
      const drawn = dirEdgeToPose([0.30, 1.02, 0.44], [-0.08, 0.04, 0.996], [0.22, -0.975, 0.02]);
      const release = dirEdgeToPose([0.32, 1.02, 0.48], [-0.04, 0.06, 0.997], [0.26, -0.965, 0.02]);
      const rootPos = new THREE.Vector3(0, 0, 0);
      let pose = ready;
      let bodyYaw = 0.68;
      let bladeEnergy = 0;
      let muzzleShotBeam: KinematicFrame['muzzleShotBeam'];
      let celStarGlints: KinematicFrame['celStarGlints'];
      let impactShock: KinematicFrame['impactShock'];
      let phase = '凝瞄满弦';
      let phaseKey: KinematicFrame['phaseKey'] = 'wind';

      if (t < 0.18) {
        const u = easeWindup(t / 0.18);
        pose = blendWeaponPolar(ready, drawn, u, 0.30);
        bodyYaw = lerp(0.32, 0.68, u);
        bladeEnergy = u;
        celStarGlints = [{ pos: new THREE.Vector3(0.24, 1.06, 1.02), size: 0.26 * u, colorHex: '#5CE6FF' }];
      } else if (t < 0.28) {
        const u = clamp01((t - 0.18) / 0.10);
        pose = blendWeaponPolar(drawn, release, easeOutCubic(u), 0.20);
        rootPos.z = lerp(0, -0.18, u);
        bladeEnergy = 1 - u * 0.5;
        phase = '重箭破空';
        phaseKey = 'slash';
        muzzleShotBeam = {
          origin: new THREE.Vector3(0.24, 1.06, rootPos.z + 0.95),
          dir: new THREE.Vector3(-0.04, 0.03, 1).normalize(),
          length: 11.5,
          width: 0.22,
          progress: u,
          colorHex: '#5CE6FF',
          coreHex: '#FFFFFF',
        };
        impactShock = { pos: new THREE.Vector3(0.18, 0.04, rootPos.z + 0.85), progress: u, colorHex: '#5CE6FF', maxRadius: 1.55 };
        celStarGlints = [{ pos: new THREE.Vector3(0.24, 1.06, rootPos.z + 1.02), size: 0.44 * (1 - u * 0.5), colorHex: '#FFFFFF' }];
      } else {
        const u = easeInOutCubic((t - 0.28) / 0.28);
        pose = blendWeaponPolar(release, ready, u, 0.30);
        rootPos.z = lerp(-0.18, -0.12, u);
        bodyYaw = lerp(0.68, 0.32, u);
        phase = '余振收弓';
        phaseKey = 'rec';
      }

      return {
        rootPos,
        bodyYaw,
        bodyPitch: 0.04,
        bodyRoll: 0,
        squash: t >= 0.18 && t < 0.28 ? 0.93 : 1.0,
        bladeMatrix: composeAxisXMatrix(pose, rootPos, 0),
        sheathMatrix: IDENTITY_SHEATH.clone(),
        phase,
        phaseKey,
        slashActive: phaseKey === 'slash',
        bladeEnergy,
        energyColorHex: '#5CE6FF',
        muzzleShotBeam,
        celStarGlints,
        impactShock,
      };
    },
  },
];

export const ALL_WEAPON_MOVESETS: Record<string, KinematicMoveSpec[]> = {
  one_handed_sword: ONE_HANDED_SWORD_MOVESET,
  ejector_katana: EJECTOR_KATANA_MOVESET,
  scythe: SCYTHE_MOVESET,
  gunblade: GUNBLADE_MOVESET,
  greatsword: GREATSWORD_MOVESET,
  rapier: RAPIER_MOVESET,
  pistol: PISTOL_MOVESET,
  longbow: LONGBOW_MOVESET,
};
