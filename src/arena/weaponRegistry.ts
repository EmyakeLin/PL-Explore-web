/**
 * 统一武器实战模组注册表（严格无角色硬编码 + 通用黑板状态机）
 *
 * 每把武器自行声明：
 * - initialWeaponState（如机关鞘弹射刀的 { sheathed: false, bashStep: 0 }）
 * - 左键普攻（lightCombo）/ 右键特攻（resolveSpecialMove）/ Q 战技（resolveSkillMove）/ E 终结技（resolveUltimateMove）
 * 战斗引擎、AI、3D 渲染器与 Canvas HUD 均只消费通用接口，零角色特判。
 */

import * as THREE from 'three';
import {
  EJECTOR_KATANA_MOVESET,
  evalKatanaHipSheathMatrix,
  evalKatanaReadyBlade,
} from '../render/ejectorKatanaMoveset.js';
import { SCYTHE_MOVESET, evalScytheLocomotion } from '../render/scytheMoveset.js';
import { GUNBLADE_MOVESET, evalGunbladeLocomotion } from '../render/gunbladeMoveset.js';
import {
  basisToQuaternion,
  blendWeaponPolar,
  clamp01,
  lerp,
  resolveEffectiveHitWindowSpan,
  type HandPose,
  type KinematicFrame,
  type KinematicMoveSpec,
} from '../render/swingRig.js';
import type { CombatMoveDef, WeaponCombatKit } from './types.js';
import { getPackAsCombatKit, listWeaponPacks } from '../weapons/loader.js';
import { packToCombatKit } from '../weapons/types.js';
import { BACKLOG_COMBAT_KITS } from './backlogCombatKits.js';
import { getCreatureKit } from './creatureKits.js';

const BLADE_GRIP_Y = 0.15;

function composeMatrix(quat: THREE.Quaternion, pos: THREE.Vector3, offsetY: number): THREE.Matrix4 {
  const m = new THREE.Matrix4().compose(pos, quat, new THREE.Vector3(1, 1, 1));
  if (offsetY !== 0) m.multiply(new THREE.Matrix4().makeTranslation(0, offsetY, 0));
  return m;
}

const TWO_HAND_PIVOT_Y = 0.02;

function matrixToHandPose(m: THREE.Matrix4, offsetY: number): HandPose {
  const pos = new THREE.Vector3(0, offsetY, 0).applyMatrix4(m);
  const quat = new THREE.Quaternion().setFromRotationMatrix(m);
  return { handPos: pos, quat };
}

function makeSheathedGuardPose(): HandPose {
  const handPos = new THREE.Vector3(-0.26, 0.72, 0.46);
  const tipDir = new THREE.Vector3(0.74, 0.56, 0.24).normalize();
  const rawEdge = new THREE.Vector3(0, 0.25, 1).normalize();
  const edgeDir = rawEdge.clone().addScaledVector(tipDir, -rawEdge.dot(tipDir)).normalize();
  const zAxis = new THREE.Vector3().crossVectors(edgeDir, tipDir).normalize();
  return { handPos, quat: basisToQuaternion(edgeDir, tipDir, zAxis) };
}

function findMove(list: KinematicMoveSpec[], id: string): KinematicMoveSpec {
  const found = list.find((m) => m.id === id);
  if (!found) throw new Error(`未找到动作模组: ${id}`);
  return found;
}

function makeGuardBladePose(sideSign: 1 | -1): HandPose {
  const handPos = new THREE.Vector3(-0.22 * sideSign, 0.72, 0.44);
  const tipDir = new THREE.Vector3(0.68 * sideSign, 0.66, 0.30).normalize();
  const rawEdge = new THREE.Vector3(0, 0.25, 1).normalize();
  const edgeDir = rawEdge.clone().addScaledVector(tipDir, -rawEdge.dot(tipDir)).normalize();
  const zAxis = new THREE.Vector3().crossVectors(edgeDir, tipDir).normalize();
  return { handPos, quat: basisToQuaternion(edgeDir, tipDir, zAxis) };
}

function makeRunBladePose(runSwing: number): HandPose {
  const handPos = new THREE.Vector3(-0.40, 0.56 + Math.abs(runSwing) * 0.03, 0.10 - runSwing * 0.08);
  const tipDir = new THREE.Vector3(-0.22, 0.16, -0.96).normalize();
  const rawEdge = new THREE.Vector3(0.45, -0.82, 0.20).normalize();
  const edgeDir = rawEdge.clone().addScaledVector(tipDir, -rawEdge.dot(tipDir)).normalize();
  const zAxis = new THREE.Vector3().crossVectors(edgeDir, tipDir).normalize();
  return { handPos, quat: basisToQuaternion(edgeDir, tipDir, zAxis) };
}

function makeStaggerBladePose(wobble: number): HandPose {
  const handPos = new THREE.Vector3(-0.46 + wobble * 0.06, 0.48, 0.18);
  const tipDir = new THREE.Vector3(-0.62, -0.45, 0.64).normalize();
  const rawEdge = new THREE.Vector3(0.4, 0.8, 0.3).normalize();
  const edgeDir = rawEdge.clone().addScaledVector(tipDir, -rawEdge.dot(tipDir)).normalize();
  const zAxis = new THREE.Vector3().crossVectors(edgeDir, tipDir).normalize();
  return { handPos, quat: basisToQuaternion(edgeDir, tipDir, zAxis) };
}

function evalSharedHipSheath(
  rootPos: THREE.Vector3,
  bodyYaw: number,
  bodyPitch: number,
  bodyRoll: number,
): THREE.Matrix4 {
  return evalKatanaHipSheathMatrix(rootPos, bodyYaw, bodyPitch, bodyRoll);
}

function buildGenericLocomotionEvaluator(
  readyFn: (breath: number) => HandPose,
  idleYaw: number,
): WeaponCombatKit['evalLocomotionFrame'] {
  return ({
    state,
    weaponState,
    time,
    stateTime,
    moveSpeedNorm,
    moveLocalX,
    moveLocalZ,
    evadeDirLocalX,
    evadeDirLocalZ,
  }) => {
    const isSheathed = Boolean(weaponState.sheathed);
    const breath = Math.sin(time * 3.1);
    const ready = readyFn(breath);
    const rootPos = new THREE.Vector3(0, 0, 0);
    let bodyYaw = (isSheathed ? 0.18 : idleYaw) + breath * 0.02;
    let bodyPitch = 0.04 + breath * 0.01;
    let bodyRoll = 0;
    let squash = 1.0 + breath * 0.012;
    let bladePose = ready;
    let phase = isSheathed ? '入鞘戒备' : '中段戒备';

    if (state === 'move') {
      const cycle = time * 10.5;
      const bob = Math.abs(Math.sin(cycle));
      const swing = Math.sin(cycle);
      rootPos.y = bob * 0.055 * moveSpeedNorm;
      bodyPitch = 0.05 + moveLocalZ * 0.18 * moveSpeedNorm;
      bodyRoll = -moveLocalX * 0.14 * moveSpeedNorm;
      bodyYaw = (isSheathed ? 0.14 : idleYaw) * (1 - moveSpeedNorm * 0.5) + swing * 0.07 * moveSpeedNorm;
      squash = 1.0 + (bob - 0.45) * 0.06 * moveSpeedNorm;
      bladePose = blendWeaponPolar(ready, makeRunBladePose(swing), clamp01(moveSpeedNorm * 0.72), 0.36);
      phase = isSheathed ? '入鞘游走' : '步法游走';
    } else if (state === 'guard') {
      const brace = Math.min(1, stateTime / 0.09);
      bladePose = blendWeaponPolar(ready, makeGuardBladePose(1), brace, 0.32);
      bodyYaw = lerp(isSheathed ? 0.18 : idleYaw, 0.26, brace);
      bodyPitch = lerp(0.04, 0.10, brace);
      squash = lerp(1.0, 0.92, brace);
      phase = isSheathed ? '持鞘招架' : '横械防御';
    } else if (state === 'evade') {
      const u = clamp01(stateTime / 0.28);
      const arch = Math.sin(u * Math.PI);
      rootPos.y = arch * 0.09;
      bodyPitch = evadeDirLocalZ * 0.32 * arch + 0.08;
      bodyRoll = -evadeDirLocalX * 0.34 * arch;
      bodyYaw = idleYaw - evadeDirLocalX * 0.45 * arch;
      squash = 1.0 - arch * 0.12;
      bladePose = blendWeaponPolar(ready, makeRunBladePose(1), arch * 0.9, 0.38);
      phase = '垫步闪避';
    } else if (state === 'hitstun') {
      const u = clamp01(stateTime / 0.26);
      const recoil = Math.sin(u * Math.PI);
      bodyPitch = -0.34 * recoil;
      bodyRoll = 0.18 * recoil;
      bodyYaw = -0.35 * recoil;
      squash = 1.0 - recoil * 0.14;
      bladePose = blendWeaponPolar(ready, makeStaggerBladePose(recoil), recoil, 0.35);
      phase = '受击硬直';
    } else if (state === 'stagger') {
      const wobble = Math.sin(stateTime * 10.5);
      bodyPitch = -0.40 + Math.sin(stateTime * 6.2) * 0.12;
      bodyRoll = wobble * 0.28;
      bodyYaw = wobble * 0.34;
      squash = 0.82 + Math.abs(wobble) * 0.04;
      bladePose = makeStaggerBladePose(wobble);
      phase = '架势崩防';
    } else if (state === 'dead') {
      const fall = clamp01(stateTime / 0.55);
      const e = 1 - Math.pow(1 - fall, 3);
      rootPos.y = lerp(0, -0.05, e);
      bodyPitch = lerp(0, -1.42, e);
      bodyRoll = lerp(0, 0.45, e);
      squash = lerp(1.0, 0.86, e);
      bladePose = makeStaggerBladePose(1);
      phase = '倒地败北';
    }

    const hipSheath = evalSharedHipSheath(rootPos, bodyYaw, bodyPitch, bodyRoll);
    let sheathMatrix = hipSheath;
    let bladeMatrix: THREE.Matrix4;

    if (isSheathed && state === 'guard') {
      // 入鞘态招架：举起空心机关鞘本体横架身前格挡，刀刃始终锁死于鞘内（严禁凭空变出裸刀）
      const guardBrace = Math.min(1, stateTime / 0.09);
      const hipPose = matrixToHandPose(hipSheath, TWO_HAND_PIVOT_Y);
      const targetSheathPose = makeSheathedGuardPose();
      targetSheathPose.handPos.add(rootPos);
      const sheathPose = blendWeaponPolar(hipPose, targetSheathPose, guardBrace, 0.44);
      sheathMatrix = composeMatrix(sheathPose.quat, sheathPose.handPos, -TWO_HAND_PIVOT_Y);
      bladeMatrix = sheathMatrix.clone();
    } else {
      // 非格挡的入鞘态下，刀刃同样稳稳锁在腰际空心机关鞘内
      bladeMatrix = isSheathed
        ? sheathMatrix.clone()
        : composeMatrix(bladePose.quat, bladePose.handPos.clone().add(rootPos), BLADE_GRIP_Y);
    }

    return {
      rootPos,
      bodyYaw,
      bodyPitch,
      bodyRoll,
      squash,
      bladeMatrix,
      sheathMatrix,
      phase,
      phaseKey: 'rec',
      slashActive: false,
    };
  };
}

function buildMoveDef(
  kinematic: KinematicMoveSpec,
  cfg: Omit<CombatMoveDef, 'id' | 'name' | 'kinematic' | 'reach' | 'minReach' | 'arcHalfRad' | 'startupSec'>,
): CombatMoveDef {
  const hw = kinematic.hitWindows[0];
  const g = hw?.geometry;
  const reach =
    g?.shape === 'transverse_line'
      ? (g.offsetForward ?? (g.minReach + g.maxReach) * 0.5) + (g.radius ?? 0.24)
      : (g?.maxReach ?? 2.1);
  const minReach =
    g?.shape === 'transverse_line'
      ? Math.max(0, (g.offsetForward ?? (g.minReach + g.maxReach) * 0.5) - (g.radius ?? 0.24))
      : (g?.minReach ?? 0.28);
  const arcHalfRad =
    g?.shape === 'transverse_line'
      ? Math.atan2((g.width ?? 4.0) * 0.5, Math.max(0.5, g.offsetForward ?? 1.98))
      : g?.shape === 'capsule_sweep'
        ? 0.46
        : Math.max(Math.abs(g?.arcStartRad ?? 1.0), Math.abs(g?.arcEndRad ?? 1.0));
  const startupSec = hw ? resolveEffectiveHitWindowSpan(kinematic, hw).tStart : 0.16;

  return {
    id: kinematic.id,
    name: kinematic.name,
    kinematic,
    reach,
    minReach,
    arcHalfRad,
    startupSec,
    ...cfg,
  };
}

// ============================================================================
// 武器注册表
// ============================================================================
const WEAPON_REGISTRY = new Map<string, WeaponCombatKit>();

export function registerWeaponKit(kit: WeaponCombatKit): void {
  WEAPON_REGISTRY.set(kit.weaponId, kit);
}

export function getWeaponKit(weaponId: string): WeaponCombatKit {
  const legacy = WEAPON_REGISTRY.get(weaponId);
  if (legacy) return legacy;
  const packKit = getPackAsCombatKit(weaponId);
  if (packKit) return packKit;
  throw new Error(`未注册的武器实战模组: "${weaponId}"`);
}

/** Encounter actors may have natural attacks; only actual weapons are equipable. */
export function getFighterKit(id: string): WeaponCombatKit {
  return getCreatureKit(id) ?? getWeaponKit(id);
}

export function listWeaponKits(): WeaponCombatKit[] {
  const byId = new Map<string, WeaponCombatKit>();
  for (const pack of listWeaponPacks()) {
    byId.set(pack.id, packToCombatKit(pack));
  }
  for (const kit of WEAPON_REGISTRY.values()) {
    if (!byId.has(kit.weaponId)) {
      byId.set(kit.weaponId, kit);
    }
  }
  return Array.from(byId.values());
}

// ============================================================================
// 注册武器 1：机关鞘弹射刀 (ejector_katana) — 完整双态机制
// - 左键（普攻）：3 段拔刀连斩（1段右斜袈裟 → 2段左逆风反撩 → 3段上段纵劈），出鞘态
// - 右键（特殊攻击）：
//     * 出鞘态 -> 收刀归鞘斩（结束后进入入鞘态 sheathed=true）
//     * 入鞘态 -> 鞘击（1段合握重砸 ↔ 2段右侧直刺，保持入鞘态）
// - Q（战技 · 强化技）：
//     * 入鞘态 -> 强化拔刀斩「疾影突进拔刀」（出鞘 sheathed=false）
//     * 出鞘态 -> 强化收刀斩「返鞘破空挑斩」（归鞘 sheathed=true）
// - E（终结技）：「出鞘闪」（拔刃一闪瞬收咔嗒归鞘 → 裂空巨斩爆发，结束后入鞘态）
// ============================================================================
function buildKatanaNotoMove(
  kinematicId: string,
  overrides: {
    damage: number;
    poiseDamage: number;
    guardDamage: number;
    comboCancelAt: number;
    evadeCancelAt: number;
    impulse: number;
    lungeEndAt?: number;
  },
): CombatMoveDef {
  return buildMoveDef(findMove(EJECTOR_KATANA_MOVESET, kinematicId), {
    slot: 'special',
    staminaCost: 15,
    // 归鞘已在接续窗完成；鞘击可紧接归鞘，不再叠加收招后的等待。
    cooldown: 0,
    ultimateGainOnHit: 4,
    hitstop: 0.068,
    knockback: 4.2,
    lungeEndAt: overrides.lungeEndAt ?? 0.36,
    lungeScale: 1.55,
    heavyBreak: true,
    forcesRetreat: true,
    wideArcWallClank: true,
    penetration: 1.15,
    shieldOverloadMult: 1.15,
    onStartStatePatch: { bashStep: 0 },
    onEndStatePatch: { sheathed: true, bashStep: 0 },
    grantsPrep: { id: 'sheath_pressure', label: '蓄压', duration: 4.5, potency: 0.58, colorHex: '#5BE6FF', onComplete: true },
    ...overrides,
  });
}

const KATANA_SPECIAL_SHEATH_SLASH = buildKatanaNotoMove('katana_sheath_slash', {
  damage: 20,
  poiseDamage: 13,
  guardDamage: 26,
  comboCancelAt: 0.66,
  evadeCancelAt: 0.52,
  impulse: 0.78,
});

const KATANA_SPECIAL_SHEATH_SLASH_1 = buildKatanaNotoMove('katana_sheath_slash_after1', {
  damage: 22,
  poiseDamage: 14,
  guardDamage: 28,
  comboCancelAt: 0.72,
  evadeCancelAt: 0.56,
  impulse: 0.82,
});

const KATANA_SPECIAL_SHEATH_SLASH_2 = buildKatanaNotoMove('katana_sheath_slash_after2', {
  damage: 25,
  poiseDamage: 16,
  guardDamage: 34,
  comboCancelAt: 0.74,
  evadeCancelAt: 0.58,
  impulse: 0.88,
});

const KATANA_SPECIAL_SHEATH_SLASH_3 = buildKatanaNotoMove('katana_sheath_slash_after3', {
  damage: 27,
  poiseDamage: 17,
  guardDamage: 36,
  comboCancelAt: 0.84,
  evadeCancelAt: 0.62,
  impulse: 0.92,
  lungeEndAt: 0.32,
});

const KATANA_SPECIAL_BASH_1 = buildMoveDef(findMove(EJECTOR_KATANA_MOVESET, 'katana_sheath_bash'), {
  slot: 'special',
  damage: 18,
  poiseDamage: 10,
  guardDamage: 44,
  staminaCost: 14,
  cooldown: 0,
  ultimateGainOnHit: 4,
  hitstop: 0.070,
  knockback: 4.8,
  comboCancelAt: 0.48,
  evadeCancelAt: 0.46,
  lungeEndAt: 0.42,
  lungeScale: 1.50,
  heavyBreak: true,
  impulse: 0.88,
  forcesRetreat: true,
  penetration: 0.72,
  shieldOverloadMult: 1.60,
  onStartStatePatch: { sheathed: true, bashStep: 1 },
  onEndStatePatch: { sheathed: true },
  grantsPrep: { id: 'counter_tempo', label: '预备', duration: 3.6, potency: 0.55, colorHex: '#FFD479' },
});

const KATANA_SPECIAL_BASH_2 = buildMoveDef(findMove(EJECTOR_KATANA_MOVESET, 'katana_sheath_bash_2'), {
  slot: 'special',
  damage: 22,
  poiseDamage: 11,
  guardDamage: 40,
  staminaCost: 16,
  cooldown: 0.09,
  ultimateGainOnHit: 5,
  hitstop: 0.072,
  knockback: 5.6,
  comboCancelAt: 0.46,
  evadeCancelAt: 0.44,
  lungeEndAt: 0.38,
  lungeScale: 1.65,
  heavyBreak: true,
  impulse: 0.85,
  forcesRetreat: true,
  penetration: 0.95,
  shieldOverloadMult: 1.55,
  onStartStatePatch: { sheathed: true, bashStep: 0 },
  onEndStatePatch: { sheathed: true, bashStep: 0 },
  grantsPrep: { id: 'counter_tempo', label: '预备', duration: 3.6, potency: 0.58, colorHex: '#FFD479' },
});

const KATANA_SKILL_DRAW_ENHANCED = buildMoveDef(findMove(EJECTOR_KATANA_MOVESET, 'katana_draw_dash'), {
  slot: 'skill',
  damage: 30,
  poiseDamage: 23,
  guardDamage: 42,
  staminaCost: 22,
  cooldown: 2.2,
  ultimateGainOnHit: 9,
  hitstop: 0.090,
  knockback: 6.0,
  comboCancelAt: 0.68,
  evadeCancelAt: 0.58,
  lungeEndAt: 0.50,
  lungeScale: 1.35,
  heavyBreak: true,
  impulse: 0.96,
  forcesRetreat: true,
  wideArcWallClank: true,
  penetration: 1.48,
  shieldOverloadMult: 1.35,
  consumesPreps: ['sheath_pressure', 'counter_tempo'],
  onStartStatePatch: { bashStep: 0 },
  onEndStatePatch: { sheathed: false, bashStep: 0 },
});

const KATANA_SKILL_SHEATH_ENHANCED = buildMoveDef(findMove(EJECTOR_KATANA_MOVESET, 'katana_sheath_slash_upper'), {
  slot: 'skill',
  damage: 24,
  poiseDamage: 22,
  guardDamage: 40,
  staminaCost: 22,
  cooldown: 2.2,
  ultimateGainOnHit: 8,
  hitstop: 0.088,
  knockback: 5.6,
  comboCancelAt: 0.84,
  evadeCancelAt: 0.62,
  lungeEndAt: 0.34,
  lungeScale: 1.75,
  heavyBreak: true,
  impulse: 0.90,
  forcesRetreat: true,
  wideArcWallClank: true,
  penetration: 1.30,
  shieldOverloadMult: 1.35,
  consumesPreps: ['counter_tempo'],
  onStartStatePatch: { bashStep: 0 },
  onEndStatePatch: { sheathed: true, bashStep: 0 },
  grantsPrep: { id: 'sheath_pressure', label: '蓄压', duration: 4.8, potency: 0.68, colorHex: '#5BE6FF', onComplete: true },
});

const KATANA_ULTIMATE_FLASH = buildMoveDef(findMove(EJECTOR_KATANA_MOVESET, 'katana_ult_flash'), {
  slot: 'ultimate',
  delivery: 'cast',
  rangedShieldPenetration: 0.50,
  damage: 42,
  poiseDamage: 30,
  guardDamage: 68,
  staminaCost: 26,
  cooldown: 6.5,
  hitstop: 0.115,
  knockback: 7.4,
  comboCancelAt: 1.15,
  evadeCancelAt: 1.05,
  lungeEndAt: 0.52,
  lungeScale: 1.4,
  heavyBreak: true,
  impulse: 1.24,
  forcesRetreat: true,
  penetration: 1.75,
  shieldOverloadMult: 1.65,
  consumesPreps: ['sheath_pressure', 'counter_tempo'],
  onStartStatePatch: { sheathed: true, bashStep: 0 },
  onEndStatePatch: { sheathed: true, bashStep: 0 },
  grantsPrep: { id: 'sheath_pressure', label: '蓄压', duration: 4.5, potency: 0.58, colorHex: '#5BE6FF', onComplete: true },
});

const KATANA_LIGHT_COMBO: CombatMoveDef[] = [
  buildMoveDef(findMove(EJECTOR_KATANA_MOVESET, 'katana_hit1'), {
    slot: 'light',
    damage: 14,
    poiseDamage: 7,
    guardDamage: 16,
    staminaCost: 11,
    cooldown: 0,
    hitstop: 0.048,
    knockback: 2.6,
    comboCancelAt: 0.34,
    evadeCancelAt: 0.36,
    lungeEndAt: 0.36,
    lungeScale: 1.55,
    impulse: 0.40,
    wideArcWallClank: true,
    onStartStatePatch: { sheathed: false, bashStep: 0 },
  }),
  buildMoveDef(findMove(EJECTOR_KATANA_MOVESET, 'katana_hit2'), {
    slot: 'light',
    damage: 16,
    poiseDamage: 8,
    guardDamage: 18,
    staminaCost: 12,
    cooldown: 0,
    hitstop: 0.052,
    knockback: 2.9,
    comboCancelAt: 0.33,
    evadeCancelAt: 0.35,
    lungeEndAt: 0.34,
    lungeScale: 1.55,
    impulse: 0.44,
    wideArcWallClank: true,
    onStartStatePatch: { sheathed: false, bashStep: 0 },
  }),
  buildMoveDef(findMove(EJECTOR_KATANA_MOVESET, 'katana_hit3'), {
    slot: 'light',
    damage: 22,
    poiseDamage: 14,
    guardDamage: 28,
    staminaCost: 15,
    cooldown: 0,
    hitstop: 0.068,
    knockback: 4.3,
    comboCancelAt: 0.44,
    evadeCancelAt: 0.42,
    lungeEndAt: 0.40,
    lungeScale: 1.65,
    heavyBreak: true,
    impulse: 0.78,
    forcesRetreat: true,
    onStartStatePatch: { sheathed: false, bashStep: 0 },
  }),
];

/** 入鞘态按普攻自动触发的气动弹射拔刀斩 */
const KATANA_LIGHT_DRAW_SLASH = buildMoveDef(findMove(EJECTOR_KATANA_MOVESET, 'katana_draw_slash'), {
  slot: 'light',
  damage: 25,
  poiseDamage: 16,
  guardDamage: 30,
  staminaCost: 15,
  cooldown: 0,
  hitstop: 0.076,
  knockback: 4.8,
  comboCancelAt: 0.56,
  evadeCancelAt: 0.50,
  lungeEndAt: 0.48,
  lungeScale: 1.75,
  heavyBreak: true,
  impulse: 0.84,
  forcesRetreat: true,
  wideArcWallClank: true,
  penetration: 1.38,
  shieldOverloadMult: 1.25,
  consumesPreps: ['sheath_pressure', 'counter_tempo'],
  onStartStatePatch: { bashStep: 0 },
  onEndStatePatch: { sheathed: false, bashStep: 0 },
});

registerWeaponKit({
  weaponId: 'ejector_katana',
  modelKey: 'ejector_katana',
  displayName: '机关鞘弹射刀',
  shortTag: '弹射刀',
  accentColorHex: '#FF8A2B',
  weight: 0.96,
  requiredStrength: 10,
  initialWeaponState: { sheathed: false, bashStep: 0 },
  lightCombo: KATANA_LIGHT_COMBO,
  resolveLightMove: (comboIndex, state) => {
    if (state.sheathed) {
      return { move: KATANA_LIGHT_DRAW_SLASH, nextComboIndex: 1, comboStep: 1 };
    }
    return {
      move: KATANA_LIGHT_COMBO[comboIndex % KATANA_LIGHT_COMBO.length]!,
      nextComboIndex: (comboIndex + 1) % KATANA_LIGHT_COMBO.length,
    };
  },
  resolveSpecialMove: (state, comboStep = 0) => {
    if (state.sheathed) {
      return state.bashStep === 1 ? KATANA_SPECIAL_BASH_2 : KATANA_SPECIAL_BASH_1;
    }
    if (comboStep === 1) return KATANA_SPECIAL_SHEATH_SLASH_1;
    if (comboStep === 2) return KATANA_SPECIAL_SHEATH_SLASH_2;
    if (comboStep >= 3) return KATANA_SPECIAL_SHEATH_SLASH_3;
    return KATANA_SPECIAL_SHEATH_SLASH;
  },
  resolveSkillMove: (state) => (state.sheathed ? KATANA_SKILL_DRAW_ENHANCED : KATANA_SKILL_SHEATH_ENHANCED),
  resolveUltimateMove: () => KATANA_ULTIMATE_FLASH,
  getStateBadge: (state) =>
    state.sheathed
      ? { label: '入鞘', colorHex: '#5BE6FF' }
      : { label: '出鞘', colorHex: '#FF8A2B' },
  evalLocomotionFrame: buildGenericLocomotionEvaluator(evalKatanaReadyBlade, -0.20),
});

// ============================================================================
// 注册武器 3：战镰 (scythe) — 紫月残响华尔兹体系
// - 左键（普攻）：5 段同侧无缝圆舞连斩（1段斜月引斩 → 2段逆风回撩 → 3段360°旋身满月 → 4段轻跃悬挑 → 5段残响终割）
// - 右键（特攻）：常态为「步月退割」优雅后撤重回外圈甜点；大招放完之后的第一次特殊攻击转为「勾月曳拉」（反向钩拉 pushAngleRad = π）
// - Q（战技）：「滑步挑月」（长滑步斜斩 + 80°升月三连紫月剑气波 projectile）
// - E（终结技）：「紫月终章」（四拍交响终结技，结束后标记 hookReady: true）
// ============================================================================
const SCYTHE_SPECIAL_BACKSTEP = buildMoveDef(findMove(SCYTHE_MOVESET, 'scythe_backstep_reap'), {
  slot: 'special',
  damage: 19,
  poiseDamage: 11,
  guardDamage: 28,
  staminaCost: 14,
  cooldown: 0.65,
  ultimateGainOnHit: 4,
  hitstop: 0.068,
  knockback: 4.0,
  comboCancelAt: 0.56,
  evadeCancelAt: 0.48,
  lungeEndAt: 0.54,
  lungeScale: 1.0,
  heavyBreak: true,
  forcesRetreat: true,
  wideArcWallClank: true,
  penetration: 1.18,
  shieldOverloadMult: 1.18,
});

const SCYTHE_SPECIAL_HOOK_PULL = buildMoveDef(findMove(SCYTHE_MOVESET, 'scythe_hook_pull'), {
  slot: 'special',
  damage: 24,
  poiseDamage: 20,
  guardDamage: 38,
  staminaCost: 15,
  cooldown: 0.55,
  ultimateGainOnHit: 5,
  hitstop: 0.082,
  knockback: 7.4,
  comboCancelAt: 0.72,
  evadeCancelAt: 0.60,
  lungeEndAt: 0.59,
  lungeScale: 1.10,
  heavyBreak: true,
  forcesRetreat: true,
  wideArcWallClank: true,
  penetration: 1.28,
  shieldOverloadMult: 1.32,
  onStartStatePatch: { hookReady: false },
  grantsPrep: { id: 'reap_momentum', label: '镰势', duration: 4.0, potency: 0.62, colorHex: '#BD57FF' },
});

const SCYTHE_SKILL_SLIDE_UPPERCUT = buildMoveDef(findMove(SCYTHE_MOVESET, 'scythe_slide_uppercut'), {
  slot: 'skill',
  damage: 20, // 各命中窗已单独配置：滑步斩 10 + 上挑 20 + 3道剑气波各 2
  poiseDamage: 10,
  guardDamage: 32,
  staminaCost: 22,
  cooldown: 2.1,
  ultimateGainOnHit: 7,
  hitstop: 0.072,
  knockback: 4.2,
  comboCancelAt: 1.08,
  evadeCancelAt: 0.92,
  lungeEndAt: 0.80,
  lungeScale: 1.0,
  heavyBreak: true,
  impulse: 0.88,
  forcesRetreat: true,
  wideArcWallClank: false,
  penetration: 1.32,
  shieldOverloadMult: 1.28,
  rangedShieldPenetration: 0.42,
});

const SCYTHE_ULTIMATE_PURPLE_MOON = buildMoveDef(findMove(SCYTHE_MOVESET, 'scythe_ult_purple_moon'), {
  slot: 'ultimate',
  damage: 20, // 各命中窗已单独配置：第一刀 8 + 第二刀 8 + 第三刀 20 + 3道水平紫月波各 4
  poiseDamage: 14,
  guardDamage: 48,
  staminaCost: 26,
  cooldown: 6.2,
  hitstop: 0.095,
  knockback: 6.2,
  comboCancelAt: 2.04,
  evadeCancelAt: 1.90,
  lungeEndAt: 1.82,
  lungeScale: 1.0,
  heavyBreak: true,
  impulse: 1.30,
  forcesRetreat: true,
  penetration: 1.52,
  shieldOverloadMult: 1.56,
  consumesPreps: ['reap_momentum'],
  onEndStatePatch: { hookReady: true },
});

registerWeaponKit({
  weaponId: 'scythe',
  modelKey: 'scythe',
  displayName: '战镰',
  shortTag: '战镰',
  accentColorHex: '#BD57FF',
  weight: 1.10,
  requiredStrength: 11,
  initialWeaponState: { hookReady: false },
  lightCombo: [
    buildMoveDef(findMove(SCYTHE_MOVESET, 'scythe_hit1'), {
      slot: 'light',
      damage: 14,
      poiseDamage: 5,
      guardDamage: 17,
      staminaCost: 11,
      cooldown: 0,
      hitstop: 0.048,
      knockback: 2.6,
      comboCancelAt: 0.38,
      evadeCancelAt: 0.36,
      lungeEndAt: 0.43,
      lungeScale: 1.15,
      impulse: 0.42,
      wideArcWallClank: true,
      penetration: 1.12,
    }),
    buildMoveDef(findMove(SCYTHE_MOVESET, 'scythe_hit2'), {
      slot: 'light',
      damage: 15,
      poiseDamage: 7,
      guardDamage: 19,
      staminaCost: 11,
      cooldown: 0,
      hitstop: 0.052,
      knockback: 2.8,
      comboCancelAt: 0.35,
      evadeCancelAt: 0.34,
      lungeEndAt: 0.39,
      lungeScale: 1.15,
      impulse: 0.46,
      wideArcWallClank: true,
      penetration: 1.14,
    }),
    buildMoveDef(findMove(SCYTHE_MOVESET, 'scythe_hit3'), {
      slot: 'light',
      damage: 18,
      poiseDamage: 8,
      guardDamage: 24,
      staminaCost: 13,
      cooldown: 0,
      hitstop: 0.058,
      knockback: 3.4,
      comboCancelAt: 0.45,
      evadeCancelAt: 0.42,
      lungeEndAt: 0.51,
      lungeScale: 1.15,
      heavyBreak: true,
      impulse: 0.62,
      wideArcWallClank: true,
      penetration: 1.18,
    }),
    buildMoveDef(findMove(SCYTHE_MOVESET, 'scythe_hit4'), {
      slot: 'light',
      damage: 17,
      poiseDamage: 9,
      guardDamage: 22,
      staminaCost: 12,
      cooldown: 0,
      hitstop: 0.056,
      knockback: 3.0,
      comboCancelAt: 0.39,
      evadeCancelAt: 0.38,
      lungeEndAt: 0.43,
      lungeScale: 1.15,
      impulse: 0.54,
      wideArcWallClank: true,
      penetration: 1.18,
    }),
    buildMoveDef(findMove(SCYTHE_MOVESET, 'scythe_hit5'), {
      slot: 'light',
      damage: 24,
      poiseDamage: 10,
      guardDamage: 32,
      staminaCost: 15,
      cooldown: 0,
      hitstop: 0.076,
      knockback: 4.8,
      comboCancelAt: 0.58,
      evadeCancelAt: 0.54,
      lungeEndAt: 0.62,
      lungeScale: 1.15,
      heavyBreak: true,
      impulse: 0.84,
      forcesRetreat: true,
      wideArcWallClank: true,
      penetration: 1.28,
      grantsPrep: { id: 'reap_momentum', label: '镰势', duration: 4.0, potency: 0.55, colorHex: '#BD57FF' },
    }),
  ],
  resolveSpecialMove: (state) => (state.hookReady ? SCYTHE_SPECIAL_HOOK_PULL : SCYTHE_SPECIAL_BACKSTEP),
  resolveSkillMove: () => SCYTHE_SKILL_SLIDE_UPPERCUT,
  resolveUltimateMove: () => SCYTHE_ULTIMATE_PURPLE_MOON,
  getStateBadge: (state) =>
    state.hookReady
      ? { label: '勾月就绪', colorHex: '#BD57FF' }
      : { label: '紫月步法', colorHex: '#A84CF5' },
  evalLocomotionFrame: (p) => evalScytheLocomotion(p),
});

// ============================================================================
// 注册武器 4：枪刃 (gunblade) — 双弹路 4+4 混编体系
// - 左键（普攻）：3 段纯剑术（右斜压刃斩 → 逆手上刃挑撩 → 踏步大横扫），枪口前指不消耗子弹
// - 右键（特攻）：青路·超速弹（远距极速弹丸）/ 橙路·爆散弹（近距扇形高爆）；空弹自动触发显式退匣装弹
// - C / X：C 键切弹路（青↔橙），X 键随时显式退匣换弹补满 4/4 | 4/4
// - Q（战技）：「穿刺爆散」（贯刺 + 体内橙路爆散弹完全无视偏转护盾 + -1.62m 巨额后坐力跃退）
// - E（终结技）：「斜斩 · 四方蓝晶封锁」（施放时钉锁目标 0.50s）
// ============================================================================
const GUNBLADE_SHOT_CYAN = buildMoveDef(findMove(GUNBLADE_MOVESET, 'gunblade_shot_cyan'), {
  slot: 'special',
  delivery: 'projectile',
  rangedShieldPenetration: 0.44,
  damage: 18,
  poiseDamage: 9,
  guardDamage: 16,
  staminaCost: 9,
  cooldown: 0.24,
  ultimateGainOnHit: 3,
  hitstop: 0.040,
  knockback: 2.6,
  comboCancelAt: 0.22,
  evadeCancelAt: 0.18,
  lungeEndAt: 0.20,
  lungeScale: 1.0,
  impulse: 0.52,
  penetration: 1.38,
  shieldOverloadMult: 1.12,
  projectile: {
    speed: 44,
    maxRange: 10.5,
    radius: 0.22,
    spawnForward: 0.92,
    spawnHeight: 1.06,
    colorHex: '#38F2FF',
    visualStyle: 'tracer',
  },
  applyStartState: (s) => {
    s.ammoCyan = Math.max(0, Number(s.ammoCyan ?? 0) - 1);
  },
});

const GUNBLADE_SHOT_ORANGE = buildMoveDef(findMove(GUNBLADE_MOVESET, 'gunblade_shot_orange'), {
  slot: 'special',
  delivery: 'projectile',
  rangedShieldPenetration: 0.56,
  damage: 8, // 4 道扇形弹丸可叠轰
  poiseDamage: 5,
  guardDamage: 20,
  staminaCost: 12,
  cooldown: 0.42,
  ultimateGainOnHit: 4,
  hitstop: 0.056,
  knockback: 4.8,
  comboCancelAt: 0.34,
  evadeCancelAt: 0.28,
  lungeEndAt: 0.32,
  lungeScale: 1.0,
  heavyBreak: true,
  forcesRetreat: true,
  impulse: 0.82,
  penetration: 1.24,
  shieldOverloadMult: 1.35,
  projectile: {
    speed: 26,
    maxRange: 4.8,
    radius: 0.24,
    spawnForward: 0.88,
    spawnHeight: 0.90,
    colorHex: '#FF7B24',
    visualStyle: 'scatter_pellet',
    fanAnglesRad: [-0.22, -0.07, 0.07, 0.22],
  },
  applyStartState: (s) => {
    s.ammoOrange = Math.max(0, Number(s.ammoOrange ?? 0) - 1);
  },
});

const GUNBLADE_SWITCH_AMMO = buildMoveDef(findMove(GUNBLADE_MOVESET, 'gunblade_switch_ammo'), {
  slot: 'special',
  damage: 0,
  poiseDamage: 0,
  guardDamage: 0,
  staminaCost: 2,
  cooldown: 0.16,
  hitstop: 0,
  knockback: 0,
  comboCancelAt: 0.22,
  evadeCancelAt: 0.14,
  lungeEndAt: 0,
  lungeScale: 0,
  impulse: 0,
  applyStartState: (s) => {
    s.ammoType = s.ammoType === 'orange' ? 'cyan' : 'orange';
  },
});

const GUNBLADE_RELOAD = buildMoveDef(findMove(GUNBLADE_MOVESET, 'gunblade_reload'), {
  slot: 'special',
  damage: 0,
  poiseDamage: 0,
  guardDamage: 0,
  staminaCost: 8,
  cooldown: 0.22,
  hitstop: 0,
  knockback: 0,
  comboCancelAt: 0.88,
  evadeCancelAt: 0.45,
  lungeEndAt: 0,
  lungeScale: 0,
  impulse: 0,
  applyEndState: (s) => {
    s.ammoCyan = 4;
    s.ammoOrange = 4;
  },
});

const GUNBLADE_SKILL_PIERCE_BLAST = buildMoveDef(findMove(GUNBLADE_MOVESET, 'gunblade_skill_pierce_blast'), {
  slot: 'skill',
  damage: 24, // 双击 window（刺击 24 + 体内爆散弹 ~24）总伤极具破坏力
  poiseDamage: 12,
  guardDamage: 38,
  staminaCost: 22,
  cooldown: 2.3,
  ultimateGainOnHit: 9,
  hitstop: 0.088,
  knockback: 6.2,
  comboCancelAt: 0.72,
  evadeCancelAt: 0.62,
  lungeEndAt: 0.68,
  lungeScale: 1.0,
  heavyBreak: true,
  forcesRetreat: true,
  impulse: 1.10,
  penetration: 1.62,
  shieldOverloadMult: 1.45,
  ignoreShield: true,
  consumesPreps: ['crystal_breach'],
  applyStartState: (s) => {
    s.ammoOrange = Math.max(0, Number(s.ammoOrange ?? 0) - 1);
  },
});

const GUNBLADE_SKILL_DRY_THRUST = buildMoveDef(findMove(GUNBLADE_MOVESET, 'gunblade_skill_dry_thrust'), {
  slot: 'skill',
  damage: 20,
  poiseDamage: 18,
  guardDamage: 26,
  staminaCost: 18,
  cooldown: 2.0,
  ultimateGainOnHit: 6,
  hitstop: 0.068,
  knockback: 4.0,
  comboCancelAt: 0.64,
  evadeCancelAt: 0.54,
  lungeEndAt: 0.66,
  lungeScale: 1.0,
  heavyBreak: true,
  forcesRetreat: true,
  impulse: 0.88,
  penetration: 1.42,
  shieldOverloadMult: 1.15,
});

const GUNBLADE_ULTIMATE_CRYSTAL_LOCK = buildMoveDef(findMove(GUNBLADE_MOVESET, 'gunblade_ult_crystal_lock'), {
  slot: 'ultimate',
  delivery: 'cast',
  rangedShieldPenetration: 0,
  nullifiesShield: false,
  immobilizeSec: 0.50,
  immobilizeColorHex: '#38B6FF',
  damage: 0,
  poiseDamage: 13,
  guardDamage: 0,
  staminaCost: 24,
  cooldown: 5.8,
  hitstop: 0.084,
  knockback: 0.0, // 原地四方蓝晶钉锁，不推走以便零帧衔接穿刺爆散！
  comboCancelAt: 0.50,
  evadeCancelAt: 0.46,
  lungeEndAt: 0.42,
  lungeScale: 1.0,
  heavyBreak: true,
  impulse: 0.96,
  forcesRetreat: false,
  penetration: 1.50,
  shieldOverloadMult: 0,
  grantsPrep: { id: 'crystal_breach', label: '晶锁', duration: 3.5, potency: 0.65, colorHex: '#38B6FF' },
});

registerWeaponKit({
  weaponId: 'gunblade',
  modelKey: 'gunblade',
  displayName: '枪刃',
  shortTag: '枪刃',
  accentColorHex: '#38F2FF',
  weight: 1.06,
  requiredStrength: 10,
  initialWeaponState: { ammoType: 'cyan', ammoCyan: 4, ammoOrange: 4 },
  lightCombo: [
    buildMoveDef(findMove(GUNBLADE_MOVESET, 'gunblade_hit1'), {
      slot: 'light',
      damage: 14,
      poiseDamage: 5,
      guardDamage: 17,
      staminaCost: 10,
      cooldown: 0,
      hitstop: 0.048,
      knockback: 2.4,
      comboCancelAt: 0.30,
      evadeCancelAt: 0.32,
      lungeEndAt: 0.36,
      lungeScale: 1.15,
      impulse: 0.42,
    }),
    buildMoveDef(findMove(GUNBLADE_MOVESET, 'gunblade_hit2'), {
      slot: 'light',
      damage: 15,
      poiseDamage: 5,
      guardDamage: 19,
      staminaCost: 11,
      cooldown: 0,
      hitstop: 0.052,
      knockback: 2.6,
      comboCancelAt: 0.30,
      evadeCancelAt: 0.32,
      lungeEndAt: 0.36,
      lungeScale: 1.15,
      impulse: 0.46,
    }),
    buildMoveDef(findMove(GUNBLADE_MOVESET, 'gunblade_hit3'), {
      slot: 'light',
      damage: 19,
      poiseDamage: 7,
      guardDamage: 26,
      staminaCost: 13,
      cooldown: 0,
      hitstop: 0.062,
      knockback: 3.6,
      comboCancelAt: 0.42,
      evadeCancelAt: 0.40,
      lungeEndAt: 0.48,
      lungeScale: 1.15,
      heavyBreak: true,
      impulse: 0.72,
      forcesRetreat: true,
      wideArcWallClank: true,
    }),
  ],
  resolveSpecialMove: (state) => {
    const isOrange = state.ammoType === 'orange';
    const curAmmo = isOrange ? Number(state.ammoOrange ?? 0) : Number(state.ammoCyan ?? 0);
    if (curAmmo <= 0) return GUNBLADE_RELOAD;
    return isOrange ? GUNBLADE_SHOT_ORANGE : GUNBLADE_SHOT_CYAN;
  },
  resolveSkillMove: (state) =>
    Number(state.ammoOrange ?? 0) > 0 ? GUNBLADE_SKILL_PIERCE_BLAST : GUNBLADE_SKILL_DRY_THRUST,
  resolveUltimateMove: () => GUNBLADE_ULTIMATE_CRYSTAL_LOCK,
  resolveUtilityMove: (kind) => (kind === 'reload' ? GUNBLADE_RELOAD : GUNBLADE_SWITCH_AMMO),
  getStateBadge: (state) => {
    const cyan = Number(state.ammoCyan ?? 0);
    const orange = Number(state.ammoOrange ?? 0);
    const isOrange = state.ammoType === 'orange';
    const activeCount = isOrange ? orange : cyan;
    if (activeCount <= 0) {
      return { label: `空弹(${cyan}|${orange}) 右/X装弹`, colorHex: '#FF595E' };
    }
    return isOrange
      ? { label: `橙爆散 ${orange}/4 | 青 ${cyan}`, colorHex: '#FF8C32' }
      : { label: `青超速 ${cyan}/4 | 橙 ${orange}`, colorHex: '#38F2FF' };
  },
  evalLocomotionFrame: (p) =>
    evalGunbladeLocomotion({
      ...p,
      ammoType: p.weaponState.ammoType === 'orange' ? 'orange' : 'cyan',
    }),
});

for (const kit of BACKLOG_COMBAT_KITS) registerWeaponKit(kit);
