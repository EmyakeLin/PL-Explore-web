/**
 * 《光点计划：八角笼》全角色与全武器统一检视目录
 *
 * 汇总项目内全部既有角色模板（PRESET_ROSTER + 实战预设配色）与全部 8 把武器建模/机制/3渲2 动作集。
 */

import { PRESET_ROSTER, computeDerivedStats } from '../engine/characters.js';
import { RESONANCE_SYSTEM_META, createNoRelicProfile } from '../engine/resonances.js';
import type { CombatantConfig, DerivedStats, WeaponDefinition, WeaponId } from '../engine/types.js';
import { WEAPONS } from '../engine/weapons.js';
import { ALL_WEAPON_MOVESETS } from '../render/backlogWeaponsMoveset.js';
import { WEAPON_CATALOG } from '../render/modelLoader.js';
import type { KinematicMoveSpec } from '../render/swingRig.js';
import type { WeaponCatalogEntry } from '../render/actionTypes.js';

export interface CharacterShowcaseEntry {
  id: string;
  title: string;
  roleTag: string;
  summary: string;
  defaultTintHex: string;
  accentHex: string;
  signatureWeaponKey: string;
  config: CombatantConfig;
  derived: DerivedStats;
  resonanceSystemLabel: string;
}

export interface TintPreset {
  name: string;
  hex: string;
}

export const ARENA_BODY_TINTS: TintPreset[] = [
  { name: '原模深灰蓝', hex: '#3d4f73' },
  { name: '玩家蓝灰', hex: '#3f5172' },
  { name: '枪刃冷灰', hex: '#364b68' },
  { name: '紫月暗灰', hex: '#433863' },
  { name: '友军青绿', hex: '#3c5f58' },
  { name: '红方绯灰', hex: '#6c494d' },
  { name: '琥珀沙棕', hex: '#6d5542' },
];

function buildCharEntry(
  id: string,
  roleTag: string,
  summary: string,
  defaultTintHex: string,
  accentHex: string,
  signatureWeaponKey: string,
  config: CombatantConfig,
): CharacterShowcaseEntry {
  const sys = config.resonance.system;
  const sysMeta = sys ? RESONANCE_SYSTEM_META[sys] : null;
  const resonanceSystemLabel = sysMeta
    ? `${sysMeta.name}（${config.resonance.displayLabel} · 理解度 ${config.resonance.comprehension}）`
    : config.resonance.displayLabel;
  return {
    id,
    title: config.name,
    roleTag,
    summary,
    defaultTintHex,
    accentHex,
    signatureWeaponKey,
    config,
    derived: computeDerivedStats(config.attributes, config.resonance),
    resonanceSystemLabel,
  };
}

export const CHARACTER_SHOWCASE_ENTRIES: CharacterShowcaseEntry[] = [
  buildCharEntry(
    'blank_standard',
    '标准白板 · 基准体',
    '极简悬浮球头 + 32 边圆锥身无四肢基准角色（高 1.72m），十项均衡白板数值，全部战斗特征由所装配兵器驱动。',
    '#3d4f73',
    '#5ce1ff',
    'one_handed_sword',
    {
      id: 'blank_standard',
      name: '白板标准斗士 · 玩家',
      team: 'A',
      attributes: {
        strength: 10,
        agility: 10,
        constitution: 10,
        intelligence: 10,
        perception: 10,
        charisma: 10,
        formResilience: 10,
      },
      weaponId: 'arming_sword',
      resonance: createNoRelicProfile('burst_overclock'),
      startPos: { x: 0, y: 0 },
      startFacing: 0,
    },
  ),
  buildCharEntry(
    'inscribed_duelist',
    '空间系 · 原生信物',
    '空间系「铭刻之心」（理解度 7）搭配机关鞘弹射刀；高智高敏刀客，擅长刃际空间切分、收鞘蓄压与弹射拔刀收束残影。',
    '#3f5172',
    '#ff8a2b',
    'ejector_katana',
    PRESET_ROSTER.inscribedDuelist('inscribed_duelist', 'A', { x: 0, y: 0 }, 0),
  ),
  buildCharEntry(
    'mortal_tactician',
    '纯无信物 · 智力破链',
    '共鸣不可用但享 +4 原生形态韧性红利（总韧性 19），携带枪刃与「智力破链」杀手锏，专精 4+4 双弹路与体内爆散破盾。',
    '#364b68',
    '#38f2ff',
    'gunblade',
    PRESET_ROSTER.mortalTactician('mortal_tactician', 'A', { x: 0, y: 0 }, 0),
  ),
  buildCharEntry(
    'purple_moon_dancer',
    '实战预设 · 紫月圆舞',
    '《八角笼》实战配置「玩家 · 战镰」：阿尔加利亚式优雅圆舞步法、外圈 2.1~3.25m 甜点区控距与大招后勾月曳拉。',
    '#433863',
    '#bd57ff',
    'scythe',
    {
      id: 'purple_moon_dancer',
      name: '紫月圆舞 · 战镰使',
      team: 'A',
      attributes: {
        strength: 11,
        agility: 16,
        constitution: 11,
        intelligence: 15,
        perception: 15,
        charisma: 16,
        formResilience: 13,
      },
      weaponId: 'scythe',
      resonance: createNoRelicProfile('burst_overclock'),
      startPos: { x: 0, y: 0 },
      startFacing: 0,
    },
  ),
  buildCharEntry(
    'mortal_fencer',
    '纯无信物 · 爆发极境',
    '高敏捷（17）刺剑剑客，携带纯无信物「爆发极境」；擅长剑鞘偏转拨挡抢先机与贯心长突刺收割，窄地绝不弹刀。',
    '#3c5f58',
    '#7dd3fc',
    'rapier',
    PRESET_ROSTER.mortalFencer('mortal_fencer', 'A', { x: 0, y: 0 }, 0),
  ),
  buildCharEntry(
    'iron_juggernaut',
    '力量系 · 镇岳坠',
    '力量 17 / 体质 16 重装巨剑手，配力量系信物「镇岳坠」（理解度 5），以高动量重劈砸碎稳态与护盾。',
    '#6d5542',
    '#ffb347',
    'greatsword',
    PRESET_ROSTER.ironJuggernaut('iron_juggernaut', 'B', { x: 0, y: 0 }, 0),
  ),
  buildCharEntry(
    'support_archer',
    '外物借鸣 · 霜纹矢匣',
    '感知 17 / 敏捷 15 协击弓手，绑定温度系外物「霜纹矢匣」，专精超远距逼位重箭强制偏转敌方防线扇角。',
    '#3c5f58',
    '#5ce6ff',
    'longbow',
    PRESET_ROSTER.supportArcher('support_archer', 'A', { x: 0, y: 0 }, 0),
  ),
  buildCharEntry(
    'boss_apex_guardian',
    'BOSS · 苍铁君王',
    '八角笼镇守者（HP 780 / 护盾 280 / 护甲 260 / 4 次战术修复），力量 18 / 体质 19 + 力量系「苍铁重印」理解度 7。',
    '#6c494d',
    '#ff6b57',
    'greatsword',
    PRESET_ROSTER.bossApexGuardian('boss_apex_guardian', 'B', { x: 0, y: 0 }, 0),
  ),
];

export interface WeaponShowcaseEntry {
  key: string;
  displayName: string;
  shortTag: string;
  accentHex: string;
  dimensionsSummary: string;
  nodesSummary: string;
  catalog: WeaponCatalogEntry;
  engineDef: WeaponDefinition;
  moves: KinematicMoveSpec[];
}

const WEAPON_KEY_TO_ENGINE_ID: Record<string, WeaponId> = {
  one_handed_sword: 'arming_sword',
  ejector_katana: 'spring_sheath_katana',
  scythe: 'scythe',
  gunblade: 'gunblade',
  greatsword: 'greatsword',
  rapier: 'rapier',
  pistol: 'pistol',
  longbow: 'longbow',
};

const WEAPON_EXTRA_META: Record<
  string,
  {
    displayName: string;
    shortTag: string;
    accentHex: string;
    dimensionsSummary: string;
    nodesSummary: string;
  }
> = {
  one_handed_sword: {
    displayName: '单手剑（有鞘）',
    shortTag: '单手剑',
    accentHex: '#5CE1FF',
    dimensionsSummary: '刃长 0.96m · 全长 1.28m · 独立红金空心剑鞘 1.04m',
    nodesSummary: 'OneHandedSwordRoot / Blade / Sheath',
  },
  ejector_katana: {
    displayName: '机关鞘弹射刀',
    shortTag: '弹射刀',
    accentHex: '#FF8A2B',
    dimensionsSummary: '刃长 0.88m · 全长 1.24m · 镂空弹射气缸机关鞘 1.05m',
    nodesSummary: 'EjectorKatanaRoot / Blade / Sheath',
  },
  scythe: {
    displayName: '战镰（紫月）',
    shortTag: '战镰',
    accentHex: '#BD57FF',
    dimensionsSummary: '战杆 1.95m (y -1.28~1.09) · 弦月长刃 1.30m (x 达 1.23m)',
    nodesSummary: 'ScytheRoot / Scythe',
  },
  gunblade: {
    displayName: '枪刃（双弹路 4+4）',
    shortTag: '枪刃',
    accentHex: '#38F2FF',
    dimensionsSummary: '全长 1.25m (x -0.36~0.89) · 枪口 0.77m · 下主刃 0.89m',
    nodesSummary: 'GunbladeRoot / Gunblade',
  },
  greatsword: {
    displayName: '双手巨剑',
    shortTag: '巨剑',
    accentHex: '#FFB347',
    dimensionsSummary: '全长 2.11m (y -0.655~1.46) · 护翼十字格宽 0.61m',
    nodesSummary: 'GreatswordRoot / Greatsword',
  },
  rapier: {
    displayName: '刺剑（带鞘）',
    shortTag: '刺剑',
    accentHex: '#7DD3FC',
    dimensionsSummary: '细长针刃 y -0.32~1.19m · 独立剑鞘 1.235m',
    nodesSummary: 'RapierRoot / Blade / Sheath',
  },
  pistol: {
    displayName: '战术手枪',
    shortTag: '手枪',
    accentHex: '#38BDF8',
    dimensionsSummary: '全长 0.39m (x -0.18~0.21) · 后倾握把至倒角滑套高 0.33m',
    nodesSummary: 'PistolRoot / Pistol',
  },
  longbow: {
    displayName: '复合长弓',
    shortTag: '长弓',
    accentHex: '#5CE6FF',
    dimensionsSummary: '弓高 1.70m (y ±0.852) · 箭矢前探至 x +0.897m',
    nodesSummary: 'LongbowRoot / Longbow',
  },
};

export const WEAPON_SHOWCASE_ENTRIES: WeaponShowcaseEntry[] = Object.keys(WEAPON_EXTRA_META).map((key) => {
  const extra = WEAPON_EXTRA_META[key]!;
  const catalog = WEAPON_CATALOG[key]!;
  const engineId = WEAPON_KEY_TO_ENGINE_ID[key]!;
  const engineDef = WEAPONS[engineId];
  const moves = ALL_WEAPON_MOVESETS[key] ?? [];
  return {
    key,
    displayName: extra.displayName,
    shortTag: extra.shortTag,
    accentHex: extra.accentHex,
    dimensionsSummary: extra.dimensionsSummary,
    nodesSummary: extra.nodesSummary,
    catalog,
    engineDef,
    moves,
  };
});
