import { describe, expect, it } from 'vitest';
import {
  CombatWorld,
  PRESET_ROSTER,
  computeResonanceCostAndPotency,
  createInscribedHeartProfile,
  stepAIWorld,
} from '../engine/index.js';

describe('光点计划：八角笼 — 通用战斗演绎纯逻辑核心验证', () => {
  it('对照实验1：重劈迫退→冲刺横斩触发通道①高贡献与余波压制 vs 平砍被闪→冲刺横斩零贡献', () => {
    // ===== 实验组 A：沉势重劈迫退 -> 冲刺横斩 =====
    const worldA = new CombatWorld([
      PRESET_ROSTER.inscribedDuelist('hero', 'A', { x: -1.1, y: 0 }, 0),
      PRESET_ROSTER.ironJuggernaut('boss', 'B', { x: 1.0, y: 0 }, Math.PI),
    ]);

    // 先出沉势重劈，对手被迫闪避后撤
    expect(worldA.issueAction('hero', 'katana_heavy_cleave', 'boss').ok).toBe(true);
    worldA.advance(0.16);
    expect(worldA.issueAction('boss', 'evade_step', 'hero').ok).toBe(true);
    worldA.advance(0.72);

    const bossA = worldA.getCombatant('boss');
    // 重劈迫退应使对手脚跟未稳、稳态明显下降
    expect(bossA.state.balance.stability).toBeLessThan(0.7);
    expect(bossA.state.balance.forcedRetreatTimer).toBeGreaterThan(0);

    // 紧接着冲刺横斩 -> 在子弹时间预演并释放
    worldA.enterBulletTime(0.05);
    const previewA = worldA.previewAction('hero', 'katana_dash_sweep', 'boss');
    worldA.exitBulletTime();

    expect(previewA.totalContribution).toBeGreaterThan(0.35);
    expect(previewA.echoTier).toBeGreaterThanOrEqual(1);
    expect(previewA.links.some((l) => l.channel === 'state_shift' && l.sourceActionName === '沉势重劈')).toBe(true);

    expect(worldA.issueAction('hero', 'katana_dash_sweep', 'boss').ok).toBe(true);
    worldA.advance(0.6);

    const sparkEventsA = worldA.events.filter((e) => e.kind === 'attribution_spark');
    expect(sparkEventsA.length).toBeGreaterThanOrEqual(1);

    // ===== 对照组 B：平砍试探被从容闪开 -> 同样的冲刺横斩 =====
    const worldB = new CombatWorld([
      PRESET_ROSTER.inscribedDuelist('hero', 'A', { x: -1.0, y: 0 }, 0),
      PRESET_ROSTER.ironJuggernaut('boss', 'B', { x: 0.9, y: 0 }, Math.PI),
    ]);

    expect(worldB.issueAction('hero', 'katana_light_slash', 'boss').ok).toBe(true);
    worldB.advance(0.06);
    expect(worldB.issueAction('boss', 'evade_step', 'hero').ok).toBe(true);
    worldB.advance(0.55);

    const bossB = worldB.getCombatant('boss');
    // 轻平砍被从容闪开：脚跟稳如泰山，无迫退惩罚
    expect(bossB.state.balance.stability).toBeGreaterThan(0.95);
    expect(bossB.state.balance.forcedRetreatTimer).toBe(0);

    const previewB = worldB.previewAction('hero', 'katana_dash_sweep', 'boss');
    // 同样是闪避 + 冲刺横斩，旧招平砍贡献度为 0，无任何余波！
    expect(previewB.totalContribution).toBe(0);
    expect(previewB.echoTier).toBe(0);
  });

  it('对照实验2：招式预备救场 — 先闪避留「退势预备」在拼刀吃败时自动急闪保命 vs 无预备直接破防', () => {
    // ===== 组 A：先闪避攒退势预备，再拿轻刺剑和双手巨剑硬拼吃败 =====
    const worldA = new CombatWorld([
      PRESET_ROSTER.mortalFencer('fencer', 'A', { x: -0.6, y: 0 }, 0),
      PRESET_ROSTER.ironJuggernaut('brute', 'B', { x: 2.3, y: 0 }, Math.PI),
    ]);
    // 刺剑先执行一次闪避攒下 evade_poise 退势预备，再上前拼刀
    expect(worldA.issueAction('fencer', 'evade_step', 'brute').ok).toBe(true);
    worldA.advance(0.5);
    expect(worldA.getCombatant('fencer').state.cognitive.preparations.some((p) => p.kind === 'evade_poise')).toBe(true);

    // 贴近拼刀：刺剑点刺 vs 巨剑泰山压顶劈
    worldA.getCombatant('fencer').state.spatial.pos = { x: 0.3, y: 0 };
    worldA.getCombatant('brute').state.spatial.pos = { x: 2.1, y: 0 };
    expect(worldA.issueAction('brute', 'gs_overhead_crush', 'fencer').ok).toBe(true);
    worldA.advance(0.24);
    expect(worldA.issueAction('fencer', 'rapier_feint_jab', 'brute').ok).toBe(true);
    worldA.advance(0.4);

    // 应触发预备救场，刺剑未受致命/重创
    expect(worldA.events.some((e) => e.kind === 'prep_reactive_save' && e.actorId === 'fencer')).toBe(true);
    expect(worldA.getCombatant('fencer').state.vitality.woundLevel).toBe('unscathed');

    // ===== 组 B：无预备直接硬拼吃败（假定护盾已破） =====
    const worldB = new CombatWorld([
      { ...PRESET_ROSTER.mortalFencer('fencer', 'A', { x: 0.3, y: 0 }, 0), defense: { shieldMax: 0 } },
      PRESET_ROSTER.ironJuggernaut('brute', 'B', { x: 2.1, y: 0 }, Math.PI),
    ]);
    expect(worldB.issueAction('brute', 'gs_overhead_crush', 'fencer').ok).toBe(true);
    worldB.advance(0.24);
    expect(worldB.issueAction('fencer', 'rapier_feint_jab', 'brute').ok).toBe(true);
    worldB.advance(0.4);

    expect(worldB.events.some((e) => e.kind === 'prep_reactive_save')).toBe(false);
    // 无预备拼刀落败直接破防吃创伤！
    expect(worldB.getCombatant('fencer').state.vitality.woundLevel).not.toBe('unscathed');
  });

  it('对照实验3：招式集中在同一点无需拆开 — 枪刃贴身压刀接零帧扳机触发通道②+③高阶余波', () => {
    const world = new CombatWorld([
      PRESET_ROSTER.mortalTactician('gb', 'A', { x: -0.9, y: 0 }, 0),
      { ...PRESET_ROSTER.ironJuggernaut('target', 'B', { x: 0.85, y: 0 }, Math.PI), defense: { shieldMax: 0 } },
    ]);

    expect(world.issueAction('gb', 'gb_blade_press', 'target').ok).toBe(true);
    world.advance(0.42); // 压刀刚结算结束，目标仍在复位窗内，枪刃持有「枪口抵近」预备

    const preview = world.previewAction('gb', 'gb_trigger_blast', 'target');
    expect(preview.links.some((l) => l.channel === 'prep_fulfill')).toBe(true);
    expect(preview.links.some((l) => l.channel === 'tempo_compress')).toBe(true);
    expect(preview.echoTier).toBeGreaterThanOrEqual(2);

    expect(world.issueAction('gb', 'gb_trigger_blast', 'target').ok).toBe(true);
    world.advance(0.4);
    expect(world.getCombatant('target').state.vitality.woundLevel).not.toBe('unscathed');
  });

  it('对照实验4：破盾后多招铺垫雕琢最低谷底 → 通道④谷底收束绝杀（满血一击毙命）', () => {
    const world = new CombatWorld(
      [
        PRESET_ROSTER.inscribedDuelist('hero', 'A', { x: 5.5, y: 0 }, 0),
        // 目标偏转护盾刚被打至过载且被逼近墙角
        PRESET_ROSTER.ironJuggernaut('boss', 'B', { x: 7.4, y: 0 }, Math.PI),
      ],
      {
        arenaRadius: 8.5,
        obstacles: [{ id: 'p1', pos: { x: 7.1, y: 1.5 }, radius: 0.9, destructible: true, intact: true, label: '北石柱' }],
      }
    );
    // 模拟已打爆目标偏转护盾，进入过载宕机窗口
    const bossShield = world.getCombatant('boss').state.vitality.shield;
    bossShield.current = 0;
    bossShield.overloadedTimer = 4.5;

    // 第1手：虚招威慑扰乱对手认知
    expect(world.issueAction('hero', 'feint_pressure', 'boss').ok).toBe(true);
    world.advance(0.45);

    // 第2手：沉势重劈砸崩稳态并逼死在墙角与北石柱之间
    expect(world.issueAction('hero', 'katana_heavy_cleave', 'boss').ok).toBe(true);
    world.advance(0.88);

    // 第3手：归鞘蓄压攒下机关鞘蓄压预备
    expect(world.issueAction('hero', 'katana_sheath_charge', 'boss').ok).toBe(true);
    world.advance(0.48);

    // 第4手：空间折跃绕至对手防线盲侧，彻底锁死退路与格挡双出路！
    expect(world.issueAction('hero', 'res_space_fold_step', 'boss').ok).toBe(true);
    world.advance(0.38);

    // 第5手：子弹时间预演「弹射拔刀斩」→ 退路受封 + 稳态崩坏 + 认知受扰 + 防线盲侧，最低谷底正式成型！
    world.enterBulletTime(0);
    const preview = world.previewAction('hero', 'katana_eject_draw', 'boss');
    world.exitBulletTime();

    expect(preview.valleyScore).toBeGreaterThanOrEqual(0.6);
    expect(preview.isConvergenceKill).toBe(true);
    expect(preview.echoTier).toBe(3);

    expect(world.issueAction('hero', 'katana_eject_draw', 'boss').ok).toBe(true);
    world.advance(0.5);

    expect(world.getCombatant('boss').state.vitality.alive).toBe(false);
    expect(world.getCombatant('boss').state.vitality.woundLevel).toBe('lethal');
  });

  it('对照实验5：空间系「铭刻之心」专精vs泛用能耗公式、切开体素掩体、形态韧性豁免与无信物「共鸣不可用」', () => {
    // 1. 验证信物理解度与专精/泛用精神力公式
    const lowComp = createInscribedHeartProfile(1);
    const highComp = createInscribedHeartProfile(9);
    const specAction = lowComp.actions[0]!; // 专精：刃际切分
    const genAction = lowComp.actions[1]!;  // 泛用：空间折跃

    const lowSpec = computeResonanceCostAndPotency(specAction, lowComp);
    const highSpec = computeResonanceCostAndPotency(specAction, highComp);
    const highGen = computeResonanceCostAndPotency(genAction, highComp);

    // 理解度越深，专精越省精神力且效能越高
    expect(highSpec.spiritCost).toBeLessThan(lowSpec.spiritCost);
    expect(highSpec.potencyMult).toBeGreaterThan(lowSpec.potencyMult);
    // 同体系泛用能力付出的精神力显著多于专精
    expect(highGen.spiritCost).toBeGreaterThan(highSpec.spiritCost * 2);

    // 2. 验证空间切分斩断障碍物 & 无信物角色共鸣不可用 + 智力破链杀手锏
    const world = new CombatWorld(
      [
        PRESET_ROSTER.inscribedDuelist('relicUser', 'A', { x: -1.4, y: 0 }, 0),
        PRESET_ROSTER.mortalTactician('mortal', 'B', { x: 1.4, y: 0 }, Math.PI),
      ],
      {
        obstacles: [{ id: 'wall_mid', pos: { x: 0, y: 0 }, radius: 0.55, destructible: true, intact: true, label: '中央体素石柱' }],
      }
    );

    const mortal = world.getCombatant('mortal');
    expect(mortal.resonance.displayLabel).toBe('共鸣不可用');
    const badCast = world.issueAction('mortal', 'res_space_inscribed_cut', 'relicUser');
    expect(badCast.ok).toBe(false);
    expect(badCast.reason).toBe('共鸣不可用');

    // 信物持有者挥出铭刻之心·刃际切分，切开中央体素石柱！
    expect(world.issueAction('relicUser', 'res_space_inscribed_cut', 'mortal').ok).toBe(true);
    world.advance(0.5);
    expect(world.obstacles[0]!.intact).toBe(false);
    expect(world.events.some((e) => e.kind === 'obstacle_cut')).toBe(true);

    // 无信物角色发动智力破链杀手锏，直接斩断对手刚留下的铺垫意图！
    expect(world.issueAction('mortal', 'trump_intellect_sever', 'relicUser').ok).toBe(true);
    world.advance(0.3);
    expect(world.events.some((e) => e.kind === 'trump_triggered' && e.actorId === 'mortal')).toBe(true);
    expect(world.getCombatant('relicUser').state.cognitive.chainDisruptedTimer).toBeGreaterThan(0);
  });

  it('对照实验6：2v2 友军协同合击 — 队友长弓逼偏防线，我方刺剑从盲侧切入点亮友军旧招贡献', () => {
    const world = new CombatWorld([
      PRESET_ROSTER.supportArcher('archer', 'A', { x: -6.5, y: 0 }, 0),
      PRESET_ROSTER.mortalFencer('fencer', 'A', { x: 0, y: -2.0 }, Math.PI / 2),
      PRESET_ROSTER.ironJuggernaut('enemy', 'B', { x: 0, y: 0 }, Math.PI),
    ]);

    // 队友长弓先拉满弦再射出逼位重箭，迫使敌人防线死守左侧(西向)
    expect(world.issueAction('archer', 'bow_draw', 'enemy').ok).toBe(true);
    world.advance(0.45);
    expect(world.issueAction('archer', 'bow_pinning_arrow', 'enemy').ok).toBe(true);
    world.advance(0.35);

    // 我方刺剑从正北侧翼切入预演贯心长突刺 → 应检测到来自队友长弓的跨角色因果贡献！
    const preview = world.previewAction('fencer', 'rapier_heart_lunge', 'enemy');
    expect(preview.links.some((l) => l.isAllyContribution && l.sourceActorId === 'archer')).toBe(true);
    expect(preview.echoTier).toBeGreaterThanOrEqual(1);
  });

  it('对照实验7：两位高手 AI 完整自主演武（含子弹时间切换），能自然通过态势演化分出胜负', () => {
    const world = new CombatWorld([
      PRESET_ROSTER.inscribedDuelist('duelist', 'A', { x: -3.2, y: 0 }, 0),
      PRESET_ROSTER.mortalTactician('tactician', 'B', { x: 3.2, y: 0 }, Math.PI),
    ]);

    // 验证子弹时间 0x 完全静止
    world.setTimeScale(0);
    world.step(1.0);
    expect(world.now).toBe(0);
    world.exitBulletTime();

    // 让两位 AI 自由博弈最多 25 秒
    for (let i = 0; i < 500; i++) {
      if (world.getAllAlive().length <= 1) break;
      stepAIWorld(world, 0.05);
    }

    // 战斗应产生真实拼刀/防御/因果余波，并在合理时间内决出胜负或重创
    expect(world.events.length).toBeGreaterThan(8);
    const hasSparks = world.events.some((e) => e.kind === 'attribution_spark');
    const hasShieldOrWound = world.events.some(
      (e) => e.kind === 'shield_absorbed' || e.kind === 'shield_overloaded' || e.kind === 'wound_inflicted'
    );
    expect(hasSparks || hasShieldOrWound).toBe(true);
  });

  it('对照实验8：偏转护盾抵消有效杀伤 + 过载破盾窗口 vs 力大砖飞强行凿穿', () => {
    // ===== 组 A：常规武器打满盾目标，偏转护盾过载前抵消绝大部分杀伤 =====
    const worldA = new CombatWorld([
      PRESET_ROSTER.mortalFencer('fencer', 'A', { x: -1.1, y: 0 }, 0),
      {
        ...PRESET_ROSTER.inscribedDuelist('defender', 'B', { x: 1.0, y: 0 }, Math.PI),
        defense: { maxHp: 120, shieldMax: 120, shieldMitigation: 0.88, shieldBruteBypassThreshold: 2.05 },
      },
    ]);
    // 防线完全背向攻击者，确保穿过防线直接打在偏转护盾上
    worldA.getCombatant('defender').state.guard.guardArcCenter = 0;
    expect(worldA.issueAction('fencer', 'rapier_heart_lunge', 'defender').ok).toBe(true);
    worldA.advance(0.45);

    const defA = worldA.getCombatant('defender');
    // 护盾未过载：吸收了大部分杀伤，血肉掉血极少且不挂重伤
    expect(worldA.events.some((e) => e.kind === 'shield_absorbed')).toBe(true);
    expect(defA.state.vitality.shield.current).toBeLessThan(120);
    expect(defA.state.vitality).toMatchObject({ maxHp: 100, hp: 100, scars: 1 });
    expect(defA.state.vitality.woundLevel).toBe('unscathed');

    // ===== 组 B：双手巨剑超高力量「力大砖飞」强行凿穿未过载护盾！ =====
    const worldB = new CombatWorld([
      PRESET_ROSTER.ironJuggernaut('jugg', 'A', { x: -1.2, y: 0 }, 0),
      {
        ...PRESET_ROSTER.inscribedDuelist('defender', 'B', { x: 1.0, y: 0 }, Math.PI),
        defense: { maxHp: 120, shieldMax: 120, shieldMitigation: 0.88, shieldBruteBypassThreshold: 2.05 },
      },
    ]);
    worldB.getCombatant('defender').state.guard.guardArcCenter = 0;
    expect(worldB.issueAction('jugg', 'gs_overhead_crush', 'defender').ok).toBe(true);
    worldB.advance(0.65);

    const defB = worldB.getCombatant('defender');
    // 巨剑超高动量达到力大砖飞阈值，强行穿盾造成大量血肉实伤与受伤状态！
    expect(worldB.events.some((e) => e.kind === 'shield_bypassed_brute')).toBe(true);
    expect(defB.state.vitality.hp).toBeLessThan(95);
    expect(defB.state.vitality.woundLevel).not.toBe('unscathed');
  });

  it('对照实验9：允许受伤与战术回血 + 对手抓窗口打断回血博弈', () => {
    // ===== 组 A：受伤后安全距离成功执行战术修复，回复生命并缓解创伤 =====
    const worldA = new CombatWorld([
      PRESET_ROSTER.inscribedDuelist('hero', 'A', { x: -5.0, y: 0 }, 0),
      PRESET_ROSTER.ironJuggernaut('boss', 'B', { x: 4.0, y: 0 }, Math.PI),
    ]);
    const heroA = worldA.getCombatant('hero');
    heroA.state.vitality.hp = 45;
    heroA.state.vitality.woundLevel = 'crippled';

    expect(worldA.issueAction('hero', 'tactical_heal', null).ok).toBe(true);
    worldA.advance(1.1);

    expect(worldA.events.some((e) => e.kind === 'heal_resolved' && e.actorId === 'hero')).toBe(true);
    expect(heroA.state.vitality.hp).toBeGreaterThan(80);
    expect(heroA.state.vitality.woundLevel).toBe('grazed');

    // ===== 组 B：对手贴身抓读条窗口直接打断回血！ =====
    const worldB = new CombatWorld([
      PRESET_ROSTER.inscribedDuelist('hero', 'A', { x: -1.0, y: 0 }, 0),
      PRESET_ROSTER.mortalTactician('gb', 'B', { x: 1.0, y: 0 }, Math.PI),
    ]);
    const heroB = worldB.getCombatant('hero');
    heroB.state.vitality.hp = 50;
    heroB.state.vitality.woundLevel = 'grazed';

    expect(worldB.issueAction('hero', 'tactical_heal', null).ok).toBe(true);
    worldB.advance(0.1);
    expect(worldB.issueAction('gb', 'gb_trigger_blast', 'hero').ok).toBe(true);
    worldB.advance(0.5);

    expect(worldB.events.some((e) => e.kind === 'heal_interrupted' && e.targetId === 'hero')).toBe(true);
    expect(worldB.events.some((e) => e.kind === 'heal_resolved')).toBe(false);
  });

  it('对照实验10：史诗 Boss 战多轮护盾过载、护甲剥离与持久攻防演武', () => {
    const world = new CombatWorld([
      PRESET_ROSTER.inscribedDuelist('hero1', 'A', { x: -3.5, y: 2.2 }, 0),
      PRESET_ROSTER.supportArcher('hero2', 'A', { x: -5.5, y: -2.2 }, 0),
      PRESET_ROSTER.mortalTactician('hero3', 'A', { x: 4.5, y: -2.2 }, Math.PI),
      PRESET_ROSTER.bossApexGuardian('boss', 'B', { x: 1.5, y: 0 }, Math.PI),
    ]);

    // 3v1 夹击演武：Boss 绝不应在 3 秒内暴毙，必须经历多轮偏转护盾、护甲剥离与持久交锋博弈
    world.advance(0.05);
    for (let i = 0; i < 800; i++) {
      if (world.getAllAlive().filter((c) => c.team === 'B').length === 0) break;
      if (world.getAllAlive().filter((c) => c.team === 'A').length === 0) break;
      stepAIWorld(world, 0.05);
    }

    const boss = world.getCombatant('boss');
    // Boss 至少撑过足够长的真实交锋过程（绝不是 2 秒脆皮）
    expect(world.now).toBeGreaterThan(6.0);
    // 必须真实发生偏转护盾抵消/过载或护甲剥离
    const shieldInteractions = world.events.filter(
      (e) =>
        e.kind === 'shield_absorbed' ||
        e.kind === 'shield_overloaded' ||
        e.kind === 'shield_bypassed_brute'
    );
    expect(shieldInteractions.length).toBeGreaterThanOrEqual(2);
    expect(boss.state.vitality.armor.integrity).toBeLessThan(boss.state.vitality.armor.maxIntegrity);
  });

  it('对照实验11（位置维度①）：空间向量方向匹配 — 顺迫退惯性线截击贡献远高于反向背离挥砍', () => {
    const world = new CombatWorld([
      PRESET_ROSTER.inscribedDuelist('hero', 'A', { x: -1.1, y: 0 }, 0),
      PRESET_ROSTER.ironJuggernaut('boss', 'B', { x: 1.0, y: 0 }, Math.PI),
    ]);
    // 沉势重劈把 boss 向正东 (+x) 逼退
    expect(world.issueAction('hero', 'katana_heavy_cleave', 'boss').ok).toBe(true);
    world.advance(0.16);
    expect(world.issueAction('boss', 'evade_step', 'hero').ok).toBe(true);
    world.advance(0.72);

    // 顺势从西向东 (aim = 0) 截击 vs 假想已绕到东侧反向 (aim = PI) 乱挥
    const bossPos = world.getCombatant('boss').state.spatial.pos;
    world.getCombatant('hero').state.spatial.pos = { x: bossPos.x - 1.5, y: bossPos.y };
    const alignedPreview = world.previewAction('hero', 'katana_dash_sweep', 'boss');

    world.getCombatant('hero').state.spatial.pos = { x: bossPos.x + 1.5, y: bossPos.y };
    const reversedPreview = world.previewAction('hero', 'katana_dash_sweep', 'boss');

    expect(alignedPreview.totalContribution).toBeGreaterThan(reversedPreview.totalContribution * 1.8);
  });

  it('对照实验12（位置维度②）：窄地挥砍弹刀 — 双手巨剑贴柱横扫撞柱弹刀露破绽，刺剑直刺免疫弹刀', () => {
    const pillar = { id: 'narrow_p', pos: { x: 0.4, y: 0.85 }, radius: 0.65, destructible: true, intact: true, label: '窄巷石柱' };

    // 组 A：双手巨剑在柱旁挥宽弧「断岳横扫」→ 撞柱弹刀打断！
    const worldA = new CombatWorld(
      [
        PRESET_ROSTER.ironJuggernaut('gs', 'A', { x: -0.6, y: 0 }, 0),
        PRESET_ROSTER.mortalFencer('fencer', 'B', { x: 1.4, y: 0 }, Math.PI),
      ],
      { obstacles: [pillar] }
    );
    expect(worldA.issueAction('gs', 'gs_wide_cleave', 'fencer').ok).toBe(true);
    worldA.advance(0.75);
    expect(worldA.events.some((e) => e.kind === 'wall_clank' && e.actorId === 'gs')).toBe(true);
    expect(worldA.getCombatant('gs').state.guard.weaponInPosition).toBeLessThan(0.5);

    // 组 B：刺剑在完全相同的窄柱旁使出「贯心长突刺」→ 不弹刀，精准穿过缝隙！
    const worldB = new CombatWorld(
      [
        PRESET_ROSTER.mortalFencer('fencer', 'A', { x: -0.6, y: 0 }, 0),
        PRESET_ROSTER.ironJuggernaut('gs', 'B', { x: 1.4, y: 0 }, Math.PI),
      ],
      { obstacles: [pillar] }
    );
    expect(worldB.issueAction('fencer', 'rapier_heart_lunge', 'gs').ok).toBe(true);
    worldB.advance(0.45);
    expect(worldB.events.some((e) => e.kind === 'wall_clank')).toBe(false);
  });

  it('对照实验13（位置维度③）：弱化 Z 轴 — 短跳腾空躲避低位横扫 + 高台居高临下势能与射程压制', () => {
    // 组 A：短跳腾空躲过巨剑低位「断岳横扫」
    const worldA = new CombatWorld([
      PRESET_ROSTER.ironJuggernaut('gs', 'A', { x: -1.1, y: 0 }, 0),
      PRESET_ROSTER.inscribedDuelist('hero', 'B', { x: 1.0, y: 0 }, Math.PI),
    ]);
    expect(worldA.issueAction('gs', 'gs_wide_cleave', 'hero').ok).toBe(true);
    worldA.advance(0.28);
    expect(worldA.issueAction('hero', 'short_hop', 'gs').ok).toBe(true);
    worldA.advance(0.45);

    expect(worldA.getCombatant('hero').state.vitality.hp).toBe(worldA.getCombatant('hero').state.vitality.maxHp);
    expect(worldA.events.some((e) => e.summary.includes('腾空越斩'))).toBe(true);

    // 组 B：高台高打低势能压制
    const worldB = new CombatWorld(
      [
        PRESET_ROSTER.supportArcher('archer', 'A', { x: -3.0, y: 0 }, 0),
        PRESET_ROSTER.ironJuggernaut('target', 'B', { x: 2.0, y: 0 }, Math.PI),
      ],
      {
        platforms: [{ id: 'high1', pos: { x: -3.0, y: 0 }, radius: 2.0, height: 1.1, label: '西高台' }],
      }
    );
    expect(worldB.getCombatant('archer').state.spatial.z).toBe(1.1);
    expect(worldB.issueAction('archer', 'bow_pinning_arrow', 'target').ok).toBe(true);
    worldB.advance(0.4);
    expect(worldB.events.some((e) => e.kind === 'elevation_advantage' && e.actorId === 'archer')).toBe(true);
  });

  it('对照实验14（位置维度④）：连续距离甜点区 — 镰刀外圈甜点高伤 vs 贴脸内圈退化为钝杆低效', () => {
    const makeScythe = (id: string, x: number) =>
      PRESET_ROSTER.custom(
        id,
        '死镰手',
        'A',
        'scythe',
        PRESET_ROSTER.mortalFencer('tmp', 'A', { x: 0, y: 0 }, 0).resonance,
        { strength: 14, agility: 14, constitution: 12, intelligence: 13, perception: 13, charisma: 10, formResilience: 12 },
        { x, y: 0 },
        0
      );

    // 外圈甜点区 (距离 2.6m ∈ [2.1, 3.25])
    const worldSweet = new CombatWorld([
      makeScythe('reaper', 0),
      { ...PRESET_ROSTER.ironJuggernaut('dummy', 'B', { x: 2.6, y: 0 }, Math.PI), defense: { shieldMax: 0 } },
    ]);
    worldSweet.getCombatant('dummy').state.guard.guardArcCenter = 0; // 背身确保直击
    expect(worldSweet.issueAction('reaper', 'scythe_sweetspot_reap', 'dummy').ok).toBe(true);
    worldSweet.advance(0.6);
    const dmgSweet = worldSweet.getCombatant('dummy').state.vitality.maxHp - worldSweet.getCombatant('dummy').state.vitality.hp;

    // 贴脸内圈 (距离 0.75m < 2.1m，落入镰刀内圈钝杆)
    const worldInner = new CombatWorld([
      makeScythe('reaper', 0),
      { ...PRESET_ROSTER.ironJuggernaut('dummy', 'B', { x: 0.75, y: 0 }, Math.PI), defense: { shieldMax: 0 } },
    ]);
    worldInner.getCombatant('dummy').state.guard.guardArcCenter = 0;
    expect(worldInner.issueAction('reaper', 'scythe_sweetspot_reap', 'dummy').ok).toBe(true);
    worldInner.advance(0.6);
    const dmgInner = worldInner.getCombatant('dummy').state.vitality.maxHp - worldInner.getCombatant('dummy').state.vitality.hp;

    expect(worldSweet.events.some((e) => e.kind === 'sweetspot_hit' && e.data?.zone === 'sweet')).toBe(true);
    expect(worldInner.events.some((e) => e.kind === 'sweetspot_hit' && e.data?.zone === 'inner')).toBe(true);
    expect(dmgSweet).toBeGreaterThan(dmgInner * 1.5);
  });

  it('对照实验15（位置维度⑤）：弧线侧切步绕开正面防线盲区 + 远程贴身压制前摇拉长', () => {
    const world = new CombatWorld([
      PRESET_ROSTER.inscribedDuelist('hero', 'A', { x: -1.8, y: 0 }, 0),
      PRESET_ROSTER.supportArcher('archer', 'B', { x: 0, y: 0 }, Math.PI),
    ]);

    // 初始正面对峙，先用弧线侧切步切到弓手侧翼
    expect(world.issueAction('hero', 'flank_step', 'archer').ok).toBe(true);
    world.advance(0.45);
    expect(Math.abs(world.getCombatant('hero').state.spatial.pos.y)).toBeGreaterThan(1.2);

    // 贴脸 1.2m 时弓手拉弓射箭会遭遇贴身压制，前摇显著拉长
    world.getCombatant('hero').state.spatial.pos = { x: -1.2, y: 0 };
    expect(world.issueAction('archer', 'bow_pinning_arrow', 'hero').ok).toBe(true);
    const closeDuration = world.getCombatant('archer').state.guard.activeAction!.totalDuration;

    const worldFar = new CombatWorld([
      PRESET_ROSTER.inscribedDuelist('hero', 'A', { x: -6.0, y: 0 }, 0),
      PRESET_ROSTER.supportArcher('archer', 'B', { x: 0, y: 0 }, Math.PI),
    ]);
    expect(worldFar.issueAction('archer', 'bow_pinning_arrow', 'hero').ok).toBe(true);
    const farDuration = worldFar.getCombatant('archer').state.guard.activeAction!.totalDuration;

    expect(closeDuration).toBeGreaterThan(farDuration * 1.12);
  });
});
