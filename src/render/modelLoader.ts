/**
 * 统一 GLB 模型加载与骨架/部件分离器（游戏本体与 3D 查看器共用）
 *
 * 严格对齐工作区 models/ 下的实模：
 * - character_raw.glb：独立分离 Body 锥体与 Head(+Eye_L/Eye_R) 头部节点，支持挤压拉伸与头部视线追踪！
 * - 全部 8 把武器 .glb：自动分离独立 Blade / Sheath 节点，同时保留原生 +Y 刃轴（直连 Swing-Plane 挥砍动力学）
 *   以及用于旧 ActionAsset 协议的轴向适配封装。
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { WeaponCatalogEntry } from './actionTypes.js';
import { applyCelShadingToObject } from './celMaterial.js';
import { getPackCatalogEntry, listWeaponPacks } from '../weapons/loader.js';

export const CHARACTER_MODEL_URL = new URL('../../models/character/character_raw.glb', import.meta.url).href;

export const WEAPON_CATALOG: Record<string, WeaponCatalogEntry> = {
  one_handed_sword: {
    key: 'one_handed_sword',
    label: '单手剑（有鞘） (one_handed_sword.glb)',
    url: new URL('../../models/weapons/one_handed_sword.glb', import.meta.url).href,
    align: 'y_to_z',
    hasSheathNode: true,
    sockets: [
      { name: 'blade_base', parent: 'weapon_main', localOffset: [0, 0, 0.08] },
      { name: 'blade_tip', parent: 'weapon_main', localOffset: [0, 0, 0.97] },
      { name: 'sheath', parent: 'body', localOffset: [-0.36, 0.56, 0.06] },
      { name: 'sheath_tip', parent: 'sheath', localOffset: [0, 0, 1.02] },
    ],
    initialBlackboard: { sheathed: false, sheathFlow: 0 },
    vfxBindings: {
      slash_primary: 'vfx_slash_silver',
      slash_offhand: 'vfx_slash_gold',
      slash_heavy: 'vfx_slash_sovereign',
      thrust_pierce: 'vfx_thrust_platinum',
      impact_heavy: 'vfx_shock_gold',
      impact_hit: 'vfx_hit_spark_amber',
      charge_glint: 'vfx_charge_glint',
    },
  },
  ejector_katana: {
    key: 'ejector_katana',
    label: '机关鞘弹射刀 (ejector_katana.glb)',
    url: new URL('../../models/weapons/ejector_katana.glb', import.meta.url).href,
    align: 'y_to_z',
    hasSheathNode: true,
    sockets: [
      { name: 'blade_base', parent: 'weapon_main', localOffset: [0, 0, 0.06] },
      { name: 'blade_tip', parent: 'weapon_main', localOffset: [0, 0, 0.92] },
      { name: 'sheath', parent: 'body', localOffset: [-0.36, 0.56, 0.05] },
      { name: 'sheath_tip', parent: 'sheath', localOffset: [0, 0, 1.02] },
    ],
    initialBlackboard: { sheathed: true, sheathPressure: 1.0 },
    vfxBindings: {
      slash_primary: 'vfx_slash_amber',
      slash_offhand: 'vfx_slash_gold',
      slash_heavy: 'vfx_slash_draw_blue',
      slash_arc: 'vfx_slash_noto_cyan',
      slash_ultimate: 'vfx_ult_spatial_scar',
      impact_hit: 'vfx_hit_spark_amber',
      charge_glint: 'vfx_charge_glint',
    },
  },
  scythe: {
    key: 'scythe',
    label: '镰刀 (scythe.glb)',
    url: new URL('../../models/weapons/scythe.glb', import.meta.url).href,
    align: 'y_to_z',
    hasSheathNode: false,
    sockets: [
      { name: 'blade_base', parent: 'weapon_main', localOffset: [0.05, 0, 0.92] },
      { name: 'blade_tip', parent: 'weapon_main', localOffset: [1.18, 0, 1.05] },
    ],
    initialBlackboard: { hookReady: false },
    vfxBindings: {
      slash_primary: 'vfx_slash_crimson_arc',
      slash_arc: 'vfx_slash_crimson_arc',
      impact_hit: 'vfx_hit_spark_amber',
      charge_glint: 'vfx_charge_glint',
    },
  },
  greatsword: {
    key: 'greatsword',
    label: '双手巨剑 (greatsword.glb)',
    url: new URL('../../models/weapons/greatsword.glb', import.meta.url).href,
    align: 'y_to_z',
    hasSheathNode: false,
    sockets: [
      { name: 'blade_base', parent: 'weapon_main', localOffset: [0, 0, 0.08] },
      { name: 'blade_tip', parent: 'weapon_main', localOffset: [0, 0, 1.46] },
    ],
    initialBlackboard: {},
  },
  rapier: {
    key: 'rapier',
    label: '刺剑带鞘 (rapier.glb)',
    url: new URL('../../models/weapons/rapier.glb', import.meta.url).href,
    align: 'y_to_z',
    hasSheathNode: true,
    sockets: [
      { name: 'blade_base', parent: 'weapon_main', localOffset: [0, 0, 0.08] },
      { name: 'blade_tip', parent: 'weapon_main', localOffset: [0, 0, 1.23] },
      { name: 'sheath', parent: 'body', localOffset: [-0.36, 0.52, 0.05] },
      { name: 'sheath_tip', parent: 'sheath', localOffset: [0, 0, 1.24] },
    ],
    initialBlackboard: { sheathed: false },
  },
  gunblade: {
    key: 'gunblade',
    label: '枪刃 (gunblade.glb)',
    url: new URL('../../models/weapons/gunblade.glb', import.meta.url).href,
    align: 'x_to_z',
    hasSheathNode: false,
    sockets: [
      { name: 'blade_base', parent: 'weapon_main', localOffset: [0, 0, 0.15] },
      { name: 'blade_tip', parent: 'weapon_main', localOffset: [0, 0, 0.89] },
      { name: 'muzzle', parent: 'weapon_main', localOffset: [0, 0.01, 0.768] },
    ],
    initialBlackboard: { ammoType: 'cyan', ammoCyan: 4, ammoOrange: 4 },
    vfxBindings: {
      slash_primary: 'vfx_slash_silver',
      slash_offhand: 'vfx_slash_amber',
      slash_heavy: 'vfx_slash_draw_blue',
      thrust_pierce: 'vfx_thrust_platinum',
      impact_hit: 'vfx_hit_spark_amber',
      charge_glint: 'vfx_charge_glint',
    },
  },
  pistol: {
    key: 'pistol',
    label: '手枪 (pistol.glb)',
    url: new URL('../../models/weapons/pistol.glb', import.meta.url).href,
    align: 'x_to_z',
    hasSheathNode: false,
    sockets: [{ name: 'muzzle', parent: 'weapon_main', localOffset: [0, 0.05, 0.22] }],
    initialBlackboard: { ammo: 12 },
  },
  longbow: {
    key: 'longbow',
    label: '长弓 (longbow.glb)',
    url: new URL('../../models/weapons/longbow.glb', import.meta.url).href,
    align: 'x_to_z',
    hasSheathNode: false,
    sockets: [
      { name: 'bowstring', parent: 'weapon_main', localOffset: [0, 0, -0.15] },
      { name: 'muzzle', parent: 'weapon_main', localOffset: [0, 0, 0.88] },
    ],
    initialBlackboard: { drawn: false },
  },
};

export interface CharacterRigInstance {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  headGroup: THREE.Group | null;
}

export interface LoadedWeaponRig {
  /** 原生模型朝向的主武器组（刃身沿 +Y，直连 Swing-Plane 动力学） */
  rawMainGroup: THREE.Group;
  /** 原生模型朝向的独立剑鞘组（沿 +Y） */
  rawSheathGroup: THREE.Group | null;
  /** 已对齐至 +Z 前向的主武器组（兼容 ActionAsset 局部 +Z 挂点） */
  mainGroup: THREE.Group;
  /** 已对齐至 +Z 前向的独立剑鞘组 */
  sheathGroup: THREE.Group | null;
  align: 'y_to_z' | 'x_to_z';
  sourceLabel: string;
}

export class ModelRegistry {
  private readonly loader = new GLTFLoader();
  private readonly rawCache = new Map<string, THREE.Group>();
  private readonly embeddedBuffers = new Map<string, ArrayBuffer>();

  registerEmbeddedGlb(keyOrUrl: string, buffer: ArrayBuffer): void {
    this.embeddedBuffers.set(keyOrUrl, buffer);
  }

  private async loadRawScene(url: string, outlineWidth: number): Promise<THREE.Group> {
    const key = `${url}@${outlineWidth}`;
    const cached = this.rawCache.get(key);
    if (cached) return cached.clone(true);
    const embedded = this.embeddedBuffers.get(url);
    const gltf = embedded
      ? await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
          this.loader.parse(embedded, '', resolve, reject);
        })
      : await this.loader.loadAsync(url);
    applyCelShadingToObject(gltf.scene, { outlineWidth, castPlanarShadow: true });
    this.rawCache.set(key, gltf.scene);
    return gltf.scene.clone(true);
  }

  async parseGlbBuffer(buffer: ArrayBuffer, outlineWidth = 0.011): Promise<{ scene: THREE.Group; nodeNames: string[] }> {
    const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
      this.loader.parse(buffer, '', resolve, reject);
    });
    applyCelShadingToObject(gltf.scene, { outlineWidth, castPlanarShadow: true });
    const nodeNames: string[] = [];
    gltf.scene.traverse((o) => {
      if (o.name) nodeNames.push(o.name);
    });
    return { scene: gltf.scene, nodeNames };
  }

  /**
   * 实例化角色模型，自动分离 Body 与 Head（含 Eye_L/Eye_R），支持躯干挤压拉伸与头部独立视线追踪
   */
  async createCharacterRig(overrideScene?: THREE.Group): Promise<CharacterRigInstance> {
    const cloned = overrideScene ? overrideScene.clone(true) : await this.loadRawScene(CHARACTER_MODEL_URL, 0.020);
    const root = new THREE.Group();
    root.name = 'CharacterRigRoot';

    const bodyGroup = new THREE.Group();
    bodyGroup.name = 'CharacterBodyNode';
    const headNode = cloned.getObjectByName('Head');
    let headGroup: THREE.Group | null = null;

    if (headNode && headNode.parent) {
      headNode.parent.remove(headNode);
      headNode.position.set(0, 0, 0);
      headGroup = new THREE.Group();
      headGroup.name = 'CharacterHeadNode';
      headGroup.add(headNode);
      root.add(headGroup);
    }

    bodyGroup.add(cloned);
    root.add(bodyGroup);
    return { root, bodyGroup, headGroup };
  }

  private wrapAligned(content: THREE.Object3D, align: 'y_to_z' | 'x_to_z'): THREE.Group {
    const holder = new THREE.Group();
    if (align === 'x_to_z') {
      content.rotation.y = -Math.PI / 2;
    } else {
      content.rotation.x = Math.PI / 2;
    }
    holder.add(content);
    return holder;
  }

  splitWeaponScene(scene: THREE.Group, align: 'y_to_z' | 'x_to_z', sourceLabel: string): LoadedWeaponRig {
    const rawClone = scene.clone(true);
    const rawSheathNode = rawClone.getObjectByName('Offhand') ?? rawClone.getObjectByName('Sheath');
    let rawSheathGroup: THREE.Group | null = null;

    if (rawSheathNode && rawSheathNode.parent) {
      rawSheathNode.parent.remove(rawSheathNode);
      rawSheathGroup = new THREE.Group();
      rawSheathGroup.name = 'RawWeaponSheath';
      rawSheathGroup.add(rawSheathNode);
    }

    const rawMainGroup = new THREE.Group();
    rawMainGroup.name = 'RawWeaponMain';
    rawMainGroup.add(rawClone);
    if (rawSheathNode?.name === 'Offhand' && rawSheathGroup) {
      // Both blades (and other fighters' copies) share the same GLB materials.
      rawMainGroup.userData.independentEnergy = true;
      rawSheathGroup.userData.independentEnergy = true;
    }

    // 为旧 JSON +Z 挂点再构造一份对齐副本
    const mainGroup = this.wrapAligned(rawMainGroup.clone(true), align);
    mainGroup.name = 'WeaponMainSocketRoot';
    const sheathGroup = rawSheathGroup ? this.wrapAligned(rawSheathGroup.clone(true), align) : null;
    if (sheathGroup) sheathGroup.name = 'WeaponSheathSocketRoot';

    return { rawMainGroup, rawSheathGroup, mainGroup, sheathGroup, align, sourceLabel };
  }

  async createWeaponInstance(key: string): Promise<LoadedWeaponRig> {
    const meta = resolveWeaponCatalogEntry(key);
    if (!meta) throw new Error(`未知武器模型键: ${key}`);
    const scene = await this.loadRawScene(meta.url, 0.011);
    return this.splitWeaponScene(scene, meta.align, `${key}.glb`);
  }
}

/**
 * 统一解析武器目录项：优先读取自包含武器包 (`src/weapons/<id>/`)，未迁入包再回退静态 WEAPON_CATALOG
 */
export function resolveWeaponCatalogEntry(key: string): WeaponCatalogEntry | undefined {
  return getPackCatalogEntry(key) ?? WEAPON_CATALOG[key];
}

export function listWeaponCatalogEntries(): WeaponCatalogEntry[] {
  const map = new Map<string, WeaponCatalogEntry>();
  for (const pack of listWeaponPacks()) {
    const entry = getPackCatalogEntry(pack.id);
    if (entry) map.set(pack.id, entry);
  }
  for (const [k, v] of Object.entries(WEAPON_CATALOG)) {
    if (!map.has(k)) map.set(k, v);
  }
  return Array.from(map.values());
}
