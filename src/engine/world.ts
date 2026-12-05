import {
  computeTargetDeficits,
  evaluateAttribution,
  findReactivePrep,
} from './attribution.js';
import { injuryPace, damageMultiplier, resolveBodyDamage, TEAR_BALANCE_FRACTION, TEAR_SECONDS } from '../damageRules.js';
import { createCombatant } from './characters.js';
import {
  add,
  angleOf,
  checkSwingObstacleCollision,
  clamp,
  computeHandlingRatio,
  computeSpatialFreedom,
  dirFromAngle,
  dist,
  evaluateDistanceEfficiency,
  isWithinSector,
  length,
  normalize,
  sampleGroundHeight,
  scale,
  segmentIntersectsCircle,
  sub,
} from './math.js';
import { computeResonanceCostAndPotency } from './resonances.js';
import {
  AbstractObstacle,
  ActionPrimitive,
  AttributionReport,
  Combatant,
  CombatantConfig,
  CombatEvent,
  ElevationPlatform,
  HazardZone,
  IntentNode,
  Vec2,
  WoundLevel,
} from './types.js';
import { UNIVERSAL_ACTIONS } from './weapons.js';

export interface WorldOptions {
  arenaRadius?: number;
  obstacles?: AbstractObstacle[];
  platforms?: ElevationPlatform[];
}

export interface ActionIssueResult {
  ok: boolean;
  reason?: string;
  attribution?: AttributionReport;
}

/**
 * 纯逻辑战斗演绎世界 (Headless Combat Simulation Engine)
 *
 * 零渲染/零DOM耦合，负责：
 * - 随时子弹时间 / 暂停时间缩放
 * - 五维态势实时演化与空间自由度探测
 * - 行动原语状态机推进、拼刀/格挡/闪避/命中/创伤结算
 * - 四通道因果贡献记录与余波升格、预备被动救场
 * - 共鸣精神力消耗公式与形态韧性对抗、无信物杀手锏
 */
export class CombatWorld {
  public now = 0;
  public timeScale = 1.0;
  public arenaRadius: number;
  public combatants: Map<string, Combatant> = new Map();
  public obstacles: AbstractObstacle[] = [];
  public platforms: ElevationPlatform[] = [];
  public zones: HazardZone[] = [];
  public intentPool: IntentNode[] = [];
  public events: CombatEvent[] = [];

  private nextIntentSeq = 1;
  private nextPrepSeq = 1;
  private nextZoneSeq = 1;

  constructor(configs: CombatantConfig[], options: WorldOptions = {}) {
    this.arenaRadius = options.arenaRadius ?? 9.0;
    this.obstacles = (options.obstacles ?? []).map((o) => ({
      ...o,
      pos: { ...o.pos },
    }));
    this.platforms = (options.platforms ?? []).map((p) => ({
      ...p,
      pos: { ...p.pos },
    }));
    for (const cfg of configs) {
      this.combatants.set(cfg.id, createCombatant(cfg));
    }
    this.refreshAllSpatialStates();
  }

  // ==========================================================================
  // 随时子弹时间控制（不考反应力，无使用惩罚）
  // ==========================================================================
  public setTimeScale(scaleVal: number): void {
    this.timeScale = clamp(scaleVal, 0, 2.0);
    this.emit({
      kind: 'time_scale_changed',
      summary:
        this.timeScale === 0
          ? '进入战术完全暂停'
          : this.timeScale < 0.25
            ? `进入子弹时间 (${this.timeScale.toFixed(2)}x)`
            : `恢复时间流速 (${this.timeScale.toFixed(2)}x)`,
      data: { timeScale: this.timeScale },
    });
  }

  public enterBulletTime(slowScale = 0.05): void {
    this.setTimeScale(slowScale);
  }

  public exitBulletTime(): void {
    this.setTimeScale(1.0);
  }

  // ==========================================================================
  // 查询接口：获取角色可用动作 & 子弹时间因果预演
  // ==========================================================================
  public getCombatant(id: string): Combatant {
    const c = this.combatants.get(id);
    if (!c) throw new Error(`Combatant not found: ${id}`);
    return c;
  }

  public getAllAlive(): Combatant[] {
    return [...this.combatants.values()].filter((c) => c.state.vitality.alive);
  }

  public getEnemiesOf(actor: Combatant): Combatant[] {
    return this.getAllAlive().filter((c) => c.team !== actor.team);
  }

  /** 列出角色当前拥有的全部行动原语（武器 + 通用 + 共鸣 + 无信物杀手锏） */
  public getAvailableActions(actorId: string): ActionPrimitive[] {
    const actor = this.getCombatant(actorId);
    const list: ActionPrimitive[] = [
      ...actor.weapon.actions,
      ...Object.values(UNIVERSAL_ACTIONS),
    ];
    if (actor.resonance.availability !== 'unavailable') {
      list.push(...actor.resonance.actions);
    }
    if (actor.resonance.nonRelicTrump) {
      list.push(actor.resonance.nonRelicTrump);
    }
    return list;
  }

  public findAction(actor: Combatant, actionId: string): ActionPrimitive | undefined {
    return this.getAvailableActions(actor.id).find((a) => a.id === actionId);
  }

  /**
   * 校验行动当前是否合法（姿态、弹药、共鸣可用性、精神力、硬直等）
   */
  public canIssueAction(
    actor: Combatant,
    action: ActionPrimitive
  ): { ok: boolean; reason?: string } {
    if (!actor.state.vitality.alive) {
      return { ok: false, reason: '角色已失去战斗能力' };
    }
    const cd = actor.state.guard.cooldowns[action.id] ?? 0;
    if (cd > 0.01) {
      return { ok: false, reason: `冷却中 (${cd.toFixed(1)}s)` };
    }

    const canCancelOwnRecovery =
      Boolean(action.allowRecoveryCancel) ||
      actor.state.cognitive.overclockTimer > 0;

    if (actor.state.guard.activeAction) {
      const inOwnRecovery =
        actor.state.guard.activeAction.phase === 'recovery' &&
        actor.state.guard.activeAction.resolved;
      if (!(inOwnRecovery && canCancelOwnRecovery)) {
        return { ok: false, reason: '当前正在执行其他动作' };
      }
    }
    if (actor.state.guard.recoveryRemaining > 0.04) {
      const onlyOwnRecovery =
        actor.state.guard.activeAction !== null &&
        actor.state.guard.activeAction.phase === 'recovery';
      if (!(canCancelOwnRecovery && (onlyOwnRecovery || action.sourceType === 'trump'))) {
        return { ok: false, reason: `处于复位窗口 (${actor.state.guard.recoveryRemaining.toFixed(2)}s)` };
      }
    }
    if (action.requiredStance && actor.state.guard.stance !== action.requiredStance) {
      return { ok: false, reason: `需要姿态「${action.requiredStance}」，当前为「${actor.state.guard.stance}」` };
    }
    if (action.ammoCost && actor.state.guard.ammo < action.ammoCost) {
      return { ok: false, reason: `弹药不足（需要 ${action.ammoCost}，当前 ${actor.state.guard.ammo}）` };
    }
    if (action.specialRule?.type === 'heal_recover') {
      if (actor.state.vitality.healCharges <= 0) {
        return { ok: false, reason: '紧急修复次数已耗尽' };
      }
      if (
        actor.state.vitality.hp >= actor.state.vitality.maxHp &&
        actor.state.vitality.woundLevel === 'unscathed'
      ) {
        return { ok: false, reason: '状态完好，无需修复' };
      }
    }
    if (action.sourceType === 'resonance') {
      if (actor.resonance.availability === 'unavailable') {
        return { ok: false, reason: '共鸣不可用' };
      }
      if (
        actor.resonance.availability === 'external_artifact' &&
        (actor.resonance.externalCharges ?? 0) <= 0
      ) {
        return { ok: false, reason: '外物共鸣充能已耗尽（共鸣不可用）' };
      }
      const { spiritCost } = computeResonanceCostAndPotency(action, actor.resonance);
      if (actor.state.vitality.spirit < spiritCost) {
        return { ok: false, reason: `精神力不足（需要 ${spiritCost}，当前 ${actor.state.vitality.spirit.toFixed(0)}）` };
      }
    }
    return { ok: true };
  }

  /**
   * 子弹时间因果预演：在不推进现实世界的情况下，评估某招会触发哪些旧招贡献、
   * 属于铺垫还是收束绝杀、以及目标当前的谷底深度。
   */
  public previewAction(
    actorId: string,
    actionId: string,
    targetId: string | null
  ): AttributionReport {
    const actor = this.getCombatant(actorId);
    const target = targetId ? this.getCombatant(targetId) : null;
    const action = this.findAction(actor, actionId);
    if (!action) {
      throw new Error(`Action ${actionId} not available for ${actor.name}`);
    }
    const aimAngle = target
      ? angleOf(sub(target.state.spatial.pos, actor.state.spatial.pos))
      : actor.state.spatial.facing;
    return evaluateAttribution(actor, target, action, this.intentPool, this.now, aimAngle);
  }

  /**
   * 手动/战术微调走位（在纯逻辑演武中控制站位拉扯与绕侧）
   */
  public moveActor(actorId: string, dir: Vec2, dt: number): void {
    const actor = this.getCombatant(actorId);
    if (!actor.state.vitality.alive || actor.state.guard.activeAction) return;
    const n = normalize(dir);
    const woundPenalty = actor.state.vitality.woundLevel === 'crippled' ? 0.55 : 1.0;
    const slipPenalty = 1 - actor.state.balance.slipFactor * 0.45;
    const stepVec = scale(n, actor.derived.moveSpeed * injuryPace(actor.state.vitality.scars, actor.state.vitality.tearRemaining) * woundPenalty * slipPenalty * dt);
    this.displaceCombatant(actor, stepVec);
    actor.state.spatial.facing = angleOf(n);
    actor.state.guard.guardArcCenter = actor.state.spatial.facing;
    this.refreshAllSpatialStates();
  }

  /**
   * 下达一个行动原语（开始进入 startup 阶段）
   */
  public issueAction(
    actorId: string,
    actionId: string,
    targetId: string | null = null,
    explicitAimDir?: Vec2
  ): ActionIssueResult {
    const actor = this.getCombatant(actorId);
    const action = this.findAction(actor, actionId);
    if (!action) {
      // 若角色试图调用未持有/不可用的共鸣，给出清晰语义
      if (actor.resonance.availability === 'unavailable' && actionId.startsWith('res_')) {
        return { ok: false, reason: '共鸣不可用' };
      }
      return { ok: false, reason: `动作不可用: ${actionId}` };
    }

    const check = this.canIssueAction(actor, action);
    if (!check.ok) return check;

    const target = targetId ? this.getCombatant(targetId) : null;
    const aimDir = explicitAimDir
      ? normalize(explicitAimDir)
      : target
        ? normalize(sub(target.state.spatial.pos, actor.state.spatial.pos))
        : dirFromAngle(actor.state.spatial.facing);
    const aimAngle = angleOf(aimDir);

    // 转向并更新防线基准方向
    actor.state.spatial.facing = aimAngle;
    actor.state.guard.guardArcCenter = aimAngle;

    // 扣除资源（弹药 / 精神力 / 外物充能 / 冷却）
    if (action.cooldown && action.cooldown > 0) {
      actor.state.guard.cooldowns[action.id] = action.cooldown;
    }
    // 若主动取消上一招后摇，清空残留自身收势硬直
    if (actor.state.guard.activeAction?.phase === 'recovery') {
      actor.state.guard.recoveryRemaining = 0;
    }
    if (action.ammoCost) {
      actor.state.guard.ammo = Math.max(0, actor.state.guard.ammo - action.ammoCost);
    }
    if (action.sourceType === 'resonance') {
      const { spiritCost } = computeResonanceCostAndPotency(action, actor.resonance);
      actor.state.vitality.spirit = Math.max(0, actor.state.vitality.spirit - spiritCost);
      if (actor.resonance.availability === 'external_artifact' && actor.resonance.externalCharges !== undefined) {
        actor.resonance.externalCharges = Math.max(0, actor.resonance.externalCharges - 1);
      }
    }

    // 计算起手/收势倍率（吃敏捷、预备加速、爆发极境超频、以及致残惩罚）
    const attribution = evaluateAttribution(
      actor,
      target,
      action,
      this.intentPool,
      this.now,
      aimAngle
    );

    // 动作真实剑斗节拍基线 + 武器力量驾驭比 η + 远程贴身压制惩罚
    const vitality = actor.state.vitality;
    let startupScale = 1.15 / (actor.derived.speedMult * injuryPace(vitality.scars, vitality.tearRemaining));
    let recoveryScale = 1.25 / actor.derived.speedMult;

    if (action.sourceType === 'weapon') {
      const handling = computeHandlingRatio(actor.attributes.strength, actor.weapon.requiredStrength);
      if (handling < 0.95) {
        // 力量不足硬抡重武器：起手变沉重、收势更慢
        const burdenPenalty = 1 + (1 - handling) * 0.85;
        startupScale *= burdenPenalty;
        recoveryScale *= burdenPenalty;
      }
      // 远程武器被贴进 1.65m 内遭遇贴身压制：拉弓/瞄准前摇明显拉长
      if (
        actor.weapon.sweetSpot.rangedClosePenalty &&
        target &&
        dist(actor.state.spatial.pos, target.state.spatial.pos) < 1.65
      ) {
        startupScale *= 1.45;
      }
    }

    if (actor.state.vitality.woundLevel === 'crippled') {
      startupScale *= 1.35;
      recoveryScale *= 1.35;
    }
    if (actor.state.balance.stability < 0.55) {
      // 脚跟未稳时出招更慢更滞涩！
      startupScale *= 1 + (0.55 - actor.state.balance.stability) * 0.7;
    }
    if (actor.state.cognitive.overclockTimer > 0) {
      startupScale *= 0.62;
      recoveryScale *= 0.45;
    }

    if (action.prepConsumes) {
      for (const rule of action.prepConsumes) {
        const matched = actor.state.cognitive.preparations.find(
          (p) => p.kind === rule.kind && p.remaining > 0
        );
        if (matched && rule.startupScale) {
          startupScale *= rule.startupScale;
        }
      }
    }

    const startup = Math.max(0.03, action.phases.startup * startupScale);
    const active = action.phases.active;
    const recovery = Math.max(0.04, action.phases.recovery * recoveryScale);

    actor.state.guard.activeAction = {
      action,
      targetId,
      aimDir,
      elapsed: 0,
      totalDuration: startup + active + recovery,
      phase: 'startup',
      resolved: false,
      attribution,
    };

    this.emit({
      kind: 'action_started',
      actorId: actor.id,
      targetId: target?.id,
      summary: `${actor.name} 起手「${action.name}」[定位:${attribution.role}, 预估贡献:${attribution.totalContribution}, 谷底:${(attribution.valleyScore * 100).toFixed(0)}%]`,
      data: {
        actionId: action.id,
        echoTier: attribution.echoTier,
        totalContribution: attribution.totalContribution,
        valleyScore: attribution.valleyScore,
      },
    });

    return { ok: true, attribution };
  }

  // ==========================================================================
  // 仿真时间推进 (Discrete Tick Step)
  // ==========================================================================
  public step(realDt: number): void {
    const dt = realDt * this.timeScale;
    if (dt <= 0) return;

    this.now = Number((this.now + dt).toFixed(4));

    // 1. 衰减场域与计时器
    this.updateZones(dt);
    for (const c of this.combatants.values()) {
      if (!c.state.vitality.alive) continue;
      this.updateCombatantTimers(c, dt);
    }

    // 2. 推进所有进行中的动作阶段，收集本帧进入 active 待结算的动作
    const pendingResolutions: Combatant[] = [];
    for (const c of this.combatants.values()) {
      if (!c.state.vitality.alive) continue;
      const runtime = c.state.guard.activeAction;
      if (!runtime) continue;

      runtime.elapsed += dt;
      const { action } = runtime;
      const startupDur = Math.max(0.03, runtime.totalDuration - action.phases.active - action.phases.recovery);
      const activeEnd = startupDur + action.phases.active;

      if (runtime.elapsed < startupDur) {
        runtime.phase = 'startup';
      } else if (runtime.elapsed < activeEnd) {
        runtime.phase = 'active';
        if (!runtime.resolved) {
          pendingResolutions.push(c);
        }
      } else if (runtime.elapsed < runtime.totalDuration) {
        if (!runtime.resolved) {
          pendingResolutions.push(c);
        }
        runtime.phase = 'recovery';
        c.state.guard.recoveryRemaining = Math.max(
          c.state.guard.recoveryRemaining,
          runtime.totalDuration - runtime.elapsed
        );
      } else {
        if (!runtime.resolved) {
          pendingResolutions.push(c);
        }
        // 动作完整结束，更新姿态/换弹
        if (action.nextStance) c.state.guard.stance = action.nextStance;
        if (action.reloadsAmmo) c.state.guard.ammo = c.state.guard.maxAmmo;
        c.state.guard.activeAction = null;
      }
    }

    // 3. 按先机排序结算本帧进入生效期的所有动作（同时检测双向拼刀！）
    pendingResolutions.sort((a, b) => {
      const ia = a.state.guard.activeAction?.action.dynamics.initiative ?? 0;
      const ib = b.state.guard.activeAction?.action.dynamics.initiative ?? 0;
      return ib - ia;
    });

    for (const actor of pendingResolutions) {
      const runtime = actor.state.guard.activeAction;
      if (!runtime || runtime.resolved || !actor.state.vitality.alive) continue;
      this.resolveActiveAction(actor);
    }

    // 4. 清理过期过久的意图记录，刷新全员空间自由度
    this.intentPool = this.intentPool.filter((i) => i.expiresAt + 1.5 >= this.now);
    this.refreshAllSpatialStates();
  }

  /** 连续推进 totalSeconds 秒（以固定小步长保证精确交锋判定） */
  public advance(totalSeconds: number, tickDt = 0.02): void {
    let remaining = totalSeconds;
    while (remaining > 1e-6) {
      const stepDt = Math.min(tickDt, remaining);
      this.step(stepDt);
      remaining -= stepDt;
    }
  }

  // ==========================================================================
  // 核心交锋结算：拼刀 / 格挡 / 闪避 / 共鸣 / 因果闪耀 / 创伤
  // ==========================================================================
  private resolveActiveAction(actor: Combatant): void {
    const runtime = actor.state.guard.activeAction;
    if (!runtime) return;
    runtime.resolved = true;

    const { action, aimDir, targetId } = runtime;
    const aimAngle = angleOf(aimDir);
    const target = targetId ? this.combatants.get(targetId) ?? null : null;

    // 1. 执行动作自带位移（前冲 / 弧线侧切 / 后撤 / 短跳滞空）
    if (action.movement) {
      const woundScale = actor.state.vitality.woundLevel === 'crippled' ? 0.65 : 1.0;
      if (action.movement.lungeDist) {
        let distMove = action.movement.lungeDist * woundScale;
        if (target && target.state.vitality.alive) {
          const curDist = dist(actor.state.spatial.pos, target.state.spatial.pos);
          distMove = Math.min(distMove, Math.max(0, curDist - 1.05));
        }
        this.displaceCombatant(actor, scale(aimDir, distMove));
      }
      if (action.movement.strafeDist) {
        // 沿垂直于瞄准方向的切线绕侧，优先选择更远离墙界且更偏向目标防线盲侧的一边！
        const perpRight = { x: -aimDir.y, y: aimDir.x };
        const perpLeft = { x: aimDir.y, y: -aimDir.x };
        const candR = add(actor.state.spatial.pos, scale(perpRight, action.movement.strafeDist * woundScale));
        const candL = add(actor.state.spatial.pos, scale(perpLeft, action.movement.strafeDist * woundScale));
        const chosenDelta =
          length(candR) <= length(candL)
            ? scale(perpRight, action.movement.strafeDist * woundScale)
            : scale(perpLeft, action.movement.strafeDist * woundScale);
        this.displaceCombatant(actor, chosenDelta);
        if (target && target.state.vitality.alive) {
          actor.state.spatial.facing = angleOf(sub(target.state.spatial.pos, actor.state.spatial.pos));
          actor.state.guard.guardArcCenter = actor.state.spatial.facing;
        }
      }
      if (action.movement.retreatDist) {
        this.displaceCombatant(actor, scale(aimDir, -action.movement.retreatDist * woundScale));
      }
      if (action.movement.jumpHeight) {
        actor.state.spatial.airborneTimer = Math.max(actor.state.spatial.airborneTimer, 0.52);
        actor.state.spatial.z = actor.state.spatial.groundZ + action.movement.jumpHeight;
      }
    }
    this.refreshAllSpatialStates();

    // 2. 在生效瞬间重新精确计算因果贡献（因为双方位置和态势可能在 startup 期间发生了变化！）
    const report = evaluateAttribution(
      actor,
      target && target.state.vitality.alive ? target : null,
      action,
      this.intentPool,
      this.now,
      aimAngle
    );
    runtime.attribution = report;

    // 消耗被本招兑现的己方预备
    if (report.consumedPrepIds.length > 0) {
      actor.state.cognitive.preparations = actor.state.cognitive.preparations.filter(
        (p) => !report.consumedPrepIds.includes(p.id)
      );
    }

    // 标记被消费的历史意图：收束绝杀(3阶)引爆后，参与铺垫的旧招势能彻底绽放释放，需重新布局下一轮！
    for (const link of report.links) {
      const node = this.intentPool.find((n) => n.id === link.sourceIntentId);
      if (node) {
        if (report.echoTier === 3) {
          node.expiresAt = this.now;
          node.consumedCount += 5;
        } else {
          node.consumedCount += 1;
        }
      }
    }

    // 若触发旧招余波闪耀（echoTier >= 1），发出专属因果闪耀事件！
    if (report.echoTier >= 1) {
      const sourcesText = report.links
        .map(
          (l) =>
            `${l.isAllyContribution ? '[友军]' : ''}${l.sourceActionName}(${l.channel}:${l.weight})`
        )
        .join(' + ');
      this.emit({
        kind: 'attribution_spark',
        actorId: actor.id,
        targetId: target?.id,
        summary:
          report.echoTier === 3
            ? `★【谷底收束绝杀】${actor.name}「${action.name}」引爆全部旧招残影闪耀！贡献源: ${sourcesText}`
            : `✦【${report.echoTier}阶余波闪耀】${actor.name}「${action.name}」获旧招余波增幅(×${report.effectivePowerMult})！贡献源: ${sourcesText}`,
        data: { report },
      });
    }

    // 3. 立即处理纯自身/辅助/杀手锏/场域型特殊规则
    const intentId = `intent_${this.nextIntentSeq++}`;

    // 若本招产生己方预备（闪避退势、收鞘蓄压、满弓、格挡先机等），立刻挂入预备槽
    if (action.prepProduces && action.prepProduces.length > 0) {
      for (const spec of action.prepProduces) {
        this.grantPreparation(actor, spec.kind, spec.label, intentId, spec.duration, spec.potency, spec.reactiveTrigger);
      }
    }

    // 处理自身位移/自我增益/非攻击类原语
    if (action.delivery === 'self_shift') {
      if (action.specialRule?.type === 'spatial_blink') {
        if (target) {
          const behindTarget = add(target.state.spatial.pos, scale(aimDir, 1.55));
          // 若目标背靠墙角导致正后方越界，则自动折跃到目标垂直侧翼的防线盲侧
          if (length(behindTarget) > this.arenaRadius - 0.6) {
            const perp = { x: -aimDir.y, y: aimDir.x };
            const flankA = add(target.state.spatial.pos, scale(perp, 1.55));
            const flankB = add(target.state.spatial.pos, scale(perp, -1.55));
            const chosen = length(flankA) <= length(flankB) ? flankA : flankB;
            this.displaceCombatant(actor, sub(chosen, actor.state.spatial.pos));
          } else {
            this.displaceCombatant(actor, sub(behindTarget, actor.state.spatial.pos));
          }
          // 折跃绕侧/绕背后自动回头面向目标
          actor.state.spatial.facing = angleOf(sub(target.state.spatial.pos, actor.state.spatial.pos));
          actor.state.guard.guardArcCenter = actor.state.spatial.facing;
        } else {
          this.displaceCombatant(actor, scale(aimDir, action.specialRule.maxDist));
        }
        this.emit({
          kind: 'resonance_cast',
          actorId: actor.id,
          summary: `${actor.name} 施展「${action.name}」瞬间折跃至防线盲侧`,
        });
      } else if (action.specialRule?.type === 'control_amplify') {
        actor.state.cognitive.amplifyTimer = action.specialRule.duration;
        this.emit({
          kind: 'resonance_cast',
          actorId: actor.id,
          summary: `${actor.name} 施展控制系「${action.name}」，接下来 ${action.specialRule.duration}s 内所有意图贡献放大！`,
        });
      } else if (action.specialRule?.type === 'trump_overclock') {
        actor.state.cognitive.overclockTimer = action.specialRule.duration;
        this.emit({
          kind: 'trump_triggered',
          actorId: actor.id,
          summary: `${actor.name} 启动无信物杀手锏「${action.name}」，进入凡人极境超频连斩！`,
        });
      } else if (action.specialRule?.type === 'heal_recover') {
        const v = actor.state.vitality;
        v.healCharges = Math.max(0, v.healCharges - 1);
        const beforeHp = v.hp;
        v.hp = Math.min(v.maxHp, v.hp + action.specialRule.hpRestore);
        if (action.specialRule.shieldRestore && v.shield.max > 0 && v.shield.overloadedTimer <= 0) {
          v.shield.current = Math.min(v.shield.max, v.shield.current + action.specialRule.shieldRestore);
        }
        let woundNote = '';
        if (action.specialRule.clearWoundStep) {
          if (v.woundLevel === 'crippled' && v.hp > v.maxHp * 0.45) {
            v.woundLevel = 'grazed';
            woundNote = '，重创缓解为轻伤';
          } else if (v.woundLevel === 'grazed' && v.hp > v.maxHp * 0.78) {
            v.woundLevel = 'unscathed';
            v.grazeCount = 0;
            woundNote = '，伤势基本愈合';
          }
        }
        this.emit({
          kind: 'heal_resolved',
          actorId: actor.id,
          summary: `✚【战术修复】${actor.name} 成功抓住喘息窗口回复 ${(v.hp - beforeHp).toFixed(0)} 生命 (${v.hp.toFixed(0)}/${v.maxHp})${woundNote}！`,
          data: { restored: v.hp - beforeHp, hp: v.hp, woundLevel: v.woundLevel },
        });
      }

      if (action.nextStance) actor.state.guard.stance = action.nextStance;
      if (action.reloadsAmmo) actor.state.guard.ammo = actor.state.guard.maxAmmo;

      this.recordIntent(intentId, actor, target, action, aimDir, 'setup_only', {
        balanceDrop: 0,
        freedomDrop: 0,
        guardDisplace: 0,
        recoveryOpened: 0,
        misdirectAdded: 0,
        prepStripped: 0,
      });
      return;
    }

    // 处理指向目标的心智/共鸣规则类行动（虚招、智力破链、时间锚定、温度冻域、秩序散势等）
    if (
      action.delivery === 'mental_signal' ||
      action.delivery === 'zone'
    ) {
      this.resolveRuleOrZoneAction(intentId, actor, target, action, aimDir, report);
      return;
    }

    // 4. 实质攻防交锋（近战轨迹 / 弹道 / 射线 / 空间切分）
    if (!target || !target.state.vitality.alive) {
      this.recordIntent(intentId, actor, null, action, aimDir, 'whiffed', emptyShifts());
      return;
    }

    // 4a. 空间切分顺带斩断挡路障碍物！
    let blockedByObstacle: AbstractObstacle | null = null;
    for (const obs of this.obstacles) {
      if (!obs.intact) continue;
      if (segmentIntersectsCircle(actor.state.spatial.pos, target.state.spatial.pos, obs.pos, obs.radius)) {
        if (action.specialRule?.type === 'spatial_cut_guard' && action.specialRule.cutObstacle && obs.destructible) {
          obs.intact = false;
          this.emit({
            kind: 'obstacle_cut',
            actorId: actor.id,
            summary: `${actor.name} 以「${action.name}」直接切分体素障碍「${obs.label}」！`,
          });
        } else if (action.delivery === 'projectile' || action.delivery === 'ray') {
          blockedByObstacle = obs;
          break;
        }
      }
    }

    if (blockedByObstacle) {
      this.emit({
        kind: 'defense_resolved',
        actorId: actor.id,
        targetId: target.id,
        summary: `${actor.name} 的「${action.name}」被障碍「${blockedByObstacle.label}」挡下`,
      });
      this.recordIntent(intentId, actor, target, action, aimDir, 'whiffed', emptyShifts());
      return;
    }

    // 4a-2. 窄地宽弧挥砍弹刀检测 (Wall / Obstacle Clank)
    // 双手巨剑/镰刀等宽弧挥砍在紧贴障碍物或贴墙角时会撞墙弹刀打断；突刺与空间切分免疫！
    const isWideMeleeSwing =
      (action.delivery === 'melee_arc' ||
        action.delivery === 'melee_slam' ||
        action.delivery === 'melee_hook') &&
      action.dynamics.arcRad >= 0.85;
    if (isWideMeleeSwing) {
      const dTarget = dist(actor.state.spatial.pos, target.state.spatial.pos);
      const clank = checkSwingObstacleCollision(
        actor.state.spatial.pos,
        aimAngle,
        action.dynamics.reach,
        action.dynamics.arcRad,
        dTarget,
        this.obstacles,
        this.arenaRadius
      );
      if (clank.clanked) {
        actor.state.guard.weaponInPosition = 0.2;
        actor.state.balance.stability = clamp(actor.state.balance.stability - 0.28, 0.15, 1);
        actor.state.guard.recoveryRemaining = Math.max(actor.state.guard.recoveryRemaining, 0.52);
        this.emit({
          kind: 'wall_clank',
          actorId: actor.id,
          targetId: target.id,
          summary: `🧱【窄地弹刀！】${actor.name}「${action.name}」挥砍弧线撞击「${clank.hitLabel}」弹刀受阻，兵器失位露大破绽！`,
          data: { hitLabel: clank.hitLabel },
        });
        this.recordIntent(intentId, actor, target, action, aimDir, 'whiffed', emptyShifts());
        return;
      }
    }

    // 4b. 弱化 Z 轴高低差与垂直闪避检测
    const zDiff = actor.state.spatial.z - target.state.spatial.z;
    if (action.verticalPlane === 'low' && zDiff <= -0.65) {
      this.emit({
        kind: 'defense_resolved',
        actorId: actor.id,
        targetId: target.id,
        summary: `⤴【腾空越斩】${target.name} 处于高位/短跳滞空 (ΔZ=${(-zDiff).toFixed(2)}m)，直接越过 ${actor.name} 的低位「${action.name}」！`,
      });
      this.recordIntent(intentId, actor, target, action, aimDir, 'clean_evaded', emptyShifts());
      return;
    }

    // 高打低射程与势能压制
    let elevationReachBonus = 0;
    if (zDiff >= 0.6) {
      elevationReachBonus =
        action.delivery === 'projectile' || action.delivery === 'ray' ? 1.5 : 0.35;
      this.emit({
        kind: 'elevation_advantage',
        actorId: actor.id,
        targetId: target.id,
        summary: `▲【高台压制】${actor.name} 居高临下 (ΔZ=+${zDiff.toFixed(2)}m) 发动「${action.name}」，获势能与射程压制！`,
      });
    } else if (zDiff <= -0.6 && action.delivery !== 'projectile' && action.delivery !== 'ray') {
      elevationReachBonus = -0.25;
    }

    // 4c. 射程与几何扇角检查（含预备射程加成、高台射程变化、以及目标闪避后撤时的压迫容差）
    let extraReach = elevationReachBonus;
    if (action.prepConsumes) {
      for (const r of action.prepConsumes) {
        if (report.consumedPrepIds.length > 0 && r.reachBonus) {
          extraReach += r.reachBonus;
        }
      }
    }
    const targetRuntime = target.state.guard.activeAction;
    const targetIsEvading =
      targetRuntime !== null &&
      targetRuntime.action.intentTags.includes('evade');
    // 若目标刚刚执行闪避后撤，压迫/交锋检测应覆盖其闪避位移容差，以便正确区分“轻招被从容闪开” vs “重招迫退脚跟未稳”
    const evadeTolerance = targetIsEvading ? 1.75 : 0;
    const maxReach = Math.max(0.5, action.dynamics.reach + extraReach + evadeTolerance);
    // 连续距离甜点区取代死板最小距离空气挥空（例如镰刀贴脸变成内圈钝杆 0.36x）
    const minReach = 0;

    if (!isWithinSector(actor.state.spatial.pos, aimAngle, target.state.spatial.pos, minReach, maxReach, action.dynamics.arcRad)) {
      actor.state.guard.weaponInPosition = clamp(actor.state.guard.weaponInPosition - 0.25, 0.2, 1);
      this.emit({
        kind: 'defense_resolved',
        actorId: actor.id,
        targetId: target.id,
        summary: `${actor.name} 的「${action.name}」落空（距离 ${dist(actor.state.spatial.pos, target.state.spatial.pos).toFixed(2)}m，有效范围 0~${(action.dynamics.reach + extraReach).toFixed(1)}m）`,
      });
      this.recordIntent(intentId, actor, target, action, aimDir, 'whiffed', emptyShifts());
      return;
    }

    // 4c. 电磁偏转场对金属弹道的偏转检查
    if (
      target.state.cognitive.emDeflectTimer > 0 &&
      (action.delivery === 'projectile' || action.delivery === 'ray')
    ) {
      this.emit({
        kind: 'defense_resolved',
        actorId: actor.id,
        targetId: target.id,
        summary: `${target.name} 的电磁偏转场偏斜了 ${actor.name} 的「${action.name}」！`,
      });
      this.recordIntent(intentId, actor, target, action, aimDir, 'clean_evaded', emptyShifts());
      return;
    }

    // 4d. 双向拼刀检测（Clash）：双方同时出近战招式且互相覆盖
    const targetIsAttackingMelee =
      targetRuntime &&
      !targetRuntime.resolved &&
      (targetRuntime.action.delivery === 'melee_arc' ||
        targetRuntime.action.delivery === 'melee_thrust' ||
        targetRuntime.action.delivery === 'melee_slam' ||
        targetRuntime.action.delivery === 'melee_hook' ||
        targetRuntime.action.delivery === 'spatial_cut');

    const actorIsMelee =
      action.delivery === 'melee_arc' ||
      action.delivery === 'melee_thrust' ||
      action.delivery === 'melee_slam' ||
      action.delivery === 'melee_hook' ||
      action.delivery === 'spatial_cut';

    if (actorIsMelee && targetIsAttackingMelee && targetRuntime) {
      this.resolveClash(intentId, actor, target, action, targetRuntime.action, aimDir, report);
      return;
    }

    // 4e. 目标正在读条回血 (tactical_heal) 时被抓窗口打中 -> 立刻打断回血且直接破防！
    if (
      targetRuntime &&
      !targetRuntime.resolved &&
      targetRuntime.action.specialRule?.type === 'heal_recover'
    ) {
      target.state.guard.activeAction = null;
      target.state.guard.recoveryRemaining = 0.55;
      target.state.balance.stability = clamp(target.state.balance.stability - 0.35, 0.1, 1);
      this.emit({
        kind: 'heal_interrupted',
        actorId: actor.id,
        targetId: target.id,
        summary: `✖【打断回血】${actor.name} 识破喘息窗口，以「${action.name}」硬生生打断了 ${target.name} 的战术修复！`,
      });
      this.inflictWound(actor, target, action, report, '强行打断回血窗口命中');
      this.recordIntent(intentId, actor, target, action, aimDir, 'hit_wound', {
        balanceDrop: 0.4,
        freedomDrop: 0.15,
        guardDisplace: 0.65,
        recoveryOpened: 0.55,
        misdirectAdded: 0.2,
        prepStripped: 0,
      });
      return;
    }

    // 4f. 目标正在主动闪避 (`evade_step`) 的结算
    // 关键设计验证：轻平砍被轻松闪开(clean_evaded，零贡献)；重劈迫使仓促后退(forced_evade，脚跟未稳留高贡献！)
    if (targetIsEvading) {
      this.resolveAgainstEvade(intentId, actor, target, action, aimDir, report);
      return;
    }

    // 4f. 常规攻防交锋（格挡 / 受迫硬架 / 空间切穿 / 余波破防 / 谷底收束绝杀）
    this.resolveAttackVsGuard(intentId, actor, target, action, aimDir, report);
  }

  /**
   * 拼刀 (Clash) 结算：力学压制 + 余波增幅 + 败方「预备急闪保命」检查
   */
  private resolveClash(
    intentId: string,
    actor: Combatant,
    target: Combatant,
    actA: ActionPrimitive,
    actB: ActionPrimitive,
    aimDir: Vec2,
    reportA: AttributionReport
  ): void {
    const targetRuntime = target.state.guard.activeAction!;
    targetRuntime.resolved = true;
    const aimDirB = targetRuntime.aimDir;
    const reportB = evaluateAttribution(
      target,
      actor,
      actB,
      this.intentPool,
      this.now,
      angleOf(aimDirB)
    );
    targetRuntime.attribution = reportB;

    const powerA =
      actA.dynamics.impulse *
      actor.weapon.weight *
      actor.derived.impulseMult *
      reportA.effectivePowerMult *
      (0.55 + 0.45 * actor.state.balance.stability);
    const powerB =
      actB.dynamics.impulse *
      target.weapon.weight *
      target.derived.impulseMult *
      reportB.effectivePowerMult *
      (0.55 + 0.45 * target.state.balance.stability);

    const diff = powerA - powerB;
    const intentIdB = `intent_${this.nextIntentSeq++}`;

    if (Math.abs(diff) <= 0.14) {
      // 势均力敌：拼刀打平，火星四溅双微退，同时保留近身复位窗口（枪刃此时可零帧扣扳机破局！）
      this.displaceCombatant(actor, scale(aimDir, -0.35));
      this.displaceCombatant(target, scale(aimDir, 0.35));
      actor.state.guard.recoveryRemaining = Math.max(actor.state.guard.recoveryRemaining, 0.22);
      target.state.guard.recoveryRemaining = Math.max(target.state.guard.recoveryRemaining, 0.28);

      this.emit({
        kind: 'clash_resolved',
        actorId: actor.id,
        targetId: target.id,
        summary: `⚔ 拼刀打平！${actor.name}「${actA.name}」(${powerA.toFixed(2)}) ↔ ${target.name}「${actB.name}」(${powerB.toFixed(2)})，火星四溅`,
      });

      this.recordIntent(intentId, actor, target, actA, aimDir, 'clash_draw', {
        balanceDrop: 0.1,
        freedomDrop: 0,
        guardDisplace: 0.15,
        recoveryOpened: 0.35,
        misdirectAdded: 0,
        prepStripped: 0,
      });
      this.recordIntent(intentIdB, target, actor, actB, aimDirB, 'clash_draw', {
        balanceDrop: 0.1,
        freedomDrop: 0,
        guardDisplace: 0.15,
        recoveryOpened: 0.35,
        misdirectAdded: 0,
        prepStripped: 0,
      });
      return;
    }

    const winner = diff > 0 ? actor : target;
    const loser = diff > 0 ? target : actor;
    const winAct = diff > 0 ? actA : actB;
    const loseAct = diff > 0 ? actB : actA;
    const winReport = diff > 0 ? reportA : reportB;
    const winDir = diff > 0 ? aimDir : aimDirB;

    // 关键：败者立刻检查是否持有「拼刀吃败急闪救场预备 (evade_poise / counter_tempo)」！
    const savePrep = findReactivePrep(loser, 'on_clash_loss');
    if (savePrep) {
      // 消耗该预备，触发借力急闪脱离险境！
      loser.state.cognitive.preparations = loser.state.cognitive.preparations.filter(
        (p) => p.id !== savePrep.id
      );
      this.displaceCombatant(loser, scale(winDir, 1.85));
      loser.state.balance.stability = clamp(loser.state.balance.stability - 0.18, 0.35, 1);
      loser.state.guard.recoveryRemaining = 0.18;

      this.emit({
        kind: 'prep_reactive_save',
        actorId: loser.id,
        targetId: winner.id,
        summary: `⚡【预备救场】${loser.name} 拼刀吃败，但此前留下的「${savePrep.label}」瞬间点亮，借力急闪脱离致命破防！`,
        data: { prepKind: savePrep.kind, winnerId: winner.id },
      });

      this.recordIntent(diff > 0 ? intentId : intentIdB, winner, loser, winAct, winDir, 'clash_win', {
        balanceDrop: 0.18,
        freedomDrop: 0.15,
        guardDisplace: 0.15,
        recoveryOpened: 0.2,
        misdirectAdded: 0,
        prepStripped: 1,
      });
      this.recordIntent(diff > 0 ? intentIdB : intentId, loser, winner, loseAct, scale(winDir, -1), 'clash_loss', emptyShifts());
      return;
    }

    // 败者没有预备：兵器被彻底震偏、门户大开、稳态重创，若胜者带高穿透/余波直接顺势劈中躯体！
    this.displaceCombatant(loser, scale(winDir, 1.15));
    const balanceDrop = clamp(0.45 + Math.abs(diff) * 0.28, 0.4, 0.85);
    loser.state.balance.stability = clamp(loser.state.balance.stability - balanceDrop, 0.05, 1);
    loser.state.balance.forcedRetreatTimer = 1.4;
    loser.state.guard.weaponInPosition = 0.15;
    loser.state.guard.integrity = clamp(loser.state.guard.integrity - 0.55, 0, 1);
    loser.state.guard.recoveryRemaining = 0.65;

    this.emit({
      kind: 'clash_resolved',
      actorId: winner.id,
      targetId: loser.id,
      summary: `⚔【拼刀碾压】${winner.name}「${winAct.name}」彻底震开 ${loser.name}「${loseAct.name}」！${loser.name} 无预备兜底，门户大开！`,
    });

    // 若胜者势能碾压或余波>=2，顺势斩入躯体！
    if (Math.abs(diff) >= 0.45 || winReport.echoTier >= 2) {
      this.inflictWound(winner, loser, winAct, winReport, '拼刀震开兵器后顺势破防斩中');
    }

    this.recordIntent(diff > 0 ? intentId : intentIdB, winner, loser, winAct, winDir, 'clash_win', {
      balanceDrop,
      freedomDrop: 0.25,
      guardDisplace: 0.72,
      recoveryOpened: 0.65,
      misdirectAdded: 0,
      prepStripped: 0,
    });
    this.recordIntent(diff > 0 ? intentIdB : intentId, loser, winner, loseAct, scale(winDir, -1), 'clash_loss', emptyShifts());
  }

  /**
   * 攻击面对“主动闪避中”的目标：
   * - 轻试探/低冲量 → 目标从容闪开 (clean_evaded)，零状态偏移，不给后续招式任何贡献！
   * - 重劈/高冲量/封位技 → 目标虽躲过致命创伤，但被迫仓促后撤 (forced_evade)，脚跟未稳，留高额贡献！
   * - 谷底收束绝杀 (echoTier === 3) 且目标自由度已死 → 避无可避，直接截杀！
   */
  private resolveAgainstEvade(
    intentId: string,
    actor: Combatant,
    target: Combatant,
    action: ActionPrimitive,
    aimDir: Vec2,
    report: AttributionReport
  ): void {
    const freedomBefore = target.state.spatial.freedom;

    // 若已是 3 阶谷底收束且空间自由度极低，闪避亦无路可逃！
    if (report.isConvergenceKill && freedomBefore < 0.48) {
      this.inflictWound(actor, target, action, report, '谷底收束·无路可闪截杀');
      this.recordIntent(intentId, actor, target, action, aimDir, 'hit_wound', {
        balanceDrop: 0.6,
        freedomDrop: 0.4,
        guardDisplace: 0.5,
        recoveryOpened: 0.5,
        misdirectAdded: 0,
        prepStripped: 0,
      });
      return;
    }

    const effectiveImpulse =
      action.dynamics.impulse * actor.derived.impulseMult * report.effectivePowerMult;

    // 关键分水岭：轻平砍（冲量低、无迫退意图）被从容闪开，目标毫发无损、稳态丝毫不乱！
    if (effectiveImpulse < 0.55 && !action.intentTags.includes('force_retreat') && report.echoTier === 0) {
      this.emit({
        kind: 'defense_resolved',
        actorId: actor.id,
        targetId: target.id,
        summary: `${target.name} 从容闪开了 ${actor.name} 的「${action.name}」（脚跟稳固，未留破绽）`,
      });
      this.recordIntent(intentId, actor, target, action, aimDir, 'clean_evaded', emptyShifts());
      return;
    }

    // 重劈/强迫退技迫使对手仓促后撤：躲开了肉身刀锋，但稳态受挫、脚跟未稳！
    const pushDist = clamp(effectiveImpulse * 1.15, 0.55, 1.9);
    this.displaceCombatant(target, scale(aimDir, pushDist));
    this.refreshAllSpatialStates();

    const freedomDrop = Math.max(0, freedomBefore - target.state.spatial.freedom);
    const balanceDrop = clamp(action.pressureProfile.balanceDamage * 0.92, 0.35, 0.75);
    target.state.balance.stability = clamp(target.state.balance.stability - balanceDrop, 0.12, 1);
    target.state.balance.forcedRetreatTimer = Math.max(
      target.state.balance.forcedRetreatTimer,
      action.pressureProfile.forcedRetreatSec ?? 1.4
    );
    target.state.balance.forcedRetreatDir = { ...aimDir };
    target.state.balance.lastShockIntentId = intentId;
    target.state.guard.recoveryRemaining = Math.max(target.state.guard.recoveryRemaining, 0.42);

    this.emit({
      kind: 'defense_resolved',
      actorId: actor.id,
      targetId: target.id,
      summary: `${actor.name}「${action.name}」势沉逼退 ${target.name}！对手虽闪开刃锋但被迫后撤、脚跟未稳 (稳态降至 ${(target.state.balance.stability * 100).toFixed(0)}%)`,
    });

    this.recordIntent(intentId, actor, target, action, aimDir, 'forced_evade', {
      balanceDrop,
      freedomDrop: Math.max(freedomDrop, 0.18),
      guardDisplace: 0.25,
      recoveryOpened: 0.42,
      misdirectAdded: 0,
      prepStripped: 0,
    });
  }

  /**
   * 常规攻防交锋（格挡 / 偏转 / 破防 / 空间切穿 / 余波升格 / 躯体致残）
   */
  private resolveAttackVsGuard(
    intentId: string,
    actor: Combatant,
    target: Combatant,
    action: ActionPrimitive,
    aimDir: Vec2,
    report: AttributionReport
  ): void {
    const aimAngle = angleOf(aimDir);
    const deficits = computeTargetDeficits(actor, target, aimAngle);
    const targetRuntime = target.state.guard.activeAction;
    const isActivelyGuarding =
      targetRuntime !== null &&
      targetRuntime.action.intentTags.includes('guard') &&
      targetRuntime.phase !== 'recovery';

    // 1. 若为带空间切分/力量推冲等作用于目标的共鸣攻击，先检定目标的「形态韧性」
    let resonanceResisted = false;
    let guardBypass = 0;
    if (action.resonanceMeta?.resistedByFormResilience) {
      const { potencyMult } = computeResonanceCostAndPotency(action, actor.resonance);
      const attackFormPower =
        (10 + actor.attributes.intelligence * 0.7 + actor.resonance.comprehension * 1.4) * potencyMult;
      const defendFormPower =
        10 +
        (target.attributes.formResilience + (target.resonance.nativeFormResilienceBonus ?? 0)) * 1.15;

      if (defendFormPower > attackFormPower + 3.5 && target.state.vitality.formIntegrity > 25) {
        resonanceResisted = true;
        target.state.vitality.formIntegrity = Math.max(0, target.state.vitality.formIntegrity - 22);
        this.emit({
          kind: 'resonance_resisted',
          actorId: actor.id,
          targetId: target.id,
          summary: `🛡【形态韧性豁免】${target.name} 凭高形态韧性硬扛了 ${actor.name}「${action.name}」的规则切分！(剩余形态完整度 ${target.state.vitality.formIntegrity})`,
        });
      } else {
        target.state.vitality.formIntegrity = Math.max(0, target.state.vitality.formIntegrity - 18);
        if (action.specialRule?.type === 'spatial_cut_guard') {
          guardBypass = action.specialRule.bypassRatio;
        }
        this.emit({
          kind: 'resonance_cast',
          actorId: actor.id,
          targetId: target.id,
          summary: `✧【信物权能生效】${actor.name}「${action.name}」突破形态韧性，强行介入现实防线！`,
        });
      }
    }

    // 2. 计算防线能否挡下这一击
    // 破防力量 vs 目标防线承压能力
    const guardCoverageFactor = clamp(1 - deficits.guardExposure * 0.85, 0.08, 1.0);
    const activeGuardMult = isActivelyGuarding ? 1.45 : 1.0;
    const stabilityFactor = 0.35 + 0.65 * target.state.balance.stability;
    const defenseScore =
      target.state.guard.integrity *
      guardCoverageFactor *
      activeGuardMult *
      stabilityFactor *
      (1 - guardBypass) *
      (0.75 + target.weapon.weight * 0.25);

    const offenseBreakScore =
      (action.dynamics.impulse * 0.52 +
        action.dynamics.penetration * 0.48 +
        (action.dynamics.guardBreakBias ?? 0) * 0.45) *
      actor.derived.impulseMult *
      report.effectivePowerMult;

    // 若是纯勾拉/推冲等特殊位移规则，应用物理位移
    if (!resonanceResisted && action.specialRule?.type === 'pull_target') {
      this.displaceCombatant(target, scale(aimDir, -action.specialRule.pullDist));
    } else if (!resonanceResisted && action.specialRule?.type === 'force_impulse') {
      this.displaceCombatant(target, scale(aimDir, action.specialRule.pushDist));
    }

    // 判定结果分支：
    // 分支 A：直接撕开防线（谷底收束绝杀 / 余波>=2 破防 / 攻穿防线 / 空间切穿）
    const breaksThrough =
      report.isConvergenceKill ||
      offenseBreakScore > defenseScore * 1.12 ||
      (report.echoTier >= 2 && !isActivelyGuarding) ||
      guardBypass >= 0.7;

    if (breaksThrough) {
      // 检查若非谷底绝杀、且目标有“退势预备”，能否险之又险地化为擦伤/急闪
      const savePrep =
        !report.isConvergenceKill && report.echoTier < 2
          ? findReactivePrep(target, 'on_clash_loss')
          : undefined;
      if (savePrep && target.state.spatial.freedom > 0.45) {
        target.state.cognitive.preparations = target.state.cognitive.preparations.filter(
          (p) => p.id !== savePrep.id
        );
        this.displaceCombatant(target, scale(aimDir, 1.6));
        this.emit({
          kind: 'prep_reactive_save',
          actorId: target.id,
          targetId: actor.id,
          summary: `⚡【预备险避】${target.name} 消耗「${savePrep.label}」，在防线将破瞬间急闪避开致命伤！`,
        });
        this.recordIntent(intentId, actor, target, action, aimDir, 'forced_evade', {
          balanceDrop: 0.25,
          freedomDrop: 0.15,
          guardDisplace: 0.2,
          recoveryOpened: 0.3,
          misdirectAdded: 0,
          prepStripped: 1,
        });
        return;
      }

      // 实质命中躯体！
      const reason = report.isConvergenceKill
        ? '谷底收束绝杀（所有旧招铺垫一齐闪耀，无力回天）'
        : guardBypass >= 0.7
          ? '空间切分直接穿透防线'
          : report.echoTier >= 2
            ? `${report.echoTier}阶旧招余波升格压垮防线`
            : deficits.guardExposure > 0.55
              ? '从防线盲侧/武器失位处切入'
              : '强力撕开防线命中躯体';

      const balDrop = clamp(action.pressureProfile.balanceDamage * report.effectivePowerMult, 0.25, 0.85);
      // Boss 在护盾未过载时具备高霸体稳态，防止多人围攻无限硬直锁死
      const bossPoiseScale =
        target.isBoss && target.state.vitality.shield.overloadedTimer <= 0 ? 0.3 : 1.0;
      target.state.balance.stability = clamp(
        target.state.balance.stability - balDrop * bossPoiseScale,
        0.05,
        1
      );
      target.state.guard.integrity = clamp(
        target.state.guard.integrity - 0.45 * bossPoiseScale,
        0.1,
        1
      );
      if (!target.isBoss || target.state.vitality.shield.overloadedTimer > 0 || report.isConvergenceKill) {
        target.state.guard.recoveryRemaining = Math.max(target.state.guard.recoveryRemaining, 0.55);
      }

      this.inflictWound(actor, target, action, report, reason);

      this.recordIntent(intentId, actor, target, action, aimDir, 'hit_wound', {
        balanceDrop: balDrop,
        freedomDrop: 0.2,
        guardDisplace: 0.55,
        recoveryOpened: 0.55,
        misdirectAdded: 0,
        prepStripped: 0,
      });
      return;
    }

    // 分支 B：受迫硬架（挡住了肉身，但稳态受损 / 防线被逼偏 / 复位窗打开 → 留下极佳铺垫！）
    const isForcedGuard =
      offenseBreakScore >= defenseScore * 0.68 ||
      action.pressureProfile.balanceDamage >= 0.32 ||
      (action.pressureProfile.guardShiftRad ?? 0) >= 0.5 ||
      report.echoTier >= 1;

    if (isForcedGuard) {
      const freedomBefore = target.state.spatial.freedom;
      this.displaceCombatant(target, scale(aimDir, clamp(action.dynamics.impulse * 0.75, 0.2, 1.2)));
      this.refreshAllSpatialStates();
      const freedomDrop = Math.max(0, freedomBefore - target.state.spatial.freedom);

      const balDrop = clamp(action.pressureProfile.balanceDamage * 0.78, 0.18, 0.65);
      const wDisp = clamp(action.pressureProfile.weaponDisplace * 0.75, 0.15, 0.65);
      const bossGuardPoise = target.isBoss && target.state.vitality.shield.overloadedTimer <= 0 ? 0.35 : 1.0;
      const recOpen = clamp(0.28 + action.dynamics.impulse * 0.28, 0.25, 0.6) * bossGuardPoise;

      target.state.balance.stability = clamp(target.state.balance.stability - balDrop * bossGuardPoise, 0.15, 1);
      if (action.pressureProfile.forcedRetreatSec) {
        target.state.balance.forcedRetreatTimer = Math.max(
          target.state.balance.forcedRetreatTimer,
          action.pressureProfile.forcedRetreatSec * 0.8 * bossGuardPoise
        );
        target.state.balance.forcedRetreatDir = { ...aimDir };
      }
      target.state.guard.weaponInPosition = clamp(target.state.guard.weaponInPosition - wDisp * bossGuardPoise, 0.2, 1);
      target.state.guard.integrity = clamp(target.state.guard.integrity - 0.24 * bossGuardPoise, 0.2, 1);
      target.state.guard.recoveryRemaining = Math.max(target.state.guard.recoveryRemaining, recOpen);

      // 逼迫防线转向来袭方向（例如队友长弓一箭逼得目标朝向左侧，立刻把右侧暴露给我方近战！）
      if (action.pressureProfile.guardShiftRad) {
        target.state.guard.guardArcCenter = aimAngle + Math.PI;
        target.state.guard.lastGuardShiftIntentId = intentId;
      }

      this.emit({
        kind: 'defense_resolved',
        actorId: actor.id,
        targetId: target.id,
        summary: `${target.name} 勉强硬架住 ${actor.name} 的「${action.name}」（稳态 ${(target.state.balance.stability * 100).toFixed(0)}%，兵器偏位，复位窗 ${recOpen.toFixed(2)}s）`,
      });

      this.recordIntent(intentId, actor, target, action, aimDir, 'forced_guard', {
        balanceDrop: balDrop,
        freedomDrop: Math.max(freedomDrop, 0.1),
        guardDisplace: clamp(wDisp + (action.pressureProfile.guardShiftRad ? 0.35 : 0), 0, 1),
        recoveryOpened: recOpen,
        misdirectAdded: 0,
        prepStripped: 0,
      });
      return;
    }

    // 分支 C：从容格挡（防守方纹丝不动、零有效偏移，甚至攒下反击预备！）
    this.grantPreparation(
      target,
      'counter_tempo',
      '从容格挡先机',
      `guard_react_${this.nextIntentSeq}`,
      3.0,
      1.0
    );
    this.emit({
      kind: 'defense_resolved',
      actorId: actor.id,
      targetId: target.id,
      summary: `${target.name} 稳稳架住了 ${actor.name} 的「${action.name}」（无劣势，并顺势攒下反击先机）`,
    });
    this.recordIntent(intentId, actor, target, action, aimDir, 'clean_guarded', emptyShifts());
  }

  /**
   * 结算心智虚招 / 智力破链 / 共鸣场域（时间锚定、温度冻域、秩序散势、塑造断墙等）
   */
  private resolveRuleOrZoneAction(
    intentId: string,
    actor: Combatant,
    target: Combatant | null,
    action: ActionPrimitive,
    aimDir: Vec2,
    _report: AttributionReport
  ): void {
    const rule = action.specialRule;
    if (!rule || rule.type === 'none') {
      this.recordIntent(intentId, actor, target, action, aimDir, 'setup_only', emptyShifts());
      return;
    }

    // 1. 魅力虚招威慑
    if (rule.type === 'feint_misdirect' && target) {
      const charismaEdge = actor.derived.feintPotency / Math.max(0.6, target.derived.perceptionAccuracy + 0.35);
      const misdirectGain = clamp(rule.misdirectAmount * charismaEdge, 0.15, 0.85);
      target.state.cognitive.misdirection = clamp(target.state.cognitive.misdirection + misdirectGain, 0, 1);
      let stripped = 0;
      if (rule.stripPrep && target.state.cognitive.preparations.length > 0 && charismaEdge >= 0.85) {
        target.state.cognitive.preparations.shift();
        stripped = 1;
      }
      this.emit({
        kind: 'defense_resolved',
        actorId: actor.id,
        targetId: target.id,
        summary: `${actor.name} 施展「${action.name}」扰乱 ${target.name} 心智（受扰 +${(misdirectGain * 100).toFixed(0)}%${stripped ? '，并骗掉一层预备！' : ''}）`,
      });
      this.recordIntent(intentId, actor, target, action, aimDir, 'rule_applied', {
        balanceDrop: 0.1,
        freedomDrop: 0,
        guardDisplace: 0.2,
        recoveryOpened: 0.15,
        misdirectAdded: misdirectGain,
        prepStripped: stripped,
      });
      return;
    }

    // 2. 无信物智力杀手锏：斩断对手意图链与预备！
    if (rule.type === 'trump_sever_chain' && target) {
      let clearedIntents = 0;
      for (let i = this.intentPool.length - 1; i >= 0 && clearedIntents < rule.clearEnemyIntents; i--) {
        if (this.intentPool[i]!.team === target.team) {
          this.intentPool.splice(i, 1);
          clearedIntents++;
        }
      }
      const clearedPreps = Math.min(rule.clearEnemyPreps, target.state.cognitive.preparations.length);
      target.state.cognitive.preparations.splice(0, clearedPreps);
      target.state.cognitive.chainDisruptedTimer = 3.2;

      this.emit({
        kind: 'trump_triggered',
        actorId: actor.id,
        targetId: target.id,
        summary: `◆【无信物杀手锏】${actor.name}「${action.name}」精准看穿并斩断 ${target.name} ${clearedIntents} 条铺垫意图、剥除 ${clearedPreps} 项预备！`,
      });
      this.recordIntent(intentId, actor, target, action, aimDir, 'rule_applied', {
        balanceDrop: 0.15,
        freedomDrop: 0,
        guardDisplace: 0.35,
        recoveryOpened: 0.35,
        misdirectAdded: 0.45,
        prepStripped: clearedPreps,
      });
      return;
    }

    // 3. 共鸣体系场域/规则（需过目标形态韧性检定，若标记 resistedByFormResilience）
    if (action.resonanceMeta?.resistedByFormResilience && target) {
      const { potencyMult } = computeResonanceCostAndPotency(action, actor.resonance);
      const attackFormPower =
        (10 + actor.attributes.intelligence * 0.7 + actor.resonance.comprehension * 1.4) * potencyMult;
      const defendFormPower =
        10 +
        (target.attributes.formResilience + (target.resonance.nativeFormResilienceBonus ?? 0)) * 1.15;

      if (defendFormPower > attackFormPower + 3.5 && target.state.vitality.formIntegrity > 25) {
        target.state.vitality.formIntegrity = Math.max(0, target.state.vitality.formIntegrity - 20);
        this.emit({
          kind: 'resonance_resisted',
          actorId: actor.id,
          targetId: target.id,
          summary: `🛡【形态韧性豁免】${target.name} 抵抗了 ${actor.name} 的「${action.name}」规则干涉！`,
        });
        this.recordIntent(intentId, actor, target, action, aimDir, 'rule_resisted', emptyShifts());
        return;
      }
    }

    // 4. 各类共鸣法则生效
    if (rule.type === 'time_freeze_intents') {
      for (const node of this.intentPool) {
        if (node.team === actor.team) {
          node.expiresAt += rule.extendSeconds;
        }
      }
      if (target) {
        target.state.guard.recoveryRemaining += rule.slowTargetRecovery;
      }
      this.emit({
        kind: 'resonance_cast',
        actorId: actor.id,
        targetId: target?.id,
        summary: `✧【时间系】${actor.name}「${action.name}」冻结己方旧招意图衰减(+${rule.extendSeconds}s)，并拖慢对手复位！`,
      });
      this.recordIntent(intentId, actor, target, action, aimDir, 'rule_applied', {
        balanceDrop: 0.1,
        freedomDrop: 0,
        guardDisplace: 0.15,
        recoveryOpened: rule.slowTargetRecovery,
        misdirectAdded: 0,
        prepStripped: 0,
      });
    } else if (rule.type === 'temp_chill_zone' && target) {
      this.zones.push({
        id: `zone_${this.nextZoneSeq++}`,
        ownerId: actor.id,
        team: actor.team,
        kind: 'chill',
        pos: { ...target.state.spatial.pos },
        radius: rule.radius,
        remaining: rule.duration,
        slipPenalty: rule.slipPenalty,
      });
      target.state.balance.slipFactor = Math.max(target.state.balance.slipFactor, rule.slipPenalty);
      this.emit({
        kind: 'resonance_cast',
        actorId: actor.id,
        targetId: target.id,
        summary: `✧【温度系】${actor.name}「${action.name}」凝结冻域，${target.name} 脚下打滑稳态受挫！`,
      });
      this.recordIntent(intentId, actor, target, action, aimDir, 'rule_applied', {
        balanceDrop: 0.42,
        freedomDrop: 0.35,
        guardDisplace: 0.1,
        recoveryOpened: 0.2,
        misdirectAdded: 0,
        prepStripped: 0,
      });
    } else if (rule.type === 'em_deflect_metal') {
      actor.state.cognitive.emDeflectTimer = rule.duration;
      if (target) {
        target.state.guard.weaponInPosition = clamp(target.state.guard.weaponInPosition - rule.disruptWeaponPos, 0.2, 1);
      }
      this.emit({
        kind: 'resonance_cast',
        actorId: actor.id,
        targetId: target?.id,
        summary: `✧【电磁系】${actor.name} 展开「${action.name}」，偏转金属弹道并扰动对手持械位置！`,
      });
      this.recordIntent(intentId, actor, target, action, aimDir, 'rule_applied', {
        balanceDrop: 0.1,
        freedomDrop: 0,
        guardDisplace: rule.disruptWeaponPos,
        recoveryOpened: 0.25,
        misdirectAdded: 0,
        prepStripped: 0,
      });
    } else if (rule.type === 'order_scramble' && target) {
      target.state.balance.stability = clamp(target.state.balance.stability - rule.balancePenalty, 0.1, 1);
      const stripped = Math.min(rule.clearPrepCount, target.state.cognitive.preparations.length);
      target.state.cognitive.preparations.splice(0, stripped);
      this.emit({
        kind: 'resonance_cast',
        actorId: actor.id,
        targetId: target.id,
        summary: `✧【秩序系】${actor.name}「${action.name}」打乱 ${target.name} 稳态并崩解 ${stripped} 项预备！`,
      });
      this.recordIntent(intentId, actor, target, action, aimDir, 'rule_applied', {
        balanceDrop: rule.balancePenalty,
        freedomDrop: 0,
        guardDisplace: 0.35,
        recoveryOpened: 0.3,
        misdirectAdded: 0.3,
        prepStripped: stripped,
      });
    } else if (rule.type === 'shaping_wall' && target) {
      // 在目标退路后方凭空造墙，压缩自由度！
      const behindPos = add(target.state.spatial.pos, scale(aimDir, 1.5));
      this.zones.push({
        id: `zone_${this.nextZoneSeq++}`,
        ownerId: actor.id,
        team: actor.team,
        kind: 'wall',
        pos: behindPos,
        radius: rule.radius,
        remaining: rule.duration,
        slipPenalty: 0,
      });
      this.refreshAllSpatialStates();
      this.emit({
        kind: 'resonance_cast',
        actorId: actor.id,
        targetId: target.id,
        summary: `✧【塑造系】${actor.name} 在 ${target.name} 退路上凭空筑起体素断墙，大幅封锁退路！`,
      });
      this.recordIntent(intentId, actor, target, action, aimDir, 'rule_applied', {
        balanceDrop: 0.1,
        freedomDrop: 0.52,
        guardDisplace: 0.1,
        recoveryOpened: 0.15,
        misdirectAdded: 0,
        prepStripped: 0,
      });
    }
  }

  /**
   * 四层防御结算管线的后三层：
   * 第2层：偏转护盾（未过载抵消大量杀伤，消耗至0进入过载宕机窗；超高动量可「力大砖飞」强穿，空间切分可绕过）
   * 第3层：物理护甲（削减穿透不足的杀伤，同时重击/余波逐步剥离护甲完整度）
   * 第4层：血肉生命值与创伤状态（允许受伤、允许回血；破盾破甲后刀砍进肉里造成大额掉血与重伤/致残/毙命）
   */
  private inflictWound(
    attacker: Combatant,
    victim: Combatant,
    action: ActionPrimitive,
    report: AttributionReport,
    reason: string
  ): void {
    const v = victim.state.vitality;
    if (!v.alive) return;

    // 连续距离甜点区效能 μ_w(r) × 力量驾驭比 η × Z轴高打低势能系数
    const hitDist = dist(attacker.state.spatial.pos, victim.state.spatial.pos);
    const sweetEval =
      action.sourceType === 'weapon'
        ? evaluateDistanceEfficiency(hitDist, action.dynamics.reach, attacker.weapon.sweetSpot)
        : { mult: 1.0, zone: 'sweet' as const };
    const handlingMult =
      action.sourceType === 'weapon'
        ? computeHandlingRatio(attacker.attributes.strength, attacker.weapon.requiredStrength)
        : 1.0;
    const zDiff = attacker.state.spatial.z - victim.state.spatial.z;
    const elevationMult = zDiff >= 0.6 ? 1.18 : zDiff <= -0.6 ? 0.88 : 1.0;

    if (action.sourceType === 'weapon' && (sweetEval.zone === 'inner' && sweetEval.mult < 0.7 || sweetEval.zone === 'sweet' && sweetEval.mult >= 1.15)) {
      this.emit({
        kind: 'sweetspot_hit',
        actorId: attacker.id,
        targetId: victim.id,
        summary:
          sweetEval.zone === 'sweet'
            ? `🎯【甜点区命中】${attacker.name}「${action.name}」精准卡在距离 ${hitDist.toFixed(2)}m 甜点区（效能 ×${sweetEval.mult}）！`
            : `〰【内圈钝击】${attacker.name}「${action.name}」距离过近 (${hitDist.toFixed(2)}m)，落入内圈效能骤降 (×${sweetEval.mult})！`,
        data: { hitDist, mult: sweetEval.mult, zone: sweetEval.zone },
      });
    }

    const rawImpact =
      (22 + action.dynamics.penetration * 34 + action.dynamics.impulse * 16) *
      report.effectivePowerMult *
      sweetEval.mult *
      handlingMult *
      elevationMult;
    const bruteForcePower =
      action.dynamics.impulse *
      attacker.weapon.weight *
      attacker.derived.impulseMult *
      handlingMult *
      elevationMult *
      sweetEval.mult *
      report.effectivePowerMult;
    const isSpatialBypass =
      action.specialRule?.type === 'spatial_cut_guard' &&
      action.specialRule.bypassRatio >= 0.7;

    let remainingDamage = rawImpact;
    let reduction = 0;
    let shieldStoppedLethal = false;

    // ==================== 第 2 层：偏转护盾 (Deflection Shield) ====================
    const shield = v.shield;
    const shieldActive = shield.max > 0 && shield.current > 0 && shield.overloadedTimer <= 0;

    if (shieldActive) {
      shield.timeSinceHit = 0;
      const isBruteBypass = bruteForcePower >= shield.bruteBypassThreshold;

      if (isBruteBypass || isSpatialBypass) {
        // 力大砖飞 / 空间切分强行凿穿未过载护盾！
        const shieldChip = Math.min(shield.current, rawImpact * 0.65);
        shield.current = Math.max(0, shield.current - shieldChip);
        remainingDamage = rawImpact * (isSpatialBypass ? 0.85 : 0.72);
        this.emit({
          kind: 'shield_bypassed_brute',
          actorId: attacker.id,
          targetId: victim.id,
          summary: isSpatialBypass
            ? `✧【空间穿盾】${attacker.name}「${action.name}」切分空间直接穿透 ${victim.name} 偏转护盾！(护盾余量 ${shield.current.toFixed(0)}/${shield.max})`
            : `💥【力大砖飞】${attacker.name}「${action.name}」(势能 ${bruteForcePower.toFixed(2)} ≥ 阈值 ${shield.bruteBypassThreshold}) 强行凿穿 ${victim.name} 偏转护盾！(护盾余量 ${shield.current.toFixed(0)}/${shield.max})`,
          data: { bruteForcePower, remainingShield: shield.current },
        });
        if (shield.current <= 0) {
          shield.overloadedTimer = shield.overloadDuration;
          victim.state.balance.stability = clamp(victim.state.balance.stability - 0.35, 0.05, 1);
          victim.state.guard.recoveryRemaining = Math.max(victim.state.guard.recoveryRemaining, 0.65);
          this.emit({
            kind: 'shield_overloaded',
            actorId: attacker.id,
            targetId: victim.id,
            summary: `⚡【偏转护盾过载！】${victim.name} 护盾崩解宕机 ${shield.overloadDuration.toFixed(1)}s，门户大开！`,
          });
        }
      } else {
        // 偏转护盾正常吸收：在过载前抵消绝大部分有效杀伤！重招/高冲击压载护盾效率更高
        const shieldLoad = rawImpact * (0.48 + action.dynamics.impulse * 0.26);
        const absorbed = Math.min(shield.current, shieldLoad);
        shield.current = Math.max(0, shield.current - absorbed);

        if (shield.current <= 0) {
          // 本击正好把护盾压至过载！溢出的部分打入护甲与血肉
          shield.overloadedTimer = shield.overloadDuration;
          victim.state.balance.stability = clamp(victim.state.balance.stability - 0.35, 0.05, 1);
          victim.state.guard.recoveryRemaining = Math.max(victim.state.guard.recoveryRemaining, 0.7);
          remainingDamage = Math.max(rawImpact * 0.32, shieldLoad - absorbed);
          this.emit({
            kind: 'shield_overloaded',
            actorId: attacker.id,
            targetId: victim.id,
            summary: `⚡【偏转护盾过载！】${attacker.name}「${action.name}」彻底压爆 ${victim.name} 的偏转护盾！进入 ${shield.overloadDuration.toFixed(1)}s 破盾易伤窗口！`,
            data: { overloadDuration: shield.overloadDuration },
          });
        } else {
          // 护盾未过载：抵消绝大部分伤害，仅渗透微弱震荡
          remainingDamage = rawImpact * damageMultiplier(shield.reduction);
          shieldStoppedLethal = true;
          this.emit({
            kind: 'shield_absorbed',
            actorId: attacker.id,
            targetId: victim.id,
            summary: `◈【偏转护盾抵消】${victim.name} 护盾偏转了「${action.name}」大部分杀伤（护盾 ${shield.current.toFixed(0)}/${shield.max}，渗透震荡 ${remainingDamage.toFixed(0)}）`,
            data: { shieldCurrent: shield.current, shieldMax: shield.max, bleedThrough: remainingDamage },
          });
        }
      }
    }

    // ==================== 第 3 层：物理护甲 (Armor) ====================
    const armor = v.armor;
    const effectivePen =
      action.dynamics.penetration * report.effectivePowerMult +
      (isSpatialBypass ? 0.8 : 0);
    const armorIntegrityRatio = armor.maxIntegrity > 0 ? armor.integrity / armor.maxIntegrity : 0;
    const effectiveArmor = armor.rating * (0.25 + 0.75 * armorIntegrityRatio);

    if (effectiveArmor > 0.05) {
      // 重击与余波会削损护甲完整度（碎甲进程）
      const armorWear = rawImpact * (0.22 + action.dynamics.impulse * 0.25);
      armor.integrity = Math.max(0, armor.integrity - armorWear);

      if (effectivePen < effectiveArmor + 0.25) {
        const mitigation = clamp((effectiveArmor + 0.25 - effectivePen) * 0.55, 0.08, 0.65);
        const armorPrevented = remainingDamage * (damageMultiplier(reduction) - damageMultiplier(reduction + mitigation));
        reduction += mitigation;
        if (!shieldStoppedLethal && armorPrevented >= 4) {
          this.emit({
            kind: 'armor_mitigated',
            actorId: attacker.id,
            targetId: victim.id,
            summary: `🛡【护甲卸力】${victim.name} 护甲卸去 ${armorPrevented.toFixed(1)} 点伤害（护甲完整度 ${armor.integrity.toFixed(0)}/${armor.maxIntegrity}）`,
          });
        }
      }
    }


    // ==================== 第 4 层：血肉生命与真实创伤 (HP & Wounds) ====================
    // 谷底收束绝杀对常规破盾单位造成毁灭性斩杀；对 Boss 造成阶段性大额重创（需多轮破盾与布局击杀）
    if (!shieldStoppedLethal && report.isConvergenceKill) {
      remainingDamage = victim.isBoss
        ? Math.min(v.maxHp * 0.18, Math.max(remainingDamage * 1.35, v.maxHp * 0.12))
        : Math.max(remainingDamage * 2.1, v.hp);
    } else if (!shieldStoppedLethal && victim.isBoss) {
      remainingDamage = Math.min(remainingDamage, v.maxHp * 0.11);
    }

    const prevRatio = v.hp / v.maxHp;
    const { damage: finalDmg, injury } = resolveBodyDamage(remainingDamage, reduction, victim.derived.scarThreshold, v.scars, victim.derived.constitutionFactor);
    if (injury === 'scar') {
      v.scars++;
      this.emit({ kind: 'scar_inflicted', actorId: attacker.id, targetId: victim.id, summary: `${victim.name} 伤痕 ×${v.scars}` });
      return;
    }
    if (injury === 'tear') {
      v.tearRemaining = TEAR_SECONDS;
      victim.state.balance.stability = Math.max(0, victim.state.balance.stability - TEAR_BALANCE_FRACTION);
      this.emit({ kind: 'scar_torn', actorId: attacker.id, targetId: victim.id, summary: `${victim.name} 伤痕撕裂` });
    }
    if (finalDmg === 0) return;
    if (shieldStoppedLethal && injury !== 'tear') {
      v.hp = Math.max(1, v.hp - finalDmg);
      return;
    }
    v.hp = Math.max(0, v.hp - finalDmg);
    const hpRatio = v.hp / v.maxHp;

    // Boss 阶段转相机制：跌破 65% / 30% 血线时，强制震开近身敌人并重启一层偏转护盾，撑起多阶段史诗 Boss 战！
    if (
      victim.isBoss &&
      v.hp > 0 &&
      ((prevRatio > 0.65 && hpRatio <= 0.65) || (prevRatio > 0.3 && hpRatio <= 0.3))
    ) {
      v.shield.overloadedTimer = 0;
      v.shield.current = Math.round(v.shield.max * 0.85);
      victim.state.balance.stability = 0.9;
      victim.state.guard.recoveryRemaining = 0;
      // 震退周围贴身敌人，强行重置盘面进入下一阶段博弈
      for (const other of this.getAllAlive()) {
        if (other.team !== victim.team && dist(other.state.spatial.pos, victim.state.spatial.pos) < 3.6) {
          const pushDir = normalize(sub(other.state.spatial.pos, victim.state.spatial.pos));
          this.displaceCombatant(other, scale(pushDir, 2.4));
        }
      }
      this.emit({
        kind: 'shield_overloaded',
        actorId: victim.id,
        summary: `🔥【Boss 阶段转相！】${victim.name} 血线跌破 ${(hpRatio * 100).toFixed(0)}%，震退群敌并强制重启偏转护盾 (${v.shield.current}/${v.shield.max})，开启下一阶段博弈！`,
      });
    }
    let severity: Exclude<WoundLevel, 'unscathed'> = 'grazed';
    let region: 'limb' | 'torso' | 'vital' = 'limb';

    if (v.hp <= 0 || (!shieldStoppedLethal && !victim.isBoss && report.isConvergenceKill)) {
      severity = 'lethal';
      region = 'vital';
      v.hp = 0;
    } else if (finalDmg >= v.maxHp * 0.28 || hpRatio <= 0.42 || report.echoTier >= 2) {
      severity = 'crippled';
      region = 'torso';
    } else {
      severity = 'grazed';
      region = 'limb';
    }

    v.wounds.push({
      timestamp: this.now,
      sourceActorId: attacker.id,
      actionName: action.name,
      severity,
      region,
      echoTier: report.echoTier,
      damageDealt: finalDmg,
      note: reason,
    });

    if (severity === 'grazed') {
      v.grazeCount += 1;
      if (v.woundLevel === 'unscathed') v.woundLevel = 'grazed';
    } else if (severity === 'crippled') {
      v.woundLevel = 'crippled';
      victim.state.guard.integrity = clamp(victim.state.guard.integrity - 0.25, 0.15, 0.72);
    } else if (severity === 'lethal') {
      v.woundLevel = 'lethal';
      v.alive = false;
    }

    const sevLabel =
      severity === 'lethal'
        ? '【致命斩杀】'
        : severity === 'crippled'
          ? '【重创见骨】'
          : '【破防受伤】';

    this.emit({
      kind: 'wound_inflicted',
      actorId: attacker.id,
      targetId: victim.id,
      summary: `🩸${sevLabel} ${attacker.name}「${action.name}」实打实伤及 ${victim.name} 血肉 -${finalDmg.toFixed(1)} HP (${v.hp.toFixed(1)}/${v.maxHp})（${reason}）`,
      data: { severity, damage: finalDmg, hp: v.hp, maxHp: v.maxHp, woundLevel: v.woundLevel, echoTier: report.echoTier },
    });

    if (!v.alive) {
      this.emit({
        kind: 'combatant_defeated',
        actorId: attacker.id,
        targetId: victim.id,
        summary: `☠ ${victim.name} 败阵倒地！胜负已分。`,
      });
    }
  }

  // ==========================================================================
  // 内部辅助函数
  // ==========================================================================
  private grantPreparation(
    actor: Combatant,
    kind: Combatant['state']['cognitive']['preparations'][number]['kind'],
    label: string,
    sourceIntentId: string,
    duration: number,
    potency: number,
    reactiveTrigger?: 'on_clash_loss' | 'on_incoming_lethal'
  ): void {
    // 同类预备刷新而非无限堆叠
    actor.state.cognitive.preparations = actor.state.cognitive.preparations.filter(
      (p) => p.kind !== kind
    );
    actor.state.cognitive.preparations.push({
      id: `prep_${this.nextPrepSeq++}`,
      kind,
      label,
      sourceIntentId,
      remaining: duration,
      maxDuration: duration,
      potency: potency + actor.derived.prepSaveBonus * 0.4,
      reactiveTrigger,
    });
    this.emit({
      kind: 'prep_gained',
      actorId: actor.id,
      summary: `${actor.name} 获得预备「${label}」(持续 ${duration.toFixed(1)}s)`,
      data: { kind, label },
    });
  }

  private recordIntent(
    id: string,
    actor: Combatant,
    target: Combatant | null,
    action: ActionPrimitive,
    aimDir: Vec2,
    outcome: IntentNode['outcome'],
    causedShifts: IntentNode['causedShifts']
  ): void {
    const node: IntentNode = {
      id,
      actorId: actor.id,
      team: actor.team,
      actionId: action.id,
      actionName: action.name,
      timestamp: this.now,
      expiresAt: this.now + actor.derived.intentMemorySeconds,
      originPos: { ...actor.state.spatial.pos },
      targetPos: target ? { ...target.state.spatial.pos } : add(actor.state.spatial.pos, scale(aimDir, action.dynamics.reach)),
      aimDir: { ...aimDir },
      delivery: action.delivery,
      domainLayer: action.domainLayer,
      intentTags: [...action.intentTags],
      outcome,
      affectedTargetId: target?.id ?? null,
      causedShifts,
      consumedCount: 0,
    };
    this.intentPool.push(node);
  }

  private displaceCombatant(actor: Combatant, delta: Vec2): void {
    let next = add(actor.state.spatial.pos, delta);
    // 限制在圆形角斗场边界内
    const distCenter = length(next);
    const maxR = this.arenaRadius - 0.45;
    if (distCenter > maxR) {
      next = scale(normalize(next), maxR);
    }
    // 避开完好体素障碍物
    for (const obs of this.obstacles) {
      if (!obs.intact) continue;
      const d = dist(next, obs.pos);
      const minD = obs.radius + 0.45;
      if (d < minD) {
        const pushOut = normalize(sub(next, obs.pos));
        next = add(obs.pos, scale(pushOut, minD));
      }
    }
    actor.state.spatial.pos = next;
  }

  private updateZones(dt: number): void {
    for (const z of this.zones) {
      z.remaining -= dt;
    }
    this.zones = this.zones.filter((z) => z.remaining > 0);
  }

  private updateCombatantTimers(c: Combatant, dt: number): void {
    const s = c.state;
    s.vitality.tearRemaining = Math.max(0, s.vitality.tearRemaining - dt);
    const isCrippled = s.vitality.woundLevel === 'crippled';

    // 稳态自然恢复（脚跟未稳倒计时结束后才加快恢复）
    if (s.balance.forcedRetreatTimer > 0) {
      s.balance.forcedRetreatTimer = Math.max(0, s.balance.forcedRetreatTimer - dt);
      if (s.balance.forcedRetreatTimer === 0) {
        s.balance.forcedRetreatDir = null;
      }
    } else {
      const stabCap = isCrippled ? 0.72 : 1.0;
      s.balance.stability = clamp(s.balance.stability + 0.24 * dt, 0, stabCap);
    }

    // 弱化 Z 轴：短跳滞空结束后平滑落回当前脚下地形高度
    if (s.spatial.airborneTimer > 0) {
      s.spatial.airborneTimer = Math.max(0, s.spatial.airborneTimer - dt);
      if (s.spatial.airborneTimer === 0) {
        s.spatial.z = s.spatial.groundZ;
      }
    } else {
      s.spatial.z = s.spatial.groundZ;
    }

    // 检查是否踩在冻域中
    let slip = 0;
    for (const z of this.zones) {
      if (z.kind === 'chill' && dist(s.spatial.pos, z.pos) <= z.radius) {
        slip = Math.max(slip, z.slipPenalty);
      }
    }
    s.balance.slipFactor = slip;

    // 防线与武器在位自然复位（脚跟未稳期间防线复位大幅变慢！）
    if (s.guard.recoveryRemaining > 0) {
      s.guard.recoveryRemaining = Math.max(0, s.guard.recoveryRemaining - dt);
    } else {
      const guardCap = isCrippled ? 0.7 : 1.0;
      const footingPenalty = s.balance.forcedRetreatTimer > 0 ? 0.2 : 1.0;
      s.guard.integrity = clamp(s.guard.integrity + 0.18 * footingPenalty * dt, 0, guardCap);
      s.guard.weaponInPosition = clamp(s.guard.weaponInPosition + 0.28 * footingPenalty * dt, 0, 1);
    }

    // 预备衰减与认知状态衰减
    for (const p of s.cognitive.preparations) {
      p.remaining -= dt;
    }
    s.cognitive.preparations = s.cognitive.preparations.filter((p) => p.remaining > 0);
    s.cognitive.misdirection = Math.max(0, s.cognitive.misdirection - 0.18 * dt);
    s.cognitive.chainDisruptedTimer = Math.max(0, s.cognitive.chainDisruptedTimer - dt);
    s.cognitive.overclockTimer = Math.max(0, s.cognitive.overclockTimer - dt);
    s.cognitive.amplifyTimer = Math.max(0, s.cognitive.amplifyTimer - dt);
    s.cognitive.emDeflectTimer = Math.max(0, s.cognitive.emDeflectTimer - dt);

    // 技能冷却递减
    for (const key of Object.keys(s.guard.cooldowns)) {
      const rem = (s.guard.cooldowns[key] ?? 0) - dt;
      if (rem <= 0) delete s.guard.cooldowns[key];
      else s.guard.cooldowns[key] = rem;
    }

    // 偏转护盾过载倒计时 & 脱战自动充能
    const shield = s.vitality.shield;
    if (shield.max > 0) {
      shield.timeSinceHit += dt;
      if (shield.overloadedTimer > 0) {
        shield.overloadedTimer = Math.max(0, shield.overloadedTimer - dt);
        if (shield.overloadedTimer === 0) {
          // 过载宕机结束，护盾重启至 65%
          shield.current = Math.round(shield.max * 0.65);
        }
      } else if (shield.timeSinceHit >= shield.regenDelay && shield.current < shield.max) {
        shield.current = Math.min(shield.max, shield.current + shield.regenRate * dt);
      }
    }

    // 精神力缓慢回气
    s.vitality.spirit = clamp(s.vitality.spirit + 2.5 * dt, 0, s.vitality.maxSpirit);
  }

  public refreshAllSpatialStates(): void {
    const alive = this.getAllAlive();
    for (const c of alive) {
      const groundZ = sampleGroundHeight(c.state.spatial.pos, this.platforms);
      c.state.spatial.groundZ = groundZ;
      if (c.state.spatial.airborneTimer <= 0) {
        c.state.spatial.z = groundZ;
      } else {
        c.state.spatial.z = Math.max(c.state.spatial.z, groundZ);
      }
      const { freedom, cornerPressure } = computeSpatialFreedom(
        c,
        alive,
        this.obstacles,
        this.zones,
        this.arenaRadius
      );
      c.state.spatial.freedom = Number(freedom.toFixed(3));
      c.state.spatial.cornerPressure = Number(cornerPressure.toFixed(3));
    }
  }

  private emit(partial: Omit<CombatEvent, 'timestamp'>): void {
    this.events.push({
      timestamp: this.now,
      ...partial,
    });
  }
}

function emptyShifts(): IntentNode['causedShifts'] {
  return {
    balanceDrop: 0,
    freedomDrop: 0,
    guardDisplace: 0,
    recoveryOpened: 0,
    misdirectAdded: 0,
    prepStripped: 0,
  };
}
