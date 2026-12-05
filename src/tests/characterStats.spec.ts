import { constitutionDamageMultiplier, resolveBodyDamage, scarThreshold } from '../damageRules.js';
import { describe, expect, it } from 'vitest';
import {
  ATTRIBUTE_KEYS,
  ArenaWorld,
  CHARACTER_ARCHETYPES,
  MAX_PLAYER_LEVEL,
  TacticalAIController,
  attributeModifier,
  buildArchetypeForLevel,
  clampPlayerLevel,
  computeBuildPointSpend,
  computeRemainingPoints,
  computeStatsForBuild,
  createBlankBuild,
  eligibleIntents,
  rest,
  getAttributeMaxForLevel,
  getAttributePointCost,
  getLevelUpPointGrant,
  getNextPointCost,
  getOriginBonusForAttribute,
  getTotalPointBudgetForLevel,
  sanitizeCharacterBuild,
} from '../arena/index.js';

describe('角色七维属性、1~25 级购点成长与制式装备解耦', () => {
  it('按未取整的血肉伤害判定零伤、免伤边界和撕裂', () => {
    for (const [con, factor] of [[1, 1.9], [9, 1.1], [10, 1], [11, 1/1.1], [20, .5]] as const) {
      expect(constitutionDamageMultiplier(con)).toBeCloseTo(factor);
      expect(resolveBodyDamage(60, .5, 4, 0, constitutionDamageMultiplier(con)).damage).toBeCloseTo(40 * factor);
    }
    expect(scarThreshold(0)).toBe(4);
    expect(scarThreshold(9)).toBe(8.5);
    expect(scarThreshold(10)).toBe(9);
    expect(resolveBodyDamage(0, .2, 9, 4)).toEqual({ damage: 0, injury: 'none' });
    expect(resolveBodyDamage(4 - .001, 0, 4, 0)).toEqual({ damage: 0, injury: 'scar' });
    expect(resolveBodyDamage(4, 0, 4, 4)).toEqual({ damage: 4, injury: 'none' });
    expect(resolveBodyDamage(10.7999, .2, 9, 3)).toEqual({ damage: 0, injury: 'scar' });
    expect(resolveBodyDamage(14.04, .04, 13.5, 4).injury).toBe('none');
    const equal = resolveBodyDamage(10.8, .2, 9, 4);
    expect(equal.injury).toBe('none');
    expect(equal.damage).toBeCloseTo(9, 12);
    expect(resolveBodyDamage(6, .2, 9, 4)).toEqual({ damage: 5, injury: 'tear' });
  });

  it('等级范围严格限制在 1~25 级，属性调整值对齐《生存守则 v2.4》', () => {
    expect(MAX_PLAYER_LEVEL).toBe(25);
    expect(clampPlayerLevel(0)).toBe(1);
    expect(clampPlayerLevel(99)).toBe(25);

    expect(attributeModifier(1)).toBe(-5);
    expect(attributeModifier(6)).toBe(-2);
    expect(attributeModifier(8)).toBe(-1);
    expect(attributeModifier(10)).toBe(0);
    expect(attributeModifier(12)).toBe(1);
    expect(attributeModifier(15)).toBe(2);
    expect(attributeModifier(16)).toBe(3);
    expect(attributeModifier(19)).toBe(4);
    expect(attributeModifier(20)).toBe(5);
    expect(attributeModifier(30)).toBe(10);
  });

  it('购点预算：建卡 25 点，常规升级 +1，Lv.5/10/15/20 给 +5，Lv.25 给 +10，满级累计 74 点', () => {
    expect(getLevelUpPointGrant(1)).toBe(25);
    expect(getLevelUpPointGrant(2)).toBe(1);
    expect(getLevelUpPointGrant(5)).toBe(5);
    expect(getLevelUpPointGrant(10)).toBe(5);
    expect(getLevelUpPointGrant(15)).toBe(5);
    expect(getLevelUpPointGrant(20)).toBe(5);
    expect(getLevelUpPointGrant(24)).toBe(1);
    expect(getLevelUpPointGrant(25)).toBe(10);

    expect(getTotalPointBudgetForLevel(1)).toBe(25);
    expect(getTotalPointBudgetForLevel(5)).toBe(33);
    expect(getTotalPointBudgetForLevel(10)).toBe(42);
    expect(getTotalPointBudgetForLevel(15)).toBe(51);
    expect(getTotalPointBudgetForLevel(20)).toBe(60);
    expect(getTotalPointBudgetForLevel(25)).toBe(74);
  });

  it('购点消耗表与出身免费加值 (+2/+1) 严格遵循《生存守则》分段费用', () => {
    // 无出身加值：6->0, 11->5, 13->9, 16->15, 19->24, 20->29
    expect(getAttributePointCost(6, 0)).toBe(0);
    expect(getAttributePointCost(11, 0)).toBe(5);
    expect(getAttributePointCost(13, 0)).toBe(9);
    expect(getAttributePointCost(16, 0)).toBe(15);
    expect(getAttributePointCost(19, 0)).toBe(24);
    expect(getAttributePointCost(20, 0)).toBe(29);
    expect(getNextPointCost(19, 0)).toBe(5);

    // 出身 +2：1 级购点至 13 再免费 +2 得 15（仍只消耗 9 点），后续 15->16 耗 2，16->19 各耗 3，19->20 耗 5（总计 25 点）
    expect(getAttributePointCost(8, 2)).toBe(0);
    expect(getAttributePointCost(15, 2)).toBe(9);
    expect(getNextPointCost(15, 2)).toBe(2);
    expect(getNextPointCost(16, 2)).toBe(3);
    expect(getNextPointCost(19, 2)).toBe(5);
    expect(getAttributePointCost(20, 2)).toBe(25);

    // 降级裁剪保证永不超预算
    const lv25 = buildArchetypeForLevel('iron_breaker', 25);
    const downgraded = sanitizeCharacterBuild({ ...lv25, level: 1 });
    expect(computeRemainingPoints(downgraded)).toBeGreaterThanOrEqual(0);
    for (const k of ATTRIBUTE_KEYS) {
      const b = getOriginBonusForAttribute(k, downgraded.originMajor, downgraded.originMinor);
      expect(downgraded.attributes[k]).toBeLessThanOrEqual(getAttributeMaxForLevel(1, b));
    }
  });

  it('五大流派原型在 1~25 级全阶段购点合法且充分利用预算', () => {
    const checkpoints = [1, 5, 10, 15, 20, 25];
    for (const arch of CHARACTER_ARCHETYPES) {
      for (const lv of checkpoints) {
        const build = buildArchetypeForLevel(arch.id, lv);
        const spent = computeBuildPointSpend(build);
        const budget = getTotalPointBudgetForLevel(lv);
        expect(spent).toBeLessThanOrEqual(budget);
        expect(budget - spent).toBeLessThanOrEqual(4);
        for (const k of ATTRIBUTE_KEYS) {
          const b = getOriginBonusForAttribute(k, build.originMajor, build.originMinor);
          expect(build.attributes[k]).toBeGreaterThanOrEqual(6 + b);
          expect(build.attributes[k]).toBeLessThanOrEqual(getAttributeMaxForLevel(lv, b));
        }
      }
    }
  });

  it('各等级生命固定 100，BP=100+(Lv-1)×(2×感知+2×形态韧性)', () => {
    const build = createBlankBuild(25, 'constitution', 'perception');
    build.attributes = {
      strength: 12,
      dexterity: 10,
      constitution: 16,
      intelligence: 10,
      perception: 14,
      charisma: 10,
      lightcoreResilience: 18,
    };

    const sLv1 = computeStatsForBuild({ ...build, level: 1 });
    expect(sLv1.maxHp).toBe(100);
    expect(sLv1.maxPoise).toBe(100);

    const sLv10 = computeStatsForBuild({ ...build, level: 10 });
    expect(sLv10.maxHp).toBe(100);
    expect(sLv10.maxPoise).toBe(100 + 9 * (2 * 14 + 2 * 18)); // 676

    const sLv25 = computeStatsForBuild({ ...build, level: 25 });
    expect(sLv25.maxHp).toBe(100);
    expect(sLv25.maxPoise).toBe(100 + 24 * (2 * 14 + 2 * 18)); // 1636
    expect(sLv25.gear).toEqual(sLv1.gear);
    expect(computeStatsForBuild({ ...build, level: 25, gearTier: 0 })).toMatchObject({ maxArmor: 0, maxShield: 0 });
    expect(computeStatsForBuild({ ...build, level: 1, gearTier: 25 })).toMatchObject({ maxArmor: 392, maxShield: 487 });
  });

  it('同武器同属性同装备的枪刃战技命中，攻守双方等级均不改变这一击的后果', () => {
    function strike(attackerLevel: number, targetLevel: number) {
      const world = new ArenaWorld();
      try {
        for (const [i, level] of [attackerLevel, targetLevel].entries()) {
          const kind = i ? 'ai' : 'player';
          world.spawnFighter({ id: String(i), team: i, name: '对照', level, gearTier: 1,
            weaponId: i ? 'one_handed_sword' : 'gunblade', controllerKind: kind,
            spawn: { x: 0, z: i * 1.4, yaw: 0 }, teamColorHex: '#fff' }, {
            kind, useInstinct: i === 1, update: () => ({ ...rest(0), hasAim: true, holdInstinct: true,
              skillPressed: i === 0 && world.elapsedWorldTime === 0 }),
          });
        }
        for (let frame = 0; frame < 90; frame++) {
          const target = world.step(1 / 60).fighters[1]!;
          if (target.hp < target.maxHp) return [target.hp, target.shield, target.armor, target.maxPoise - target.poise];
        }
        throw new Error('枪刃战技未伤及血肉');
      } finally { world.dispose(); }
    }
    const baseline = strike(1, 1);
    expect(baseline[1]).toBeLessThan(72);
    expect(baseline[2]).toBeLessThan(58);
    expect(baseline[3]).toBeGreaterThan(0);
    for (const [a, b] of [[1, 25], [25, 1], [25, 25]] as const) {
      strike(a, b).forEach((v, i) => expect(v).toBeCloseTo(baseline[i]!, 9));
    }
  });

  it('偏转护盾严格归属制式装备范畴：改变形态韧性绝不影响偏转护盾上限、充能与过载时间', () => {
    const lowLr = computeStatsForBuild({
      level: 15,
      attributes: {
        strength: 10,
        dexterity: 10,
        constitution: 10,
        intelligence: 10,
        perception: 10,
        charisma: 10,
        lightcoreResilience: 6,
      },
    });
    const highLr = computeStatsForBuild({
      level: 15,
      attributes: {
        strength: 10,
        dexterity: 10,
        constitution: 10,
        intelligence: 10,
        perception: 10,
        charisma: 10,
        lightcoreResilience: 20,
      },
    });

    // 偏转护盾与护甲 100% 相同（仅受制式装备阶位决定）
    expect(highLr.maxShield).toBe(lowLr.maxShield);
    expect(highLr.shieldRegenRate).toBe(lowLr.shieldRegenRate);
    expect(highLr.shieldOverloadSec).toBe(lowLr.shieldOverloadSec);
    expect(highLr.shieldRebootRatio).toBe(lowLr.shieldRebootRatio);
    expect(highLr.maxArmor).toBe(lowLr.maxArmor);

    // 形态韧性作用于平衡值、稳态回复、抗控时长、轻伤免伤阈值与形态群完整度
    expect(highLr.maxPoise).toBeGreaterThan(lowLr.maxPoise);
    expect(highLr.balanceRegenRate).toBeGreaterThan(lowLr.balanceRegenRate);
    expect(highLr.controlDurationScale).toBeLessThan(lowLr.controlDurationScale);
    expect(highLr.scarThreshold).toBeGreaterThan(lowLr.scarThreshold);
    expect(highLr.maxFormIntegrity).toBe(20);
    expect(lowLr.maxFormIntegrity).toBe(6);
  });

  it('智力直接拉长因果残影记忆窗口并提升最大同时归一残影数', () => {
    const lowInt = computeStatsForBuild({
      level: 10,
      attributes: {
        strength: 10,
        dexterity: 10,
        constitution: 10,
        intelligence: 6,
        perception: 10,
        charisma: 10,
        lightcoreResilience: 10,
      },
    });
    const highInt = computeStatsForBuild({
      level: 10,
      attributes: {
        strength: 10,
        dexterity: 10,
        constitution: 10,
        intelligence: 20,
        perception: 10,
        charisma: 10,
        lightcoreResilience: 10,
      },
    });

    expect(lowInt.maxEchoLinks).toBe(3);
    expect(highInt.maxEchoLinks).toBe(6);
    expect(highInt.intentMemorySec).toBeGreaterThan(9.0);
    expect(lowInt.intentMemorySec).toBeLessThan(5.5);

    const old = [{ team: 0, time: 1, startFrame: 1 }];
    expect(eligibleIntents(old, 0, 8.5, 10, 0, lowInt.intentMemorySec, lowInt.maxEchoLinks)).toEqual([]);
    expect(eligibleIntents(old, 0, 8.5, 10, 0, highInt.intentMemorySec, highInt.maxEchoLinks)).toEqual(old);
  });

  it('25 级算路师与破阵者在开场持续交锋，架势承压后仍能组织下一次攻防', () => {
    const world = new ArenaWorld(8.4);
    world.spawnFighter(
      {
        id: 'p25',
        name: '算路师',
        team: 0,
        level: 25,
        build: buildArchetypeForLevel('tactical_architect', 25),
        weaponId: 'ejector_katana',
        controllerKind: 'ai',
        spawn: { x: -2.4, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
      },
      new TacticalAIController(),
    );
    world.spawnFighter(
      {
        id: 'e25',
        name: '破阵者',
        team: 1,
        level: 25,
        build: buildArchetypeForLevel('iron_breaker', 25),
        weaponId: 'scythe',
        controllerKind: 'ai',
        spawn: { x: 2.4, z: 0, yaw: -Math.PI / 2 },
        teamColorHex: '#ff7b54',
      },
      new TacticalAIController(),
    );

    const initSnaps = world.getSnapshots();
    expect(initSnaps[0]!.level).toBe(25);
    expect(initSnaps[0]!.maxHp).toBe(100);
    expect(initSnaps[1]!.maxPoise).toBe(
      100 + 24 * (2 * initSnaps[1]!.attributes.perception + 2 * initSnaps[1]!.attributes.lightcoreResilience),
    );
    // 两人都配基础制式装备。
    expect(initSnaps[0]!.maxShield).toBe(initSnaps[1]!.maxShield);

    let frame = world.step(1 / 60);
    const attacked = new Set<string>();
    const defended = new Set<string>();
    let poiseLossObserved = false;
    for (let i = 1; i < 1200; i++) {
      frame = world.step(1 / 60);
      for (const f of frame.fighters) {
        if (f.activeMove) attacked.add(f.id);
        if (f.state === 'guard' || f.state === 'evade') defended.add(f.id);
        if (f.poise < f.maxPoise * 0.75) poiseLossObserved = true;
      }
      if (frame.winnerTeam !== null) break;
    }

    world.dispose();
    expect(frame.winnerTeam).toBeNull();
    expect(frame.hpLocked).toBe(false);
    expect(attacked.size).toBe(2);
    expect(defended.size).toBe(2);
    expect(poiseLossObserved).toBe(true);
  }, 30000);
});
