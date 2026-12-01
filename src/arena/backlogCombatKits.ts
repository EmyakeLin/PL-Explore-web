import * as THREE from 'three';
import { GREATSWORD_MOVESET, RAPIER_MOVESET, PISTOL_MOVESET, LONGBOW_MOVESET } from '../render/backlogWeaponsMoveset.js';
import type { KinematicMoveSpec } from '../render/swingRig.js';
import { buildPackMoveDef, findPackKinematic } from '../weapons/types.js';
import type { CombatMoveDef, ProjectileSpawnSpec, WeaponCombatKit } from './types.js';

// Sequence the authored weapon clips on one animation clock. Each impact keeps
// its own geometry, source pose and damage window, even when a clip repeats.
function sequence(id: string, name: string, ...clips: KinematicMoveSpec[]): KinematicMoveSpec {
  let dur = 0;
  let travel = 0;
  const parts = clips.map(clip => {
    const start = dur;
    dur += clip.dur;
    // Preserve travel when the following clip starts its local root back at zero.
    const offset = travel - clip.evalFrame(0).rootPos.z;
    travel = offset + clip.evalFrame(clip.dur).rootPos.z;
    return { start, clip, offset };
  });
  const last = parts[parts.length - 1]!;
  return {
    ...clips[0]!, id, name, dur,
    segments: clips.flatMap(clip => clip.segments),
    hitWindows: parts.flatMap(({ start, clip }, index) => clip.hitWindows.map(hit => ({
      ...hit, id: id + '_' + index + '_' + hit.id, tStart: start + hit.tStart, tEnd: start + hit.tEnd,
    }))),
    slashWindows: parts.flatMap(({ start, clip, offset }) => clip.slashWindows.map(slash => ({
      ...slash, start: start + slash.start,
      sampleMatrix: t => slash.sampleMatrix(t).premultiply(new THREE.Matrix4().makeTranslation(0, 0, offset)),
    }))),
    echoAt: last.start + last.clip.echoAt,
    evalFrame(t) {
      const part = parts.find(p => t < p.start + p.clip.dur) ?? last;
      const frame = part.clip.evalFrame(Math.max(0, Math.min(part.clip.dur, t - part.start)));
      if (part.offset !== 0) {
        const shift = new THREE.Matrix4().makeTranslation(0, 0, part.offset);
        frame.rootPos.z += part.offset;
        frame.bladeMatrix.premultiply(shift);
        frame.sheathMatrix.premultiply(shift);
        if (frame.chargeGlint) frame.chargeGlint.pos.z += part.offset;
        if (frame.thrustLance) frame.thrustLance.origin.z += part.offset;
        if (frame.muzzleShotBeam) frame.muzzleShotBeam.origin.z += part.offset;
        if (frame.impactShock) frame.impactShock.pos.z += part.offset;
        for (const glint of frame.celStarGlints ?? []) glint.pos.z += part.offset;
      }
      return frame;
    },
  };
}

function attack(kinematic: KinematicMoveSpec, slot: CombatMoveDef['slot'], cooldown: number,
  rules: Partial<CombatMoveDef> & Pick<CombatMoveDef, 'comboCancelAt' | 'evadeCancelAt'>): CombatMoveDef {
  const firstHit = kinematic.hitWindows[0]!;
  return buildPackMoveDef(kinematic, {
    slot, cooldown, staminaCost: 0,
    damage: firstHit.math.damage ?? 0, poiseDamage: firstHit.math.poiseDamage ?? 0,
    guardDamage: firstHit.math.guardDamage ?? 0, hitstop: 0.052, knockback: 3.6,
    lungeEndAt: kinematic.echoAt, lungeScale: 1, ...rules,
  });
}

function locomotion(ready: KinematicMoveSpec): WeaponCombatKit['evalLocomotionFrame'] {
  return ({ state, time, stateTime, moveSpeedNorm, moveLocalX, moveLocalZ, evadeDirLocalX, evadeDirLocalZ }) => {
    const frame = ready.evalFrame(time % ready.dur);
    let lean = 0, roll = 0, height = 0, brace = 0;
    switch (state) {
      case 'move':
        height = Math.abs(Math.sin(time * 9.5)) * 0.05 * moveSpeedNorm;
        lean = moveLocalZ * 0.16 * moveSpeedNorm;
        roll = -moveLocalX * 0.13 * moveSpeedNorm;
        break;
      case 'guard':
        brace = Math.min(1, stateTime / 0.09);
        height = -0.09 * brace;
        break;
      case 'evade': {
        const step = Math.sin(Math.PI * Math.min(1, stateTime / 0.35));
        lean = evadeDirLocalZ * 0.38 * step;
        roll = -evadeDirLocalX * 0.38 * step;
        height = 0.1 * step;
        break;
      }
      case 'hitstun':
      case 'stagger':
        lean = -0.33;
        roll = 0.14 * Math.cos(stateTime * 9);
        break;
      case 'dead':
        lean = -1.4 * Math.min(1, stateTime / 0.45);
        break;
    }
    // Use the weapon's own idle matrices; bows and pistols have a different native axis.
    const shift = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(lean, 0, roll - brace * 0.38));
    shift.setPosition(0, height, brace * 0.18);
    frame.bladeMatrix.premultiply(shift);
    frame.sheathMatrix.premultiply(shift);
    frame.rootPos.y += height;
    frame.bodyPitch += lean;
    frame.bodyRoll += roll;
    return frame;
  };
}

function kit(name: string, accent: string, weight: number, strength: number, idle: KinematicMoveSpec,
  light: CombatMoveDef, special: CombatMoveDef, skill: CombatMoveDef, ultimate: CombatMoveDef): WeaponCombatKit {
  return {
    weaponId: idle.weaponKey, modelKey: idle.weaponKey, displayName: name, shortTag: name,
    accentColorHex: accent, weight, requiredStrength: strength, initialWeaponState: {},
    lightCombo: [light], resolveSpecialMove: () => special, resolveSkillMove: () => skill,
    resolveUltimateMove: () => ultimate, evalLocomotionFrame: locomotion(idle),
  };
}

const gs = (id: string) => findPackKinematic(GREATSWORD_MOVESET, id);
const rapier = (id: string) => findPackKinematic(RAPIER_MOVESET, id);
const pistol = (id: string) => findPackKinematic(PISTOL_MOVESET, id);
const bow = (id: string) => findPackKinematic(LONGBOW_MOVESET, id);

const cut = gs('gs_wide_cleave'), crush = gs('gs_overhead_crush'), pommel = gs('gs_pommel_check');
const jab = rapier('rapier_feint_jab'), lunge = rapier('rapier_heart_lunge'), parry = rapier('rapier_sheath_parry');
const snap = pistol('pistol_snap_shot');
const fanClip = pistol('pistol_fan_suppress');
const arrow = bow('bow_pinning_arrow'), draw = bow('bow_draw');
const bullet: ProjectileSpawnSpec = { speed: 40, maxRange: 9.5, radius: 0.16, visualStyle: 'tracer', colorHex: '#FFBC86' };
const shaft: ProjectileSpawnSpec = { speed: 25, maxRange: 14, radius: 0.17, visualStyle: 'tracer', colorHex: '#93F9EC' };

// The existing animation flashes its muzzle once at 0.15s and again at 0.24s.
// Give each release its own projectile instead of emitting both at the first flash.
const suppress: KinematicMoveSpec = {
  ...fanClip,
  hitWindows: [-0.04, 0.05].map((angle, i) => {
    const source = fanClip.hitWindows[0]!;
    const tStart = source.tStart + i * 0.09;
    return { ...source, id: source.id + '_' + i, tStart, tEnd: tStart + 0.075,
      math: { ...source.math, damage: 13, guardDamage: 14, poiseDamage: 8 },
      spawnProjectiles: { ...bullet, maxRange: 8.5, fanAnglesRad: [angle], colorHex: i ? '#38F2FF' : '#FF8C32' } };
  }),
};

function buildPistolKit(): WeaponCombatKit {
  const capacity = 12;
  const reserveRounds = (n: number): CombatMoveDef['applyStartState'] =>
    state => { state.ammo = Math.max(0, Number(state.ammo ?? capacity) - n); };
  const light = attack(snap, 'light', 0, { comboCancelAt: .30, evadeCancelAt: .28,
    delivery: 'projectile', projectile: bullet, applyStartState: reserveRounds(1) });
  const special = attack(suppress, 'special', 0.60, {
    comboCancelAt: .53, evadeCancelAt: .49,
    delivery: 'projectile', projectile: bullet, ultimateGainOnHit: 3, applyStartState: reserveRounds(2),
  });
  const skill = attack(sequence('pistol_piercing_pair', '追点双发', snap, snap), 'skill', 2.1, {
    comboCancelAt: .60, evadeCancelAt: .56,
    delivery: 'projectile', projectile: bullet, rangedShieldPenetration: 0.60, ultimateGainOnHit: 4, applyStartState: reserveRounds(2),
  });
  const reloadClip = pistol('pistol_reload');
  const reload = buildPackMoveDef(reloadClip, {
    slot: 'special', damage: 0, poiseDamage: 0, guardDamage: 0, staminaCost: 0, cooldown: 0.18,
    hitstop: 0, knockback: 0, comboCancelAt: reloadClip.dur, evadeCancelAt: 0.30,
    lungeEndAt: 0.38, lungeScale: 1, onEndStatePatch: { ammo: capacity },
  });
  // The finisher loads its own magazine, then leaves seven rounds after its five-shot sequence.
  const ultimate = attack(sequence('pistol_crossfire', '交错弹幕', reloadClip, suppress, snap, suppress), 'ultimate', 7.8, {
    comboCancelAt: 1.84, evadeCancelAt: 1.83,
    delivery: 'projectile', projectile: bullet, onEndStatePatch: { ammo: capacity - 5 },
  });
  return {
    ...kit('手枪', '#FFAE76', 0.68, 6, pistol('pistol_idle'), light, special, skill, ultimate),
    initialWeaponState: { ammo: capacity },
    resolveLightMove: (_, state) => ({ move: Number(state.ammo) >= 1 ? light : reload, nextComboIndex: 0 }),
    resolveSpecialMove: state => Number(state.ammo) >= 2 ? special : reload,
    resolveSkillMove: state => Number(state.ammo) >= 2 ? skill : reload,
    resolveUtilityMove: (action, state) => action === 'reload' && Number(state.ammo) < capacity ? reload : null,
    getStateBadge: state => ({ label: '弹匣 ' + state.ammo + '/' + capacity, colorHex: '#FFAE76' }),
  };
}

const quickArrow: KinematicMoveSpec = {
  ...arrow, id: 'bow_quick_arrow', name: '引弦平射',
  hitWindows: arrow.hitWindows.map(hit => ({ ...hit, math: { ...hit.math, damage: 15, guardDamage: 16, poiseDamage: 8 } })),
};

export const BACKLOG_COMBAT_KITS: WeaponCombatKit[] = [
  kit('双手巨剑', '#FFA94D', 1.55, 14, gs('gs_idle'),
    attack(cut, 'light', 0, { comboCancelAt: .81, evadeCancelAt: .75 }),
    attack(pommel, 'special', 0.63, { comboCancelAt: .39, evadeCancelAt: .36, ultimateGainOnHit: 4 }),
    attack(crush, 'skill', 2.7, { comboCancelAt: .86, evadeCancelAt: .80, heavyBreak: true, forcesRetreat: true, ultimateGainOnHit: 9 }),
    attack(sequence('gs_sundering_finish', '断岳连峰', cut, crush), 'ultimate', 8,
      { comboCancelAt: 1.66, evadeCancelAt: 1.54, heavyBreak: true, forcesRetreat: true, knockback: 5.8 })),
  kit('刺剑', '#E9D78E', 0.77, 7, rapier('rapier_idle'),
    attack(jab, 'light', 0, { comboCancelAt: .31, evadeCancelAt: .29 }),
    attack(sequence('rapier_sheath_return', '拨鞘回锋', parry, jab), 'special', 0.72,
      { comboCancelAt: .71, evadeCancelAt: .66, blocksProjectile: true, ultimateGainOnHit: 4 }),
    attack(lunge, 'skill', 2.3, { comboCancelAt: .55, evadeCancelAt: .51, ultimateGainOnHit: 8 }),
    attack(sequence('rapier_triple_finish', '三点连星', jab, jab, lunge), 'ultimate', 7.5,
      { comboCancelAt: 1.18, evadeCancelAt: 1.09, heavyBreak: true })),
  buildPistolKit(),
  kit('长弓', '#86EFCA', 0.92, 9, bow('bow_idle'),
    attack(quickArrow, 'light', 0, { comboCancelAt: .47, evadeCancelAt: .44, delivery: 'projectile', projectile: shaft }),
    attack(sequence('bow_fork', '分岔双矢', quickArrow), 'special', 0.8,
      { comboCancelAt: .47, evadeCancelAt: .44, delivery: 'projectile', projectile: { ...shaft, fanAnglesRad: [-0.10, 0.10] }, ultimateGainOnHit: 5 }),
    attack(arrow, 'skill', 2.6, { comboCancelAt: .47, evadeCancelAt: .44, delivery: 'projectile', projectile: shaft, forcesRetreat: true, ultimateGainOnHit: 8 }),
    attack(sequence('bow_full_draw_finish', '满引封径', draw, quickArrow, arrow), 'ultimate', 8.5,
      { comboCancelAt: 1.29, evadeCancelAt: 1.20, delivery: 'projectile', projectile: { ...shaft, fanAnglesRad: [-0.19, 0, 0.19] }, forcesRetreat: true })),
];
