/**
 * 自包含武器包（WeaponPack）核心类型协议
 *
 * 设计目标：
 * - 每把武器独占一个文件夹（src/weapons/<weapon_id>/），包含 model.glb、moveset.ts、index.ts 及可选专属 vfx/*.vfx.json；
 * - 动作轨迹与几何继续发挥 TS 解析数学优势；
 * - 每个 HitWindowSpec.math 作为唯一权威数值源（消除 CombatMoveDef 与 Moveset 两张皮）。
 */

import type { CombatMoveDef, FighterStateKind, WeaponBlackboard, WeaponCombatKit, WeaponStateBadge } from '../arena/types.js';
import type { HitWindowSpec, SocketDefinition, VfxAssetData, VfxAssetId, VfxCueSlot } from '../render/actionTypes.js';
import {
  resolveEffectiveHitWindowSpan,
  type KinematicFrame,
  type KinematicMoveSpec,
} from '../render/swingRig.js';

export interface WeaponModelSpec {
  /** 通过 `import modelUrl from './model.glb?url'` 绑定同目录建模 */
  url: string;
  align: 'y_to_z' | 'x_to_z';
  hasSheathNode: boolean;
  sockets: SocketDefinition[];
}

export interface WeaponPhysicsSpec {
  weight: number;
  baseGuardArcHalfRad: number;
  requiredStrength?: number;
}

export interface WeaponLocomotionParams {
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
}

export interface WeaponMoveSpec extends Omit<CombatMoveDef, 'reach' | 'minReach' | 'arcHalfRad' | 'startupSec'> {
  reach?: number;
  minReach?: number;
  arcHalfRad?: number;
  startupSec?: number;
}

export interface WeaponPack {
  id: string;
  displayName: string;
  shortTag: string;
  accentColorHex: string;

  model: WeaponModelSpec;
  physics: WeaponPhysicsSpec;
  initialBlackboard: WeaponBlackboard;

  /** 语义特效槽位绑定（指向公共 assets/vfx 或武器专属 vfx/*.vfx.json） */
  vfxBindings: Record<VfxCueSlot, VfxAssetId>;
  /** 可选：武器文件夹内附带的专属 JSON 特效资产 */
  vfxAssets?: VfxAssetData[];

  /** 本武器全部动作模组（供 3D 查看器直接预览与自检） */
  moves: KinematicMoveSpec[];

  /** 4+1 标准战斗指令槽位解析 */
  slots: {
    lightCombo: CombatMoveDef[];
    resolveLight?(
      comboIndex: number,
      state: Readonly<WeaponBlackboard>,
    ): { move: CombatMoveDef; nextComboIndex: number; comboStep?: number };
    resolveSpecial(state: Readonly<WeaponBlackboard>, comboStep?: number): CombatMoveDef;
    resolveSkill(state: Readonly<WeaponBlackboard>): CombatMoveDef;
    resolveUltimate(state: Readonly<WeaponBlackboard>): CombatMoveDef;
    resolveUtility?(kind: 'switch' | 'reload', state: Readonly<WeaponBlackboard>): CombatMoveDef | null;
  };

  getStateBadge?(state: Readonly<WeaponBlackboard>): WeaponStateBadge | null;
  evalLocomotionFrame(params: WeaponLocomotionParams): KinematicFrame;
}

/**
 * 从 KinematicMoveSpec 构建 CombatMoveDef，并确保判定窗几何与权威数值自动同步。
 */
export function buildPackMoveDef(
  kinematic: KinematicMoveSpec,
  cfg: Omit<CombatMoveDef, 'id' | 'name' | 'kinematic' | 'reach' | 'minReach' | 'arcHalfRad' | 'startupSec'>,
): CombatMoveDef {
  const hw = kinematic.hitWindows[0];
  const g = hw?.geometry;
  const reach =
    g?.shape === 'transverse_line'
      ? (g.offsetForward ?? (g.minReach + g.maxReach) * 0.5) + (g.radius ?? 0.24)
      : (g?.maxReach ?? 2.1);
  const minReach =
    g?.shape === 'transverse_line'
      ? Math.max(0, (g.offsetForward ?? (g.minReach + g.maxReach) * 0.5) - (g.radius ?? 0.24))
      : (g?.minReach ?? 0.28);
  const arcHalfRad =
    g?.shape === 'transverse_line'
      ? Math.atan2((g.width ?? 4.0) * 0.5, Math.max(0.5, g.offsetForward ?? 1.98))
      : g?.shape === 'capsule_sweep'
        ? 0.46
        : Math.max(Math.abs(g?.arcStartRad ?? 1.0), Math.abs(g?.arcEndRad ?? 1.0));
  const startupSec = hw ? resolveEffectiveHitWindowSpan(kinematic, hw).tStart : 0.16;

  // 若判定窗已按单源标准声明数值，自动回填招式级汇总供 AI / HUD 参考
  const anyClank = kinematic.hitWindows.some((w) => w.geometry.checkWallClank);
  const firstMath = hw?.math;

  return {
    id: kinematic.id,
    name: kinematic.name,
    kinematic,
    reach,
    minReach,
    arcHalfRad,
    startupSec,
    wideArcWallClank: cfg.wideArcWallClank ?? anyClank,
    impulse: cfg.impulse ?? firstMath?.dynamics.impulse,
    penetration: cfg.penetration ?? firstMath?.dynamics.penetration,
    shieldOverloadMult: cfg.shieldOverloadMult ?? firstMath?.shieldRules?.overloadMult,
    ...cfg,
  };
}

/** 将 WeaponPack 适配为 ArenaWorld / AI 通用的 WeaponCombatKit 视图 */
export function packToCombatKit(pack: WeaponPack): WeaponCombatKit {
  return {
    weaponId: pack.id,
    modelKey: pack.id,
    displayName: pack.displayName,
    shortTag: pack.shortTag,
    accentColorHex: pack.accentColorHex,
    weight: pack.physics.weight,
    requiredStrength: pack.physics.requiredStrength,
    initialWeaponState: { ...pack.initialBlackboard },
    lightCombo: pack.slots.lightCombo,
    resolveLightMove: pack.slots.resolveLight,
    resolveSpecialMove: pack.slots.resolveSpecial,
    resolveSkillMove: pack.slots.resolveSkill,
    resolveUltimateMove: pack.slots.resolveUltimate,
    resolveUtilityMove: pack.slots.resolveUtility,
    getStateBadge: pack.getStateBadge,
    evalLocomotionFrame: pack.evalLocomotionFrame,
  };
}

export function findPackKinematic(moves: readonly KinematicMoveSpec[], id: string): KinematicMoveSpec {
  const found = moves.find((m) => m.id === id);
  if (!found) throw new Error(`武器动作模组未找到: ${id}`);
  return found;
}

export type { HitWindowSpec };
