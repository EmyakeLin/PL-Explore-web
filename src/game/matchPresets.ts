/**
 * 纯数据驱动的八角笼对局与调试关卡装配清单
 * （所有场景均由同一引擎、同一套渲染与因果逻辑运行，零角色/武器硬编码特判）
 */

import type { FighterConfig } from '../arena/types.js';
import { getCreatureProfile, type CreatureId } from '../arena/creatureKits.js';
import {
  buildArchetypeForLevel,
  clampPlayerLevel,
  type CharacterBuildConfig,
} from '../arena/characterStats.js';

export type DebugAiMode = 'tactical' | 'dummy_stand';

export interface MatchPreset {
  id: string;
  name: string;
  arenaLabel: string;
  summary: string;
  arenaRadius: number;
  fighters: FighterConfig[];
  /** 可选：指定某 AI 角色采用调试木桩模式（站立面向玩家戒备而不出招/闪避） */
  aiModes?: Record<string, DebugAiMode>;
}

/** 第 1 关：标准白板 1v1 切磋 */
export const DEFAULT_MATCH_PRESET: MatchPreset = {
  id: 'duel_katana_vs_sword',
  name: '标准切磋 · 弹射刀 vs 单手剑',
  arenaLabel: '标准笼 8.4m · 1v1',
  summary: '同级白板公平博弈，检验常态拼刀、立回压迫与破势归一',
  arenaRadius: 8.4,
  fighters: [
    {
      id: 'fighter_player',
      name: '玩家',
      team: 0,
      level: 1,
      weaponId: 'ejector_katana',
      controllerKind: 'player',
      spawn: { x: -3.2, z: 0.2, yaw: Math.PI / 2 },
      teamColorHex: '#5ce1ff',
      bodyTintHex: '#3f5172',
    },
    {
      id: 'fighter_opponent_1',
      name: '对手',
      team: 1,
      level: 1,
      weaponId: 'one_handed_sword',
      controllerKind: 'ai',
      spawn: { x: 3.2, z: -0.2, yaw: -Math.PI / 2 },
      teamColorHex: '#ff6b57',
      bodyTintHex: '#6c494d',
    },
  ],
};

export const SURVIVAL_TRIAL_PRESET: MatchPreset = {
  id: 'survival', name: '百米生存试炼', arenaLabel: '100 × 100 m',
  summary: '20 米内每名敌人计 15 秒增援间隔。异兽和一级巡守会入场，绿色十字区可回血。',
  arenaRadius: 50,
  fighters: [
    { ...DEFAULT_MATCH_PRESET.fighters[0]!, spawn: { x: 0, z: 5, yaw: Math.PI } },
    { ...DEFAULT_MATCH_PRESET.fighters[1]!, id: 'trial-1', weaponId: 'copper_ram',
      name: getCreatureProfile('copper_ram')!.name, spawn: { x: 0, z: -7, yaw: 0 } },
  ],
};

export const DEBUG_STAGE_PRESETS: readonly MatchPreset[] = [
  DEFAULT_MATCH_PRESET,
  {
    id: 'debug_dummy_practice',
    name: '调试练兵 · 正面戒备靶桩',
    arenaLabel: '中距 7.6m · 站桩',
    summary: '目标正面持械站定不主动出招，便于单测连招、收刀斩、出鞘闪与红眼残影',
    arenaRadius: 7.6,
    aiModes: { fighter_dummy: 'dummy_stand' },
    fighters: [
      {
        id: 'fighter_player',
        name: '玩家',
        team: 0,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: -2.4, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
        bodyTintHex: '#3f5172',
      },
      {
        id: 'fighter_dummy',
        name: '戒备靶桩',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 2.2, z: 0, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
        bodyTintHex: '#6c494d',
      },
    ],
  },
  {
    id: 'tight_wall_duel',
    name: '狭路死角 · 窄笼压迫战',
    arenaLabel: '窄笼 4.8m · 1v1',
    summary: '极小八角笼边墙极易触发贴墙弹刀、退路封死与死谷收束破势',
    arenaRadius: 4.8,
    fighters: [
      {
        id: 'fighter_player',
        name: '玩家',
        team: 0,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: -2.1, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
        bodyTintHex: '#3f5172',
      },
      {
        id: 'fighter_opponent_wall',
        name: '死角剑士',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 2.1, z: 0, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
        bodyTintHex: '#6c494d',
      },
    ],
  },
  {
    id: 'duel_sword_vs_katana',
    name: '兵器互换 · 单手剑 vs 弹射刀',
    arenaLabel: '标准笼 8.4m · 1v1',
    summary: '玩家改持单手剑迎战机关鞘 AI，检验跨步斜斩、双叉斩与大跳穿刺',
    arenaRadius: 8.4,
    fighters: [
      {
        id: 'fighter_player',
        name: '玩家',
        team: 0,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'player',
        spawn: { x: -3.2, z: 0.2, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
        bodyTintHex: '#3f5172',
      },
      {
        id: 'fighter_opponent_katana',
        name: '机关鞘剑客',
        team: 1,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'ai',
        spawn: { x: 3.2, z: -0.2, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
        bodyTintHex: '#6c494d',
      },
    ],
  },
  {
    id: 'trial_1v2_melee',
    name: '以一敌二 · 双敌围攻试炼',
    arenaLabel: '大场 9.8m · 1v2',
    summary: '面对弹射刀与单手剑双敌夹击，验证多敌锁敌切换与残影归一爆发',
    arenaRadius: 9.8,
    fighters: [
      {
        id: 'fighter_player',
        name: '玩家',
        team: 0,
        level: 2,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: -3.8, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
        bodyTintHex: '#3f5172',
      },
      {
        id: 'fighter_foe_sword',
        name: '甲 · 单手剑',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 3.5, z: -2.0, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
        bodyTintHex: '#6c494d',
      },
      {
        id: 'fighter_foe_katana',
        name: '乙 · 弹射刀',
        team: 1,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'ai',
        spawn: { x: 3.5, z: 2.0, yaw: -Math.PI / 2 },
        teamColorHex: '#ff9f1c',
        bodyTintHex: '#6d5542',
      },
    ],
  },
  {
    id: 'arena_2v2_brawl',
    name: '四人混战 · 2v2 友军合击',
    arenaLabel: '广场 10.6m · 2v2',
    summary: '友军 AI 共同积攒意图池，队友铺垫后你的一击同样可唤醒队友残影合一',
    arenaRadius: 10.6,
    fighters: [
      {
        id: 'fighter_player',
        name: '玩家',
        team: 0,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: -4.0, z: -1.8, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
        bodyTintHex: '#3f5172',
      },
      {
        id: 'fighter_ally',
        name: '友军 · 单手剑',
        team: 0,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: -4.0, z: 1.8, yaw: Math.PI / 2 },
        teamColorHex: '#38ef7d',
        bodyTintHex: '#3c5f58',
      },
      {
        id: 'fighter_red_1',
        name: '红方 · 弹射刀',
        team: 1,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'ai',
        spawn: { x: 4.0, z: -1.8, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
        bodyTintHex: '#6c494d',
      },
      {
        id: 'fighter_red_2',
        name: '红方 · 单手剑',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 4.0, z: 1.8, yaw: -Math.PI / 2 },
        teamColorHex: '#ff9f1c',
        bodyTintHex: '#6d5542',
      },
    ],
  },
  {
    id: 'duel_gunblade_vs_katana',
    name: '铳刃对决 · 枪刃 vs 弹射刀',
    arenaLabel: '标准笼 8.8m · 1v1',
    summary: '检验 4+4 双弹路切换与显式装弹、Q 穿刺爆散无视护盾、R 四方蓝晶封锁 0.5s 破盾',
    arenaRadius: 8.8,
    fighters: [
      {
        id: 'fighter_player',
        name: '玩家 · 枪刃',
        team: 0,
        level: 1,
        weaponId: 'gunblade',
        controllerKind: 'player',
        spawn: { x: -3.6, z: 0.2, yaw: Math.PI / 2 },
        teamColorHex: '#38f2ff',
        bodyTintHex: '#364b68',
      },
      {
        id: 'fighter_opponent_katana',
        name: '弹射刀守卫',
        team: 1,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'ai',
        spawn: { x: 3.4, z: -0.2, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
        bodyTintHex: '#6c494d',
      },
    ],
  },
  {
    id: 'duel_scythe_vs_sword',
    name: '紫月华尔兹 · 战镰 vs 盾剑',
    arenaLabel: '标准笼 8.8m · 1v1',
    summary: '检验五拍同侧圆舞连斩、步月退割控距、滑步挑月三连紫月剑气波与大招后勾月曳拉',
    arenaRadius: 8.8,
    fighters: [
      {
        id: 'fighter_player',
        name: '玩家 · 战镰',
        team: 0,
        level: 1,
        weaponId: 'scythe',
        controllerKind: 'player',
        spawn: { x: -3.2, z: 0.2, yaw: Math.PI / 2 },
        teamColorHex: '#bd57ff',
        bodyTintHex: '#433863',
      },
      {
        id: 'fighter_opponent_sword',
        name: '单手剑守卫',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 3.0, z: -0.2, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
        bodyTintHex: '#6c494d',
      },
    ],
  },
  {
    id: 'high_level_agent_duel',
    name: '高阶代理人 · Lv.15 强强对决',
    arenaLabel: '标准笼 8.8m · Lv.15',
    summary: '双方 Lv.15 高阶构筑与 T15 制式装备，检验高血量、高平衡值与流派分化手感',
    arenaRadius: 8.8,
    fighters: [
      {
        id: 'fighter_player',
        name: '玩家 · 代理人',
        team: 0,
        level: 15,
        archetypeId: 'tactical_architect',
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: -3.2, z: 0.2, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
        bodyTintHex: '#3f5172',
      },
      {
        id: 'fighter_opponent_iron',
        name: '重势破阵者',
        team: 1,
        level: 15,
        archetypeId: 'iron_breaker',
        weaponId: 'scythe',
        controllerKind: 'ai',
        spawn: { x: 3.2, z: -0.2, yaw: -Math.PI / 2 },
        teamColorHex: '#ff7b54',
        bodyTintHex: '#6c494d',
      },
    ],
  },
  {
    id: 'wildlife_trial',
    name: '异兽试炼 · 三兽同场',
    arenaLabel: '遗址笼 10m · 1v3',
    summary: '横移避开铜角，贴进盏菇震环的空心，留意晶蜥展开的尾扇',
    arenaRadius: 10,
    fighters: [
      { ...DEFAULT_MATCH_PRESET.fighters[0]!, spawn: { x: 0, z: 3.5, yaw: Math.PI } },
      ...([
        ['copper_ram', -3.8, .3], ['echo_cup', 2.8, 1.1], ['prism_newt', .6, -4.8],
      ] as const satisfies readonly (readonly [CreatureId, number, number])[]).map(([species, x, z]) => ({
        id: species, name: getCreatureProfile(species)!.name, team: 1, level: 1, weaponId: species,
        controllerKind: 'ai' as const, spawn: { x, z, yaw: Math.atan2(-x, 3.5 - z) },
        teamColorHex: '#ee8a78', bodyTintHex: '#746267',
      })),
    ],
  },
  SURVIVAL_TRIAL_PRESET,
];

export interface MatchOverrideOptions {
  playerWeaponId?: string;
  playerBuild?: CharacterBuildConfig;
  /** null 表示跟随关卡默认或与玩家同级（由 syncOpponentLevel 控制） */
  opponentLevel?: number | null;
  /** 若为 true 且未单独指定 opponentLevel，则将所有非玩家角色等级同步为玩家等级 */
  syncOpponentLevel?: boolean;
}

export function clonePresetWithPlayerWeapon(
  preset: MatchPreset,
  playerWeaponId?: string,
  overrides?: Omit<MatchOverrideOptions, 'playerWeaponId'>,
): MatchPreset {
  const playerBuild = overrides?.playerBuild;
  const targetEnemyLevel =
    overrides?.opponentLevel != null
      ? clampPlayerLevel(overrides.opponentLevel)
      : overrides?.syncOpponentLevel && playerBuild
        ? clampPlayerLevel(playerBuild.level)
        : null;

  return {
    ...preset,
    aiModes: preset.aiModes ? { ...preset.aiModes } : undefined,
    fighters: preset.fighters.map((f) => {
      if (f.controllerKind === 'player') {
        const nextLevel = playerBuild ? clampPlayerLevel(playerBuild.level) : f.level;
        return {
          ...f,
          level: nextLevel,
          spawn: { ...f.spawn },
          weaponId: playerWeaponId ?? f.weaponId,
          build: playerBuild
            ? {
                ...playerBuild,
                gearTier: playerBuild.gearTier ?? f.build?.gearTier ?? f.gearTier,
                level: nextLevel,
                attributes: { ...playerBuild.attributes },
              }
            : f.build,
        };
      }
      const nextEnemyLv = targetEnemyLevel ?? f.level;
      return {
        ...f,
        level: nextEnemyLv,
        spawn: { ...f.spawn },
        build: f.archetypeId ? { ...buildArchetypeForLevel(f.archetypeId, nextEnemyLv),
          gearTier: f.build?.gearTier ?? f.gearTier } : f.build && { ...f.build, level: nextEnemyLv },
      };
    }),
  };
}

