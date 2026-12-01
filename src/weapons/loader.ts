/**
 * 自包含武器包自发现批量加载器
 *
 * 自动扫描 `src/weapons/<weapon_id>/index.ts`，无需手动维护任何中央注册表。
 */

import type { WeaponCatalogEntry } from '../render/actionTypes.js';
import type { WeaponCombatKit } from '../arena/types.js';
import { packToCombatKit, type WeaponPack } from './types.js';
import vectorDuals from './vector_duals/index.js';

const PACK_MAP = new Map<string, WeaponPack>();

function loadBundledWeaponPacks(): void {
  try {
    const modules = import.meta.glob<WeaponPack>('./*/index.ts', { eager: true, import: 'default' });
    for (const [filePath, pack] of Object.entries(modules)) {
      if (!pack || typeof pack.id !== 'string') continue;
      if (PACK_MAP.has(pack.id)) {
        throw new Error(`检测到重复武器包 ID "${pack.id}" (${filePath})`);
      }
      PACK_MAP.set(pack.id, pack);
    }
  } catch {
    // 非 Vite 构建环境忽略 glob 自动扫描，可由外部显式调用 registerWeaponPack 注入
  }
}

loadBundledWeaponPacks();
// Node-based combat simulations do not run Vite's glob transform.
if (!PACK_MAP.has(vectorDuals.id)) registerWeaponPack(vectorDuals);

export function registerWeaponPack(pack: WeaponPack): void {
  PACK_MAP.set(pack.id, pack);
}

export function getWeaponPack(weaponId: string): WeaponPack | undefined {
  return PACK_MAP.get(weaponId);
}

export function listWeaponPacks(): WeaponPack[] {
  return Array.from(PACK_MAP.values());
}

export function getPackAsCombatKit(weaponId: string): WeaponCombatKit | undefined {
  const pack = PACK_MAP.get(weaponId);
  return pack ? packToCombatKit(pack) : undefined;
}

export function getPackCatalogEntry(weaponId: string): WeaponCatalogEntry | undefined {
  const pack = PACK_MAP.get(weaponId);
  if (!pack) return undefined;
  return {
    key: pack.id,
    label: `${pack.displayName} (${pack.id})`,
    url: pack.model.url,
    align: pack.model.align,
    hasSheathNode: pack.model.hasSheathNode,
    sockets: pack.model.sockets,
    initialBlackboard: { ...pack.initialBlackboard },
    vfxBindings: { ...pack.vfxBindings },
  };
}

export type { WeaponPack } from './types.js';
