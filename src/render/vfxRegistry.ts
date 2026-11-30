/// <reference types="vite/client" />
/**
 * 统一特效资产注册表与语义槽位路由器（VfxRegistry）
 *
 * 路由解析优先级（从高到低）：
 * 1. overrideBindings[cue] —— 运行时共鸣 / 附魔 / Boss 阶段皮肤覆写
 * 2. weaponBindings[cue]   —— 武器资产 (*.weapon.json) 声明的 vfxBindings
 * 3. cueEvent.fallbackVfxId —— 招式 (*.action.json) 声明的默认回退 ID
 * 4. DEFAULT_VFX_BINDINGS[cue] —— 公共标准语义槽位默认映射
 */

import type {
  EchoReplaySpec,
  VfxAssetData,
  VfxAssetId,
  VfxCueEvent,
  VfxCueSlot,
} from './actionTypes.js';
import { listWeaponPacks } from '../weapons/loader.js';

export const DEFAULT_VFX_BINDINGS: Record<VfxCueSlot, VfxAssetId> = {
  slash_primary: 'vfx_slash_silver',
  slash_offhand: 'vfx_slash_gold',
  slash_heavy: 'vfx_slash_sovereign',
  slash_arc: 'vfx_slash_crimson_arc',
  thrust_pierce: 'vfx_thrust_platinum',
  impact_heavy: 'vfx_shock_gold',
  impact_hit: 'vfx_hit_spark_amber',
  charge_glint: 'vfx_charge_glint',
  muzzle_flash: 'vfx_muzzle_flash',
  evade_aura: 'vfx_aura_evade',
  heal_aura: 'vfx_aura_heal',
  hitstop_light: 'vfx_hitstop_light',
  hitstop_heavy: 'vfx_hitstop_heavy',
};

function loadBundledVfxAssets(): VfxAssetData[] {
  try {
    const globalModules = import.meta.glob<VfxAssetData>('../../assets/vfx/*.vfx.json', {
      eager: true,
      import: 'default',
    });
    const packModules = import.meta.glob<VfxAssetData>('../weapons/*/vfx/*.vfx.json', {
      eager: true,
      import: 'default',
    });
    const fromFiles = [...Object.values(globalModules), ...Object.values(packModules)].filter(
      (item): item is VfxAssetData => Boolean(item && typeof item.id === 'string' && Array.isArray(item.layers)),
    );
    const fromPacks = listWeaponPacks().flatMap((p) => p.vfxAssets ?? []);
    return [...fromFiles, ...fromPacks];
  } catch {
    return [];
  }
}

export class VfxRegistry {
  private readonly assets = new Map<VfxAssetId, VfxAssetData>();

  constructor(initialAssets?: VfxAssetData[]) {
    for (const asset of loadBundledVfxAssets()) {
      this.assets.set(asset.id, asset);
    }
    if (initialAssets) {
      for (const asset of initialAssets) {
        this.assets.set(asset.id, asset);
      }
    }
  }

  register(asset: VfxAssetData): void {
    this.assets.set(asset.id, asset);
  }

  get(id: VfxAssetId): VfxAssetData | undefined {
    return this.assets.get(id);
  }

  has(id: VfxAssetId): boolean {
    return this.assets.has(id);
  }

  listIds(): VfxAssetId[] {
    return Array.from(this.assets.keys()).sort();
  }

  resolveVfxId(
    cueEvent: Pick<VfxCueEvent, 'cue' | 'fallbackVfxId'>,
    weaponBindings?: Record<VfxCueSlot, VfxAssetId> | null,
    overrideBindings?: Record<VfxCueSlot, VfxAssetId> | null,
  ): VfxAssetId | null {
    const candidates = [
      overrideBindings?.[cueEvent.cue],
      weaponBindings?.[cueEvent.cue],
      cueEvent.fallbackVfxId,
      DEFAULT_VFX_BINDINGS[cueEvent.cue],
    ];
    for (const id of candidates) {
      if (id && this.assets.has(id)) return id;
    }
    for (const id of candidates) {
      if (id) return id;
    }
    return null;
  }

  resolveCue(
    cueEvent: Pick<VfxCueEvent, 'cue' | 'fallbackVfxId'>,
    weaponBindings?: Record<VfxCueSlot, VfxAssetId> | null,
    overrideBindings?: Record<VfxCueSlot, VfxAssetId> | null,
  ): VfxAssetData | null {
    const id = this.resolveVfxId(cueEvent, weaponBindings, overrideBindings);
    return id ? this.assets.get(id) ?? null : null;
  }

  resolveEchoColor(
    echoSpec: EchoReplaySpec,
    weaponBindings?: Record<VfxCueSlot, VfxAssetId> | null,
    overrideBindings?: Record<VfxCueSlot, VfxAssetId> | null,
  ): string {
    const slot = echoSpec.cue ?? 'slash_primary';
    const overrideId = overrideBindings?.[slot];
    if (overrideId) {
      const a = this.assets.get(overrideId);
      if (a?.echoTintHex) return a.echoTintHex;
      if (a?.palette.coreHex) return a.palette.coreHex;
    }
    if (echoSpec.cue) {
      const weaponId = weaponBindings?.[echoSpec.cue];
      if (weaponId) {
        const a = this.assets.get(weaponId);
        if (a?.echoTintHex) return a.echoTintHex;
        if (a?.palette.coreHex) return a.palette.coreHex;
      }
    }
    return echoSpec.glowColorHex;
  }
}
