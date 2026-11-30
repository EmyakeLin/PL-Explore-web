import { computeTargetDeficits, evaluateAttribution } from './attribution.js';
import {
  angleOf,
  checkSwingObstacleCollision,
  dist,
  length,
  normalize,
  sub,
} from './math.js';
import { ActionPrimitive } from './types.js';
import { CombatWorld } from './world.js';

export interface AIDecision {
  type: 'action' | 'move' | 'wait';
  actionId?: string;
  targetId?: string;
  moveDir?: { x: number; y: number };
  score: number;
  rationale: string;
}

/**
 * 强化学习/梯度势能风格的高手 AI
 *
 * 绝非死板脚本，而是调用与玩家完全相同的「五维态势亏损」与「四通道因果贡献评估器」：
 * 1. 自保评估：若自己正落入对手谷底或对手正在挥重招，优先闪避攒退势预备、格挡或斩断对手链条；
 * 2. 绝杀收敛：一旦发现任意招式可触发 echoTier=3 谷底收束，最高优先级果断落子；
 * 3. 余波兑现与梯度塑形：优先打出能点亮旧招余波、或能大幅砸低对手稳态/封锁自由度的招式；
 * 4. 空间走位：超出射程时主动贴近或拉到理想武器甜点区。
 */
export function decideNextMove(world: CombatWorld, actorId: string): AIDecision {
  const actor = world.getCombatant(actorId);
  if (!actor.state.vitality.alive) {
    return { type: 'wait', score: 0, rationale: '已倒地' };
  }
  if (actor.state.guard.activeAction || actor.state.guard.recoveryRemaining > 0.04) {
    return { type: 'wait', score: 0, rationale: '等待当前动作/复位结束' };
  }

  const enemies = world.getEnemiesOf(actor);
  if (enemies.length === 0) {
    return { type: 'wait', score: 0, rationale: '无存活对手' };
  }

  // 选择最接近（或已最深陷谷底）的优先目标
  enemies.sort((a, b) => {
    const da = dist(actor.state.spatial.pos, a.state.spatial.pos);
    const db = dist(actor.state.spatial.pos, b.state.spatial.pos);
    return da - db;
  });
  const target = enemies[0]!;
  const distance = dist(actor.state.spatial.pos, target.state.spatial.pos);
  const toTarget = normalize(sub(target.state.spatial.pos, actor.state.spatial.pos));
  const aimAngle = angleOf(toTarget);

  const selfDanger = computeTargetDeficits(target, actor);
  const enemyIncoming =
    target.state.guard.activeAction !== null &&
    target.state.guard.activeAction.phase === 'startup' &&
    target.state.guard.activeAction.action.dynamics.penetration > 0.35;

  const candidates = world.getAvailableActions(actor.id);
  let bestAction: { action: ActionPrimitive; score: number; rationale: string } | null = null;

  for (const action of candidates) {
    if (!world.canIssueAction(actor, action).ok) continue;

    // 换弹优先级
    if (action.reloadsAmmo) {
      if (actor.state.guard.ammo === 0) {
        return {
          type: 'action',
          actionId: action.id,
          targetId: target.id,
          score: 95,
          rationale: '弹药耗尽，滑步换弹',
        };
      }
      continue;
    }

    const report = evaluateAttribution(
      actor,
      target,
      action,
      world.intentPool,
      world.now,
      aimAngle
    );

    let score = 0;
    const reasons: string[] = [];

    // 射程检查（含前冲位移）
    const effectiveReach =
      action.dynamics.reach + (action.movement?.lungeDist ?? 0) + 0.35;
    const minReach = action.dynamics.minReach ?? 0;
    const isAttack =
      action.delivery !== 'self_shift' &&
      action.delivery !== 'mental_signal' &&
      action.delivery !== 'zone';

    if (isAttack && (distance > effectiveReach || distance < minReach - 0.25)) {
      continue;
    }

    // 窄地弹刀避险：AI 预判到宽弧挥砍会撞柱弹刀时，大幅降低该招评分，改用直刺或先换位！
    if (
      (action.delivery === 'melee_arc' ||
        action.delivery === 'melee_slam' ||
        action.delivery === 'melee_hook') &&
      action.dynamics.arcRad >= 0.85
    ) {
      const clankCheck = checkSwingObstacleCollision(
        actor.state.spatial.pos,
        aimAngle,
        action.dynamics.reach,
        action.dynamics.arcRad,
        distance,
        world.obstacles,
        world.arenaRadius
      );
      if (clankCheck.clanked) {
        continue;
      }
    }

    // 若对手正在出低位横扫，短跳腾空可完美越斩并夺高打低优势！
    const enemyLowSweep =
      enemyIncoming &&
      target.state.guard.activeAction?.action.verticalPlane === 'low';
    if (action.id === 'short_hop' && enemyLowSweep) {
      score += 95;
      reasons.push('短跳腾空躲过低位横扫');
    }

    // 弧线侧切绕防线盲区：当对手正面防线稳固且自己在近中距时，主动侧切！
    if (action.id === 'flank_step' && distance <= 3.6 && target.state.guard.integrity > 0.72) {
      score += 44;
      reasons.push('弧线侧切绕向防线盲侧');
    }

    const enemyHealing =
      target.state.guard.activeAction !== null &&
      target.state.guard.activeAction.action.specialRule?.type === 'heal_recover';

    // 0. 发现对手正在读条回血 -> 最高优先级抓窗口打断！
    if (enemyHealing && isAttack) {
      score += 110 + action.dynamics.initiative * 30;
      reasons.push('抓窗口打断对手回血！');
    }

    // 0.5 自身已受伤且有喘息空间 -> 择机战术回血
    if (action.specialRule?.type === 'heal_recover') {
      const hpRatio = actor.state.vitality.hp / actor.state.vitality.maxHp;
      if (hpRatio < 0.58 && !enemyIncoming && (distance > 3.0 || selfDanger.hasReactivePrep)) {
        score += 92 + (1 - hpRatio) * 40;
        reasons.push('伤势过重，抓住安全距离战术修复');
      } else {
        continue;
      }
    }

    // 1. 最高优先级：发现谷底收束绝杀！
    if (report.isConvergenceKill) {
      score += 140 + report.totalContribution * 25;
      reasons.push(`谷底收束绝杀(死局度${(report.valleyScore * 100).toFixed(0)}%)`);
    }

    // 2. 余波升格兑现奖励
    if (report.echoTier === 2) {
      score += 82 + report.totalContribution * 20;
      reasons.push(`2阶余波破防(贡献${report.totalContribution})`);
    } else if (report.echoTier === 1) {
      score += 48 + report.totalContribution * 18;
      reasons.push(`1阶余波衔接(贡献${report.totalContribution})`);
    }

    // 3. 铺垫塑形奖励（对稳固对手砸稳态、收鞘蓄压、留预备、共鸣改盘）
    if (action.pressureProfile.balanceDamage >= 0.45 && target.state.balance.stability > 0.65) {
      score += 42;
      reasons.push('重压砸碎稳态铺垫');
    }
    if (action.prepProduces && action.prepProduces.length > 0) {
      const alreadyHas = actor.state.cognitive.preparations.some(
        (p) => p.kind === action.prepProduces![0]!.kind
      );
      if (!alreadyHas) {
        score += action.intentTags.includes('setup_prep') ? 34 : 22;
        reasons.push(`积攒预备「${action.prepProduces[0]!.label}」`);
      }
    }
    if (action.sourceType === 'resonance' && distance <= action.dynamics.reach + 0.6) {
      score += 36;
      reasons.push('共鸣改写态势');
    }
    if (action.sourceType === 'trump') {
      const enemyIntents = world.intentPool.filter((n) => n.team === target.team).length;
      if (action.specialRule?.type === 'trump_sever_chain' && (enemyIntents >= 2 || target.state.cognitive.preparations.length >= 1)) {
        score += 76;
        reasons.push('无信物智力斩链破局');
      } else if (action.specialRule?.type === 'trump_overclock' && actor.state.cognitive.overclockTimer <= 0) {
        score += 64;
        reasons.push('启动凡人极境超频');
      }
    }

    // 4. 危急防守/攒退势预备评估
    if (enemyIncoming || selfDanger.valleyScore > 0.42) {
      if (action.intentTags.includes('evade') && !selfDanger.hasReactivePrep) {
        score += 72 + selfDanger.valleyScore * 35;
        reasons.push('危机闪避并攒退势预备');
      }
      if (action.intentTags.includes('guard')) {
        score += 58 + selfDanger.valleyScore * 20;
        reasons.push('稳健格挡争反击先机');
      }
    }

    // 5. 惩罚无贡献、无铺垫的无效平砍
    if (report.role === 'wasted') {
      score -= 12;
      reasons.push('低收益平砍');
    }

    // 略微加入一点角色智力噪声（高智力越接近最优梯度）
    const noiseAmp = Math.max(1, 14 - actor.attributes.intelligence * 0.65);
    score += (((world.now * 137.5 + action.id.length * 19) % 10) / 10) * noiseAmp;

    if (!bestAction || score > bestAction.score) {
      bestAction = {
        action,
        score,
        rationale: reasons.join(' + ') || '常规试探',
      };
    }
  }

  // 二维空间走位：不再只是一维前进/后退，支持弧线绕侧、脱离远程贴脸压制、以及抢占附近高台！
  if (!bestAction || bestAction.score < 18) {
    // 1. 远程被贴进 1.8m 贴身压制区 -> 优先沿斜后切线脱离
    if (actor.weapon.sweetSpot.rangedClosePenalty && distance < 1.85) {
      const evadeDir = normalize({ x: -toTarget.x - toTarget.y * 0.55, y: -toTarget.y + toTarget.x * 0.55 });
      return {
        type: 'move',
        moveDir: evadeDir,
        targetId: target.id,
        score: 36,
        rationale: '脱离远程贴身压制区',
      };
    }

    // 2. 若附近存在高台且自身未在高台上，优先登高抢占高打低优势
    for (const p of world.platforms) {
      const dPlat = dist(actor.state.spatial.pos, p.pos);
      if (actor.state.spatial.z < p.height - 0.2 && dPlat <= 4.5 && dPlat > p.radius * 0.7) {
        return {
          type: 'move',
          moveDir: normalize(sub(p.pos, actor.state.spatial.pos)),
          targetId: target.id,
          score: 32,
          rationale: `抢占高台「${p.label}」夺高打低势能`,
        };
      }
    }

    const idealDist =
      actor.weapon.category === 'ranged'
        ? 6.2
        : actor.weapon.id === 'scythe'
          ? 2.65
          : 1.85;
    if (distance > idealDist + 0.3) {
      // 贴近时带轻微弧线切角，顺带把目标往墙角赶
      const perp = { x: -toTarget.y, y: toTarget.x };
      const blendDir = normalize({
        x: toTarget.x + perp.x * 0.32,
        y: toTarget.y + perp.y * 0.32,
      });
      return {
        type: 'move',
        moveDir: blendDir,
        targetId: target.id,
        score: 25,
        rationale: `弧线切角拉近至甜点区 (${distance.toFixed(1)}m → ${idealDist}m)`,
      };
    } else if (distance < idealDist - 0.65) {
      // 撤距时优先往场地中心或开阔方向微退，避免自困墙角
      const toCenter = normalize({ x: -actor.state.spatial.pos.x, y: -actor.state.spatial.pos.y });
      const backDir =
        length(actor.state.spatial.pos) > world.arenaRadius * 0.65
          ? normalize({ x: -toTarget.x + toCenter.x * 0.6, y: -toTarget.y + toCenter.y * 0.6 })
          : { x: -toTarget.x, y: -toTarget.y };
      return {
        type: 'move',
        moveDir: backDir,
        targetId: target.id,
        score: 25,
        rationale: `拉开至武器甜点区 (${distance.toFixed(1)}m → ${idealDist}m)`,
      };
    }
  }

  if (bestAction) {
    return {
      type: 'action',
      actionId: bestAction.action.id,
      targetId: target.id,
      score: bestAction.score,
      rationale: bestAction.rationale,
    };
  }

  return { type: 'wait', score: 0, rationale: '观察对手态势' };
}

/** 运行一步 AI 驱动仿真（可同时驱动任意多方 1v1 / 2v2 / 混战） */
export function stepAIWorld(world: CombatWorld, dt = 0.05): void {
  const alive = world.getAllAlive();
  for (const c of alive) {
    if (c.state.guard.activeAction || c.state.guard.recoveryRemaining > 0.04) continue;
    const decision = decideNextMove(world, c.id);
    if (decision.type === 'action' && decision.actionId) {
      world.issueAction(c.id, decision.actionId, decision.targetId ?? null);
    } else if (decision.type === 'move' && decision.moveDir) {
      world.moveActor(c.id, decision.moveDir, dt);
    }
  }
  world.step(dt);
}
