import { ActionPrimitive, ResonanceProfile, ResonanceSystem } from './types.js';

/**
 * 十大共鸣体系元数据（完全对应设定图）
 */
export const RESONANCE_SYSTEM_META: Record<
  ResonanceSystem,
  { name: string; domain: string }
> = {
  force: { name: '力量系', domain: '对有质量的物体施力，改变其运动状态' },
  control: { name: '控制系', domain: '增强或削弱一种变化随时间累积的作用' },
  time: { name: '时间系', domain: '时间自身的流逝，包括加速、减速、暂停和跳跃' },
  space: { name: '空间系', domain: '空间结构和距离，包括压缩、切割和折跃' },
  electromagnetic: { name: '电磁系', domain: '电荷运动、电磁场和电磁波' },
  order: { name: '秩序系', domain: '物理体系的有序或混乱程度' },
  temperature: { name: '温度系', domain: '温度变化及其极端状态，包括光点零度' },
  shaping: { name: '塑造系', domain: '物质的创生、毁灭与转化' },
  energy: { name: '能量系', domain: '能量与信息的传递' },
  lightpoint: { name: '光点系', domain: '光点密度与形态群' },
};

/**
 * 计算信物共鸣的实际精神力消耗与效能系数。
 * 严格实现设定：
 * - 持有者理解越深，同样的精神力用在「专精」上越有效（消耗更低、效能更高）；
 * - 施展同体系其他能力（泛用）也会有所进步，只是付出的精神力明显更多。
 */
export function computeResonanceCostAndPotency(
  action: ActionPrimitive,
  profile: ResonanceProfile
): { spiritCost: number; potencyMult: number } {
  if (!action.resonanceMeta) {
    return { spiritCost: action.spiritCost ?? 0, potencyMult: 1.0 };
  }
  const { baseSpiritCost, isSpecialty } = action.resonanceMeta;
  const comp = Math.max(0, profile.comprehension);

  if (profile.availability === 'external_artifact') {
    // 外物绑定共鸣：固定效率，能耗略高，不受原生信物高阶理解度深度减免
    return {
      spiritCost: Math.round(baseSpiritCost * 1.25),
      potencyMult: 0.92 + comp * 0.02,
    };
  }

  if (isSpecialty) {
    const cost = Math.max(6, Math.round(baseSpiritCost / (1 + comp * 0.14)));
    const potency = Number((1.0 + comp * 0.075).toFixed(3));
    return { spiritCost: cost, potencyMult: potency };
  } else {
    // 同体系泛用权能：会随理解度略有进步，但精神力代价高得多
    const cost = Math.max(18, Math.round((baseSpiritCost * 1.95) / (1 + comp * 0.045)));
    const potency = Number((0.88 + comp * 0.03).toFixed(3));
    return { spiritCost: cost, potencyMult: potency };
  }
}

/**
 * 十大体系的通用法则干预原语库
 * 每个体系直接作用于四层战斗模型中的“五维态势 / 四条因果通道 / 地形障碍”，而非单纯数值大招。
 */
export const SYSTEM_RESONANCE_ACTIONS: Record<ResonanceSystem, ActionPrimitive[]> = {
  space: [
    {
      id: 'res_space_inscribed_cut',
      name: '铭刻之心·刃际切分',
      sourceType: 'resonance',
      delivery: 'spatial_cut',
      domainLayer: 'spacetime',
      dynamics: { impulse: 0.5, penetration: 0.96, initiative: 0.88, reach: 2.9, arcRad: 1.1, guardBreakBias: 0.95 },
      phases: { startup: 0.16, active: 0.1, recovery: 0.24 },
      movement: { lungeDist: 0.9 },
      intentTags: ['alter_rule', 'finisher'],
      sensitivity: {
        balanceDeficit: 0.75,
        freedomDeficit: 0.9,
        guardExposure: 0.85,
        recoveryWindow: 0.85,
        prepAbsence: 0.75,
        cognitiveDisrupt: 0.6,
      },
      pressureProfile: { balanceDamage: 0.4, weaponDisplace: 0.75, guardShiftRad: 0.9 },
      resonanceMeta: {
        system: 'space',
        isSpecialty: true, // 「铭刻之心」专精：剑刃与物体接触处切分空间
        baseSpiritCost: 22,
        resistedByFormResilience: true,
      },
      specialRule: { type: 'spatial_cut_guard', bypassRatio: 0.85, cutObstacle: true },
    },
    {
      id: 'res_space_fold_step',
      name: '空间折跃（体系泛用）',
      sourceType: 'resonance',
      delivery: 'self_shift',
      domainLayer: 'spacetime',
      dynamics: { impulse: 0, penetration: 0, initiative: 0.96, reach: 5.5, arcRad: 0 },
      phases: { startup: 0.1, active: 0.05, recovery: 0.12 },
      intentTags: ['alter_rule', 'setup_prep'],
      sensitivity: {
        balanceDeficit: 0,
        freedomDeficit: 0,
        guardExposure: 0,
        recoveryWindow: 0,
        prepAbsence: 0,
        cognitiveDisrupt: 0,
      },
      pressureProfile: { balanceDamage: 0, weaponDisplace: 0 },
      prepProduces: [
        { kind: 'spatial_mark', label: '折跃袭背锚点', duration: 3.5, potency: 1.15 },
      ],
      resonanceMeta: {
        system: 'space',
        isSpecialty: false,
        baseSpiritCost: 22,
        resistedByFormResilience: false,
      },
      specialRule: { type: 'spatial_blink', maxDist: 4.5 },
    },
  ],

  force: [
    {
      id: 'res_force_impulse_shove',
      name: '质量施力·断势推冲',
      sourceType: 'resonance',
      delivery: 'ray',
      domainLayer: 'momentum',
      dynamics: { impulse: 1.35, penetration: 0.35, initiative: 0.9, reach: 6.0, arcRad: 0.65, guardBreakBias: 0.7 },
      phases: { startup: 0.12, active: 0.08, recovery: 0.2 },
      intentTags: ['force_retreat', 'break_balance', 'alter_rule'],
      sensitivity: {
        balanceDeficit: 0.8,
        freedomDeficit: 1.0,
        guardExposure: 0.5,
        recoveryWindow: 0.6,
        prepAbsence: 0.5,
        cognitiveDisrupt: 0.4,
      },
      pressureProfile: { balanceDamage: 0.75, weaponDisplace: 0.65, forcedRetreatSec: 1.8 },
      resonanceMeta: {
        system: 'force',
        isSpecialty: true,
        baseSpiritCost: 20,
        resistedByFormResilience: true,
      },
      specialRule: { type: 'force_impulse', pushDist: 2.8, balanceShock: 0.62 },
    },
  ],

  time: [
    {
      id: 'res_time_anchor_echo',
      name: '时流锚定·残响凝滞',
      sourceType: 'resonance',
      delivery: 'zone',
      domainLayer: 'spacetime',
      dynamics: { impulse: 0, penetration: 0, initiative: 0.94, reach: 8.0, arcRad: Math.PI * 2 },
      phases: { startup: 0.1, active: 0.1, recovery: 0.12 },
      intentTags: ['alter_rule', 'setup_prep'],
      sensitivity: {
        balanceDeficit: 0.3,
        freedomDeficit: 0.2,
        guardExposure: 0.2,
        recoveryWindow: 0.95,
        prepAbsence: 0.3,
        cognitiveDisrupt: 0.2,
      },
      pressureProfile: { balanceDamage: 0.15, weaponDisplace: 0.25 },
      resonanceMeta: {
        system: 'time',
        isSpecialty: true,
        baseSpiritCost: 24,
        resistedByFormResilience: true,
      },
      specialRule: { type: 'time_freeze_intents', extendSeconds: 5.0, slowTargetRecovery: 0.55 },
    },
  ],

  control: [
    {
      id: 'res_control_accumulate',
      name: '累积增幅·滚雪球',
      sourceType: 'resonance',
      delivery: 'self_shift',
      domainLayer: 'spacetime',
      dynamics: { impulse: 0, penetration: 0, initiative: 0.9, reach: 0, arcRad: 0 },
      phases: { startup: 0.1, active: 0.1, recovery: 0.1 },
      intentTags: ['alter_rule', 'setup_prep'],
      sensitivity: { balanceDeficit: 0, freedomDeficit: 0, guardExposure: 0, recoveryWindow: 0, prepAbsence: 0, cognitiveDisrupt: 0 },
      pressureProfile: { balanceDamage: 0, weaponDisplace: 0 },
      resonanceMeta: { system: 'control', isSpecialty: true, baseSpiritCost: 20, resistedByFormResilience: false },
      specialRule: { type: 'control_amplify', amplifyFactor: 1.35, duration: 5.0 },
    },
  ],

  temperature: [
    {
      id: 'res_temp_zero_field',
      name: '光点零度·凝滑冻域',
      sourceType: 'resonance',
      delivery: 'zone',
      domainLayer: 'material',
      dynamics: { impulse: 0.2, penetration: 0.2, initiative: 0.85, reach: 6.5, arcRad: Math.PI * 2 },
      phases: { startup: 0.15, active: 0.12, recovery: 0.18 },
      intentTags: ['alter_rule', 'break_balance', 'seal_flank'],
      sensitivity: { balanceDeficit: 0.6, freedomDeficit: 0.8, guardExposure: 0.2, recoveryWindow: 0.4, prepAbsence: 0.3, cognitiveDisrupt: 0.2 },
      pressureProfile: { balanceDamage: 0.45, weaponDisplace: 0.2, freedomSealRadius: 2.2 },
      resonanceMeta: { system: 'temperature', isSpecialty: true, baseSpiritCost: 22, resistedByFormResilience: true },
      specialRule: { type: 'temp_chill_zone', radius: 2.5, duration: 6.0, slipPenalty: 0.55 },
    },
  ],

  electromagnetic: [
    {
      id: 'res_em_field_deflect',
      name: '磁轨偏转场',
      sourceType: 'resonance',
      delivery: 'zone',
      domainLayer: 'material',
      dynamics: { impulse: 0.45, penetration: 0.15, initiative: 0.92, reach: 5.5, arcRad: Math.PI },
      phases: { startup: 0.1, active: 0.15, recovery: 0.14 },
      intentTags: ['alter_rule', 'guard'],
      sensitivity: { balanceDeficit: 0.2, freedomDeficit: 0.2, guardExposure: 0.75, recoveryWindow: 0.5, prepAbsence: 0.3, cognitiveDisrupt: 0.2 },
      pressureProfile: { balanceDamage: 0.15, weaponDisplace: 0.65, guardShiftRad: 0.85 },
      resonanceMeta: { system: 'electromagnetic', isSpecialty: true, baseSpiritCost: 20, resistedByFormResilience: true },
      specialRule: { type: 'em_deflect_metal', duration: 4.5, disruptWeaponPos: 0.55 },
    },
  ],

  order: [
    {
      id: 'res_order_entropy_spike',
      name: '熵乱扰动·散势',
      sourceType: 'resonance',
      delivery: 'mental_signal',
      domainLayer: 'spacetime',
      dynamics: { impulse: 0.2, penetration: 0.1, initiative: 0.88, reach: 6.0, arcRad: Math.PI },
      phases: { startup: 0.14, active: 0.1, recovery: 0.16 },
      intentTags: ['alter_rule', 'disrupt_chain'],
      sensitivity: { balanceDeficit: 0.5, freedomDeficit: 0.4, guardExposure: 0.5, recoveryWindow: 0.5, prepAbsence: 0.2, cognitiveDisrupt: 0.8 },
      pressureProfile: { balanceDamage: 0.45, weaponDisplace: 0.45 },
      resonanceMeta: { system: 'order', isSpecialty: true, baseSpiritCost: 24, resistedByFormResilience: true },
      specialRule: { type: 'order_scramble', balancePenalty: 0.42, clearPrepCount: 2 },
    },
  ],

  shaping: [
    {
      id: 'res_shaping_voxel_wall',
      name: '物质创生·体素断墙',
      sourceType: 'resonance',
      delivery: 'zone',
      domainLayer: 'material',
      dynamics: { impulse: 0.4, penetration: 0, initiative: 0.84, reach: 5.5, arcRad: Math.PI },
      phases: { startup: 0.16, active: 0.12, recovery: 0.16 },
      intentTags: ['alter_rule', 'seal_flank'],
      sensitivity: { balanceDeficit: 0.2, freedomDeficit: 1.0, guardExposure: 0.3, recoveryWindow: 0.3, prepAbsence: 0.3, cognitiveDisrupt: 0.2 },
      pressureProfile: { balanceDamage: 0.2, weaponDisplace: 0.2, freedomSealRadius: 2.0 },
      resonanceMeta: { system: 'shaping', isSpecialty: true, baseSpiritCost: 22, resistedByFormResilience: false },
      specialRule: { type: 'shaping_wall', radius: 1.2, duration: 8.0 },
    },
  ],

  energy: [
    {
      id: 'res_energy_cutoff',
      name: '能流截断',
      sourceType: 'resonance',
      delivery: 'ray',
      domainLayer: 'material',
      dynamics: { impulse: 0.3, penetration: 0.35, initiative: 0.92, reach: 7.0, arcRad: 0.45 },
      phases: { startup: 0.12, active: 0.08, recovery: 0.18 },
      intentTags: ['alter_rule', 'disrupt_chain'],
      sensitivity: { balanceDeficit: 0.3, freedomDeficit: 0.2, guardExposure: 0.5, recoveryWindow: 0.9, prepAbsence: 0.4, cognitiveDisrupt: 0.7 },
      pressureProfile: { balanceDamage: 0.25, weaponDisplace: 0.35 },
      resonanceMeta: { system: 'energy', isSpecialty: true, baseSpiritCost: 20, resistedByFormResilience: true },
      specialRule: { type: 'energy_siphon', spiritDrain: 24, interruptCast: true },
    },
  ],

  lightpoint: [
    {
      id: 'res_lightpoint_collapse',
      name: '形态群塌缩',
      sourceType: 'resonance',
      delivery: 'ray',
      domainLayer: 'spacetime',
      dynamics: { impulse: 0.45, penetration: 0.7, initiative: 0.86, reach: 6.5, arcRad: 0.6 },
      phases: { startup: 0.18, active: 0.12, recovery: 0.22 },
      intentTags: ['alter_rule', 'finisher'],
      sensitivity: { balanceDeficit: 0.65, freedomDeficit: 0.65, guardExposure: 0.65, recoveryWindow: 0.7, prepAbsence: 0.7, cognitiveDisrupt: 0.8 },
      pressureProfile: { balanceDamage: 0.4, weaponDisplace: 0.4 },
      resonanceMeta: { system: 'lightpoint', isSpecialty: true, baseSpiritCost: 28, resistedByFormResilience: true },
      specialRule: { type: 'lightpoint_erode', formDamage: 45 },
    },
  ],
};

/**
 * 无信物角色的专属“杀手锏”（非超自然权能，而是智谋断链 / 体能极境爆发）
 */
export const NON_RELIC_TRUMPS: Record<'intellect_sever' | 'burst_overclock', ActionPrimitive> = {
  intellect_sever: {
    id: 'trump_intellect_sever',
    name: '破局直觉·斩链（无信物杀手锏）',
    sourceType: 'trump',
    delivery: 'mental_signal',
    domainLayer: 'cognitive',
    dynamics: { impulse: 0.2, penetration: 0, initiative: 0.99, reach: 9.0, arcRad: Math.PI * 2 },
    phases: { startup: 0.06, active: 0.08, recovery: 0.1 },
    intentTags: ['disrupt_chain', 'setup_prep'],
    sensitivity: { balanceDeficit: 0.2, freedomDeficit: 0.2, guardExposure: 0.5, recoveryWindow: 0.7, prepAbsence: 0.1, cognitiveDisrupt: 0.9 },
    pressureProfile: { balanceDamage: 0.2, weaponDisplace: 0.35 },
    prepProduces: [
      { kind: 'tactical_read', label: '洞悉破链', duration: 4.5, potency: 1.25 },
    ],
    cooldown: 6.5,
    allowRecoveryCancel: true,
    specialRule: { type: 'trump_sever_chain', clearEnemyIntents: 3, clearEnemyPreps: 2 },
  },
  burst_overclock: {
    id: 'trump_burst_overclock',
    name: '凡人极境·超频连斩（无信物杀手锏）',
    sourceType: 'trump',
    delivery: 'self_shift',
    domainLayer: 'momentum',
    dynamics: { impulse: 0.3, penetration: 0, initiative: 0.99, reach: 0, arcRad: 0 },
    phases: { startup: 0.05, active: 0.08, recovery: 0.05 },
    intentTags: ['setup_prep'],
    sensitivity: { balanceDeficit: 0, freedomDeficit: 0, guardExposure: 0, recoveryWindow: 0, prepAbsence: 0, cognitiveDisrupt: 0 },
    pressureProfile: { balanceDamage: 0, weaponDisplace: 0 },
    prepProduces: [
      {
        kind: 'evade_poise',
        label: '极境应急步',
        duration: 4.0,
        potency: 1.2,
        reactiveTrigger: 'on_clash_loss',
      },
    ],
    cooldown: 8.0,
    allowRecoveryCancel: true,
    specialRule: { type: 'trump_overclock', recoveryScale: 0.45, duration: 4.5 },
  },
};

/** 快捷构造函数：原生信物 / 外物绑定 / 纯无信物（共鸣不可用） */
export function createInscribedHeartProfile(comprehension = 6): ResonanceProfile {
  return {
    availability: 'innate_relic',
    displayLabel: '空间系 · 信物「铭刻之心」',
    system: 'space',
    relicName: '铭刻之心',
    specialtyDescription: '曾被当作长剑使用，最擅长在剑刃与物体接触处切分空间。',
    comprehension,
    actions: SYSTEM_RESONANCE_ACTIONS.space,
  };
}

export function createSystemRelicProfile(
  system: ResonanceSystem,
  relicName: string,
  comprehension = 5
): ResonanceProfile {
  return {
    availability: 'innate_relic',
    displayLabel: `${RESONANCE_SYSTEM_META[system].name} · 信物「${relicName}」`,
    system,
    relicName,
    specialtyDescription: RESONANCE_SYSTEM_META[system].domain,
    comprehension,
    actions: SYSTEM_RESONANCE_ACTIONS[system],
  };
}

export function createExternalArtifactProfile(
  system: ResonanceSystem,
  artifactName: string,
  charges = 2
): ResonanceProfile {
  const baseAction = SYSTEM_RESONANCE_ACTIONS[system][0];
  return {
    availability: 'external_artifact',
    displayLabel: `外物借鸣 · 「${artifactName}」(${RESONANCE_SYSTEM_META[system].name})`,
    system,
    relicName: artifactName,
    comprehension: 2,
    externalCharges: charges,
    actions: baseAction ? [baseAction] : [],
  };
}

export function createNoRelicProfile(
  trumpStyle: 'intellect_sever' | 'burst_overclock'
): ResonanceProfile {
  return {
    availability: 'unavailable',
    displayLabel: '共鸣不可用',
    comprehension: 0,
    actions: [],
    nonRelicTrump: NON_RELIC_TRUMPS[trumpStyle],
    nativeFormResilienceBonus: 4, // 无信物者原生形态韧性更高，更难被共鸣改写
  };
}
