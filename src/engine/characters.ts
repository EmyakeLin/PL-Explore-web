import { CHARACTER_HP, constitutionDamageMultiplier, scarThreshold } from '../damageRules.js';
import { clamp } from './math.js';
import {
  createExternalArtifactProfile,
  createInscribedHeartProfile,
  createNoRelicProfile,
  createSystemRelicProfile,
} from './resonances.js';
import {
  Attributes,
  Combatant,
  CombatantConfig,
  DerivedStats,
  ResonanceProfile,
  Vec2,
  WeaponId,
} from './types.js';
import { WEAPONS } from './weapons.js';

/**
 * 将七维基础属性（常规基准约 10，顶尖高手 15~20）映射为战斗演绎引擎的底层系数。
 * 保证七个维度全部直接嵌入战斗流，无任何废属性。
 */
export function computeDerivedStats(
  attrs: Attributes,
  resonance: ResonanceProfile
): DerivedStats {
  const effectiveFormResilience =
    attrs.formResilience + (resonance.nativeFormResilienceBonus ?? 0);

  return {
    impulseMult: Number((0.72 + attrs.strength * 0.032).toFixed(3)),
    speedMult: Number((0.76 + attrs.agility * 0.026).toFixed(3)),
    moveSpeed: Number((3.0 + attrs.agility * 0.14).toFixed(3)),
    // 智力决定旧招意图留存多久以及能串联多少招进最后一刀
    intentMemorySeconds: Number((3.4 + attrs.intelligence * 0.28).toFixed(2)),
    maxIntentNodes: Math.max(3, Math.min(10, Math.floor(2 + attrs.intelligence * 0.35))),
    maxSpirit: Math.round(50 + attrs.intelligence * 4 + attrs.perception * 2),
    maxFormIntegrity: Math.round(45 + effectiveFormResilience * 6),
    constitutionFactor: constitutionDamageMultiplier(attrs.constitution),
    scarThreshold: scarThreshold(effectiveFormResilience),
    prepSaveBonus: clamp((attrs.agility - 8) * 0.04, -0.1, 0.35),
    perceptionAccuracy: clamp(0.4 + attrs.perception * 0.04, 0.4, 1.0),
    feintPotency: Number((0.7 + attrs.charisma * 0.035).toFixed(3)),
  };
}

export function createCombatant(config: CombatantConfig): Combatant {
  const weapon = WEAPONS[config.weaponId];
  const derived = computeDerivedStats(config.attributes, config.resonance);
  const def = config.defense ?? {};
  const maxHp = CHARACTER_HP;
  const absorbedShare = clamp(def.shieldMitigation ?? 0.86, 0, 1);
  const shieldReduction = def.shieldReduction ?? absorbedShare / (1 - absorbedShare);
  const shieldMax = def.shieldMax ?? 75;
  const armorIntegrity = def.armorIntegrity ?? 60;

  return {
    id: config.id,
    name: config.name,
    team: config.team,
    isBoss: Boolean(def.isBoss),
    attributes: { ...config.attributes },
    derived,
    weapon,
    resonance: {
      ...config.resonance,
      actions: [...config.resonance.actions],
    },
    state: {
      spatial: {
        pos: { ...config.startPos },
        vel: { x: 0, y: 0 },
        z: 0,
        groundZ: 0,
        airborneTimer: 0,
        facing: config.startFacing,
        freedom: 1.0,
        cornerPressure: 0,
      },
      balance: {
        stability: 1.0,
        forcedRetreatTimer: 0,
        forcedRetreatDir: null,
        lastShockIntentId: null,
        slipFactor: 0,
      },
      guard: {
        integrity: 1.0,
        guardArcCenter: config.startFacing,
        guardArcHalf: weapon.baseGuardArcHalf,
        weaponInPosition: 1.0,
        recoveryRemaining: 0,
        lastGuardShiftIntentId: null,
        stance: weapon.initialStance,
        ammo: weapon.maxAmmo,
        maxAmmo: weapon.maxAmmo,
        cooldowns: {},
        activeAction: null,
      },
      cognitive: {
        preparations: [],
        misdirection: 0,
        chainDisruptedTimer: 0,
        overclockTimer: 0,
        amplifyTimer: 0,
        emDeflectTimer: 0,
      },
      vitality: {
        hp: maxHp,
        maxHp,
        shield: {
          current: shieldMax,
          max: shieldMax,
          reduction: shieldReduction,
          bruteBypassThreshold: def.shieldBruteBypassThreshold ?? 2.05,
          overloadedTimer: 0,
          overloadDuration: def.shieldOverloadDuration ?? 4.8,
          regenDelay: 3.2,
          timeSinceHit: 99,
          regenRate: def.shieldRegenRate ?? 14,
        },
        armor: {
          rating: def.armorRating ?? 0.32,
          integrity: armorIntegrity,
          maxIntegrity: armorIntegrity,
        },
        healCharges: def.healCharges ?? 2,
        woundLevel: 'unscathed',
        grazeCount: 0,
        scars: 0,
        tearRemaining: 0,
        wounds: [],
        spirit: derived.maxSpirit,
        maxSpirit: derived.maxSpirit,
        formIntegrity: derived.maxFormIntegrity,
        maxFormIntegrity: derived.maxFormIntegrity,
        alive: true,
      },
    },
  };
}

/** 内置原型角色工厂，方便对照实验与 AI 高手演武 */
export const PRESET_ROSTER = {
  /** 空间系「铭刻之心」+ 机关鞘弹射刀（高智高敏刀客） */
  inscribedDuelist(id: string, team: 'A' | 'B', startPos: Vec2, startFacing: number): CombatantConfig {
    return {
      id,
      name: '刻刃·零号',
      team,
      attributes: {
        strength: 12,
        agility: 15,
        constitution: 11,
        intelligence: 16,
        perception: 14,
        charisma: 11,
        formResilience: 12,
      },
      weaponId: 'spring_sheath_katana',
      resonance: createInscribedHeartProfile(7),
      startPos,
      startFacing,
    };
  },

  /** 纯无信物（共鸣不可用）+ 枪刃 + 智力破链杀手锏 */
  mortalTactician(id: string, team: 'A' | 'B', startPos: Vec2, startFacing: number): CombatantConfig {
    return {
      id,
      name: '凡锋·析局者',
      team,
      attributes: {
        strength: 12,
        agility: 14,
        constitution: 12,
        intelligence: 18,
        perception: 16,
        charisma: 14,
        formResilience: 15, // 加上无信物红利 +4 = 19 形态韧性
      },
      weaponId: 'gunblade',
      resonance: createNoRelicProfile('intellect_sever'),
      startPos,
      startFacing,
    };
  },

  /** 纯无信物（共鸣不可用）+ 刺剑 + 爆发极境杀手锏 */
  mortalFencer(id: string, team: 'A' | 'B', startPos: Vec2, startFacing: number): CombatantConfig {
    return {
      id,
      name: '素鞘·极境剑客',
      team,
      attributes: {
        strength: 11,
        agility: 17,
        constitution: 11,
        intelligence: 14,
        perception: 15,
        charisma: 12,
        formResilience: 14,
      },
      weaponId: 'rapier',
      resonance: createNoRelicProfile('burst_overclock'),
      startPos,
      startFacing,
    };
  },

  /** 双手巨剑 + 力量系信物 */
  ironJuggernaut(id: string, team: 'A' | 'B', startPos: Vec2, startFacing: number): CombatantConfig {
    return {
      id,
      name: '重岳·巨剑手',
      team,
      attributes: {
        strength: 17,
        agility: 10,
        constitution: 16,
        intelligence: 11,
        perception: 11,
        charisma: 10,
        formResilience: 14,
      },
      weaponId: 'greatsword',
      resonance: createSystemRelicProfile('force', '镇岳坠', 5),
      startPos,
      startFacing,
    };
  },

  /** 长弓协同手 + 外物借鸣（温度系凝滑符） */
  supportArcher(id: string, team: 'A' | 'B', startPos: Vec2, startFacing: number): CombatantConfig {
    return {
      id,
      name: '弦月·协击弓手',
      team,
      attributes: {
        strength: 11,
        agility: 15,
        constitution: 10,
        intelligence: 15,
        perception: 17,
        charisma: 13,
        formResilience: 11,
      },
      weaponId: 'longbow',
      resonance: createExternalArtifactProfile('temperature', '霜纹矢匣', 2),
      startPos,
      startFacing,
    };
  },

  /** 史诗 Boss 模板：高负载偏转护盾 + 重甲 + 丰厚血肉耐久 + 多次战术回血 + 力量系信物 */
  bossApexGuardian(id: string, team: 'A' | 'B', startPos: Vec2, startFacing: number): CombatantConfig {
    return {
      id,
      name: '八角笼镇守者·苍铁君王 (BOSS)',
      team,
      attributes: {
        strength: 18,
        agility: 12,
        constitution: 19,
        intelligence: 14,
        perception: 14,
        charisma: 13,
        formResilience: 17,
      },
      weaponId: 'greatsword',
      resonance: createSystemRelicProfile('force', '苍铁重印', 7),
      defense: {
        isBoss: true,
        shieldMax: 280,
        shieldReduction: 9,
        shieldBruteBypassThreshold: 2.55,
        shieldOverloadDuration: 4.5,
        shieldRegenRate: 24,
        armorRating: 0.75,
        armorIntegrity: 260,
        healCharges: 4,
      },
      startPos,
      startFacing,
    };
  },

  /** 自定义快捷构建器 */
  custom(
    id: string,
    name: string,
    team: 'A' | 'B',
    weaponId: WeaponId,
    resonance: ResonanceProfile,
    attributes: Attributes,
    startPos: Vec2,
    startFacing: number
  ): CombatantConfig {
    return { id, name, team, weaponId, resonance, attributes, startPos, startFacing };
  },
};
