/**
 * 自包含武器包：单手剑（有鞘） (one_handed_sword)
 *
 * 包含同目录建模 model.glb、运动学与单一权威判定窗数值 moveset.ts、
 * 语义特效槽位绑定及通用四槽位调度逻辑。
 */

import modelUrl from './model.glb?url';
import { createSheathedSwordLocomotion } from '../shared/locomotion.js';
import { buildPackMoveDef, findPackKinematic, type WeaponPack } from '../types.js';
import {
  ONE_HANDED_SWORD_MOVESET,
  evalKnightHipSheathMatrix,
  evalKnightReadyBlade,
} from './moveset.js';

const OHS_LIGHT_COMBO = [
  buildPackMoveDef(findPackKinematic(ONE_HANDED_SWORD_MOVESET, 'ohs_hit1'), {
    slot: 'light',
    damage: 14,
    poiseDamage: 7,
    guardDamage: 17,
    staminaCost: 11,
    cooldown: 0,
    hitstop: 0.048,
    knockback: 2.5,
    comboCancelAt: 0.34,
    evadeCancelAt: 0.36,
    lungeEndAt: 0.38,
    lungeScale: 1.50,
  }),
  buildPackMoveDef(findPackKinematic(ONE_HANDED_SWORD_MOVESET, 'ohs_hit2'), {
    slot: 'light',
    damage: 15,
    poiseDamage: 8,
    guardDamage: 19,
    staminaCost: 11,
    cooldown: 0,
    hitstop: 0.052,
    knockback: 2.8,
    comboCancelAt: 0.33,
    evadeCancelAt: 0.35,
    lungeEndAt: 0.36,
    lungeScale: 1.55,
  }),
  buildPackMoveDef(findPackKinematic(ONE_HANDED_SWORD_MOVESET, 'ohs_hit3'), {
    slot: 'light',
    damage: 18,
    poiseDamage: 12,
    guardDamage: 24,
    staminaCost: 13,
    cooldown: 0,
    hitstop: 0.060,
    knockback: 3.4,
    comboCancelAt: 0.36,
    evadeCancelAt: 0.38,
    lungeEndAt: 0.39,
    lungeScale: 1.60,
    heavyBreak: true,
    forcesRetreat: true,
  }),
  buildPackMoveDef(findPackKinematic(ONE_HANDED_SWORD_MOVESET, 'ohs_sovereign_pierce'), {
    slot: 'light',
    damage: 28,
    poiseDamage: 13,
    guardDamage: 28,
    staminaCost: 17,
    cooldown: 0,
    hitstop: 0.080,
    knockback: 5.2,
    comboCancelAt: 0.56,
    evadeCancelAt: 0.50,
    lungeEndAt: 0.38,
    lungeScale: 1.75,
    forcesRetreat: true,
    consumesPreps: ['counter_tempo', 'cross_tempo'],
  }),
];

const OHS_SPECIAL_SHEATH_BASH = buildPackMoveDef(findPackKinematic(ONE_HANDED_SWORD_MOVESET, 'ohs_sheath_bash'), {
  slot: 'special',
  damage: 16,
  poiseDamage: 16,
  guardDamage: 38,
  staminaCost: 14,
  cooldown: 0.85,
  ultimateGainOnHit: 4,
  hitstop: 0.064,
  knockback: 4.4,
  comboCancelAt: 0.36,
  evadeCancelAt: 0.36,
  lungeEndAt: 0.36,
  lungeScale: 1.55,
  heavyBreak: true,
  forcesRetreat: true,
  grantsPrep: { id: 'counter_tempo', label: '预备', duration: 3.6, potency: 0.55, colorHex: '#FFD479' },
});

const OHS_SKILL_TWILIGHT_CROSS = buildPackMoveDef(findPackKinematic(ONE_HANDED_SWORD_MOVESET, 'ohs_twilight_cross'), {
  slot: 'skill',
  damage: 18,
  poiseDamage: 12,
  guardDamage: 28,
  staminaCost: 22,
  cooldown: 2.2,
  ultimateGainOnHit: 8,
  hitstop: 0.068,
  knockback: 4.0,
  comboCancelAt: 0.56,
  evadeCancelAt: 0.50,
  lungeEndAt: 0.42,
  lungeScale: 1.75,
  heavyBreak: true,
  forcesRetreat: true,
  consumesPreps: ['counter_tempo'],
  grantsPrep: { id: 'cross_tempo', label: '预备', duration: 3.2, potency: 0.52, colorHex: '#9BE7FF' },
});

const OHS_ULTIMATE_VAULT_PLUNGE = buildPackMoveDef(findPackKinematic(ONE_HANDED_SWORD_MOVESET, 'ohs_vault_plunge'), {
  slot: 'ultimate',
  damage: 40,
  poiseDamage: 30,
  guardDamage: 60,
  staminaCost: 26,
  cooldown: 5.5,
  hitstop: 0.105,
  knockback: 6.4,
  comboCancelAt: 0.66,
  evadeCancelAt: 0.60,
  lungeEndAt: 0.48,
  lungeScale: 2.15,
  heavyBreak: true,
  forcesRetreat: true,
  consumesPreps: ['counter_tempo', 'cross_tempo'],
});

const ONE_HANDED_SWORD_PACK: WeaponPack = {
  id: 'one_handed_sword',
  displayName: '单手剑',
  shortTag: '单手剑',
  accentColorHex: '#5CE1FF',
  model: {
    url: modelUrl,
    align: 'y_to_z',
    hasSheathNode: true,
    sockets: [
      { name: 'blade_base', parent: 'weapon_main', localOffset: [0, 0, 0.08] },
      { name: 'blade_tip', parent: 'weapon_main', localOffset: [0, 0, 0.97] },
      { name: 'sheath', parent: 'body', localOffset: [-0.36, 0.56, 0.06] },
      { name: 'sheath_tip', parent: 'sheath', localOffset: [0, 0, 1.02] },
    ],
  },
  physics: {
    weight: 1.04,
    baseGuardArcHalfRad: Math.PI * 0.33,
    requiredStrength: 9,
  },
  initialBlackboard: { sheathed: false, sheathFlow: 0 },
  vfxBindings: {
    slash_primary: 'vfx_slash_silver',
    slash_offhand: 'vfx_slash_gold',
    slash_heavy: 'vfx_slash_sovereign',
    thrust_pierce: 'vfx_thrust_platinum',
    impact_heavy: 'vfx_shock_gold',
    impact_hit: 'vfx_hit_spark_amber',
    charge_glint: 'vfx_charge_glint',
  },
  moves: ONE_HANDED_SWORD_MOVESET,
  slots: {
    lightCombo: OHS_LIGHT_COMBO,
    resolveLight: (comboIndex) => ({
      move: OHS_LIGHT_COMBO[comboIndex % OHS_LIGHT_COMBO.length]!,
      nextComboIndex: (comboIndex + 1) % OHS_LIGHT_COMBO.length,
    }),
    resolveSpecial: () => OHS_SPECIAL_SHEATH_BASH,
    resolveSkill: () => OHS_SKILL_TWILIGHT_CROSS,
    resolveUltimate: () => OHS_ULTIMATE_VAULT_PLUNGE,
  },
  evalLocomotionFrame: createSheathedSwordLocomotion({
    evalReadyBlade: evalKnightReadyBlade,
    evalHipSheathMatrix: evalKnightHipSheathMatrix,
    idleYaw: -0.18,
  }),
};

export default ONE_HANDED_SWORD_PACK;
export { ONE_HANDED_SWORD_MOVESET };
