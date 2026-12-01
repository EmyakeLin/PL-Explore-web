/**
 * 光点计划：八角笼 — 通用多角色实时战斗核心类型（严格数据驱动，零角色硬编码）
 */

import { CHARACTER_HP, constitutionReduction, scarThreshold } from '../damageRules.js';
import type * as THREE from 'three';
import type { KinematicFrame, KinematicMoveSpec } from '../render/swingRig.js';
import type { AttackPoseTransition } from './attackPose.js';
import {
  attributeModifier,
  clampPlayerLevel,
  computeWeaponHandlingRatio,
  createStandardGearForTier,
  type CharacterBuildConfig,
  type SevenAttributes,
  type StandardGearLoadout,
} from './characterStats.js';

export type { CharacterBuildConfig, SevenAttributes, StandardGearLoadout };

export type FighterStateKind =
  | 'idle'
  | 'move'
  | 'attack'
  | 'evade'
  | 'guard'
  | 'hitstun'
  | 'stagger'
  | 'dead';

/** 通用 4 战斗指令槽位：左键普攻 / 右键特殊攻击 / Q 战技 / E 终结技 */
export type MoveSlot = 'light' | 'special' | 'skill' | 'ultimate';

/** 通用武器黑板状态（对齐 v0.2-draft Blackboard 约定，绝不写死角色特判） */
export type WeaponBlackboard = Record<string, boolean | number | string>;

export interface BaseCombatStats {
  level: number;
  attributes: SevenAttributes;
  /** 制式防护装备（偏转护盾 & 物理护甲属于制式装备范畴，与形态韧性无关） */
  gear: StandardGearLoadout;
  /** 角色生命值恒为 100 */
  maxHp: number;
  /** 偏转护盾上限（纯制式装备） */
  maxShield: number;
  shieldRegenRate: number;
  shieldOverloadSec: number;
  shieldRebootRatio: number;
  /** 物理护甲上限（纯制式装备） */
  maxArmor: number;
  /** 平衡值上限（BP，沿用字段名 maxPoise 保持向后兼容）：100 + (lv - 1) × (2 × 感知 + 2 × 形态韧性) */
  maxPoise: number;
  balanceRegenRate: number;
  maxStamina: number;
  staminaRegenMult: number;
  moveSpeed: number;
  evadeSpeed: number;
  evadeStaminaCost: number;
  evadeCooldown: number;
  evadeInvulnSec: number;
  parryWindowSec: number;
  reactivePrepDuration: number;
  attackPower: number;
  balancePower: number;
  clashImpulseMult: number;
  weaponHandlingRatio: number;
  armorWearBonus: number;
  bruteBypassBonus: number;
  sweetSpotBonusAdd: number;
  penetrationMult: number;
  intentMemorySec: number;
  maxEchoLinks: number;
  aftermathBonusMult: number;
  skillCooldownScale: number;
  valleyThresholdShift: number;
  clashRecoveryMult: number;
  allyComboMult: number;
  /** 体质提供的血肉减伤比例 */
  damageReduction: number;
  scarThreshold: number;
  /** 形态韧性带来的强控与失衡时长缩放 */
  controlDurationScale: number;
  /** 体质带来的受击硬直时长缩放 */
  hitstunScale: number;
  /** 光点形态群完整度上限 = min(20, 形态韧性) */
  maxFormIntegrity: number;
  radius: number;
}

function clampStat(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * 按完整七维属性、等级（1~25）与制式防护装备推导角色实时战斗数值。
 * - 角色生命值恒为 100
 * - 平衡值（maxPoise）：100 + (lv - 1) × (2 × 感知 + 2 × 形态韧性)
 * - 偏转护盾 & 物理护甲：严格来自制式装备，与形态韧性完全解耦
 */
export function computeStatsForBuild(
  build: Pick<CharacterBuildConfig, 'level' | 'attributes' | 'gearTier'>,
  requiredStrength = 8,
): BaseCombatStats {
  const lv = clampPlayerLevel(build.level);
  const attrs: SevenAttributes = { ...build.attributes };
  const gear = createStandardGearForTier(build.gearTier ?? lv);

  const mStr = attributeModifier(attrs.strength);
  const mDex = attributeModifier(attrs.dexterity);
  const mCon = attributeModifier(attrs.constitution);
  const mInt = attributeModifier(attrs.intelligence);
  const mPer = attributeModifier(attrs.perception);
  const mCha = attributeModifier(attrs.charisma);
  const mLr = attributeModifier(attrs.lightcoreResilience);

  const maxHp = CHARACTER_HP;
  const maxPoise = 100 + (lv - 1) * (2 * attrs.perception + 2 * attrs.lightcoreResilience);
  const levelAtkScale = 1.0 + (lv - 1) * 0.24;
  const levelBalScale = 1.0 + (lv - 1) * 0.48;

  const maxStamina = Math.round(100 + clampStat(mCon + mDex, -2, 10) * 7);
  const balanceRegenRate = Number((maxPoise * 0.18 * clampStat(1 + mLr * 0.06, 0.85, 1.35)).toFixed(2));

  return {
    level: lv,
    attributes: attrs,
    gear,
    maxHp,
    maxShield: gear.maxShield,
    shieldRegenRate: gear.shieldRegenRate,
    shieldOverloadSec: gear.shieldOverloadSec,
    shieldRebootRatio: gear.shieldRebootRatio,
    maxArmor: gear.maxArmor,
    maxPoise,
    balanceRegenRate,
    maxStamina,
    staminaRegenMult: Number(clampStat(1 + mCon * 0.06, 0.82, 1.36).toFixed(3)),
    moveSpeed: Number(clampStat(4.55 + mDex * 0.20, 3.95, 5.65).toFixed(2)),
    evadeSpeed: Number(clampStat(10.6 + mDex * 0.38, 9.5, 12.6).toFixed(2)),
    evadeStaminaCost: Math.round(clampStat(18 - mDex * 1.0, 12, 21)),
    evadeCooldown: Number(clampStat(0.46 - mDex * 0.022, 0.34, 0.54).toFixed(3)),
    evadeInvulnSec: Number(clampStat(0.25 + mPer * 0.018 + mDex * 0.008, 0.20, 0.36).toFixed(3)),
    parryWindowSec: Number(clampStat(0.24 + mPer * 0.024, 0.18, 0.36).toFixed(3)),
    reactivePrepDuration: Number(clampStat(2.8 + mDex * 0.35, 2.0, 4.6).toFixed(2)),
    attackPower: Number((levelAtkScale * clampStat(1 + mStr * 0.045, 0.86, 1.25)).toFixed(3)),
    balancePower: Number((levelBalScale * clampStat(1 + mStr * 0.045 + mCha * 0.02, 0.85, 1.35)).toFixed(3)),
    clashImpulseMult: Number(clampStat(1 + mStr * 0.06, 0.85, 1.32).toFixed(3)),
    weaponHandlingRatio: computeWeaponHandlingRatio(attrs.strength, requiredStrength),
    armorWearBonus: Number(clampStat(1 + mStr * 0.05, 0.88, 1.28).toFixed(3)),
    bruteBypassBonus: Number(clampStat(mStr * 0.055, -0.10, 0.30).toFixed(3)),
    sweetSpotBonusAdd: Number(clampStat(mPer * 0.03, -0.05, 0.16).toFixed(3)),
    penetrationMult: Number(clampStat(1 + mPer * 0.045, 0.88, 1.24).toFixed(3)),
    intentMemorySec: Number(clampStat(6.4 + mInt * 0.65, 4.6, 9.8).toFixed(2)),
    maxEchoLinks: attrs.intelligence >= 18 ? 6 : attrs.intelligence >= 14 ? 5 : attrs.intelligence >= 10 ? 4 : 3,
    aftermathBonusMult: Number(clampStat(1 + mInt * 0.04, 0.90, 1.22).toFixed(3)),
    skillCooldownScale: Number(clampStat(1 - mInt * 0.035, 0.80, 1.10).toFixed(3)),
    valleyThresholdShift: Number(clampStat(mCha * 0.012, -0.02, 0.06).toFixed(3)),
    clashRecoveryMult: Number(clampStat(1 + mCha * 0.12, 0.76, 1.65).toFixed(3)),
    allyComboMult: Number(clampStat(1 + mCha * 0.10, 0.80, 1.55).toFixed(3)),
    damageReduction: constitutionReduction(attrs.constitution),
    scarThreshold: scarThreshold(attrs.lightcoreResilience),
    controlDurationScale: Number(clampStat(1 - mLr * 0.055, 0.70, 1.15).toFixed(3)),
    hitstunScale: Number(clampStat(1 - mCon * 0.035, 0.82, 1.10).toFixed(3)),
    maxFormIntegrity: Math.min(20, Math.max(1, Math.floor(attrs.lightcoreResilience))),
    radius: 0.44,
  };
}

/**
 * 统一白板等级属性公式（全七维基准 10、调整值全为 0 + 同阶制式装备）：
 * 保证同等级白板角色拥有完全一致的基础体能与四层防线基准。
 */
export function computeBlankStatsForLevel(level: number): BaseCombatStats {
  return computeStatsForBuild(
    {
      level: clampPlayerLevel(level),
      attributes: {
        strength: 10,
        dexterity: 10,
        constitution: 10,
        intelligence: 10,
        perception: 10,
        charisma: 10,
        lightcoreResilience: 10,
      },
    },
    10,
  );
}

export type WoundLevel = 'unscathed' | 'grazed' | 'crippled' | 'dead';

/** 跨招留存的通用「预备」实例（含主动兑现与被动险境救场） */
export interface ActivePreparation {
  id: string;
  label: string;
  remaining: number;
  duration: number;
  potency: number;
  /** true = 被动险境救场预备（如闪避留下的「退势预备」）；false = 主动进攻兑现预备 */
  reactive: boolean;
  colorHex: string;
}

/** 战场上留存的历史因果意图节点（包含当年出招的 3D 残影快照数据） */
export type CausalOutcomeKind =
  | 'started'
  | 'clash_draw'
  | 'clash_win'
  | 'forced_evade'
  | 'forced_guard'
  | 'hit_wound';

export interface EchoArcSamplePoint {
  pIn: [number, number, number];
  pOut: [number, number, number];
}

/** 攻击判定传递方式：近战挥砍、独立弹丸、即时射线、目标区直接施放 */
export type AttackDeliveryKind = 'melee' | 'projectile' | 'ray' | 'cast';

export interface ProjectileSpawnSpec {
  /** 飞行速度（m/s） */
  speed: number;
  /** 最大射程（m） */
  maxRange: number;
  /** 弹丸碰撞半径（m） */
  radius: number;
  /** 最长存活时间（s，默认按 maxRange / speed 推导） */
  lifetimeSec?: number;
  /** 前向生成偏移（m） */
  spawnForward?: number;
  /** 横向偏移（m） */
  spawnSide?: number;
  /** 生成高度（m） */
  spawnHeight?: number;
  /** 重力下坠（m/s²，默认 0） */
  gravity?: number;
  /** 视觉主色（可选） */
  colorHex?: string;
  /** 视觉表现类型（tracer=高速射线弹头 / crescent_wave=硬边月弧剑气波 / scatter_pellet=爆散弹丸） */
  visualStyle?: 'tracer' | 'crescent_wave' | 'scatter_pellet';
  /** 扇形齐射多道角度列表（弧度，默认 [0]） */
  fanAnglesRad?: number[];
  /** 与 fanAnglesRad 对应的月弧倾角（弧度） */
  fanRollsRad?: number[];
  /** 月弧剑气半径（当 visualStyle === 'crescent_wave' 时使用） */
  waveRadius?: number;
  /** 月弧张角（弧度） */
  waveSpanRad?: number;
  /** 本批弹丸是否仍保持独立穿盾比例（可选覆写招式默认值） */
  rangedShieldPenetration?: number;
}

export interface ProjectileSnapshot {
  id: number;
  ownerId: string;
  ownerTeam: number;
  weaponId: string;
  moveId: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  radius: number;
  colorHex: string;
  age: number;
  maxLifetime: number;
  trailLen: number;
  visualStyle?: 'tracer' | 'crescent_wave' | 'scatter_pellet';
  rollRad?: number;
  waveRadius?: number;
  waveSpanRad?: number;
}

export interface CausalIntentNode {
  startFrame?: number;
  id: number;
  actorId: string;
  team: number;
  moveId: string;
  moveName: string;
  weaponId: string;
  time: number;
  worldX: number;
  worldZ: number;
  yaw: number;
  echoColorHex: string;
  kinematicSnapshot: KinematicFrame;
  /** 本次挥砍采样得到的历史刀痕光弧点序列（局部空间） */
  echoArcPoints?: EchoArcSamplePoint[];
  /** 触发该意图时的攻击传递类型（用于区分近战残影与静止远程残影） */
  delivery?: AttackDeliveryKind;
  outcome: CausalOutcomeKind;
  consumedCount: number;
  /** 本招对目标造成的真实态势塑形增量 */
  balanceDrop: number;
  guardDrop: number;
  shieldDrop: number;
  cornerPress: number;
  /** 迫退惯性方向（用于通道①空间向量点积匹配） */
  retreatDirX: number;
  retreatDirZ: number;
  /** 目标阵营 ID */
  targetId: string;
}

/** 被当前新招激活闪耀的 3D 旧招光效残影与「残影归一」汇聚实例 */
export interface EchoFlashInstance {
  id: number;
  attackerId: string;
  weaponId: string;
  bodyTintHex?: string;
  worldX: number;
  worldZ: number;
  yaw: number;
  kinematicSnapshot: KinematicFrame;
  echoArcPoints?: EchoArcSamplePoint[];
  colorHex: string;
  /** 因果共鸣连线终点（当前致命一击落点） */
  targetX: number;
  targetY: number;
  targetZ: number;
  age: number;
  duration: number;
  isConvergence: boolean;
  /** 因果余波阶数（1 / 2 / 3） */
  echoTier: 1 | 2 | 3;
  /** 远程技能残影保持原地静止，仅眼部高亮并射出红眼细流光 */
  stationaryEcho?: boolean;
  /** 原始因果贡献值 */
  contribution: number;
  /** 在本次关联旧招集合中所占贡献比重 [0, 1] */
  contributionShare: number;
  /** 归一化贡献深度 [0.18, 1.0]：决定光效厚度、亮度、流束宽度与残影显现深浅 */
  contributionDepth: number;
  /** 贡献排序索引（0 = 最核心主因，影响归一汇聚时序错落） */
  rankIndex: number;
  /** 本次共同组成致命一击的残影总数 */
  totalLinks: number;
  channel: 'state_shift' | 'window_compress';
  label: string;
}

export interface CombatMoveDef {
  /** The attack an opponent can extrapolate while the visible opening is shared. */
  apparentOpening?: { until: number; move: CombatMoveDef };
  ultimateGainOnHit?: number;
  id: string;
  name: string;
  slot: MoveSlot;
  kinematic: KinematicMoveSpec;
  damage: number;
  poiseDamage: number;
  guardDamage: number;
  staminaCost: number;
  cooldown: number;
  /** 命中顿帧秒数 */
  hitstop: number;
  /** 命中击退速度（m/s） */
  knockback: number;
  /** 允许衔接下一段轻击或新招式的时刻（秒） */
  comboCancelAt: number;
  /** Optional final phase time for reserving a combo branch before returning to stance. */
  comboInputUntil?: number;
  /** 允许闪避取消的时刻（秒） */
  evadeCancelAt: number;
  /** 真实前冲积分截止时刻（秒，收招不倒退） */
  lungeEndAt: number;
  /** 招式前冲距离倍率 */
  lungeScale: number;
  /** 供引擎与通用 AI 读取的标称有效射程、最小射程、半扇角与前摇 */
  reach: number;
  minReach: number;
  arcHalfRad: number;
  startupSec: number;
  /** 是否属于高破防招式 */
  heavyBreak?: boolean;
  /** 力学冲量（决定拼刀压制、受迫硬架与迫退闪避门槛：轻招约 0.36~0.48，重招 0.72~1.25） */
  impulse?: number;
  /** 是否属于强迫退技（即使被目标闪避，也迫使其仓促后撤失稳并记入因果意图池） */
  forcesRetreat?: boolean;
  /** 是否为宽弧横斩（紧贴八角笼围墙挥砍时触发弹刀） */
  wideArcWallClank?: boolean;
  /** 招式起手时写入武器黑板的状态变更 */
  onStartStatePatch?: Partial<WeaponBlackboard>;
  /** 招式自然收招或进入取消窗时写入武器黑板的状态变更 */
  onEndStatePatch?: Partial<WeaponBlackboard>;
  /** 招式命中或完成时授予的「预备」（如鞘击抢势、收刀蓄压） */
  grantsPrep?: { id: string; label: string; duration: number; potency: number; colorHex: string; onComplete?: boolean };
  /** 招式允许主动消耗并兑现的「预备」ID 列表 */
  consumesPreps?: string[];
  /** 物理穿甲倾向（默认 1.0，突刺/重斩/大招更高，钝击鞘击更偏破盾与破势） */
  penetration?: number;
  /** 对偏转护盾的压载倍率（重击/鞘击/大招对护盾过载施加极高压迫） */
  shieldOverloadMult?: number;
  /** 攻击传递方式（默认 'melee'；'projectile' 发射独立实体弹丸，'ray' 即时射线，'cast' 目标区直接施放） */
  delivery?: AttackDeliveryKind;
  /** 远程攻击穿透偏转护盾直接造成血肉/护甲折算伤害的比例（0~1） */
  rangedShieldPenetration?: number;
  /** 本招式处于防御状态时是否可击落/拦截实体弹丸（仅对 projectile 有效） */
  blocksProjectile?: boolean;
  /** 弹丸发射参数（当 delivery === 'projectile' 时使用） */
  projectile?: ProjectileSpawnSpec;
  /** 命中时直接无效化/击碎对手偏转护盾并打入过载宕机 */
  nullifiesShield?: boolean;
  /** 本招式无视在场偏转护盾的减伤直接伤及护甲与血肉 */
  ignoreShield?: boolean;
  /** 命中后强制钉锁目标原地无法行动的秒数（如四方蓝晶封锁 0.50s） */
  immobilizeSec?: number;
  /** 定身锁链视觉色彩（可选） */
  immobilizeColorHex?: string;
  /** 招式开始时的动态黑板状态变更（用于弹药消耗/切换等） */
  applyStartState?: (state: WeaponBlackboard) => void;
  /** 招式收尾或取消点时的动态黑板状态变更（用于显式换弹回满 4/4 等） */
  applyEndState?: (state: WeaponBlackboard) => void;
}

export interface WeaponStateBadge {
  label: string;
  colorHex: string;
}

export interface WeaponCombatKit {
  weaponId: string;
  modelKey: string;
  displayName: string;
  shortTag: string;
  accentColorHex: string;
  /** 武器物理重量系数（用于拼刀与正面防线力学结算，标准单手武器约 0.95~1.1） */
  weight: number;
  /** 完整驾驭兵器所需的基准力量（力量驾驭比 η 参考值，默认 8） */
  requiredStrength?: number;
  /** 初始武器状态黑板（如 { sheathed: false }） */
  initialWeaponState: WeaponBlackboard;
  /** 轻击连段表（鼠标左键） */
  lightCombo: CombatMoveDef[];
  /** 可选：根据当前武器状态与连段序号动态解析普攻招式（如入鞘态按普攻自动出拔刀斩） */
  resolveLightMove?(
    comboIndex: number,
    state: Readonly<WeaponBlackboard>,
  ): { move: CombatMoveDef; nextComboIndex: number; comboStep?: number };
  /** 根据当前武器状态与当前连段进度（0=待机起手，1/2/3=轻击连段中）动态解析鼠标右键（特殊攻击）招式 */
  resolveSpecialMove(state: Readonly<WeaponBlackboard>, comboStep?: number): CombatMoveDef;
  /** 根据当前武器状态动态解析 Q 键（战技）招式 */
  resolveSkillMove(state: Readonly<WeaponBlackboard>): CombatMoveDef;
  /** 根据当前武器状态动态解析 E 键（终结技）招式 */
  resolveUltimateMove(state: Readonly<WeaponBlackboard>): CombatMoveDef;
  /** 可选：武器专属辅助指令（如 C 切换弹路 / X 显式装弹） */
  resolveUtilityMove?(kind: 'switch' | 'reload', state: Readonly<WeaponBlackboard>): CombatMoveDef | null;
  /** 可选：返回当前武器姿态 HUD 徽标（如「入鞘」「出鞘」） */
  getStateBadge?(state: Readonly<WeaponBlackboard>): WeaponStateBadge | null;
  /** 非攻击状态（待机/移动/格挡/闪避/受击/破防/倒地）的武器与身姿解算 */
  evalLocomotionFrame(params: {
    weaponDefense?: boolean;
    state: Exclude<FighterStateKind, 'attack'>;
    weaponState: Readonly<WeaponBlackboard>;
    time: number;
    stateTime: number;
    moveSpeedNorm: number;
    moveLocalX: number;
    moveLocalZ: number;
    evadeDirLocalX: number;
    evadeDirLocalZ: number;
  }): KinematicFrame;
}

export interface FighterConfig {
  /** Authored humanoid opponents in exploration. */
  encounterRole?: 'patrol' | 'warden';
  resonanceSkill?: 'res_space_fold_step';
  weaponOrder?: string[];
  id: string;
  name: string;
  team: number;
  level: number;
  weaponId: string;
  controllerKind: 'player' | 'ai';
  spawn: { x: number; z: number; yaw: number };
  teamColorHex: string;
  bodyTintHex?: string;
  /** 可选：完整七维加点构筑方案（优先于 archetypeId 与默认白板） */
  build?: CharacterBuildConfig;
  /** 可选：按预设流派原型在 config.level 下自动生成合法购点方案 */
  archetypeId?: string;
  /** 可选：显式指定制式防护装备阶位（默认与等级一致） */
  gearTier?: number;
}

export interface FighterInput {
  /** Ground point selected for a targeted placement during bullet time. */
  groundAim?: { x: number; z: number };
  /** Opponent tracked by an automatic attack until its buffered start. */
  targetId?: string;
  defensePressed?: boolean;
  cycleWeaponPressed?: boolean;
  resonancePressed?: boolean;
  /** World-owned automatic action; manual input may replace it at the next legal transition. */
  instinct?: boolean;
  holdInstinct?: boolean;
  /** Optional absolute game-time deadline for a contextual command. */
  validUntil?: number;
  /** 世界平面期望移动方向（模长 0~1） */
  moveX: number;
  moveZ: number;
  /** 期望瞄准朝向（世界弧度，atan2(dx, dz)） */
  aimYaw: number;
  /** 是否有有效瞄准输入 */
  hasAim: boolean;
  /** 瞬时触发指令：左键普攻 / 右键特殊攻击 / Q 战技 / E 终结技 / 闪避 */
  lightPressed: boolean;
  specialPressed: boolean;
  skillPressed: boolean;
  ultimatePressed: boolean;
  evadePressed: boolean;
  /** 持续按住指令 */
  guardHeld: boolean;
  /** 切换子弹时间（仅玩家可控） */
  bulletTimeToggle?: boolean;
  /** 可选辅助功能键：切换武器弹路/模式（C） / 显式装弹（X） */
  weaponSwitchPressed?: boolean;
  weaponReloadPressed?: boolean;
}

export interface FighterSnapshot {
  resonanceCharges?: number;
  defenseEnergy: number;
  ultimateEnergy: number;
  defenseLabel: string;
  defensePhase: 'ready' | 'waiting' | 'active' | 'recovering';
  weaponOrder: string[];
  stowedWeaponStates?: Record<string, WeaponBlackboard>;
  defenseRecoveryWeaponId?: string;
  ultimateRecoverySec?: number;
  defenseRefundPending?: number;
  pendingCommand?: string;
  takeover?: { now: number; delayed: number; delaySec: number };
  id: string;
  name: string;
  team: number;
  level: number;
  attributes: SevenAttributes;
  archetypeId?: string;
  gearLabel: string;
  maxFormIntegrity: number;
  maxEchoLinks: number;
  intentMemorySec: number;
  attackPower: number;
  moveSpeed: number;
  weaponId: string;
  weaponName: string;
  weaponAccentHex: string;
  teamColorHex: string;
  bodyTintHex?: string;
  controllerKind: 'player' | 'ai';

  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;

  hp: number;
  maxHp: number;
  hpTrail: number;
  scars?: number;
  tearRemaining?: number;
  /** 四层防御：第 2 层偏转护盾 & 过载宕机窗 */
  shield: number;
  maxShield: number;
  shieldOverloadTimer: number;
  /** 四层防御：第 3 层物理护甲（不可自回，真实碎甲进程） */
  armor: number;
  maxArmor: number;
  /** 血肉创伤层级 */
  woundLevel: WoundLevel;
  poise: number;
  maxPoise: number;
  stamina: number;
  maxStamina: number;
  /** 五维态势可视化关键指标：空间自由度、防线完整度、兵器在位度、迫退惯性与当前持有预备 */
  spatialFreedom: number;
  guardIntegrity: number;
  weaponInPosition: number;
  forcedRetreatTimer: number;
  forcedRetreatDirX: number;
  forcedRetreatDirZ: number;
  recoveryRemaining: number;
  valleyScore: number;
  preparations: ActivePreparation[];

  state: FighterStateKind;
  stateTime: number;
  activeMove: CombatMoveDef | null;
  comboIndex: number;
  comboStep: number;
  moveTime: number;
  moveTimePrev: number;

  /** 通用武器黑板状态 & HUD 姿态徽标 */
  weaponState: WeaponBlackboard;
  weaponStateBadge: WeaponStateBadge | null;

  /** 三项动态技能槽冷却与当前状态下的实际招式名（零 HUD 硬编码） */
  specialCd: number;
  specialMaxCd: number;
  specialMoveLabel: string;
  skillCd: number;
  skillMaxCd: number;
  skillMoveLabel: string;
  ultimateCd: number;
  ultimateMaxCd: number;
  ultimateMoveLabel: string;
  evadeCd: number;

  /** 当前锁定的目标 ID（优先上一个攻击过的存活敌人，否则最近存活敌方） */
  lockedTargetId: string | null;
  /** 当前全局是否处于子弹时间（常规锁敌 vs 子弹时间鼠标瞄准） */
  bulletTimeActive: boolean;

  hitFlashTimer: number;
  hitstopTimer: number;
  parryWindowTimer: number;
  invulnTimer: number;
  perfectEvadeFlash: number;
  /** 强控禁锢计时（如四方蓝晶封锁 0.50s，期间无法移动/出招/闪避/格挡） */
  immobilizedTimer: number;
  immobilizedDuration: number;
  immobilizedColorHex?: string;
  kinematicFrame: KinematicFrame;
  attackTransition?: AttackPoseTransition;
  wallDist: number;
}

export interface WorldVfxPulse {
  id: number;
  sound?: 'graze' | 'twin_cut' | 'flank_right' | 'flank_left' | 'grip';
  /** Horizontal tangent of a blade-driven directional contact effect. */
  tangentYaw?: number;
  kind:
    | 'hit_spark'
    | 'vector_hit'
    | 'vector_grip'
    | 'parry_spark'
    | 'clash_spark'
    | 'guard_spark'
    | 'shock_ring'
    | 'vector_cleave'
    | 'perfect_evade'
    | 'telegraph_flash';
  pos: THREE.Vector3;
  age: number;
  duration: number;
  colorHex: string;
  scale: number;
  seed: number;
}

export interface TelegraphCueState {
  worldX: number;
  worldY: number;
  worldZ: number;
  age: number;
  duration: number;
  heavy: boolean;
  isUltimate?: boolean;
  colorHex: string;
}

export interface FloatingCombatCallout {
  id: number;
  worldX: number;
  worldY: number;
  worldZ: number;
  text: string;
  subText?: string;
  colorHex: string;
  age: number;
  duration: number;
  scale: number;
}

export interface MatchStats {
  elapsedSec: number;
  hitsLanded: number;
  hitsTaken: number;
  perfectParries: number;
  perfectEvades: number;
  clashes: number;
  guardBreaks: number;
  shieldOverloads: number;
  convergences: number;
  prepSaves: number;
}

export interface FighterController {
  readonly useInstinct?: boolean;
  /** Extra commands supplied by the arena opponent's tactics. The player's instinct has no skill slots. */
  readonly tacticalCommands?: readonly ('specialPressed' | 'skillPressed' | 'ultimatePressed' | 'weaponSwitchPressed' | 'weaponReloadPressed')[];
  readonly kind: 'player' | 'ai';
  update(self: FighterSnapshot, allFighters: readonly FighterSnapshot[], arenaRadius: number, dt: number): FighterInput;
  dispose?(): void;
}
