/**
 * 光点计划：八角笼 — 角色七维属性、1~25 级购点成长与制式装备数值核心
 *
 * 规则基线：
 * - 七维属性：力量 STR / 敏捷 DEX / 体质 CON / 智力 INT / 感知 PER / 魅力 CHA / 形态韧性 LR
 * - 玩家等级上限：1 ~ 25 级；玩家常规属性上限：20（生物理论上限 30）
 * - 建卡（Lv.1）：7 项初始 6，总购点 25，单属性购点上限 13，出身加成 +2 / +1
 * - 升级购点（Lv.2~25）：常规 +1，Lv.5/10/15/20 给 +5，Lv.25 给 +10（满级累计 74 点）
 * - 生命值 HP：恒为 100
 * - 平衡值 BP：初始 100，每升 1 级 + 2×感知 + 2×形态韧性（即时追溯，统一承接引擎 poise）
 * - 偏转护盾 & 物理护甲：严格归属「制式装备范畴」，与形态韧性完全解耦
 */

export type AttributeKey =
  | 'strength'
  | 'dexterity'
  | 'constitution'
  | 'intelligence'
  | 'perception'
  | 'charisma'
  | 'lightcoreResilience';

export interface SevenAttributes {
  strength: number;
  dexterity: number;
  constitution: number;
  intelligence: number;
  perception: number;
  charisma: number;
  lightcoreResilience: number;
}

export interface AttributeMeta {
  key: AttributeKey;
  code: string;
  label: string;
  shortLabel: string;
  accentHex: string;
  summary: string;
}

export const ATTRIBUTE_KEYS: readonly AttributeKey[] = [
  'strength',
  'dexterity',
  'constitution',
  'intelligence',
  'perception',
  'charisma',
  'lightcoreResilience',
] as const;

export const ATTRIBUTE_META: Record<AttributeKey, AttributeMeta> = {
  strength: {
    key: 'strength',
    code: 'STR',
    label: '力量',
    shortLabel: '力',
    accentHex: '#ff7b54',
    summary: '武器驾驭 · 伤害与拼刀冲量 · 强穿护盾',
  },
  dexterity: {
    key: 'dexterity',
    code: 'DEX',
    label: '敏捷',
    shortLabel: '敏',
    accentHex: '#4cc9f0',
    summary: '移速 · 闪避机动与耗体 · 退势预备时长',
  },
  constitution: {
    key: 'constitution',
    code: 'CON',
    label: '体质',
    shortLabel: '体',
    accentHex: '#38d9a9',
    summary: '体质10承受原伤 · 高于10每点增加10%减伤比例，低于10每点多承伤10% · 抗硬直',
  },
  intelligence: {
    key: 'intelligence',
    code: 'INT',
    label: '智力',
    shortLabel: '智',
    accentHex: '#b197fc',
    summary: '残影记忆窗 · 归一上限(3→6) · 余波增幅与CD',
  },
  perception: {
    key: 'perception',
    code: 'PER',
    label: '感知',
    shortLabel: '感',
    accentHex: '#ffd166',
    summary: '升级 +2×感知平衡 · 弹反/闪避宽容窗 · 甜点穿甲',
  },
  charisma: {
    key: 'charisma',
    code: 'CHA',
    label: '魅力',
    shortLabel: '魅',
    accentHex: '#ff8fab',
    summary: '压迫收束门槛 · 拼刀气势回体 · 友军合击增幅',
  },
  lightcoreResilience: {
    key: 'lightcoreResilience',
    code: 'LR',
    label: '形态韧性',
    shortLabel: '韧',
    accentHex: '#63e6be',
    summary: '升级 +2×韧性平衡 · 稳态恢复与抗控 · 免伤阈值',
  },
};

export const MIN_PLAYER_LEVEL = 1;
export const MAX_PLAYER_LEVEL = 25;
export const BASE_ATTRIBUTE_SCORE = 6;
export const CREATION_BUY_MAX_SCORE = 13;
export const PLAYER_MAX_ATTRIBUTE_SCORE = 20;
export const WORLD_MAX_ATTRIBUTE_SCORE = 30;
export const CREATION_POINT_BUDGET = 25;

export interface CharacterBuildConfig {
  level: number;
  attributes: SevenAttributes;
  /** 出身 +2 主属性（免费，不占用购点费用） */
  originMajor: AttributeKey;
  /** 出身 +1 副属性（免费，不占用购点费用） */
  originMinor: AttributeKey;
  /** 可选：所选流派原型 ID */
  archetypeId?: string;
  /** 已装备的制式防护阶位；未指定时配发一阶基础装备。 */
  gearTier?: number;
}

/** 制式防护装备参数（偏转护盾 & 物理护甲属于制式装备范畴，与形态韧性完全无关） */
export interface StandardGearLoadout {
  gearTier: number;
  label: string;
  maxShield: number;
  shieldRegenRate: number;
  shieldOverloadSec: number;
  shieldRebootRatio: number;
  maxArmor: number;
}

export interface CharacterArchetypeDef {
  id: string;
  name: string;
  shortTag: string;
  accentHex: string;
  description: string;
  originMajor: AttributeKey;
  originMinor: AttributeKey;
  /** 按优先级排序的自动配点权重（保证任意 1~25 级均严格符合购点预算与上限） */
  priorityOrder: readonly AttributeKey[];
  /** 每个属性在满级 25 级时的期望目标上限 */
  targetCaps: Record<AttributeKey, number>;
}

function clampVal(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function clampPlayerLevel(level: number): number {
  return clampVal(Math.floor(Number.isFinite(level) ? level : 1), MIN_PLAYER_LEVEL, MAX_PLAYER_LEVEL);
}

/** 《代理人的生存守则》标准属性调整值：floor((score - 10) / 2) */
export function attributeModifier(score: number): number {
  return Math.floor((score - 10) / 2);
}

export function formatModifier(mod: number): string {
  return mod >= 0 ? `+${mod}` : `${mod}`;
}

/** 单级升级获得的购点费用：常规 +1，5/10/15/20 级给 +5，25 级给 +10 */
export function getLevelUpPointGrant(level: number): number {
  const lv = clampPlayerLevel(level);
  if (lv <= 1) return CREATION_POINT_BUDGET;
  if (lv === 25) return 10;
  if (lv % 5 === 0) return 5;
  return 1;
}

/** 指定等级累计可支配的总购点预算（Lv.1 = 25，Lv.25 = 74） */
export function getTotalPointBudgetForLevel(level: number): number {
  const lv = clampPlayerLevel(level);
  let total = CREATION_POINT_BUDGET;
  for (let l = 2; l <= lv; l++) {
    total += getLevelUpPointGrant(l);
  }
  return total;
}

/** 获取某属性的出身免费加值（+2 / +1 / 0） */
export function getOriginBonusForAttribute(
  key: AttributeKey,
  originMajor: AttributeKey,
  originMinor: AttributeKey,
): number {
  if (key === originMajor) return 2;
  if (key === originMinor && originMinor !== originMajor) return 1;
  return 0;
}

/** 单属性在无出身加成下的基础目标分步费用（6→11每点1，12→16每点2，17→19每点3，20需5） */
export function getRawStepCost(targetScore: number): number {
  if (targetScore <= 6) return 0;
  if (targetScore <= 11) return 1;
  if (targetScore <= 16) return 2;
  if (targetScore <= 19) return 3;
  return 5;
}

/** 计算将某属性提升到目标最终值（计入出身免费加值）所需的累计购点费用 */
export function getAttributePointCost(score: number, originBonus: number): number {
  const floorScore = BASE_ATTRIBUTE_SCORE + originBonus;
  const clamped = clampVal(Math.floor(score), floorScore, PLAYER_MAX_ATTRIBUTE_SCORE);
  if (clamped <= floorScore) return 0;

  // 1 级建卡区（购点 6..13 后叠加免费出身加值 b → 最终值 6+b .. 13+b）
  const creationTierCap = CREATION_BUY_MAX_SCORE + originBonus;
  const creationPart = Math.min(clamped, creationTierCap) - originBonus;
  let cost = 0;
  for (let s = BASE_ATTRIBUTE_SCORE + 1; s <= creationPart; s++) {
    cost += getRawStepCost(s);
  }
  // 进阶区（超过 13+b 后的每一点，严格按《生存守则》进阶消耗表计费）
  for (let s = creationTierCap + 1; s <= clamped; s++) {
    cost += getRawStepCost(s);
  }
  return cost;
}

/** 计算将某属性从 currentScore 提升 1 点所需的购点费用 */
export function getNextPointCost(currentScore: number, originBonus: number): number {
  if (currentScore >= PLAYER_MAX_ATTRIBUTE_SCORE) return Infinity;
  return getAttributePointCost(currentScore + 1, originBonus) - getAttributePointCost(currentScore, originBonus);
}

/** 当前等级允许的单项属性最终上限（Lv.1 为 13+出身加值，Lv.2+ 为 20） */
export function getAttributeMaxForLevel(level: number, originBonus: number): number {
  return clampPlayerLevel(level) === 1
    ? Math.min(PLAYER_MAX_ATTRIBUTE_SCORE, CREATION_BUY_MAX_SCORE + originBonus)
    : PLAYER_MAX_ATTRIBUTE_SCORE;
}

export function getAttributeMin(originBonus: number): number {
  return BASE_ATTRIBUTE_SCORE + originBonus;
}

export function computeBuildPointSpend(build: CharacterBuildConfig): number {
  let spent = 0;
  for (const key of ATTRIBUTE_KEYS) {
    const bonus = getOriginBonusForAttribute(key, build.originMajor, build.originMinor);
    spent += getAttributePointCost(build.attributes[key], bonus);
  }
  return spent;
}

export function computeRemainingPoints(build: CharacterBuildConfig): number {
  return getTotalPointBudgetForLevel(build.level) - computeBuildPointSpend(build);
}

/** 校验并裁剪一份角色加点方案（用于等级下调或导入时保证始终合法） */
export function sanitizeCharacterBuild(build: CharacterBuildConfig): CharacterBuildConfig {
  const level = clampPlayerLevel(build.level);
  const originMajor = build.originMajor;
  const originMinor = build.originMinor === originMajor ? (originMajor === 'strength' ? 'constitution' : 'strength') : build.originMinor;
  const attrs: SevenAttributes = { ...build.attributes };

  for (const key of ATTRIBUTE_KEYS) {
    const bonus = getOriginBonusForAttribute(key, originMajor, originMinor);
    attrs[key] = clampVal(Math.floor(attrs[key]), getAttributeMin(bonus), getAttributeMaxForLevel(level, bonus));
  }

  // 若降级导致超出当前等级总预算，按高到低平滑退点直到合法
  const budget = getTotalPointBudgetForLevel(level);
  let safety = 0;
  while (safety++ < 200) {
    let spent = 0;
    for (const key of ATTRIBUTE_KEYS) {
      spent += getAttributePointCost(attrs[key], getOriginBonusForAttribute(key, originMajor, originMinor));
    }
    if (spent <= budget) break;
    let pick: AttributeKey | null = null;
    let bestExcess = -1;
    for (const key of ATTRIBUTE_KEYS) {
      const bonus = getOriginBonusForAttribute(key, originMajor, originMinor);
      const excess = attrs[key] - getAttributeMin(bonus);
      if (excess > bestExcess) {
        bestExcess = excess;
        pick = key;
      }
    }
    if (!pick || bestExcess <= 0) break;
    attrs[pick] -= 1;
  }

  return {
    ...build,
    level,
    originMajor,
    originMinor,
    attributes: attrs,
  };
}

/** 创建全初始基础值（仅含出身 +2/+1）的空白构筑，供自由洗点 */
export function createBlankBuild(
  level: number,
  originMajor: AttributeKey = 'strength',
  originMinor: AttributeKey = 'constitution',
): CharacterBuildConfig {
  const lv = clampPlayerLevel(level);
  const minor = originMinor === originMajor ? (originMajor === 'strength' ? 'constitution' : 'strength') : originMinor;
  const attributes: SevenAttributes = {
    strength: BASE_ATTRIBUTE_SCORE,
    dexterity: BASE_ATTRIBUTE_SCORE,
    constitution: BASE_ATTRIBUTE_SCORE,
    intelligence: BASE_ATTRIBUTE_SCORE,
    perception: BASE_ATTRIBUTE_SCORE,
    charisma: BASE_ATTRIBUTE_SCORE,
    lightcoreResilience: BASE_ATTRIBUTE_SCORE,
  };
  attributes[originMajor] += 2;
  attributes[minor] += 1;
  return {
    level: lv,
    originMajor,
    originMinor: minor,
    attributes,
  };
}

/** 制式防护装备生成（偏转护盾 & 物理护甲属于制式装备范畴，与角色形态韧性无关） */
export function createStandardGearForTier(gearTier: number): StandardGearLoadout {
  if (gearTier === 0) return { gearTier: 0, label: '未装备制式防护', maxShield: 0,
    shieldRegenRate: 0, shieldOverloadSec: 0, shieldRebootRatio: 0, maxArmor: 0 };
  const tier = clampPlayerLevel(gearTier);
  const scale = 1 + (tier - 1) * 0.24;
  const maxShield = Math.round(72 * scale);
  const maxArmor = Math.round(58 * scale);
  return {
    gearTier: tier,
    label: `制式防护 T${tier}`,
    maxShield,
    shieldRegenRate: Number((maxShield * 0.195).toFixed(2)),
    shieldOverloadSec: 3.2,
    shieldRebootRatio: 0.65,
    maxArmor,
  };
}

/** 力量驾驭比 η(STR, requiredStrength)：有界平滑曲线，不足时受阻，达标后微幅饱和 */
export function computeWeaponHandlingRatio(strength: number, requiredStrength = 8): number {
  if (strength >= requiredStrength) {
    const excess = strength - requiredStrength;
    return Number((1.0 + 0.06 * (1 - Math.exp(-excess * 0.25))).toFixed(3));
  }
  const deficit = requiredStrength - strength;
  return Number(clampVal(1 / (1 + Math.exp(deficit * 0.42 - 0.55)), 0.72, 0.96).toFixed(3));
}

export const CHARACTER_ARCHETYPES: readonly CharacterArchetypeDef[] = [
  {
    id: 'balanced_agent',
    name: '均衡代理人',
    shortTag: '均衡',
    accentHex: '#5ce1ff',
    description: '全能基准成长，无明显短板，完整呈现兵器原本性能',
    originMajor: 'strength',
    originMinor: 'constitution',
    priorityOrder: [
      'strength',
      'constitution',
      'dexterity',
      'perception',
      'intelligence',
      'lightcoreResilience',
      'charisma',
    ],
    targetCaps: {
      strength: 16,
      dexterity: 14,
      constitution: 15,
      intelligence: 13,
      perception: 14,
      charisma: 12,
      lightcoreResilience: 14,
    },
  },
  {
    id: 'iron_breaker',
    name: '重势破阵者',
    shortTag: '力体',
    accentHex: '#ff7b54',
    description: '主力副体，拼刀碾压、碎甲极快、重招易触发「力大砖飞」强穿护盾',
    originMajor: 'strength',
    originMinor: 'constitution',
    priorityOrder: [
      'strength',
      'constitution',
      'lightcoreResilience',
      'perception',
      'dexterity',
      'charisma',
      'intelligence',
    ],
    targetCaps: {
      strength: 20,
      dexterity: 11,
      constitution: 19,
      intelligence: 10,
      perception: 12,
      charisma: 11,
      lightcoreResilience: 14,
    },
  },
  {
    id: 'shadow_duelist',
    name: '游影剑客',
    shortTag: '敏感',
    accentHex: '#4cc9f0',
    description: '主敏副感，高移速低耗垫步、超宽弹反/闪避窗与甜点区高额穿甲',
    originMajor: 'dexterity',
    originMinor: 'perception',
    priorityOrder: [
      'dexterity',
      'perception',
      'strength',
      'constitution',
      'intelligence',
      'lightcoreResilience',
      'charisma',
    ],
    targetCaps: {
      strength: 14,
      dexterity: 20,
      constitution: 12,
      intelligence: 12,
      perception: 18,
      charisma: 10,
      lightcoreResilience: 12,
    },
  },
  {
    id: 'tactical_architect',
    name: '算路布局师',
    shortTag: '智魅',
    accentHex: '#b197fc',
    description: '主智副魅，超长残影记忆窗、最多 6 影齐鸣归一与高频战技/友军合击',
    originMajor: 'intelligence',
    originMinor: 'charisma',
    priorityOrder: [
      'intelligence',
      'charisma',
      'perception',
      'dexterity',
      'constitution',
      'lightcoreResilience',
      'strength',
    ],
    targetCaps: {
      strength: 10,
      dexterity: 13,
      constitution: 12,
      intelligence: 20,
      perception: 14,
      charisma: 18,
      lightcoreResilience: 12,
    },
  },
  {
    id: 'morphic_warden',
    name: '定域行者',
    shortTag: '韧感',
    accentHex: '#63e6be',
    description: '主韧副感，极厚平衡值上限、极速稳态回复、强控抗性与轻伤免伤阈值',
    originMajor: 'lightcoreResilience',
    originMinor: 'perception',
    priorityOrder: [
      'lightcoreResilience',
      'perception',
      'constitution',
      'strength',
      'intelligence',
      'dexterity',
      'charisma',
    ],
    targetCaps: {
      strength: 12,
      dexterity: 11,
      constitution: 14,
      intelligence: 12,
      perception: 18,
      charisma: 10,
      lightcoreResilience: 20,
    },
  },
];

export function getCharacterArchetype(archetypeId: string): CharacterArchetypeDef {
  return CHARACTER_ARCHETYPES.find((a) => a.id === archetypeId) ?? CHARACTER_ARCHETYPES[0]!;
}

/**
 * 为任意 1~25 级生成严格遵守购点预算与单项上限的合法流派加点方案。
 */
export function buildArchetypeForLevel(archetypeId: string, level: number): CharacterBuildConfig {
  const arch = getCharacterArchetype(archetypeId);
  const lv = clampPlayerLevel(level);
  const build = createBlankBuild(lv, arch.originMajor, arch.originMinor);
  build.archetypeId = arch.id;

  const budget = getTotalPointBudgetForLevel(lv);
  let spent = 0;

  // 阶段 1：先将全员短板平滑垫高到基础可用线（避免出现过低短板），优先主副属性
  const raiseOne = (key: AttributeKey, capOverride?: number): boolean => {
    const bonus = getOriginBonusForAttribute(key, build.originMajor, build.originMinor);
    const maxForLv = Math.min(getAttributeMaxForLevel(lv, bonus), capOverride ?? arch.targetCaps[key]);
    if (build.attributes[key] >= maxForLv) return false;
    const stepCost = getNextPointCost(build.attributes[key], bonus);
    if (spent + stepCost > budget) return false;
    build.attributes[key] += 1;
    spent += stepCost;
    return true;
  };

  // 先把 7 维拉到至少 8（确保无极端负二短板，同时主副优先到 10）
  for (const key of arch.priorityOrder) {
    while (build.attributes[key] < Math.min(8, arch.targetCaps[key])) {
      if (!raiseOne(key, 8)) break;
    }
  }
  for (const key of arch.priorityOrder.slice(0, 4)) {
    while (build.attributes[key] < Math.min(10, arch.targetCaps[key])) {
      if (!raiseOne(key, 10)) break;
    }
  }

  // 阶段 2：按流派优先级轮转推高主属性与副属性，再填补其余属性直到预算花尽
  let progressed = true;
  let pass = 0;
  while (progressed && pass++ < 120) {
    progressed = false;
    // 主属性每轮优先尝试 +2，副属性 +1，其余按顺位 +1
    const primary = arch.priorityOrder[0]!;
    const secondary = arch.priorityOrder[1]!;
    if (raiseOne(primary)) progressed = true;
    if (raiseOne(primary)) progressed = true;
    if (raiseOne(secondary)) progressed = true;
    for (let i = 2; i < arch.priorityOrder.length; i++) {
      const k = arch.priorityOrder[i]!;
      // 只在主属性已明显领先后才继续拉其余辅助维，凸显流派个性
      const leadGate = Math.max(10, build.attributes[primary] - (i <= 3 ? 2 : 4));
      if (build.attributes[k] < leadGate) {
        if (raiseOne(k)) progressed = true;
      }
    }
    if (!progressed) {
      // 剩余零散点数按优先级尽量填满（允许突破软上限至 20 以免浪费预算）
      for (const k of arch.priorityOrder) {
        const bonus = getOriginBonusForAttribute(k, build.originMajor, build.originMinor);
        if (raiseOne(k, getAttributeMaxForLevel(lv, bonus))) {
          progressed = true;
          break;
        }
      }
    }
  }

  return build;
}
