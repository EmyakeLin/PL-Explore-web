import { Matrix4, Vector3 } from 'three';
import type { KinematicFrame, KinematicMoveSpec } from '../render/swingRig.js';
import { buildPackMoveDef } from '../weapons/types.js';
import type { ProjectileSpawnSpec, WeaponCombatKit } from './types.js';

export type CreatureId = 'shale_crawler' | 'lantern_moth' | 'copper_ram' | 'echo_cup' | 'prism_newt';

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
const ram: CreatureProfile = {
  id: 'copper_ram', name: '铜角奔兽', hp: 132, armor: 18, poise: 58, speed: 2.15, attackRange: 3.9, interval: 3.7,
};
const cup: CreatureProfile = {
  id: 'echo_cup', name: '回声盏菇', hp: 106, armor: 0, poise: 42, speed: 1.45, attackRange: 3, interval: 3.35,
};
const newt: CreatureProfile = {
  id: 'prism_newt', name: '扇尾晶蜥', hp: 94, armor: 8, poise: 36, speed: 1.95, attackRange: 6, keepDistance: 4.5, interval: 3.8,
};
const profiles = new Map<string, CreatureProfile>([crawler, moth, ram, cup, newt].map(profile => [profile.id, profile]));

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

const crystalFan: ProjectileSpawnSpec = {
  speed: 4.1, maxRange: 7, radius: .12, spawnForward: .35, spawnHeight: .57,
  colorHex: '#7ee7db', visualStyle: 'scatter_pellet', fanAnglesRad: [-.48, 0, .48],
};

interface CreatureStrike {
  id: string; name: string; subtitle: string; color: string;
  wind: number; active: number; recover: number; height: number; travel: number;
  geometry: KinematicMoveSpec['hitWindows'][number]['geometry'];
  impulse: number; penetration: number;
}
function strike(profile: CreatureProfile, spec: CreatureStrike): KinematicMoveSpec {
  const { wind, active, recover, geometry } = spec;
  const end = wind + active;
  return {
    id: spec.id, name: spec.name, subtitle: spec.subtitle, weaponKey: profile.id,
    dur: end + recover, echoAt: wind + active / 2, echoColorHex: spec.color,
    segments: [{ key: 'wind', len: wind }, { key: 'slash', len: active }, { key: 'rec', len: recover }],
    slashWindows: [],
    hitWindows: [{
      id: spec.id, tStart: wind, tEnd: end, geometry,
      sweetSpot: { idealMin: geometry.minReach, idealMax: geometry.maxReach, sweetBonus: 1, innerEfficiency: 1 },
      math: { domainLayer: 'momentum', dynamics: { impulse: spec.impulse, penetration: spec.penetration,
        initiative: .15, guardBreakBias: 0 }, shaping: { balanceDelta: 0, forceRetreat: 0, pushAngleRad: 0 }, sensitivity },
    }],
    evalFrame(t) {
      const u = Math.max(0, Math.min(1, (t - wind) / active));
      return bodyPose(spec.travel * u, spec.height, spec.name, t < wind ? 'wind' : t <= end ? 'slash' : 'rec');
    },
  };
}
const charge = strike(ram, {
  id: 'copper_charge', name: '撞钟', subtitle: '双角压低，沿直线冲过', color: '#ffad63',
  wind: .84, active: .38, recover: .95, height: .52, travel: 3.1, impulse: .38, penetration: .12,
  geometry: { shape: 'capsule_sweep', frame: 'actor_facing', minReach: 0, maxReach: .95, width: .46,
    verticalPlane: 'mid', checkWallClank: false },
});
const peal = strike(cup, {
  id: 'echo_peal', name: '空心钟鸣', subtitle: '盏沿张开，震响周身一圈', color: '#e5a3ff',
  wind: 1, active: .18, recover: .76, height: .65, travel: 0, impulse: .24, penetration: .09,
  geometry: { shape: 'annular_sector', frame: 'actor_facing', minReach: 1.65, maxReach: cup.attackRange,
    arcStartRad: -Math.PI, arcEndRad: Math.PI, verticalPlane: 'all', checkWallClank: false },
});
const volley = strike(newt, {
  id: 'prism_volley', name: '开屏晶雨', subtitle: '尾扇竖起，三刺齐发', color: crystalFan.colorHex!,
  wind: .78, active: .15, recover: .75, height: crystalFan.spawnHeight!, travel: 0, impulse: .12, penetration: .06,
  geometry: { shape: 'projectile', frame: 'actor_facing', minReach: 0, maxReach: crystalFan.maxRange,
    radius: crystalFan.radius, verticalPlane: 'mid', checkWallClank: false },
});

function makeKit(profile: CreatureProfile, motion: KinematicMoveSpec, damage: number, projectile?: ProjectileSpawnSpec): WeaponCombatKit {
  const attack = buildPackMoveDef(motion, {
    slot: 'light', damage, guardDamage: damage, poiseDamage: damage * 0.5, staminaCost: 0,
    cooldown: 0, hitstop: 0.035, knockback: 0.55, comboCancelAt: motion.dur, evadeCancelAt: motion.dur,
    lungeEndAt: projectile ? 0 : motion.hitWindows[0]!.tEnd, lungeScale: 1,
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
  [ram.id, makeKit(ram, charge, 13)],
  [cup.id, makeKit(cup, peal, 10)],
  [newt.id, makeKit(newt, volley, 6, crystalFan)],
]);

export function getCreatureKit(id: string): WeaponCombatKit | undefined {
  return kits.get(id);
}
