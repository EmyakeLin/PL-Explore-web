/**
 * 与 develop_skills/action-asset-protocol/schema.ts & vfx.schema.ts (v0.2-draft) 对齐的渲染运行时类型。
 * 供游戏主渲染器 (src/render/) 与 3D 动作查看器 (src/viewer/) 共同消费。
 */

export type HitShape = 'annular_sector' | 'capsule_sweep' | 'transverse_line' | 'circle_zone' | 'ray' | 'projectile';
export type CoordFrame = 'actor_facing' | 'aim_point' | 'target_pos';
export type VerticalPlane = 'low' | 'mid' | 'high' | 'all';
export type DomainLayer = 'momentum' | 'material' | 'spacetime' | 'cognitive';
export type WindowKind = 'cancelable' | 'invulnerable' | 'super_armor' | 'guard_override' | 'heal_channel';
export type EasingKind = 'linear' | 'inQuad' | 'outQuad' | 'inOutQuad' | 'inExpo' | 'outExpo' | 'outBack' | 'step';
export type EventHook =
  | 'on_start'
  | 'on_hit'
  | 'on_blocked'
  | 'on_clash_win'
  | 'on_clash_loss'
  | 'on_wall_clank'
  | 'on_evaded'
  | 'on_convergence'
  | 'on_interrupted';

export type VfxLayerKind =
  | 'cel_ribbon'
  | 'cel_arc'
  | 'cel_lance'
  | 'cel_ring'
  | 'cel_glint'
  | 'cel_burst'
  | 'cel_cone'
  | 'camera_cue';

export type VfxBlendMode = 'normal' | 'additive';
export type VfxAlignMode = 'socket_forward' | 'socket_pair' | 'world_up' | 'actor_facing';
export type VfxCurveKind = 'linear' | 'ease_out' | 'ease_in' | 'bell' | 'spike';

export type VfxCueSlot = string;
export type VfxAssetId = string;
export type BlackboardValue = number | boolean | string;

export interface VfxCelPalette {
  shadowHex: string;
  rimHex: string;
  coreHex: string;
  edgeHex: string;
  inkHex?: string;
  sparkAHex?: string;
  sparkBHex?: string;
}

export interface VfxLayerParams {
  styleMode?: 'shader' | 'cel_scar' | 'chiburi_whip' | 'fractured_draw' | 'blunt_smash';
  power?: number;
  inkLine?: boolean;
  sparkDensity?: number;
  sampleCount?: number;
  width?: number;
  length?: number;
  radius?: number;
  maxRadius?: number;
  ringCount?: number;
  particleCount?: number;
  scale?: number;
  opacity?: number;
  fadeCurve?: VfxCurveKind;
  seed?: number;
  hitstopMs?: number;
  shakeAmp?: number;
}

export interface VfxLayerSpec {
  id: string;
  kind: VfxLayerKind;
  delayNorm?: number;
  durationNorm?: number;
  blend?: VfxBlendMode;
  align?: VfxAlignMode;
  offsetLocal?: [number, number, number];
  paletteOverride?: Partial<VfxCelPalette>;
  params?: VfxLayerParams;
}

export interface VfxAssetData {
  protocolVersion: string;
  id: VfxAssetId;
  displayName: string;
  tags: string[];
  description?: string;
  palette: VfxCelPalette;
  echoTintHex?: string;
  layers: VfxLayerSpec[];
}

export interface SocketDefinition {
  name: string;
  parent: string;
  localOffset: [number, number, number];
  description?: string;
}

export interface SweetSpotCurve {
  idealMin: number;
  idealMax: number;
  sweetBonus: number;
  innerEfficiency: number;
  rangedClosePenalty?: boolean;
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
  param?: number;
  ease: EasingKind;
}

export interface HitGeometry {
  shape: HitShape;
  frame: CoordFrame;
  minReach: number;
  maxReach: number;
  arcStartRad?: number;
  arcEndRad?: number;
  width?: number;
  offsetForward?: number;
  radius?: number;
  projectileSpeed?: number;
  projectileLifetime?: number;
  verticalPlane: VerticalPlane;
  checkWallClank: boolean;
}

export interface HitWindowSpec {
  id: string;
  tStart: number;
  tEnd: number;
  geometry: HitGeometry;
  sweetSpot: SweetSpotCurve;
  math: {
    domainLayer: DomainLayer;
    /** 可选：段级唯一权威战斗数值（若声明则优先于整招默认值） */
    damage?: number;
    poiseDamage?: number;
    guardDamage?: number;
    knockback?: number;
    forcesRetreat?: boolean;
    dynamics: { impulse: number; penetration: number; initiative: number; guardBreakBias: number };
    shaping: {
      balanceDelta: number;
      forceRetreat: number;
      pushAngleRad: number;
      guardDisrupt?: number;
      cognitiveNoise?: number;
      forcedRetreatSec?: number;
      immobilizeSec?: number;
      immobilizeColorHex?: string;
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
      nullifyOnHit?: boolean;
      rangedShieldPenetration?: number;
    };
  };
  /** 若定义，表示该判定窗在触发瞬间发射独立飞行弹丸而非近战接触（供战技含近战+剑气混排使用） */
  spawnProjectiles?: {
    speed: number;
    maxRange: number;
    radius: number;
    lifetimeSec?: number;
    spawnForward?: number;
    spawnSide?: number;
    spawnHeight?: number;
    gravity?: number;
    colorHex?: string;
    visualStyle?: 'tracer' | 'crescent_wave' | 'scatter_pellet';
    fanAnglesRad?: number[];
    fanRollsRad?: number[];
    waveRadius?: number;
    waveSpanRad?: number;
    rangedShieldPenetration?: number;
  };
}

export interface VfxCueEvent {
  id: string;
  cue: VfxCueSlot;
  fallbackVfxId?: VfxAssetId;
  tStart: number;
  tEnd: number;
  socket: string;
  secondarySocket?: string;
  frame?: CoordFrame;
  intensity?: number;
  scale?: number;
  triggerHook?: EventHook;
}

export interface EchoReplaySpec {
  snapshotAt: number;
  cue?: VfxCueSlot;
  glowColorHex: string;
  stackOffsetAngleRad: number;
  stackOffsetStep: number;
  convergenceScale: number;
}

export interface ActionAssetData {
  protocolVersion: string;
  id: string;
  displayName: string;
  extends?: string;
  meta: {
    sourceType: string;
    weaponTags?: string[];
    intentTags: string[];
    cooldown?: number;
    description?: string;
  };
  rules: {
    requires: Array<{ op: string; key?: string; value?: BlackboardValue }>;
    costs: { spirit?: number; stamina?: number; consumePreps?: string[] };
    timedEffects: Array<{ t: number; effect: { op: string; key?: string; value?: BlackboardValue; delta?: number } }>;
    hookedEffects: Array<{ hook: EventHook; effect: { op: string; key?: string; value?: BlackboardValue; delta?: number } }>;
  };
  timeline: {
    phases: { startup: number; active: number; recovery: number };
    windows: Array<{ id: string; kind: WindowKind; tStart: number; tEnd: number; allowTags?: string[]; guardArcHalfRad?: number }>;
  };
  motionTracks: {
    body: BodyKeyframe[];
    sockets: Record<string, SocketKeyframe[]>;
  };
  hitWindows: HitWindowSpec[];
  vfxCues?: VfxCueEvent[];
  echoSpec: EchoReplaySpec;
}

export interface WeaponCatalogEntry {
  key: string;
  label: string;
  url: string;
  align: 'y_to_z' | 'x_to_z';
  hasSheathNode: boolean;
  sockets: SocketDefinition[];
  initialBlackboard: Record<string, BlackboardValue>;
  vfxBindings?: Record<VfxCueSlot, VfxAssetId>;
}
