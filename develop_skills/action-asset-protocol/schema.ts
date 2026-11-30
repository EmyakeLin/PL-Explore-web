/**
 * 光点计划：八角笼 — 统一行动资产协议类型与内核枚举定义
 *
 * 协议版本：v0.2-draft (2026-11-29)
 * 变更要点 (v0.1 -> v0.2)：
 * - 彻底解耦动作与特效：废除 ActionAsset 内硬编码视觉参数的 vfxTracks，改为纯语义触发器 vfxCues (VfxCueEvent[])；
 * - 新增 WeaponSpec.vfxBindings 槽位路由表，所有特效渲染细节归属独立资产协议 vfx.schema.ts (*.vfx.json)。
 *
 * 同步状态：渲染侧 (src/render/) 已全量接入 v0.2-draft；src/engine/ 战斗纯逻辑层仍处 v0.1 基线，待后续迁移。
 */

import type { VfxAssetId, VfxCueSlot } from './vfx.schema.js';

export const PROTOCOL_VERSION = '0.2-draft' as const;

// ============================================================================
// 一、7 组内核封闭枚举（引擎算法层唯一允许 switch 的集合）
//    注：特效渲染原语枚举已独立迁移至 vfx.schema.ts (VFX_LAYER_KINDS)
// ============================================================================

/** 1. 判定几何体 */
export const HIT_SHAPES = [
  'annular_sector',
  'capsule_sweep',
  'circle_zone',
  'ray',
  'projectile',
] as const;
export type HitShape = (typeof HIT_SHAPES)[number];

/** 2. 空间参考系 */
export const COORD_FRAMES = [
  'actor_facing',
  'aim_point',
  'target_pos',
] as const;
export type CoordFrame = (typeof COORD_FRAMES)[number];

/** 3. 弱化 Z 轴高度层 */
export const VERTICAL_PLANES = ['low', 'mid', 'high', 'all'] as const;
export type VerticalPlane = (typeof VERTICAL_PLANES)[number];

/** 4. 物理作用域 */
export const DOMAIN_LAYERS = [
  'momentum',
  'material',
  'spacetime',
  'cognitive',
] as const;
export type DomainLayer = (typeof DOMAIN_LAYERS)[number];

/** 5. 时间窗语义 */
export const WINDOW_KINDS = [
  'cancelable',
  'invulnerable',
  'super_armor',
  'guard_override',
  'heal_channel',
] as const;
export type WindowKind = (typeof WINDOW_KINDS)[number];

/** 6a. 动作插值缓动 */
export const EASING_KINDS = [
  'linear',
  'inQuad',
  'outQuad',
  'inOutQuad',
  'inExpo',
  'outExpo',
  'outBack',
  'step',
] as const;
export type EasingKind = (typeof EASING_KINDS)[number];

/** 6b. 战斗事件回调时机 */
export const EVENT_HOOKS = [
  'on_start',
  'on_hit',
  'on_blocked',
  'on_clash_win',
  'on_clash_loss',
  'on_wall_clank',
  'on_evaded',
  'on_convergence',
  'on_interrupted',
] as const;
export type EventHook = (typeof EVENT_HOOKS)[number];

/** 7a. 原子条件算子 */
export const CONDITION_OPS = [
  'state_eq',
  'state_gte',
  'state_lte',
  'has_prep',
  'resource_gte',
  'target_in_range',
  'is_airborne',
  'has_socket',
  'has_weapon_tag',
] as const;
export type ConditionOp = (typeof CONDITION_OPS)[number];

/** 7b. 原子效果算子 */
export const EFFECT_OPS = [
  'set_state',
  'add_state',
  'grant_prep',
  'consume_prep',
  'modify_resource',
  'heal_vitality',
  'spawn_projectile',
] as const;
export type EffectOp = (typeof EFFECT_OPS)[number];

/** 被动救场触发语义（数据注册表中的预备条目可按需声明） */
export const REACTIVE_TRIGGERS = [
  'on_clash_loss',
  'on_incoming_lethal',
] as const;
export type ReactiveTrigger = (typeof REACTIVE_TRIGGERS)[number];

// ============================================================================
// 二、开放字符串 / 注册表 / 黑板类型（禁止写死为引擎枚举）
// ============================================================================

export type OpenTag = string;
export type SocketName = string; // 基准内置: 'body' | 'weapon_main'，其余由武器资产自由声明
export type PrepId = string;     // 自由命名的预备 ID（不写死枚举）
export type BlackboardValue = number | boolean | string;

export interface Vec3Tuple {
  0: number;
  1: number;
  2: number;
}

// ============================================================================
// 三、无武器种类写死的武器组合体规范 (WeaponSpec)
// ============================================================================

export interface SweetSpotCurve {
  idealMin: number;
  idealMax: number;
  sweetBonus: number;
  innerEfficiency: number;
  rangedClosePenalty?: boolean;
}

export interface SocketDefinition {
  name: SocketName;
  parent: SocketName;
  localOffset: [number, number, number];
  description?: string;
}

export interface WeaponSpec {
  protocolVersion: typeof PROTOCOL_VERSION;
  id: string;
  displayName: string;
  tags: OpenTag[];
  physics: {
    mass: number;
    inertia: number;
    requiredStrength: number;
    basePenetration: number;
    baseGuardArcHalfRad: number;
    defaultSweetSpot: SweetSpotCurve;
  };
  sockets: SocketDefinition[];
  initialBlackboard: Record<string, BlackboardValue>;
  /**
   * 武器语义特效槽位绑定表（解耦核心）：
   * 将动作发出的语义槽位（如 "slash_primary", "slash_offhand", "impact_heavy"）
   * 映射到具体独立特效资产 ID（assets/vfx/<vfxId>.vfx.json）。
   */
  vfxBindings?: Record<VfxCueSlot, VfxAssetId>;
  actionIds: string[];
}

// ============================================================================
// 四、五区块统一行动资产规范 (ActionAsset)
// ============================================================================

export interface RuleCondition {
  op: ConditionOp;
  key?: string;
  value?: BlackboardValue;
  min?: number;
  max?: number;
}

export interface PrepGrantPayload {
  id: PrepId;
  label: string;
  duration: number;
  potency: number;
  reactiveTrigger?: ReactiveTrigger;
}

export interface RuleEffect {
  op: EffectOp;
  key?: string;
  value?: BlackboardValue;
  delta?: number;
  prep?: PrepGrantPayload;
  prepId?: PrepId;
  projectileSpecId?: string;
}

export interface TimedEffect {
  t: number;
  effect: RuleEffect;
}

export interface HookedEffect {
  hook: EventHook;
  effect: RuleEffect;
}

export interface TimelineWindow {
  id: string;
  kind: WindowKind;
  tStart: number;
  tEnd: number;
  /** cancelable 可选限制只允许取消进入含指定 tag 的招式 */
  allowTags?: OpenTag[];
  /** guard_override 可选临时改写防线半角（弧度） */
  guardArcHalfRad?: number;
}

export interface BodyKeyframe {
  t: number;
  lunge: number;
  strafe: number;
  z: number;
  tiltRad?: number;
  yawOffsetRad?: number;
  ease: EasingKind;
}

export interface SocketKeyframe {
  t: number;
  pos: [number, number, number];
  rotRad: [number, number, number];
  scale?: number;
  param?: number; // 如弓弦拉距 drawRatio、机关鞘弹出度等连续动画参数
  ease: EasingKind;
}

export interface HitGeometry {
  shape: HitShape;
  frame: CoordFrame;
  minReach: number;
  maxReach: number;
  /** annular_sector 使用弧度起止；capsule_sweep 可用作半宽角或宽度参考 */
  arcStartRad?: number;
  arcEndRad?: number;
  /** capsule_sweep / ray / projectile 的宽度或半径（米） */
  width?: number;
  /** circle_zone 的圆心偏移（米）与半径 */
  offsetForward?: number;
  radius?: number;
  /** projectile 弹速与最大存续秒数 */
  projectileSpeed?: number;
  projectileLifetime?: number;
  verticalPlane: VerticalPlane;
  checkWallClank: boolean;
}

export interface HitMathPayload {
  domainLayer: DomainLayer;
  dynamics: {
    impulse: number;
    penetration: number;
    initiative: number;
    guardBreakBias: number;
  };
  shaping: {
    balanceDelta: number;
    forceRetreat: number;
    /** 连续击退/拉拽偏转角（弧度）：0=沿攻防连线正推，PI=向己方钩拉，±PI/2=横拨 */
    pushAngleRad: number;
    guardDisrupt?: number;
    cognitiveNoise?: number;
  };
  sensitivity: {
    balanceDeficit: number;
    freedomDeficit: number;
    guardExposure: number;
    recoveryWindow: number;
    prepAbsence: number;
    cognitiveDisrupt: number;
  };
  shieldRules?: {
    overloadMult?: number;
    bruteBypassBonus?: number;
    armorWearMult?: number;
    ignoreDeflection?: boolean;
  };
  prepOps?: {
    grants?: PrepGrantPayload[];
    consumes?: PrepId[];
  };
}

export interface HitWindowSpec {
  id: string;
  tStart: number;
  tEnd: number;
  geometry: HitGeometry;
  sweetSpot: SweetSpotCurve;
  math: HitMathPayload;
}

/**
 * 动作层语义特效触发器（完全解耦视觉样式！）
 * 仅声明“何时、在哪个挂点、以多大强度触发什么语义槽位”，不写死颜色、原语或粒子参数。
 */
export interface VfxCueEvent {
  id: string;
  /** 语义特效槽位名（开放字符串，如 "slash_primary" | "slash_offhand" | "thrust_pierce" | "impact_heavy" | "charge_glint" | "muzzle_flash" | "hitstop_heavy"） */
  cue: VfxCueSlot;
  /** 当武器/共鸣未覆写该槽位时的默认公共特效资产 ID（assets/vfx/<id>.vfx.json） */
  fallbackVfxId?: VfxAssetId;
  tStart: number;
  tEnd: number;
  socket: SocketName;
  secondarySocket?: SocketName;
  frame?: CoordFrame;
  /** 动作级能量/强度倍率（乘算至所解析的 VfxAsset，默认 1.0） */
  intensity?: number;
  /** 动作级空间缩放倍率（乘算至所解析的 VfxAsset，默认 1.0） */
  scale?: number;
  /** 可选：仅在特定战斗事件钩子触发（如 on_hit / on_wall_clank） */
  triggerHook?: EventHook;
}

export interface EchoReplaySpec {
  /** 触发因果贡献/谷底收敛时，截取本招哪一时刻的武器姿态与轨迹作为残影快照 */
  snapshotAt: number;
  /** 可选语义残影槽位（若被共鸣/武器覆写，可同步改变残影色） */
  cue?: VfxCueSlot;
  /** 残影默认主题色 */
  glowColorHex: string;
  /** 同点连招叠映时的微偏移方向（弧度）与步距（米） */
  stackOffsetAngleRad: number;
  stackOffsetStep: number;
  /** 收敛终结时的爆发放大倍率 */
  convergenceScale: number;
}

/**
 * 完整行动资产（也支持作为模板，模板允许省略部分字段供子资产覆写）
 */
export interface ActionAsset {
  protocolVersion: typeof PROTOCOL_VERSION;
  id: string;
  displayName: string;
  /** 可选继承模板文件路径（相对当前文件或模板目录） */
  extends?: string;
  meta: {
    sourceType: OpenTag;
    weaponTags?: OpenTag[];
    intentTags: OpenTag[];
    cooldown?: number;
    description?: string;
  };
  rules: {
    requires: RuleCondition[];
    costs: {
      spirit?: number;
      stamina?: number;
      consumePreps?: PrepId[];
    };
    timedEffects: TimedEffect[];
    hookedEffects: HookedEffect[];
  };
  timeline: {
    phases: {
      startup: number;
      active: number;
      recovery: number;
    };
    windows: TimelineWindow[];
  };
  motionTracks: {
    body: BodyKeyframe[];
    sockets: Record<SocketName, SocketKeyframe[]>;
  };
  hitWindows: HitWindowSpec[];
  /** 解耦后的语义特效触发事件列表 */
  vfxCues: VfxCueEvent[];
  echoSpec: EchoReplaySpec;
}

export type { VfxAsset, VfxAssetId, VfxCelPalette, VfxCueSlot, VfxLayerKind, VfxLayerSpec } from './vfx.schema.js';
