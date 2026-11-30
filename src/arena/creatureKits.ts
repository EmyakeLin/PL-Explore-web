import { Matrix4, Vector3 } from 'three';
import type { KinematicFrame, KinematicMoveSpec } from '../render/swingRig.js';
import { buildPackMoveDef } from '../weapons/types.js';
import type { ProjectileSpawnSpec, WeaponCombatKit } from './types.js';

export type CreatureId = 'shale_crawler' | 'lantern_moth';

export interface CreatureProfile {
  id: CreatureId;
  name: string;
  hp: number;
  armor: number;
  poise: number;
  speed: number;
  /** Distance at which the animal commits to its attack. */
  attackRange: number;
  /** Retreat between shots when an opponent closes inside this distance. */
  keepDistance?: number;
  /** Minimum game-time seconds between the starts of two attacks. */
  interval: number;
}

const crawler: CreatureProfile = {
  id: 'shale_crawler', name: '灰壳爬虫', hp: 124, armor: 32, poise: 54, speed: 2.35, attackRange: 2, interval: 2.2,
};
const moth: CreatureProfile = {
  id: 'lantern_moth', name: '浮灯蛾', hp: 88, armor: 0, poise: 34, speed: 1.75, attackRange: 5.8, keepDistance: 3.8, interval: 3.1,
};
const profiles = new Map<string, CreatureProfile>([crawler, moth].map(profile => [profile.id, profile]));

export function getCreatureProfile(id: string): Readonly<CreatureProfile> | undefined {
  return profiles.get(id);
}

// Creature meshes animate their own limbs. The combat kernel still needs a root trajectory
// and a local contact position for movement, hit effects and replay sampling.
function bodyPose(z: number, height: number, phase: string, phaseKey: KinematicFrame['phaseKey']): KinematicFrame {
  return {
    rootPos: new Vector3(0, 0, z), bladeMatrix: new Matrix4().makeTranslation(0, height, z + 0.35),
    sheathMatrix: new Matrix4(), bodyYaw: 0, bodyRoll: 0, bodyPitch: 0, squash: 1,
    phase, phaseKey, slashActive: false,
  };
}

const sensitivity = { balanceDeficit: 0, freedomDeficit: 0, guardExposure: 0, recoveryWindow: 0, prepAbsence: 0, cognitiveDisrupt: 0 };
const pounce: KinematicMoveSpec = {
  id: 'shale_pounce', name: '碎石短扑', subtitle: '缩足蓄势，直线扑咬', weaponKey: crawler.id,
  dur: 1.26, echoAt: 0.61, echoColorHex: '#d0b699',
  segments: [{ key: 'wind', len: 0.48 }, { key: 'slash', len: 0.21 }, { key: 'rec', len: 0.57 }],
  slashWindows: [],
  hitWindows: [{
    id: 'mandibles', tStart: 0.52, tEnd: 0.69,
    geometry: { shape: 'annular_sector', frame: 'actor_facing', minReach: 0, maxReach: 1.05,
      arcStartRad: -0.68, arcEndRad: 0.68, verticalPlane: 'low', checkWallClank: false },
    sweetSpot: { idealMin: 0, idealMax: 1.05, sweetBonus: 1, innerEfficiency: 1 },
    math: { domainLayer: 'momentum', dynamics: { impulse: 0.22, penetration: 0.10, initiative: 0.18, guardBreakBias: 0 },
      shaping: { balanceDelta: 0, forceRetreat: 0, pushAngleRad: 0 }, sensitivity },
  }],
  evalFrame(t) {
    const u = Math.max(0, Math.min(1, (t - 0.48) / 0.20));
    const travel = 0.85 * u * u * (3 - 2 * u);
    return bodyPose(travel, 0.29, this.name, t < 0.48 ? 'wind' : t <= 0.69 ? 'slash' : 'rec');
  },
};
const pollen: ProjectileSpawnSpec = {
  speed: 3.8, maxRange: 7, radius: 0.18, spawnForward: 0.16, spawnHeight: 0.90,
  visualStyle: 'scatter_pellet', colorHex: '#ffe891',
};
const spit: KinematicMoveSpec = {
  id: 'lantern_pollen', name: '灯粉弹', subtitle: '腹灯蓄亮，吐出单枚光团', weaponKey: moth.id,
  dur: 1.50, echoAt: 0.80, echoColorHex: pollen.colorHex!,
  segments: [{ key: 'wind', len: 0.8 }, { key: 'slash', len: 0.12 }, { key: 'rec', len: 0.58 }],
  slashWindows: [],
  hitWindows: [{
    id: 'pollen_release', tStart: 0.8, tEnd: 0.92,
    geometry: { shape: 'projectile', frame: 'actor_facing', minReach: 0, maxReach: pollen.maxRange,
      radius: pollen.radius, verticalPlane: 'mid', checkWallClank: false },
    sweetSpot: { idealMin: 0, idealMax: pollen.maxRange, sweetBonus: 1, innerEfficiency: 1 },
    math: { domainLayer: 'momentum', dynamics: { impulse: 0.12, penetration: 0.05, initiative: 0.12, guardBreakBias: 0 },
      shaping: { balanceDelta: 0, forceRetreat: 0, pushAngleRad: 0 }, sensitivity },
  }],
  evalFrame(t) {
    return bodyPose(0, 0.9, this.name, t < 0.8 ? 'wind' : t <= 0.92 ? 'slash' : 'rec');
  },
};

function makeKit(profile: CreatureProfile, motion: KinematicMoveSpec, damage: number, projectile?: ProjectileSpawnSpec): WeaponCombatKit {
  const attack = buildPackMoveDef(motion, {
    slot: 'light', damage, guardDamage: damage, poiseDamage: damage * 0.5, staminaCost: 0,
    cooldown: 0, hitstop: 0.035, knockback: 0.55, comboCancelAt: motion.dur, evadeCancelAt: motion.dur,
    lungeEndAt: projectile ? 0 : 0.68, lungeScale: 1,
    delivery: projectile ? 'projectile' : 'melee', projectile, rangedShieldPenetration: 0,
  });
  return {
    weaponId: profile.id, modelKey: profile.id, displayName: profile.name, shortTag: profile.name,
    accentColorHex: motion.echoColorHex, weight: projectile ? 0.25 : 0.58, initialWeaponState: {},
    lightCombo: [attack],
    // The common fighter snapshot inspects every slot. Animals have one attack and no skill deck.
    resolveSpecialMove: () => attack, resolveSkillMove: () => attack, resolveUltimateMove: () => attack,
    evalLocomotionFrame: ({ state }) => bodyPose(0, projectile ? 0.9 : 0.29, state, 'rec'),
  };
}

const kits = new Map<string, WeaponCombatKit>([
  [crawler.id, makeKit(crawler, pounce, 9)],
  [moth.id, makeKit(moth, spit, 6, pollen)],
]);

export function getCreatureKit(id: string): WeaponCombatKit | undefined {
  return kits.get(id);
}
