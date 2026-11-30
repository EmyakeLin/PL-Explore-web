/**
 * 光点计划：八角笼 — 独立统一特效资产协议类型与内核枚举定义（VfxAsset Protocol）
 *
 * 协议版本：v0.2-draft (2026-11-29)
 * 核心原则：
 * 1. 特效与动作彻底解耦：所有视觉细节（原语图层、3渲2 四色阶色板、生命周期曲线、粒子参数）全部归属独立 *.vfx.json；
 * 2. 动作（*.action.json）只发射语义槽位 VfxCueEvent（时机 + 挂点 + 槽位名 + 强度/缩放倍率）；
 * 3. 路由优先级：运行时共鸣/附魔覆写 (overrideBindings) > 武器绑定表 (weapon.vfxBindings) > 动作默认 (fallbackVfxId)；
 * 4. 复合特效通过单文件多图层 (layers[]) 组合而成，零改代码即可扩展任意新特效。
 */

export const VFX_PROTOCOL_VERSION = '0.2-draft' as const;

// ============================================================================
// 一、特效内核封闭枚举（渲染器 VfxSystem 唯一允许 switch 的几何/曲线集合）
// ============================================================================

/** 1. 3渲2 特效渲染图层原语 */
export const VFX_LAYER_KINDS = [
  'cel_ribbon', // 沿双挂点轨迹采样的硬边 3渲2 四色阶弯月刀光 + 墨黑破风纹 + 切线切风火花
  'cel_arc', // 绕参考系扫出的扇形硬边弧光（适用于无双挂点或范围横扫）
  'cel_lance', // 穿心炽白光枪 + 外气锥壳 + 后掠音爆环
  'cel_ring', // 硬边扩散波环（贴地冲击波 / 蓄能灵环 / 护盾波）
  'cel_glint', // 十字星芒 + 中心晶核（蓄压闪芒 / 出鞘瞬闪 / 瞄准锁定）
  'cel_burst', // 放射状硬边菱形爆裂火星（命中 / 弹鞘 / 拼刀飞溅）
  'cel_cone', // 枪口 / 喷口硬边双层焰锥（枪火 / 推进喷流）
  'camera_cue', // 镜头与时间反馈层（顿帧 hitstopMs + 镜头微震 shakeAmp）
] as const;
export type VfxLayerKind = (typeof VFX_LAYER_KINDS)[number];

/** 2. 混合模式 */
export const VFX_BLEND_MODES = ['normal', 'additive'] as const;
export type VfxBlendMode = (typeof VFX_BLEND_MODES)[number];

/** 3. 空间对齐模式 */
export const VFX_ALIGN_MODES = [
  'socket_forward', // 沿主挂点局部 +Z 朝向
  'socket_pair', // 沿主挂点 → 副挂点连线方向
  'world_up', // 贴合水平地面（Y 轴朝上，适合落地冲击波/光环）
  'actor_facing', // 沿角色根坐标系前向 +Z
] as const;
export type VfxAlignMode = (typeof VFX_ALIGN_MODES)[number];

/** 4. 生命周期衰减/包络曲线 */
export const VFX_CURVE_KINDS = ['linear', 'ease_out', 'ease_in', 'bell', 'spike'] as const;
export type VfxCurveKind = (typeof VFX_CURVE_KINDS)[number];

// ============================================================================
// 二、开放字符串与 3渲2 统一色板
// ============================================================================

/** 开放语义特效槽位（如 "slash_primary" | "slash_offhand" | "thrust_pierce" | "impact_heavy" | "charge_glint" | "muzzle_flash"） */
export type VfxCueSlot = string;

/** 独立特效资产 ID（对应 assets/vfx/<id>.vfx.json） */
export type VfxAssetId = string;

/**
 * 统一 3渲2 四色阶色板（彻底取代渲染器内硬编码武器配色）
 */
export interface VfxCelPalette {
  /** 内缘暗钢 / 冷影底色 */
  shadowHex: string;
  /** 过渡锐色（天青 / 朱红 / 琥珀 / 紫电等） */
  rimHex: string;
  /** 主核心高亮带 */
  coreHex: string;
  /** 最外缘炽白锋刃 / 核心高光 */
  edgeHex: string;
  /** 墨黑破风压痕线颜色（默认 "#121724"） */
  inkHex?: string;
  /** 飞溅菱形火花主色（默认取 edgeHex） */
  sparkAHex?: string;
  /** 飞溅菱形火花副色（默认取 coreHex） */
  sparkBHex?: string;
}

// ============================================================================
// 三、多图层特效资产规范 (VfxAsset)
// ============================================================================

export interface VfxLayerParams {
  /** 整体能量/爆发强度倍率（默认 1.0） */
  power?: number;
  /** 弯月刀光是否绘制墨黑破风压痕线（默认 true） */
  inkLine?: boolean;
  /** 弯月刀光附带切线菱形火花密度（0=关闭，默认 1.0，范围 0~2） */
  sparkDensity?: number;
  /** 丝带采样段数（默认 48，范围 8~96） */
  sampleCount?: number;
  /** 宽度 / 环厚 / 弧带宽（米） */
  width?: number;
  /** 光枪 / 枪口焰锥长度（米） */
  length?: number;
  /** 起始半径 / 锥底半径（米） */
  radius?: number;
  /** 扩散波环最大半径（米） */
  maxRadius?: number;
  /** 同心波环 / 音爆环数量（默认 1 或 2，范围 1~6） */
  ringCount?: number;
  /** 爆裂火星菱形数量（默认 12，范围 1~48） */
  particleCount?: number;
  /** 图层几何缩放倍率（默认 1.0） */
  scale?: number;
  /** 图层基础不透明度（0~1，默认 0.95） */
  opacity?: number;
  /** 生命周期强度包络曲线（默认 'ease_out'） */
  fadeCurve?: VfxCurveKind;
  /** 确定性随机种子 */
  seed?: number;
  /** 仅 camera_cue：顿帧时长（毫秒） */
  hitstopMs?: number;
  /** 仅 camera_cue：镜头震动幅度 */
  shakeAmp?: number;
}

export interface VfxLayerSpec {
  id: string;
  kind: VfxLayerKind;
  /** 相对 Cue 总时长的起始归一化延迟 [0, 1)，默认 0 */
  delayNorm?: number;
  /** 相对 Cue 总时长的归一化存续长度 (0, 1]，默认 1 - delayNorm */
  durationNorm?: number;
  blend?: VfxBlendMode;
  align?: VfxAlignMode;
  /** 相对挂点的局部位置偏移 [x, y, z] (米) */
  offsetLocal?: [number, number, number];
  /** 可选：覆写本图层的部分色板通道 */
  paletteOverride?: Partial<VfxCelPalette>;
  params?: VfxLayerParams;
}

export interface VfxAsset {
  protocolVersion: typeof VFX_PROTOCOL_VERSION;
  id: VfxAssetId;
  displayName: string;
  /** 开放分类标签，如 ["slash", "ice", "silver", "blade"] */
  tags: string[];
  description?: string;
  /** 默认 3渲2 四色阶色板 */
  palette: VfxCelPalette;
  /** 可选：共鸣/皮肤覆写时联动染色的残影主题色 */
  echoTintHex?: string;
  /** 复合特效图层列表（至少 1 层） */
  layers: VfxLayerSpec[];
}
