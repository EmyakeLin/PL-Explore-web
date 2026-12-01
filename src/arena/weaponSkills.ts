import * as THREE from 'three';
import { buildPackMoveDef } from '../weapons/types.js';
import type { KinematicMoveSpec } from '../render/swingRig.js';
import type { CombatMoveDef, WeaponBlackboard, WeaponCombatKit } from './types.js';

export interface WeaponDefense {
  label: string;
  kind: 'guard' | 'evade' | 'counter';
  durationSec: number;
  recoveryPerSecond: number;
  recoveryOn?: { event: 'manualGuard' | 'manualEvade' | 'light'; amount: number };
}

const BASIC_DEFENSE: WeaponDefense = {
  label: '固守', kind: 'guard', durationSec: 0.72, recoveryPerSecond: 12.5,
};

const defenses: Record<string, WeaponDefense> = {
  vector_duals: { label: '侧喷矢量闪避', kind: 'evade', durationSec: 1.18, recoveryPerSecond: 12.5 },
  ejector_katana: { label: '截锋返斩', kind: 'counter', durationSec: 0.76, recoveryPerSecond: 12.5 },
  greatsword: { label: '重刃壁垒', kind: 'guard', durationSec: 1.05, recoveryPerSecond: 10 },
  rapier: {
    label: '拨剑还刺', kind: 'counter', durationSec: 0.85, recoveryPerSecond: 0,
    recoveryOn: { event: 'manualGuard', amount: 25 },
  },
  gunblade: { label: '护手横架', kind: 'guard', durationSec: 0.75, recoveryPerSecond: 14 },
  one_handed_sword: {
    label: '剑鞘双架', kind: 'guard', durationSec: 0.90, recoveryPerSecond: 8,
    recoveryOn: { event: 'manualGuard', amount: 20 },
  },
  pistol: {
    label: '急转脱身', kind: 'evade', durationSec: 0.40, recoveryPerSecond: 0,
    recoveryOn: { event: 'light', amount: 20 },
  },
  longbow: { label: '撤弦远跃', kind: 'evade', durationSec: 0.48, recoveryPerSecond: 11 },
  scythe: {
    label: '旋月步', kind: 'evade', durationSec: 0.42, recoveryPerSecond: 9,
    recoveryOn: { event: 'manualEvade', amount: 25 },
  },
};

export function getWeaponDefense(weaponId: string): Readonly<WeaponDefense> {
  return defenses[weaponId] ?? BASIC_DEFENSE;
}

// All counter stances meet the incoming attack with this same short upward bind.
const bind: KinematicMoveSpec = {
  id: 'universal_counter_clash', name: '迎锋拼刀', subtitle: '截住来势，合刃争先',
  weaponKey: 'shared', dur: 0.26, echoAt: 0.10, echoColorHex: '#FFF2C7',
  segments: [{ len: 0.04, key: 'wind' }, { len: 0.12, key: 'slash' }, { len: 0.10, key: 'rec' }],
  slashWindows: [],
  hitWindows: [{
    id: 'counter_contact', tStart: 0, tEnd: 0.16,
    geometry: { shape: 'annular_sector', frame: 'actor_facing', minReach: 0, maxReach: 2.4,
      arcStartRad: -1.25, arcEndRad: 1.25, verticalPlane: 'all', checkWallClank: false },
    sweetSpot: { idealMin: 0, idealMax: 2.4, sweetBonus: 1, innerEfficiency: 1 },
    math: { domainLayer: 'momentum',
      dynamics: { impulse: 0.94, penetration: 0, initiative: 0.92, guardBreakBias: 0.3 },
      shaping: { balanceDelta: 0, forceRetreat: 0, pushAngleRad: 0 },
      sensitivity: { balanceDeficit: 0, freedomDeficit: 0, guardExposure: 0, recoveryWindow: 0, prepAbsence: 0, cognitiveDisrupt: 0 } },
  }],
  evalFrame(t) {
    const lift = Math.sin(Math.min(1, t / 0.26) * Math.PI);
    const bladeMatrix = new THREE.Matrix4().makeRotationZ(-0.3 - 0.97 * lift)
      .setPosition(-0.24, 0.7 + 0.18 * lift, 0.42 + 0.13 * lift);
    const sheathMatrix = new THREE.Matrix4().makeRotationX(-0.72).setPosition(-0.34, 0.54, -0.12);
    return { rootPos: new THREE.Vector3(), bodyYaw: -0.18 * lift, bodyPitch: 0.08 * lift,
      bodyRoll: -0.10 * lift, squash: 1 - 0.08 * lift, bladeMatrix, sheathMatrix,
      phase: '迎锋拼刀', phaseKey: t <= 0.16 ? 'slash' : 'rec', slashActive: false };
  },
};

export const GLOBAL_COUNTER_CLASH = buildPackMoveDef(bind, {
  slot: 'special', damage: 0, poiseDamage: 0, guardDamage: 0, staminaCost: 0, cooldown: 0,
  hitstop: 0.045, knockback: 0, comboCancelAt: bind.dur, evadeCancelAt: bind.dur,
  lungeEndAt: 0, lungeScale: 0,
});

const ripostes = new WeakMap<CombatMoveDef, CombatMoveDef>();

type ReturnStroke = (kit: WeaponCombatKit, state: Readonly<WeaponBlackboard>) =>
  { strike: CombatMoveDef; name: string; durationScale: number };

const returnStrokes: Record<string, ReturnStroke> = {
  ejector_katana: (kit, state) => state.sheathed
    ? { strike: kit.resolveLightMove!(0, state).move, name: '弹鞘还锋', durationScale: 0.78 }
    : { strike: kit.resolveSpecialMove(state, 1), name: '截锋归鞘', durationScale: 0.78 },
  rapier: (kit, state) => ({ strike: kit.resolveSkillMove(state), name: '拨剑还刺', durationScale: 0.69 }),
};

export function getCounterFollowup(kit: WeaponCombatKit, state: Readonly<WeaponBlackboard>): CombatMoveDef {
  const resolve = returnStrokes[kit.weaponId];
  if (!resolve) throw new Error('该武器未配置反击后续动作：' + kit.weaponId);
  const { strike, name, durationScale } = resolve(kit, state);
  const cached = ripostes.get(strike);
  if (cached) return cached;
  const id = strike.id + '_riposte';
  const source = strike.kinematic;
  // The weapon is already in contact. Animate its return stroke on a shorter
  // clock, keeping visual trails, contact windows and forward travel in sync.
  const kinematic: KinematicMoveSpec = {
    ...source, id, name, dur: source.dur * durationScale, echoAt: source.echoAt * durationScale,
    segments: source.segments.map(s => ({ ...s, len: s.len * durationScale })),
    slashWindows: source.slashWindows.map(s => ({
      ...s, start: s.start * durationScale, tWind: s.tWind * durationScale, tSlash: s.tSlash * durationScale,
      tHold: s.tHold === undefined ? undefined : s.tHold * durationScale, trailSpan: s.trailSpan * durationScale,
      sampleMatrix: t => s.sampleMatrix(t / durationScale),
    })),
    hitWindows: source.hitWindows.map(h => ({ ...h, tStart: h.tStart * durationScale, tEnd: h.tEnd * durationScale })),
    evalFrame: t => source.evalFrame(t / durationScale),
  };
  const move: CombatMoveDef = {
    ...strike, id, name, kinematic, slot: 'special', cooldown: 0, staminaCost: 0, ultimateGainOnHit: 0,
    lungeEndAt: strike.lungeEndAt * durationScale, startupSec: strike.startupSec * durationScale,
    comboCancelAt: kinematic.dur, evadeCancelAt: kinematic.dur,
  };
  ripostes.set(strike, move);
  return move;
}
