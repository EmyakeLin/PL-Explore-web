import type { HitWindowSpec } from '../render/actionTypes.js';
import { clamp01 } from '../render/swingRig.js';
import type {
  ActivePreparation,
  CausalIntentNode,
  CombatMoveDef,
  WoundLevel,
} from './types.js';

export interface ResolvedHitWindowMath {
  isSingleSource: boolean;
  damage: number;
  poiseDamage: number;
  guardDamage: number;
  knockback: number;
  impulse: number;
  penetration: number;
  guardBreakBias: number;
  shieldOverloadMult: number;
  rangedShieldPenetration?: number;
  ignoreShield: boolean;
  nullifiesShield: boolean;
  bruteBypassBonus: number;
  armorWearMult: number;
  forcesRetreat: boolean;
  checkWallClank: boolean;
  forcedRetreatSec?: number;
  immobilizeSec?: number;
  immobilizeColorHex?: string;
}

/**
 * 统一解析单个 HitWindowSpec 的权威战斗数值；
 * 若判定窗声明了 `math.damage`（武器包单源标准），以判定窗本身为准，彻底消除两张皮；
 * 否则平滑回退至旧版 CombatMoveDef 招式级数值。
 */
export function resolveHitWindowMath(move: CombatMoveDef, hw?: HitWindowSpec): ResolvedHitWindowMath {
  const isSingleSource = hw?.math.damage !== undefined;
  const m = hw?.math;
  return {
    isSingleSource,
    damage: m?.damage ?? move.damage,
    poiseDamage: m?.poiseDamage ?? move.poiseDamage,
    guardDamage: m?.guardDamage ?? move.guardDamage,
    knockback: m?.knockback ?? move.knockback,
    impulse: (isSingleSource ? m?.dynamics.impulse : move.impulse) ?? m?.dynamics.impulse ?? (move.heavyBreak ? 0.78 : 0.42),
    penetration: (isSingleSource ? m?.dynamics.penetration : move.penetration) ?? m?.dynamics.penetration ?? 1.0,
    guardBreakBias: isSingleSource ? Math.min(0.45, (m?.dynamics.guardBreakBias ?? 0) * 0.25) : move.heavyBreak ? 0.24 : 0,
    shieldOverloadMult: m?.shieldRules?.overloadMult ?? move.shieldOverloadMult ?? 1.0,
    rangedShieldPenetration: m?.shieldRules?.rangedShieldPenetration ?? move.rangedShieldPenetration,
    ignoreShield: m?.shieldRules?.ignoreDeflection ?? Boolean(move.ignoreShield),
    nullifiesShield: m?.shieldRules?.nullifyOnHit ?? Boolean(move.nullifiesShield),
    bruteBypassBonus: m?.shieldRules?.bruteBypassBonus ?? 0,
    armorWearMult: m?.shieldRules?.armorWearMult ?? 1.0,
    forcesRetreat: m?.forcesRetreat ?? Boolean(move.forcesRetreat),
    checkWallClank: isSingleSource ? Boolean(hw?.geometry.checkWallClank) : Boolean(move.wideArcWallClank),
    forcedRetreatSec: m?.shaping.forcedRetreatSec,
    immobilizeSec: m?.shaping.immobilizeSec ?? move.immobilizeSec,
    immobilizeColorHex: m?.shaping.immobilizeColorHex ?? move.immobilizeColorHex,
  };
}

export interface TargetFiveDimView {
  hasFrontalDefense?: boolean;
  id: string;
  x: number;
  z: number;
  yaw: number;
  /** 空间自由度 [0, 1]，贴墙/被逼角时骤降 */
  spatialFreedom: number;
  /** 力学稳态 [0, 1]（由 poise / maxPoise 与受迫后退共同刻画） */
  stability: number;
  forcedRetreatTimer: number;
  forcedRetreatDirX: number;
  forcedRetreatDirZ: number;
  /** 防线完整度 [0, 1]、兵器在位度 [0, 1] 与是否主动加强格挡 */
  guardIntegrity: number;
  weaponInPosition: number;
  weaponWeight: number;
  isGuarding: boolean;
  /** 动作复位剩余时间（秒），衡量同点节奏压迫窗口 */
  recoveryRemaining: number;
  /** 是否处于破势踉跄 / 受击硬直 */
  isStaggered: boolean;
  isHitstun: boolean;
  /** 护盾与创伤状态 */
  shield: number;
  maxShield: number;
  shieldOverloadTimer: number;
  armor: number;
  maxArmor: number;
  hp: number;
  maxHp: number;
  woundLevel: WoundLevel;
  preparations: readonly ActivePreparation[];
}

export interface FiveDimDeficits {
  balanceDeficit: number;
  freedomDeficit: number;
  guardExposure: number;
  outsideGuardArc: number;
  recoveryWindow: number;
  prepAbsence: number;
  hasReactivePrep: boolean;

}

export interface AttributionLinkResult {
  intent: CausalIntentNode;
  contribution: number;
  channel: 'state_shift' | 'window_compress';
}

export interface ContactContext {
  consumedPrepIds: string[];
  preparationMult: number;
  deficits: FiveDimDeficits;
}

export interface EchoCredit {
  links: AttributionLinkResult[];
  echoTier: 1 | 2 | 3;
  isConvergence: boolean;
}

export interface FrontalGuardResolution {
  outcome: 'breaks_through' | 'forced_guard' | 'clean_guarded';
  defenseScore: number;
  offenseBreakScore: number;
}

export interface ClashResolution {
  outcome: 'draw' | 'attacker_wins' | 'defender_wins';
  powerA: number;
  powerB: number;
  diff: number;
  overwhelming: boolean;
}

export interface FourLayerDefenseOutcome {
  shieldDamage: number;
  shieldOverloadedNow: boolean;
  bruteBypassed: boolean;
  armorDamage: number;
  armorShatteredNow: boolean;
  fleshDamage: number;
  newWoundLevel: WoundLevel;
  outcomeTag:
    | 'shield_deflect'
    | 'shield_overload'
    | 'brute_bypass'
    | 'shield_pierce'
    | 'armor_cut'
    | 'flesh_wound'
;
}

function normalizeAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/** 8 方向实时探测目标在有限八角笼中的空间自由度 [0, 1]（越贴墙/贴角越低） */
const probeAxes = Array.from({length: 8}, (_, i) => ({ x: Math.cos(i * Math.PI / 4), z: Math.sin(i * Math.PI / 4) }));

export function computeSpatialFreedom(
  x: number,
  z: number,
  arenaRadius: number,
  others: ReadonlyArray<{ x: number; z: number; id: string }>,
  selfId: string,
  terrain?: { lineOpen(ax:number,az:number,bx:number,bz:number):boolean },
): number {
  const probeDist = 2.25;
  const limit = arenaRadius - 0.38;
  let openCount = 0;

  for (let i = 0; i < 8; i++) {
    const px = x + probeAxes[i]!.x * probeDist;
    const pz = z + probeAxes[i]!.z * probeDist;

    // 检查是否撞到正八边形边界
    let blocked = terrain ? !terrain.lineOpen(x,z,px,pz) : false;
    for (let k = 0; !terrain && k < 8; k++) {
      if (px * probeAxes[k]!.x + pz * probeAxes[k]!.z > limit) {
        blocked = true;
        break;
      }
    }
    if (!blocked) {
      for (const o of others) {
        if (o.id === selfId) continue;
        if (Math.hypot(o.x - px, o.z - pz) < 1.05) {
          blocked = true;
          break;
        }
      }
    }
    if (!blocked) openCount += 1;
  }

  return clamp01(openCount / 8);
}

export function computeWoundLevel(hp: number, maxHp: number): WoundLevel {
  if (hp <= 0) return 'dead';
  const r = hp / Math.max(1, maxHp);
  if (r < 0.36) return 'crippled';
  if (r < 0.72) return 'grazed';
  return 'unscathed';
}

/** 计算目标实时五维态势亏损与「最低谷底深度 (Valley Score)」 */
export function computeFiveDimDeficits(
  attackerX: number,
  attackerZ: number,
  target: TargetFiveDimView,
): FiveDimDeficits {
  const forcedBoost = target.forcedRetreatTimer > 0 ? 0.28 : 0;
  const staggerBoost = target.isStaggered ? 0.38 : 0;
  const balanceDeficit = Math.min(1.2, (1 - target.stability) + forcedBoost + staggerBoost);
  const freedomDeficit = clamp01(1 - target.spatialFreedom);

  // 防线暴露度：来袭角度是否绕开了目标正前防线扇角 + 兵器偏位 + 防线完整度亏损（对齐 src/engine/attribution.ts）
  const toAttackerYaw = Math.atan2(attackerX - target.x, attackerZ - target.z);
  const angleError = Math.abs(normalizeAngle(toAttackerYaw - target.yaw));
  const guardArcHalf = 1.08;
  const outsideGuardArc =
    angleError > guardArcHalf ? clamp01((angleError - guardArcHalf) / (Math.PI * 0.65) + 0.35) : 0;
  const weaponDisplacement = clamp01(1 - target.weaponInPosition);
  const integrityLoss = clamp01(1 - target.guardIntegrity);
  const guardExposure = Math.min(
    1.2,
    outsideGuardArc * 0.62 +
      weaponDisplacement * 0.55 +
      integrityLoss * 0.38 +
      (target.isStaggered ? 0.52 : 0),
  );

  const recoveryWindow = Math.min(1.15, target.recoveryRemaining / 0.55 + (target.isHitstun ? 0.35 : 0));
  const hasReactivePrep = target.preparations.some((p) => p.remaining > 0 && p.reactive);
  const prepAbsence = hasReactivePrep ? 0.15 : 1.0;

  return {
    balanceDeficit,
    freedomDeficit,
    guardExposure,
    outsideGuardArc,
    recoveryWindow,
    prepAbsence,
    hasReactivePrep,

  };
}

/**
 * 双向拼刀力学结算：
 * - 综合双方招式冲量、武器重量、因果余波倍率、稳态、以及迎击/先手时机修正
 * - 差值 <= 0.13：势均力敌打平，触发高速互拼与连拼势能叠加
 * - 差值 > 0.13：高动量方震偏对手兵器；差值 >= 0.42 或带 2 阶余波则顺势穿透防线
 */
export function evaluateClashExchange(params: {
  moveA: CombatMoveDef;
  hitWindowA?: HitWindowSpec;
  weightA: number;
  stabilityA: number;
  aftermathMultA: number;
  timingBonusA?: number;
  impulseMultA?: number;
  moveB: CombatMoveDef;
  hitWindowB?: HitWindowSpec;
  weightB: number;
  stabilityB: number;
  aftermathMultB: number;
  timingBonusB?: number;
  impulseMultB?: number;
  drawThreshold?: number;
}): ClashResolution {
  const impA = resolveHitWindowMath(params.moveA, params.hitWindowA).impulse * (params.impulseMultA ?? 1.0);
  const impB = resolveHitWindowMath(params.moveB, params.hitWindowB).impulse * (params.impulseMultB ?? 1.0);
  const tA = params.timingBonusA ?? 1.0;
  const tB = params.timingBonusB ?? 1.0;
  const powerA = impA * params.weightA * params.aftermathMultA * tA * (0.55 + 0.45 * clamp01(params.stabilityA));
  const powerB = impB * params.weightB * params.aftermathMultB * tB * (0.55 + 0.45 * clamp01(params.stabilityB));
  const diff = powerA - powerB;
  const drawLimit = params.drawThreshold ?? 0.13;

  if (Math.abs(diff) <= drawLimit) {
    return { outcome: 'draw', powerA, powerB, diff, overwhelming: false };
  }
  return {
    outcome: diff > 0 ? 'attacker_wins' : 'defender_wins',
    powerA,
    powerB,
    diff,
    overwhelming: Math.abs(diff) >= 0.42,
  };
}

/**
 * 第 1 层动作博弈：默认正面兵器防线三档判定（对齐 src/engine/world.ts resolveAttackVsGuard）
 * - 稳态完好、正面朝敌、兵器在位时，裸放常规攻击默认被「架开 (clean_guarded)」或「硬架 (forced_guard)」；
 * - 只有绕开防线扇角、兵器偏位、稳态崩坏、高冲量重击压垮防线、或 2/3 阶旧招余波才能「撕开防线 (breaks_through)」落到盾/甲/肉上！
 */
export function evaluateFrontalGuardExchange(params: {
  move: CombatMoveDef;
  hitWindow?: HitWindowSpec;
  credit: ContactContext;
  target: TargetFiveDimView;
  offenseImpulseMult?: number;
  offensePenetrationMult?: number;
}): FrontalGuardResolution {
  const { move, hitWindow, credit, target, offenseImpulseMult = 1.0, offensePenetrationMult = 1.0 } = params;
  const { deficits } = credit;

  // 若目标已破防失衡（stagger）或彻底暴露盲侧（绕背/大角度侧切），防线直接撕开
  if (target.hasFrontalDefense === false || target.isStaggered || deficits.outsideGuardArc >= 0.52) {
    return { outcome: 'breaks_through', defenseScore: 0.15, offenseBreakScore: 1.5 };
  }

  const guardCoverage = clamp01(1 - deficits.guardExposure * 0.82);
  const activeGuardMult = target.isGuarding ? 1.46 : 1.0;
  const stabilityFactor = 0.35 + 0.65 * clamp01(target.stability);
  const defenseScore =
    clamp01(target.guardIntegrity) *
    Math.max(0.08, guardCoverage) *
    activeGuardMult *
    stabilityFactor *
    (0.75 + target.weaponWeight * 0.25);

  const hwMath = resolveHitWindowMath(move, hitWindow);
  const imp = hwMath.impulse * offenseImpulseMult;
  const pen = hwMath.penetration * offensePenetrationMult;
  const breakBias = hwMath.guardBreakBias;
  const offenseBreakScore = (imp * 0.54 + pen * 0.36 + breakBias) * credit.preparationMult;

  const breaksThrough =
    offenseBreakScore > defenseScore * 1.14 ||
    (move.slot === 'ultimate' && (!target.isGuarding || target.stability < 0.85 || target.guardIntegrity < 0.85));

  if (breaksThrough) {
    return { outcome: 'breaks_through', defenseScore, offenseBreakScore };
  }

  const isForcedGuard =
    move.slot === 'ultimate' ||
    offenseBreakScore >= defenseScore * 0.70 ||
    hwMath.forcesRetreat ||
    Boolean(move.heavyBreak);

  return {
    outcome: isForcedGuard ? 'forced_guard' : 'clean_guarded',
    defenseScore,
    offenseBreakScore,
  };
}

/**
 * 反刮痧「四层防御管线」结算器（第 2 层偏转护盾 → 第 3 层物理护甲 → 第 4 层血肉重创）
 * - 护盾健在时抵消绝大部分常规杀伤，逼迫双方先打拼刀/压载过载或铺垫因果余波「力大砖飞」强穿！
 * - 护盾宕机或力大砖飞强穿后，凿碎护甲并爆发高额真实血肉创伤，一两刀定生死！
 */
export function resolveFourLayerDefense(params: {
  rawPower: number;
  penetration: number;
  shieldOverloadMult: number;
  preparationMult: number;
  isSweetSpot: boolean;
  targetShield: number;
  targetMaxShield: number;
  targetShieldOverloadTimer: number;
  targetArmor: number;
  targetMaxArmor: number;
  targetHp: number;
  targetMaxHp: number;
  /** 远程穿透偏转护盾比例 [0, 1]（远程不会像近战普攻那样被健在护盾完全归零） */
  rangedShieldPenetration?: number;
  /** 命中同时无效化对方偏转护盾并直接打入过载宕机（如枪刃终结技） */
  nullifiesShield?: boolean;
  /** 完全无视健在偏转护盾抵挡直接炸穿护甲与血肉（如枪刃 Q 体内爆散弹） */
  ignoreShield?: boolean;
  /** 单段力大砖飞加值 */
  bruteBypassBonus?: number;
  /** 单段碎甲磨损倍率 */
  armorWearMult?: number;
  /** 感知衍生：甜点区命中额外增幅 */
  sweetSpotBonusAdd?: number;
  /** 形态韧性衍生：破盾后血肉直伤的光点形态群缓冲（与偏转护盾完全无关） */
  fleshMorphicBuffer?: number;
}): FourLayerDefenseOutcome {
  const {
    rawPower,
    penetration,
    shieldOverloadMult,
    preparationMult,
    isSweetSpot,
    targetShield,
    targetMaxShield,
    targetShieldOverloadTimer,
    targetArmor,
    targetMaxArmor,
    targetHp,
    targetMaxHp,
    rangedShieldPenetration = 0,
    nullifiesShield = false,
    ignoreShield = false,
    bruteBypassBonus = 0,
    armorWearMult = 1.0,
    sweetSpotBonusAdd = 0,
    fleshMorphicBuffer = 0,
  } = params;

  const sweetMult = isSweetSpot ? Math.max(1.05, 1.15 + sweetSpotBonusAdd) : 1.0;
  const effPower = rawPower * preparationMult * sweetMult;
  const shieldActive = targetShield > 0 && targetShieldOverloadTimer <= 0;

  if (effPower <= 0) {
    if (shieldActive && nullifiesShield) {
      return {
        shieldDamage: targetShield,
        shieldOverloadedNow: true,
        bruteBypassed: false,
        armorDamage: 0,
        armorShatteredNow: false,
        fleshDamage: 0,
        newWoundLevel: computeWoundLevel(targetHp, targetMaxHp),
        outcomeTag: 'shield_overload',
      };
    }
    return {
      shieldDamage: 0,
      shieldOverloadedNow: false,
      bruteBypassed: false,
      armorDamage: 0,
      armorShatteredNow: false,
      fleshDamage: 0,
      newWoundLevel: computeWoundLevel(targetHp, targetMaxHp),
      outcomeTag: shieldActive ? 'shield_deflect' : 'flesh_wound',
    };
  }

  let shieldDamage = 0;
  let shieldOverloadedNow = false;
  let bruteBypassed = false;
  let armorDamage = 0;
  let armorShatteredNow = false;
  let fleshDamage = 0;
  let outcomeTag: FourLayerDefenseOutcome['outcomeTag'] = 'flesh_wound';

  if (shieldActive && nullifiesShield) {
    // 强制无效化偏转护盾：直接清空护盾并打入过载宕机，同时全额切入护甲与血肉
    shieldDamage = targetShield;
    shieldOverloadedNow = true;
    outcomeTag = 'shield_overload';
    const armorRatio = targetMaxArmor > 0 ? clamp01(targetArmor / targetMaxArmor) : 0;
    const effectiveMitigation = clamp01((armorRatio * 0.48) / Math.max(0.65, penetration));
    armorDamage = Math.min(targetArmor, Math.round(effPower * (0.56 + (1 - effectiveMitigation) * 0.24)));
    if (targetArmor > 0 && targetArmor - armorDamage <= 0) armorShatteredNow = true;
    const fleshRatio = clamp01(1 - (armorRatio * 0.40) / Math.max(0.7, penetration));
    fleshDamage = Math.max(8, Math.round(effPower * 1.15 * (0.62 + 0.38 * fleshRatio)));
  } else if (shieldActive && ignoreShield) {
    // 无视偏转护盾直炸（如体内爆散弹）：不吃护盾偏转零伤判定，同步轻震护盾并将爆伤全额倾泻于护甲与血肉
    shieldDamage = Math.min(targetShield, Math.round(effPower * 0.35));
    bruteBypassed = true;
    outcomeTag = 'brute_bypass';
    const armorRatio = targetMaxArmor > 0 ? clamp01(targetArmor / targetMaxArmor) : 0;
    const effectiveMitigation = clamp01((armorRatio * 0.42) / Math.max(0.75, penetration));
    armorDamage = Math.min(targetArmor, Math.round(effPower * (0.62 + (1 - effectiveMitigation) * 0.28)));
    if (targetArmor > 0 && targetArmor - armorDamage <= 0) armorShatteredNow = true;
    const fleshRatio = clamp01(1 - (armorRatio * 0.35) / Math.max(0.8, penetration));
    fleshDamage = Math.max(12, Math.round(effPower * 1.32 * (0.68 + 0.32 * fleshRatio)));
  } else if (shieldActive) {
    // 护盾承受压载
    shieldDamage = Math.round(effPower * shieldOverloadMult * 1.08);
    const remainingShield = targetShield - shieldDamage;

    // 力大砖飞判定：按目标最大护盾归一化（Lv.1 maxShield=72 时分母=24），防止高等级数值膨胀后人人无视护盾
    const shieldNormBase = Math.max(12, targetMaxShield / 3);
    const bruteForceScore = (effPower / shieldNormBase) * (0.7 + penetration * 0.35) + bruteBypassBonus;
    bruteBypassed = bruteForceScore >= 2.15;

    if (remainingShield <= 0) {
      shieldDamage = targetShield;
      shieldOverloadedNow = true;
      outcomeTag = 'shield_overload';
      // 击穿护盾的溢出能量灌入护甲与血肉
      const overflow = Math.max(8, Math.abs(remainingShield) * 0.85);
      const armorMit = targetArmor > 0 ? clamp01((targetArmor / Math.max(1, targetMaxArmor)) * 0.45) : 0;
      armorDamage = Math.min(targetArmor, Math.round(overflow * 0.55));
      if (targetArmor > 0 && targetArmor - armorDamage <= 0) armorShatteredNow = true;
      fleshDamage = Math.max(6, Math.round(overflow * (1 - armorMit) * 0.85));
    } else if (bruteBypassed) {
      outcomeTag = 'brute_bypass';
      // 力大砖飞：强穿护盾，45% 穿盾直击护甲与血肉！
      const bleed = effPower * 0.52;
      armorDamage = Math.min(targetArmor, Math.round(bleed * 0.55));
      if (targetArmor > 0 && targetArmor - armorDamage <= 0) armorShatteredNow = true;
      fleshDamage = Math.max(10, Math.round(bleed * (0.72 + penetration * 0.18)));
    } else if (rangedShieldPenetration > 0) {
      // 远程护盾穿透：保留部分穿透威能，穿透偏转力场削砍护甲与血肉
      const penRate = clamp01(rangedShieldPenetration);
      outcomeTag = 'shield_pierce';
      const pierceEnergy = effPower * penRate;
      armorDamage = Math.min(targetArmor, Math.round(pierceEnergy * 0.48));
      if (targetArmor > 0 && targetArmor - armorDamage <= 0) armorShatteredNow = true;
      const armorMit = targetArmor > 0 ? clamp01(((targetArmor - armorDamage) / Math.max(1, targetMaxArmor)) * 0.35) : 0;
      fleshDamage = Math.max(4, Math.round(pierceEnergy * (1 - armorMit) * (0.78 + penetration * 0.14)));
    } else {
      // 常规命中健在偏转护盾：完全偏转常规杀伤，血肉零刮痧（只削护盾与架势！）
      outcomeTag = 'shield_deflect';
      fleshDamage = 0;
    }
  } else {
    // 护盾已过载宕机：真正砍入护甲与血肉，高额致命！
    const armorRatio = targetMaxArmor > 0 ? clamp01(targetArmor / targetMaxArmor) : 0;
    // 护甲按穿透力抵挡部分伤害，同时被真实凿碎
    const effectiveMitigation = clamp01(armorRatio * 0.52 / Math.max(0.65, penetration));
    armorDamage = Math.min(targetArmor, Math.round(effPower * (0.58 + (1 - effectiveMitigation) * 0.25) * armorWearMult));
    if (targetArmor > 0 && targetArmor - armorDamage <= 0) {
      armorShatteredNow = true;
    }

    // 破盾进肉：真正砍入血肉非死即残（1.38× 真实致伤系数，谷底收束更是致命一击！）
    const lethalityMult = 1.36;
    fleshDamage = Math.max(12, Math.round(effPower * (1 - effectiveMitigation) * lethalityMult));
    outcomeTag = armorRatio > 0.25 ? 'armor_cut' : 'flesh_wound';
  }

  // 形态韧性带来的光点形态群血肉缓冲（仅作用于已穿透至血肉的伤害，不影响制式偏转护盾与护甲）
  if (fleshDamage > 0 && fleshMorphicBuffer !== 0) {
    const morphicScale = Math.max(0.85, Math.min(1.08, 1 - fleshMorphicBuffer));
    fleshDamage = Math.max(1, Math.round(fleshDamage * morphicScale));
  }

  const nextHp = Math.max(0, targetHp - fleshDamage);
  const newWoundLevel = computeWoundLevel(nextHp, targetMaxHp);

  return {
    shieldDamage,
    shieldOverloadedNow,
    bruteBypassed,
    armorDamage,
    armorShatteredNow,
    fleshDamage,
    newWoundLevel,
    outcomeTag,
  };
}
