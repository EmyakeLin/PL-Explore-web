/**
 * 光点计划：八角笼 — 通用战斗演绎核心类型定义
 *
 * 四层抽象：
 * 1. 行动原语 (ActionPrimitive): Delivery × Dynamics × DomainLayer × Phase
 * 2. 五维态势空间 (FiveDimState): Spatial / Balance / Guard / Cognitive / Vitality
 * 3. 四通道因果贡献 (AttributionReport): StateShift / PrepFulfill / TempoCompress / Convergence
 * 4. 共鸣与角色 (Resonance & Character): 7维属性 + 10大共鸣体系 + 专精/泛用 + 外物/无信物
 */

export interface Vec2 {
  x: number;
  y: number;
}

// ============================================================================
// 角色七维属性
// ============================================================================
export interface Attributes {
  /** 力量：拼刀压制、重招冲击、破坏稳态与体素 */
  strength: number;
  /** 敏捷：步法自由度、起手先机、退势预备效率 */
  agility: number;
  /** 体质：轻创转重创的抗性底线、稳态恢复与体能 */
  constitution: number;
  /** 智力：意图链记忆深度、衰减减缓、辅助决策精度、智力破链 */
  intelligence: number;
  /** 感知：洞察对手隐藏预备、防线盲区与共鸣前摇 */
  perception: number;
  /** 魅力：心理威慑、虚招误导对手态势评估、友军协同 */
  charisma: number;
  /** 形态韧性：对抗共鸣规则改写的豁免底线 + 拼刀濒临破防的最后稳态 */
  formResilience: number;
}

export interface DerivedStats {
  impulseMult: number;
  speedMult: number;
  moveSpeed: number;
  intentMemorySeconds: number;
  maxIntentNodes: number;
  maxSpirit: number;
  maxFormIntegrity: number;
  constitutionFactor: number;
  scarThreshold: number;
  prepSaveBonus: number;
  perceptionAccuracy: number;
  feintPotency: number;
}

// ============================================================================
// 第一层：行动原语 (Action Primitives)
// ============================================================================
export type DeliveryType =
  | 'melee_arc'
  | 'melee_thrust'
  | 'melee_slam'
  | 'melee_hook'
  | 'projectile'
  | 'ray'
  | 'zone'
  | 'self_shift'
  | 'mental_signal'
  | 'spatial_cut';

export type DomainLayer = 'momentum' | 'material' | 'spacetime' | 'cognitive';

export type ActionSourceType =
  | 'weapon'
  | 'movement'
  | 'resonance'
  | 'trump'
  | 'tactical';

export type IntentTag =
  | 'light_probe'
  | 'force_retreat'
  | 'break_balance'
  | 'seal_flank'
  | 'press_center'
  | 'pull_in'
  | 'feint'
  | 'setup_prep'
  | 'evade'
  | 'guard'
  | 'finisher'
  | 'disrupt_chain'
  | 'alter_rule'
  | 'ally_assist'
  | 'ranged_suppress';

export interface ActionDynamics {
  /** 动量/冲击：砸崩重心、逼退、拼刀压制 */
  impulse: number;
  /** 穿透/致伤力：防线撕开后的真实创伤穿透 */
  penetration: number;
  /** 先机权重：同窗口交锋谁先触达/打断 */
  initiative: number;
  /** 最大有效距离（米） */
  reach: number;
  /** 最小有效距离（如长柄镰刀贴脸盲区） */
  minReach?: number;
  /** 作用扇角（弧度），射线/突刺极窄，横扫宽 */
  arcRad: number;
  /** 面对稳固格挡时的破防倾向 */
  guardBreakBias?: number;
}

export interface ActionPhases {
  /** 起手/前摇（秒） */
  startup: number;
  /** 生效/交锋窗口（秒） */
  active: number;
  /** 收势/复位窗口（秒） */
  recovery: number;
}

export interface ActionMovement {
  /** 沿朝向前冲距离 */
  lungeDist?: number;
  /** 侧移距离（正右负左，相对瞄准方向，用于弧线绕侧切防线盲区） */
  strafeDist?: number;
  /** 后撤距离 */
  retreatDist?: number;
  /** 短跳腾空高度（弱化 Z 轴） */
  jumpHeight?: number;
}

export type VerticalPlane = 'low' | 'mid' | 'high' | 'all';

export interface SweetSpotProfile {
  /** 甜点区下界（米） */
  idealMin: number;
  /** 甜点区上界（米） */
  idealMax: number;
  /** 甜点区峰值效能倍率（如镰刀外圈 1.25） */
  sweetBonus: number;
  /** 过近内圈效能（如镰刀贴脸退化为 0.38 钝杆撞击，而非空气） */
  innerEfficiency: number;
  /** 是否属于远程武器（被贴近 1.65m 内遭遇贴身压制、起手变慢） */
  rangedClosePenalty?: boolean;
}

/**
 * 当前招式对目标“五维态势受损”的敏感度向量。
 * 这是通道①（态变利用）的通用数学接口——不再靠写死“重劈接横斩”特例！
 */
export interface StateSensitivity {
  /** 对目标力学稳态受损（脚跟未稳/受迫后退）的敏感度 */
  balanceDeficit: number;
  /** 对目标空间自由度受限（贴墙/被封路）的敏感度 */
  freedomDeficit: number;
  /** 对目标防线暴露（不在防线扇角内/武器失位）的敏感度 */
  guardExposure: number;
  /** 对目标动作复位窗口未闭（通道③：同一点连击压缩时间窗）的敏感度 */
  recoveryWindow: number;
  /** 对目标缺乏保命预备的敏感度 */
  prepAbsence: number;
  /** 对目标认知受扰/中虚招的敏感度 */
  cognitiveDisrupt: number;
}

export type PreparationKind =
  | 'evade_poise'        // 闪避退势：拼刀吃败或险境时自动触发急闪救场
  | 'counter_tempo'      // 稳健格挡反击先机：下次反击加速并增压
  | 'sheath_charge'      // 机关鞘蓄压：弹射拔刀大幅提速与穿透
  | 'point_blank_muzzle' // 枪刃抵近枪口：平刀/压刀瞬间零帧开枪
  | 'drawn_bow'          // 长弓满弦：蓄势待发，瞄准与穿透升格
  | 'reap_momentum'      // 镰刀回旋势：勾拉/外圈甜点区强化
  | 'spatial_mark'       // 空间铭刻锚点：强化空间切分/折跃
  | 'tactical_read';     // 战术洞悉预备：削减对手防线或识破变招

export interface PreparationSpec {
  kind: PreparationKind;
  label: string;
  duration: number;
  potency: number;
  /** 被动触发救场类型（例如 evade_poise 在拼刀落败时自动救场） */
  reactiveTrigger?: 'on_clash_loss' | 'on_incoming_lethal';
}

export interface PrepConsumptionRule {
  kind: PreparationKind;
  /** 消耗预备带来的余波贡献权重 */
  contributionBonus: number;
  /** 伤害/穿透增益 */
  penetrationBonus?: number;
  /** 起手加速倍率（如 0.55 表示前摇缩短 45%） */
  startupScale?: number;
  /** 冲刺/射程增益 */
  reachBonus?: number;
  /** 若为 true，则无此预备无法使用该招（或降级） */
  required?: boolean;
}

export type SpecialRuleEffect =
  | { type: 'none' }
  | { type: 'spatial_cut_guard'; bypassRatio: number; cutObstacle: boolean }
  | { type: 'spatial_blink'; maxDist: number }
  | { type: 'force_impulse'; pushDist: number; balanceShock: number }
  | { type: 'time_freeze_intents'; extendSeconds: number; slowTargetRecovery: number }
  | { type: 'temp_chill_zone'; radius: number; duration: number; slipPenalty: number }
  | { type: 'em_deflect_metal'; duration: number; disruptWeaponPos: number }
  | { type: 'order_scramble'; balancePenalty: number; clearPrepCount: number }
  | { type: 'control_amplify'; amplifyFactor: number; duration: number }
  | { type: 'shaping_wall'; radius: number; duration: number }
  | { type: 'energy_siphon'; spiritDrain: number; interruptCast: boolean }
  | { type: 'lightpoint_erode'; formDamage: number }
  | { type: 'pull_target'; pullDist: number }
  | { type: 'feint_misdirect'; misdirectAmount: number; stripPrep: boolean }
  | { type: 'trump_sever_chain'; clearEnemyIntents: number; clearEnemyPreps: number }
  | { type: 'trump_overclock'; recoveryScale: number; duration: number }
  | { type: 'heal_recover'; hpRestore: number; clearWoundStep: boolean; shieldRestore?: number };

export interface ActionPrimitive {
  id: string;
  name: string;
  sourceType: ActionSourceType;
  delivery: DeliveryType;
  domainLayer: DomainLayer;
  /** 攻击/动作作用的垂直高度平面（low 可被短跳滞空躲过） */
  verticalPlane?: VerticalPlane;
  dynamics: ActionDynamics;
  phases: ActionPhases;
  movement?: ActionMovement;
  intentTags: IntentTag[];
  sensitivity: StateSensitivity;
  /** 本招制造的状态偏移能力（给对手挂上什么维度的受损） */
  pressureProfile: {
    balanceDamage: number;
    guardShiftRad?: number;
    weaponDisplace: number;
    forcedRetreatSec?: number;
    freedomSealRadius?: number;
  };
  prepProduces?: PreparationSpec[];
  prepConsumes?: PrepConsumptionRule[];
  requiredStance?: string;
  nextStance?: string;
  ammoCost?: number;
  reloadsAmmo?: boolean;
  spiritCost?: number;
  /** 技能冷却时间（秒），防止杀手锏/虚招无脑复读 */
  cooldown?: number;
  /** 是否允许在自身招式收势(recovery)阶段取消后摇立即接招（如枪刃零帧扣扳机、无信物杀手锏） */
  allowRecoveryCancel?: boolean;
  /** 若为共鸣招式，标记是否属于信物专精 */
  resonanceMeta?: {
    system: ResonanceSystem;
    isSpecialty: boolean;
    baseSpiritCost: number;
    /** 是否作用于对手状态（需要过对方形态韧性检定） */
    resistedByFormResilience: boolean;
  };
  specialRule?: SpecialRuleEffect;
}

// ============================================================================
// 第二层：五维态势空间 (Five-Dimensional State Space)
// ============================================================================
export interface SpatialState {
  pos: Vec2;
  vel: Vec2;
  /** 弱化 Z 轴高度（米）：0=平地，正值=高台或短跳滞空 */
  z: number;
  /** 当前脚下地形基础高度（米） */
  groundZ: number;
  /** 短跳滞空剩余时间（秒） */
  airborneTimer: number;
  /** 当前朝向角（弧度） */
  facing: number;
  /** 空间自由度 [0, 1]：周围 8 方向可自由撤退/机动的比例 */
  freedom: number;
  /** 被墙体/障碍/敌方威胁锁死的贴角压迫感 [0, 1] */
  cornerPressure: number;
}

export interface BalanceState {
  /** 力学稳态 [0, 1]：1=稳如泰山，0=重心全失 */
  stability: number;
  /** 被重招逼退导致脚跟未稳的剩余秒数 */
  forcedRetreatTimer: number;
  /** 被迫后退时的失衡惯性方向向量（用于通道①空间向量方向匹配） */
  forcedRetreatDir: Vec2 | null;
  /** 造成当前失稳的最近来源意图ID（用于精确信用分配！） */
  lastShockIntentId: string | null;
  /** 地面打滑/受阻系数（如温度系冻土） */
  slipFactor: number;
}

export interface ActiveActionRuntime {
  action: ActionPrimitive;
  targetId: string | null;
  aimDir: Vec2;
  elapsed: number;
  totalDuration: number;
  phase: 'startup' | 'active' | 'recovery';
  resolved: boolean;
  attribution: AttributionReport | null;
}

export interface GuardState {
  /** 当前防线完整度 [0, 1] */
  integrity: number;
  /** 当前兵器/防线覆盖扇角中心（弧度） */
  guardArcCenter: number;
  /** 防线有效覆盖半角（弧度） */
  guardArcHalf: number;
  /** 兵器是否在可即时招架的位置 [0, 1]（挥空重招/被震偏时骤降） */
  weaponInPosition: number;
  /** 当前动作复位窗口剩余时间（秒） */
  recoveryRemaining: number;
  /** 最近导致防线偏移/暴露的来源意图ID */
  lastGuardShiftIntentId: string | null;
  /** 武器姿态状态机（如 sheathed / drawn / hip / braced） */
  stance: string;
  ammo: number;
  maxAmmo: number;
  cooldowns: Record<string, number>;
  activeAction: ActiveActionRuntime | null;
}

export interface PreparationInstance {
  id: string;
  kind: PreparationKind;
  label: string;
  sourceIntentId: string;
  remaining: number;
  maxDuration: number;
  potency: number;
  reactiveTrigger?: 'on_clash_loss' | 'on_incoming_lethal';
}

export interface IntentNode {
  id: string;
  actorId: string;
  team: 'A' | 'B';
  actionId: string;
  actionName: string;
  timestamp: number;
  expiresAt: number;
  originPos: Vec2;
  targetPos: Vec2;
  aimDir: Vec2;
  delivery: DeliveryType;
  domainLayer: DomainLayer;
  intentTags: IntentTag[];
  /** 这一招实际对谁产生了什么样的态势偏移（真实战果，而非空想！） */
  outcome:
    | 'hit_wound'
    | 'forced_evade'
    | 'clean_evaded'
    | 'forced_guard'
    | 'clean_guarded'
    | 'clash_win'
    | 'clash_draw'
    | 'clash_loss'
    | 'setup_only'
    | 'rule_applied'
    | 'rule_resisted'
    | 'whiffed';
  affectedTargetId: string | null;
  /** 该意图实际造成的状态偏移量记录，供后续招式评估通道①贡献 */
  causedShifts: {
    balanceDrop: number;
    freedomDrop: number;
    guardDisplace: number;
    recoveryOpened: number;
    misdirectAdded: number;
    prepStripped: number;
  };
  /** 是否已经被某个终结技消费过（消费后大幅衰减，避免无限复读） */
  consumedCount: number;
}

export interface CognitiveState {
  /** 角色自身的有效意图记忆（同时战场有全局意图池支持跨队友合作） */
  preparations: PreparationInstance[];
  /** 中虚招/被威慑后的认知受扰值 [0, 1] */
  misdirection: number;
  /** 被无信物智力破链等干扰的剩余时间 */
  chainDisruptedTimer: number;
  /** 爆发极境超频剩余时间 */
  overclockTimer: number;
  /** 控制系“增幅变化累积”剩余时间 */
  amplifyTimer: number;
  /** 电磁偏转护场剩余时间 */
  emDeflectTimer: number;
}

export type WoundLevel = 'unscathed' | 'grazed' | 'crippled' | 'lethal';

export interface DeflectionShieldState {
  /** 当前偏转护盾剩余能量 */
  current: number;
  max: number;
  /** 护盾减伤比例，按 1 / (1 + 比例) 结算。 */
  reduction: number;
  /** 「力大砖飞」单次强穿阈值：单招冲击×余波超过此值时，可无视未过载护盾强行凿穿！ */
  bruteBypassThreshold: number;
  /** 护盾过载宕机剩余时间（秒），>0 时护盾完全失效且承受易伤窗口 */
  overloadedTimer: number;
  /** 过载后重启时长（秒） */
  overloadDuration: number;
  /** 脱战/未受击后护盾充能延迟（秒） */
  regenDelay: number;
  /** 距离上次护盾承压经过的秒数 */
  timeSinceHit: number;
  /** 每秒充能速率 */
  regenRate: number;
}

export interface ArmorState {
  /** 护甲等级/物理抗穿阈值 [0, 1.5]（轻甲约0.25，中甲0.45，Boss重甲0.85） */
  rating: number;
  /** 护甲当前完整度（重击/余波/破甲招可逐步剥离护甲，完整度越低实际防护越弱） */
  integrity: number;
  maxIntegrity: number;
}

export interface WoundRecord {
  timestamp: number;
  sourceActorId: string;
  actionName: string;
  severity: Exclude<WoundLevel, 'unscathed'>;
  region: 'limb' | 'torso' | 'vital';
  echoTier: 0 | 1 | 2 | 3;
  damageDealt: number;
  note: string;
}

export interface VitalityState {
  /** 真实血肉生命值（允许受伤、允许回血；破盾破甲后刀砍进肉里会大幅掉血并挂创伤） */
  hp: number;
  maxHp: number;
  /** 偏转护盾（未过载前抵消大部分有效杀伤，除非过载或力大砖飞） */
  shield: DeflectionShieldState;
  /** 物理护甲（削减穿透不足的攻击，可随战斗逐步破损） */
  armor: ArmorState;
  /** 剩余可用战术回血次数 */
  healCharges: number;
  woundLevel: WoundLevel;
  /** 累计轻创计数 */
  grazeCount: number;
  scars: number;
  tearRemaining: number;
  wounds: WoundRecord[];
  spirit: number;
  maxSpirit: number;
  /** 形态完整度（抵抗共鸣与超自然侵蚀） */
  formIntegrity: number;
  maxFormIntegrity: number;
  alive: boolean;
}

export interface FiveDimState {
  spatial: SpatialState;
  balance: BalanceState;
  guard: GuardState;
  cognitive: CognitiveState;
  vitality: VitalityState;
}

// ============================================================================
// 第三层：四通道因果贡献评估 (Credit Assignment Report)
// ============================================================================
export type CausalChannel =
  | 'state_shift'     // 通道①：态变利用
  | 'prep_fulfill'    // 通道②：预备/条件兑现
  | 'tempo_compress'  // 通道③：时间窗压缩（同一点连招核心！）
  | 'convergence';    // 通道④：多维死局收敛（谷底成型）

export interface CausalLink {
  sourceIntentId: string;
  sourceActorId: string;
  sourceActionName: string;
  isAllyContribution: boolean;
  channel: CausalChannel;
  weight: number;
  reason: string;
}

export type ActionRoleClass =
  | 'wasted'
  | 'setup'
  | 'bridge'
  | 'payoff'
  | 'convergence_finisher';

export interface AttributionReport {
  actorId: string;
  targetId: string | null;
  actionId: string;
  actionName: string;
  timestamp: number;
  links: CausalLink[];
  /** 综合有效贡献值 */
  totalContribution: number;
  /** 余波升格等级：0无余波 / 1初鸣 / 2炽烈破防 / 3谷底收束绝杀 */
  echoTier: 0 | 1 | 2 | 3;
  /** 目标当前陷入“最低谷底”的量化评估 [0, 1] */
  valleyScore: number;
  /** 是否达成多维死局收敛（谷底成型，一击必杀/必残） */
  isConvergenceKill: boolean;
  /** 对本招在全局算路中的定位评估 */
  role: ActionRoleClass;
  /** 因贡献度获得的实质增幅倍率 */
  effectivePowerMult: number;
  /** 消耗的己方预备ID列表 */
  consumedPrepIds: string[];
}

// ============================================================================
// 第四层：武器、共鸣体系与战斗角色
// ============================================================================
export type WeaponId =
  | 'spring_sheath_katana' // 机关鞘弹射刀
  | 'greatsword'           // 双手巨剑
  | 'rapier'               // 刺剑（有鞘）
  | 'gunblade'             // 枪刃
  | 'arming_sword'         // 单手剑（有鞘）
  | 'pistol'               // 手枪
  | 'longbow'              // 长弓
  | 'scythe';              // 镰刀

export interface WeaponDefinition {
  id: WeaponId;
  name: string;
  category: 'melee' | 'ranged' | 'hybrid';
  hasSheath: boolean;
  initialStance: string;
  maxAmmo: number;
  /** 基础防线覆盖半角（弧度） */
  baseGuardArcHalf: number;
  /** 兵器重量（影响拼刀力学压制与力量驾驭比 η） */
  weight: number;
  /** 完整发挥兵器所需的基准力量 */
  requiredStrength: number;
  /** 连续距离甜点区效能曲线 */
  sweetSpot: SweetSpotProfile;
  description: string;
  actions: ActionPrimitive[];
}

export type ResonanceSystem =
  | 'force'           // 力量系
  | 'control'         // 控制系
  | 'time'            // 时间系
  | 'space'           // 空间系
  | 'electromagnetic' // 电磁系
  | 'order'           // 秩序系
  | 'temperature'     // 温度系
  | 'shaping'         // 塑造系
  | 'energy'          // 能量系
  | 'lightpoint';     // 光点系

export type ResonanceAvailability =
  | 'innate_relic'       // 原生信物持有者（专精+泛用）
  | 'external_artifact'  // 外物绑定共鸣（武器/装备/饰品）
  | 'unavailable';       // 共鸣不可用（纯无信物）

export interface ResonanceProfile {
  availability: ResonanceAvailability;
  /** 当 availability === 'unavailable' 时展示“共鸣不可用” */
  displayLabel: string;
  system?: ResonanceSystem;
  relicName?: string;
  specialtyDescription?: string;
  /** 持有者理解度 [0, 10]：理解越深，专精消耗越低、效能越高 */
  comprehension: number;
  /** 外物剩余可用次数（仅 external_artifact 生效） */
  externalCharges?: number;
  actions: ActionPrimitive[];
  /** 无信物者的专属杀手锏（智力破链 / 爆发极境） */
  nonRelicTrump?: ActionPrimitive;
  /** 纯无信物者的原生形态韧性红利 */
  nativeFormResilienceBonus?: number;
}

export interface DefenseLoadout {
  /** @deprecated 旧配置兼容字段，角色生命上限恒为 100。 */
  maxHp?: number;
  shieldMax?: number;
  shieldReduction?: number;
  /** @deprecated 老版本用实际吸收份额表示护盾强度。 */
  shieldMitigation?: number;
  shieldBruteBypassThreshold?: number;
  shieldOverloadDuration?: number;
  shieldRegenRate?: number;
  armorRating?: number;
  armorIntegrity?: number;
  healCharges?: number;
  /** 是否为 Boss 级单位（高容错、无法被常规未破盾一刀秒杀） */
  isBoss?: boolean;
}

export interface CombatantConfig {
  id: string;
  name: string;
  team: 'A' | 'B';
  attributes: Attributes;
  weaponId: WeaponId;
  resonance: ResonanceProfile;
  defense?: DefenseLoadout;
  startPos: Vec2;
  startFacing: number;
}

export interface Combatant {
  id: string;
  name: string;
  team: 'A' | 'B';
  isBoss: boolean;
  attributes: Attributes;
  derived: DerivedStats;
  weapon: WeaponDefinition;
  resonance: ResonanceProfile;
  state: FiveDimState;
}

// ============================================================================
// 抽象战场障碍、场域与演绎事件流
// ============================================================================
export interface AbstractObstacle {
  id: string;
  pos: Vec2;
  radius: number;
  destructible: boolean;
  intact: boolean;
  label: string;
}

/** 体素高低台抽象定义（弱化 Z 轴：高打低势能压制 / 地形视野） */
export interface ElevationPlatform {
  id: string;
  pos: Vec2;
  radius: number;
  height: number;
  label: string;
}

export interface HazardZone {
  id: string;
  ownerId: string;
  team: 'A' | 'B';
  kind: 'chill' | 'wall' | 'spatial_rift';
  pos: Vec2;
  radius: number;
  remaining: number;
  slipPenalty: number;
}

export type CombatEventKind =
  | 'time_scale_changed'
  | 'action_started'
  | 'attribution_spark'
  | 'clash_resolved'
  | 'defense_resolved'
  | 'prep_gained'
  | 'prep_reactive_save'
  | 'wall_clank'
  | 'elevation_advantage'
  | 'sweetspot_hit'
  | 'shield_absorbed'
  | 'shield_overloaded'
  | 'shield_bypassed_brute'
  | 'armor_mitigated'
  | 'heal_resolved'
  | 'heal_interrupted'
  | 'scar_inflicted'
  | 'scar_torn'
  | 'wound_inflicted'
  | 'resonance_cast'
  | 'resonance_resisted'
  | 'obstacle_cut'
  | 'trump_triggered'
  | 'combatant_defeated';

export interface CombatEvent {
  timestamp: number;
  kind: CombatEventKind;
  actorId?: string;
  targetId?: string;
  summary: string;
  data?: Record<string, unknown>;
}
