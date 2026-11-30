import { absAngleDiff, angleOf, clamp, dirFromAngle, dot, sub } from './math.js';
import {
  ActionPrimitive,
  ActionRoleClass,
  AttributionReport,
  CausalLink,
  Combatant,
  IntentNode,
  PreparationInstance,
} from './types.js';

export interface TargetDeficitSnapshot {
  balanceDeficit: number;
  freedomDeficit: number;
  guardExposure: number;
  recoveryWindow: number;
  prepAbsence: number;
  cognitiveDisrupt: number;
  hasReactivePrep: boolean;
  /** 目标当前“最低谷底”深度 [0, 1]（越高表示越无路可逃、无招可架） */
  valleyScore: number;
}

/**
 * 计算目标在面对来自 actor 的某一进攻方向时，五维态势的实时亏损快照与“谷底深度”。
 * 底层完全透明且通用，不依赖任何特定武器。
 */
export function computeTargetDeficits(
  actor: Combatant,
  target: Combatant,
  incomingAngle?: number
): TargetDeficitSnapshot {
  const s = target.state;

  // 1. 力学稳态亏损：稳态越低、或正处于被迫后退脚跟未稳、或脚下打滑，亏损越高
  const forcedRetreatBoost = s.balance.forcedRetreatTimer > 0 ? 0.28 : 0;
  const balanceDeficit = clamp(
    (1 - s.balance.stability) + forcedRetreatBoost + s.balance.slipFactor * 0.35,
    0,
    1.2
  );

  // 2. 空间自由度亏损：贴角/被障碍或敌方围堵压缩退路
  const freedomDeficit = clamp(1 - s.spatial.freedom, 0, 1);

  // 3. 防线暴露度：来袭角度是否落在目标防线扇角之外 + 武器是否在位 + 防线完整度
  const attackDir =
    incomingAngle !== undefined
      ? incomingAngle
      : angleOf(sub(target.state.spatial.pos, actor.state.spatial.pos));
  // 目标需要面向来袭方向的反方向才能格挡
  const angleTargetNeedsToFace = attackDir + Math.PI;
  const angleError = absAngleDiff(s.guard.guardArcCenter, angleTargetNeedsToFace);
  const outsideArc =
    angleError > s.guard.guardArcHalf
      ? clamp((angleError - s.guard.guardArcHalf) / (Math.PI * 0.65), 0.35, 1.0)
      : 0;
  const weaponDisplacement = 1 - s.guard.weaponInPosition;
  const integrityLoss = 1 - s.guard.integrity;
  const guardExposure = clamp(
    outsideArc * 0.62 + weaponDisplacement * 0.55 + integrityLoss * 0.38,
    0,
    1.2
  );

  // 4. 动作复位窗口未闭（即使招式完全集中在同一点，也能精准量化节奏压迫）
  const recoveryWindow = clamp(s.guard.recoveryRemaining / 0.6, 0, 1.15);

  // 5. 保命预备缺失（如闪避退势 evade_poise 或稳健反击预备）
  const hasReactivePrep = s.cognitive.preparations.some(
    (p) => p.remaining > 0 && p.reactiveTrigger !== undefined
  );
  const prepAbsence = hasReactivePrep ? 0.15 : 1.0;

  // 6. 认知受扰（中虚招/威慑）
  const cognitiveDisrupt = clamp(s.cognitive.misdirection, 0, 1);

  // ========================================================================
  // 谷底深度 (Valley Score) — 评估对手所有可行应对方式的“最小存活代价”
  // 若闪避路已死 且 格挡/拼刀防线已崩 且 无保命预备兜底，则最低谷底成型！
  // ========================================================================
  const evadeFailureRisk = clamp(
    freedomDeficit * 0.68 +
      balanceDeficit * 0.62 +
      recoveryWindow * 0.25 +
      cognitiveDisrupt * 0.18,
    0,
    1
  );
  const guardFailureRisk = clamp(
    guardExposure * 0.68 +
      balanceDeficit * 0.52 +
      recoveryWindow * 0.3 +
      cognitiveDisrupt * 0.42,
    0,
    1
  );
  // 对手总是倾向选对自己最有利的那一条活路，因此取两者较小值作为“最易脱身路径的受阻度”
  const bestEscapeBlocked = Math.min(evadeFailureRisk, guardFailureRisk);
  const avgPressure = (evadeFailureRisk + guardFailureRisk) * 0.5;
  let valleyScore = bestEscapeBlocked * 0.68 + avgPressure * 0.32;

  // 拥有保命预备（如刚闪避留下的退势预备）能极大降低落入必死谷底的风险
  if (hasReactivePrep) {
    valleyScore *= 0.52;
  }
  // 偏转护盾尚未过载且余量充裕时，难以一步落入必死谷底（需先打至过载或力大砖飞强穿）
  const shieldActive = s.vitality.shield.max > 0 && s.vitality.shield.current > 0 && s.vitality.shield.overloadedTimer <= 0;
  if (shieldActive) {
    const shieldRatio = s.vitality.shield.current / s.vitality.shield.max;
    valleyScore *= 1 - shieldRatio * 0.35;
  } else if (s.vitality.shield.overloadedTimer > 0) {
    // 护盾过载窗口期，极易被推进谷底收束！
    valleyScore = clamp(valleyScore + 0.18, 0, 1);
  }
  // 若目标已身受重创致残，容错大幅崩塌，更容易跌入死谷
  if (s.vitality.woundLevel === 'crippled') {
    valleyScore = clamp(valleyScore + 0.26, 0, 1);
  } else if (s.vitality.woundLevel === 'grazed') {
    valleyScore = clamp(valleyScore + 0.08, 0, 1);
  }

  return {
    balanceDeficit,
    freedomDeficit,
    guardExposure,
    recoveryWindow,
    prepAbsence,
    cognitiveDisrupt,
    hasReactivePrep,
    valleyScore: clamp(valleyScore, 0, 1),
  };
}

/**
 * 四通道通用因果贡献评估器 (Credit Assignment Engine)
 *
 * 评估对于“当前招式 action”而言，场上所有近期未消散的同阵营历史意图（含队友！）
 * 到底产生了多少真实贡献，并判定本招属于：无效挥砍 / 铺垫 / 承前启后 / 余波兑现 / 谷底收束绝杀。
 */
export function evaluateAttribution(
  actor: Combatant,
  target: Combatant | null,
  action: ActionPrimitive,
  intentPool: IntentNode[],
  now: number,
  aimAngle?: number
): AttributionReport {
  const links: CausalLink[] = [];
  const consumedPrepIds: string[] = [];

  // 若处于被无信物智力破链干扰的状态，历史因果链接效率大减
  const chainEfficiency = actor.state.cognitive.chainDisruptedTimer > 0 ? 0.25 : 1.0;
  // 控制系“变化累积增幅”可强化旧招贡献
  const amplifyBonus = actor.state.cognitive.amplifyTimer > 0 ? 1.35 : 1.0;

  const deficits = target ? computeTargetDeficits(actor, target, aimAngle) : null;

  // 筛选可追溯的近期有效同阵营意图（按智力上限截断，越新优先）
  const eligibleIntents = intentPool
    .filter((node) => {
      if (node.team !== actor.team) return false;
      if (now > node.expiresAt) return false;
      // 跨队友配合要求该意图确实作用于当前目标（或属于自己发出的铺垫）
      if (node.actorId !== actor.id) {
        if (!target || node.affectedTargetId !== target.id) return false;
      }
      return true;
    })
    .slice(-actor.derived.maxIntentNodes);

  // ========================================================================
  // 通道 ①：态变利用 (State-Shift Exploitation)
  // 旧招真实压低了目标某维态势 × 新招对该维度的敏感度
  // 若旧招被轻松闪开/架住，causedShifts 全为 0，自然贡献 = 0！
  // 反刷分多样化法则：同一发动者的同名招式只保留贡献最高的一条，防止复读同一招刷满余波！
  // ========================================================================
  const isPayoffCapable =
    action.delivery !== 'self_shift' && action.delivery !== 'mental_signal';

  if (target && deficits && isPayoffCapable) {
    const bestShiftBySourceKey = new Map<string, CausalLink>();
    const bestTempoBySourceKey = new Map<string, CausalLink>();

    for (const node of eligibleIntents) {
      if (node.affectedTargetId !== target.id) continue;
      // 同招式自循环降权（鼓励多招有机铺垫，而非复读机）
      const selfRepeatScale = node.actionId === action.id ? 0.25 : 1.0;
      const age = Math.max(0, now - node.timestamp);
      const life = Math.max(0.5, node.expiresAt - node.timestamp);
      const recency = clamp(1 - (age / life) * 0.45, 0.45, 1.0);
      const reuseDecay = 1 / (1 + node.consumedCount * 0.85);

      const s = node.causedShifts;
      const sens = action.sensitivity;

      // 空间向量方向匹配：检查当前截击方向是否顺应了旧招迫退的失衡惯性线！
      // 顺势追击/压向墙体得 1.0~1.22 加成；垂直侧切 0.85；反向背离衰减至 0.40！
      let dirAlignment = 1.0;
      if (aimAngle !== undefined && (s.balanceDrop > 0.1 || s.freedomDrop > 0.1)) {
        const currentDir = dirFromAngle(aimAngle);
        const refDir = target.state.balance.forcedRetreatDir ?? node.aimDir;
        const alignDot = dot(currentDir, refDir);
        if (node.actorId !== actor.id) {
          // 队友跨方位夹击（垂直或对角切盲侧）本身就是优势几何，不惩罚夹角
          dirAlignment = alignDot >= -0.35 ? 1.12 : 0.92;
        } else if (alignDot >= 0.35) {
          dirAlignment = 1.0 + (alignDot - 0.35) * 0.34; // 最高 ~1.22
        } else if (alignDot >= -0.25) {
          dirAlignment = 0.85;
        } else {
          dirAlignment = 0.4; // 几何方向与旧招迫退惯性背离，大幅衰减贡献
        }
      }

      const balanceTerm =
        s.balanceDrop *
        sens.balanceDeficit *
        (0.45 + 0.55 * clamp(deficits.balanceDeficit, 0, 1)) *
        dirAlignment;
      const freedomTerm =
        s.freedomDrop *
        sens.freedomDeficit *
        (0.45 + 0.55 * clamp(deficits.freedomDeficit, 0, 1)) *
        dirAlignment;
      const guardTerm =
        s.guardDisplace * sens.guardExposure * (0.45 + 0.55 * clamp(deficits.guardExposure, 0, 1));
      const misdirectTerm = s.misdirectAdded * sens.cognitiveDisrupt;
      const stripTerm = s.prepStripped * sens.prepAbsence * 0.55;

      const rawShiftWeight =
        (balanceTerm + freedomTerm + guardTerm + misdirectTerm + stripTerm) *
        recency *
        reuseDecay *
        selfRepeatScale *
        chainEfficiency *
        amplifyBonus;

      const dedupKey = `${node.actorId}:${node.actionId}`;
      if (rawShiftWeight >= 0.14) {
        const reasons: string[] = [];
        if (balanceTerm >= 0.1) reasons.push('借势稳态受损');
        if (freedomTerm >= 0.1) reasons.push('借势退路受封');
        if (guardTerm >= 0.1) reasons.push('借势防线偏斜');
        if (misdirectTerm >= 0.08) reasons.push('借势虚招受扰');
        if (stripTerm >= 0.08) reasons.push('借势预备被剥');

        const candidate: CausalLink = {
          sourceIntentId: node.id,
          sourceActorId: node.actorId,
          sourceActionName: node.actionName,
          isAllyContribution: node.actorId !== actor.id,
          channel: 'state_shift',
          weight: Number(rawShiftWeight.toFixed(3)),
          reason: reasons.join(' / ') || '态势偏移延续',
        };
        const prev = bestShiftBySourceKey.get(dedupKey);
        if (!prev || candidate.weight > prev.weight) {
          bestShiftBySourceKey.set(dedupKey, candidate);
        }
      }

      // ====================================================================
      // 通道 ③：窗口压缩 (Tempo Compression) — 即使招式集中在同一点也高贡献！
      // 旧招打开/占用了目标复位窗口，且新招在窗口未闭时贴脸或跨维切入
      // ====================================================================
      if (s.recoveryOpened > 0.08 && deficits.recoveryWindow > 0.22 && age <= 1.35) {
        const crossLayerBonus =
          node.delivery !== action.delivery || node.domainLayer !== action.domainLayer ? 1.25 : 1.0;
        const tempoWeight =
          s.recoveryOpened *
          action.sensitivity.recoveryWindow *
          clamp(deficits.recoveryWindow, 0, 1) *
          crossLayerBonus *
          recency *
          reuseDecay *
          selfRepeatScale *
          chainEfficiency *
          amplifyBonus;

        if (tempoWeight >= 0.16) {
          const candidate: CausalLink = {
            sourceIntentId: node.id,
            sourceActorId: node.actorId,
            sourceActionName: node.actionName,
            isAllyContribution: node.actorId !== actor.id,
            channel: 'tempo_compress',
            weight: Number(tempoWeight.toFixed(3)),
            reason:
              crossLayerBonus > 1
                ? '同点跨形态压缩复位窗'
                : '紧逼复位未闭窗口',
          };
          const prev = bestTempoBySourceKey.get(dedupKey);
          if (!prev || candidate.weight > prev.weight) {
            bestTempoBySourceKey.set(dedupKey, candidate);
          }
        }
      }
    }

    links.push(...bestShiftBySourceKey.values(), ...bestTempoBySourceKey.values());
  }

  // ========================================================================
  // 通道 ②：条件与预备兑现 (Preparation Fulfillment)
  // ========================================================================
  if (action.prepConsumes && action.prepConsumes.length > 0) {
    for (const rule of action.prepConsumes) {
      const matched = actor.state.cognitive.preparations.find(
        (p) => p.kind === rule.kind && p.remaining > 0
      );
      if (matched) {
        consumedPrepIds.push(matched.id);
        const prepWeight = rule.contributionBonus * matched.potency * amplifyBonus;
        links.push({
          sourceIntentId: matched.sourceIntentId,
          sourceActorId: actor.id,
          sourceActionName: matched.label,
          isAllyContribution: false,
          channel: 'prep_fulfill',
          weight: Number(prepWeight.toFixed(3)),
          reason: `兑现预备「${matched.label}」`,
        });
      }
    }
  }

  const totalContribution = Number(
    links.reduce((acc, l) => acc + l.weight, 0).toFixed(3)
  );
  const valleyScore = deficits ? Number(deficits.valleyScore.toFixed(3)) : 0;

  // ========================================================================
  // 通道 ④：多维死局收敛 (Convergence —— 最低谷底成型！)
  // 需满足：这是具备实质杀伤/穿透的收束招式 + 谷底已成型 + 存在多维/高额旧招铺垫
  // ========================================================================
  const isLethalCapableAction =
    action.dynamics.penetration >= 0.45 &&
    action.delivery !== 'self_shift' &&
    action.delivery !== 'mental_signal';

  const uniqueSources = new Set(links.map((l) => l.sourceIntentId)).size;
  const isConvergenceKill =
    Boolean(target) &&
    isLethalCapableAction &&
    ((valleyScore >= 0.6 && totalContribution >= 0.78) ||
      (valleyScore >= 0.74 && totalContribution >= 0.48 && uniqueSources >= 1));

  if (isConvergenceKill && target) {
    links.push({
      sourceIntentId: 'valley_convergence',
      sourceActorId: actor.id,
      sourceActionName: '全局势能收敛',
      isAllyContribution: false,
      channel: 'convergence',
      weight: Number((valleyScore * 0.8).toFixed(3)),
      reason: `谷底成型（死局度 ${(valleyScore * 100).toFixed(0)}%），旧招意图一齐闪耀收束`,
    });
  }

  // 评定余波升格等级
  let echoTier: 0 | 1 | 2 | 3 = 0;
  if (isConvergenceKill) {
    echoTier = 3;
  } else if (totalContribution >= 0.68) {
    echoTier = 2;
  } else if (totalContribution >= 0.28) {
    echoTier = 1;
  }

  // 评定这一招在全局算路中的角色定位（铺垫 / 承前启后 / 余波兑现 / 绝杀 / 无效）
  const isSetupMove =
    (action.prepProduces && action.prepProduces.length > 0) ||
    action.pressureProfile.balanceDamage >= 0.35 ||
    (action.pressureProfile.guardShiftRad ?? 0) >= 0.5 ||
    action.intentTags.includes('setup_prep') ||
    action.intentTags.includes('force_retreat') ||
    action.intentTags.includes('feint') ||
    action.intentTags.includes('alter_rule');

  let role: ActionRoleClass = 'wasted';
  if (echoTier === 3) {
    role = 'convergence_finisher';
  } else if (echoTier === 2) {
    role = 'payoff';
  } else if (echoTier === 1) {
    role = isSetupMove ? 'bridge' : 'payoff';
  } else if (isSetupMove) {
    role = 'setup';
  } else {
    role = 'wasted';
  }

  // 贡献度转化为实质增幅倍率
  let effectivePowerMult = 1.0;
  if (echoTier === 3) {
    effectivePowerMult = 1.85 + Math.min(0.65, totalContribution * 0.25);
  } else if (echoTier === 2) {
    effectivePowerMult = 1.42 + Math.min(0.35, (totalContribution - 0.68) * 0.35);
  } else if (echoTier === 1) {
    effectivePowerMult = 1.18 + Math.min(0.2, (totalContribution - 0.28) * 0.45);
  }

  return {
    actorId: actor.id,
    targetId: target?.id ?? null,
    actionId: action.id,
    actionName: action.name,
    timestamp: now,
    links,
    totalContribution,
    echoTier,
    valleyScore,
    isConvergenceKill,
    role,
    effectivePowerMult: Number(effectivePowerMult.toFixed(3)),
    consumedPrepIds,
  };
}

/**
 * 检查角色是否持有可被动触发救场的预备（如刚闪避获得的“退势预备”，在拼刀吃败时自动急闪保命）
 */
export function findReactivePrep(
  combatant: Combatant,
  trigger: 'on_clash_loss' | 'on_incoming_lethal'
): PreparationInstance | undefined {
  return combatant.state.cognitive.preparations.find(
    (p) => p.remaining > 0 && p.reactiveTrigger === trigger
  );
}
