import {
  AbstractObstacle,
  Combatant,
  ElevationPlatform,
  HazardZone,
  SweetSpotProfile,
  Vec2,
} from './types.js';

export const TWO_PI = Math.PI * 2;

export function vec2(x: number, y: number): Vec2 {
  return { x, y };
}

export function add(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function sub(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y };
}

export function scale(v: Vec2, s: number): Vec2 {
  return { x: v.x * s, y: v.y * s };
}

export function length(v: Vec2): number {
  return Math.hypot(v.x, v.y);
}

export function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function normalize(v: Vec2): Vec2 {
  const len = Math.hypot(v.x, v.y);
  if (len < 1e-6) return { x: 1, y: 0 };
  return { x: v.x / len, y: v.y / len };
}

export function dot(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y;
}

export function angleOf(v: Vec2): number {
  return Math.atan2(v.y, v.x);
}

export function dirFromAngle(rad: number): Vec2 {
  return { x: Math.cos(rad), y: Math.sin(rad) };
}

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/** 归一化角度差到 [-PI, PI] */
export function angleDiff(a: number, b: number): number {
  let d = (a - b) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  if (d < -Math.PI) d += TWO_PI;
  return d;
}

export function absAngleDiff(a: number, b: number): number {
  return Math.abs(angleDiff(a, b));
}

/** 判断目标点是否在攻击者的距离与扇角覆盖内 */
export function isWithinSector(
  origin: Vec2,
  aimAngle: number,
  targetPos: Vec2,
  minReach: number,
  maxReach: number,
  arcRad: number,
  targetBodyRadius = 0.45
): boolean {
  const d = dist(origin, targetPos);
  if (d > maxReach + targetBodyRadius) return false;
  if (d < Math.max(0, minReach - targetBodyRadius)) return false;
  if (d < 1e-4) return true;
  const toTargetAngle = angleOf(sub(targetPos, origin));
  const halfArc = arcRad * 0.5 + Math.asin(clamp(targetBodyRadius / Math.max(d, targetBodyRadius), 0, 1)) * 0.4;
  return absAngleDiff(aimAngle, toTargetAngle) <= halfArc;
}

/** 线段到圆形障碍物的最小距离，用于判断掩体阻挡弹道/射线 */
export function segmentIntersectsCircle(
  a: Vec2,
  b: Vec2,
  center: Vec2,
  radius: number
): boolean {
  const ab = sub(b, a);
  const abLenSq = dot(ab, ab);
  if (abLenSq < 1e-8) return dist(a, center) <= radius;
  const t = clamp(dot(sub(center, a), ab) / abLenSq, 0, 1);
  const closest = add(a, scale(ab, t));
  return dist(closest, center) <= radius;
}

/**
 * 计算战斗者的「空间自由度」[0, 1] 与「贴角压迫度」[0, 1]。
 * 通过 8 方向探测场地半径、完好障碍物、危险场域以及敌方站位。
 */
export function computeSpatialFreedom(
  actor: Combatant,
  allCombatants: Combatant[],
  obstacles: AbstractObstacle[],
  zones: HazardZone[],
  arenaRadius: number
): { freedom: number; cornerPressure: number } {
  const probeDist = 2.4;
  const directions = 8;
  let openScore = 0;

  for (let i = 0; i < directions; i++) {
    const rad = (i / directions) * TWO_PI;
    const probePos = add(actor.state.spatial.pos, scale(dirFromAngle(rad), probeDist));
    let dirClear = 1.0;

    // 1. 场地边界压迫
    const distFromCenter = length(probePos);
    if (distFromCenter > arenaRadius - 0.5) {
      const overshoot = clamp((distFromCenter - (arenaRadius - 0.5)) / probeDist, 0, 1);
      dirClear -= overshoot * 0.95;
    }

    // 2. 完好体素障碍物阻挡
    for (const obs of obstacles) {
      if (!obs.intact) continue;
      if (segmentIntersectsCircle(actor.state.spatial.pos, probePos, obs.pos, obs.radius + 0.35)) {
        dirClear -= 0.75;
      }
    }

    // 3. 敌方危险场域（如冰面/空间裂隙/阻断墙）
    for (const z of zones) {
      if (z.team === actor.team && z.kind !== 'wall') continue;
      if (segmentIntersectsCircle(actor.state.spatial.pos, probePos, z.pos, z.radius)) {
        dirClear -= z.kind === 'wall' ? 0.85 : 0.45;
      }
    }

    // 4. 敌方单位卡位（不能穿过敌人身体）
    for (const other of allCombatants) {
      if (other.id === actor.id || !other.state.vitality.alive || other.team === actor.team) continue;
      if (segmentIntersectsCircle(actor.state.spatial.pos, probePos, other.state.spatial.pos, 0.9)) {
        dirClear -= 0.6;
      }
    }

    openScore += clamp(dirClear, 0, 1);
  }

  const freedom = clamp(openScore / directions, 0, 1);
  const edgeProximity = clamp((length(actor.state.spatial.pos) / Math.max(1, arenaRadius) - 0.55) / 0.45, 0, 1);
  const cornerPressure = clamp(1 - freedom * 0.75 + edgeProximity * 0.25, 0, 1);
  return { freedom, cornerPressure };
}

/**
 * 窄地挥砍弹刀检测 (Swing vs Obstacle / Wall Clank)
 * 宽弧挥砍（arcRad >= 0.85）在扫掠扇面内若先扫中障碍物或贴墙角，则会撞墙弹刀！
 * 突刺（melee_thrust）和空间切分（spatial_cut）不受宽弧弹刀限制。
 */
export function checkSwingObstacleCollision(
  origin: Vec2,
  aimAngle: number,
  reach: number,
  arcRad: number,
  targetDist: number,
  obstacles: AbstractObstacle[],
  arenaRadius: number
): { clanked: boolean; hitLabel?: string } {
  if (arcRad < 0.85 || reach < 1.5) return { clanked: false };

  const halfArc = arcRad * 0.5;
  const sweepSamples = 5;

  // 1. 检测挥砍弧线是否扫中完好障碍物（障碍物处于挥砍扇面内且距离不远于挥砍弧外缘）
  for (const obs of obstacles) {
    if (!obs.intact) continue;
    const dObs = dist(origin, obs.pos);
    if (dObs - obs.radius > reach * 0.92) continue;
    // 若障碍物比目标更近，或位于挥砍两侧扫掠弧线中（侧向撞柱！）
    const obsAngle = angleOf(sub(obs.pos, origin));
    const angularWidth = Math.asin(clamp(obs.radius / Math.max(dObs, obs.radius + 0.05), 0, 1));
    if (absAngleDiff(aimAngle, obsAngle) <= halfArc + angularWidth * 0.65) {
      if (dObs - obs.radius <= Math.max(targetDist, reach * 0.75)) {
        return { clanked: true, hitLabel: obs.label };
      }
    }
  }

  // 2. 检测在角斗场贴死墙边大幅横扫是否刮墙弹刀
  if (arcRad >= 1.65 && length(origin) > arenaRadius - reach * 0.68) {
    let wallHits = 0;
    for (let i = 0; i < sweepSamples; i++) {
      const a = aimAngle - halfArc + (arcRad * i) / (sweepSamples - 1);
      const tip = add(origin, scale(dirFromAngle(a), reach * 0.92));
      if (length(tip) > arenaRadius - 0.1) wallHits++;
    }
    if (wallHits >= 2) {
      return { clanked: true, hitLabel: '角斗场外墙' };
    }
  }

  return { clanked: false };
}

/**
 * 连续距离甜点区效能函数 μ_w(r)
 * 取代死板的阶跃判定：区分内圈贴脸效能、甜点区峰值爆发、以及外缘衰减。
 */
export function evaluateDistanceEfficiency(
  distance: number,
  maxReach: number,
  sweet: SweetSpotProfile
): { mult: number; zone: 'inner' | 'sweet' | 'outer' } {
  if (distance >= sweet.idealMin && distance <= sweet.idealMax) {
    return { mult: sweet.sweetBonus, zone: 'sweet' };
  }
  if (distance < sweet.idealMin) {
    // 越贴脸越逼近 innerEfficiency（例如镰刀内圈退化为 0.38 钝杆）
    const t = clamp(distance / Math.max(0.1, sweet.idealMin), 0, 1);
    const mult = sweet.innerEfficiency + (1.0 - sweet.innerEfficiency) * t;
    return { mult: Number(mult.toFixed(3)), zone: 'inner' };
  }
  // 超出甜点区上界至最大射程外缘：平缓衰减至 0.82
  const span = Math.max(0.1, maxReach - sweet.idealMax);
  const t = clamp((distance - sweet.idealMax) / span, 0, 1);
  const mult = 1.0 - t * 0.18;
  return { mult: Number(mult.toFixed(3)), zone: 'outer' };
}

/**
 * 计算坐标 (x, y) 所在地形高度（支持多层抽象高台）
 */
export function sampleGroundHeight(pos: Vec2, platforms: ElevationPlatform[]): number {
  let h = 0;
  for (const p of platforms) {
    if (dist(pos, p.pos) <= p.radius) {
      h = Math.max(h, p.height);
    }
  }
  return h;
}

/**
 * 力量驾驭比 η(S, reqS)：基于 Sigmoid 的有界曲线，决定角色能否完整驾驭重武器
 */
export function computeHandlingRatio(strength: number, requiredStrength: number): number {
  if (strength >= requiredStrength) {
    // 力量达标后平滑趋近 1.08（有界饱和，不让数值无限膨胀）
    const excess = strength - requiredStrength;
    return Number((1.0 + 0.08 * (1 - Math.exp(-excess * 0.25))).toFixed(3));
  }
  const deficit = requiredStrength - strength;
  return Number(clamp(1 / (1 + Math.exp(deficit * 0.45 - 0.3)), 0.45, 0.96).toFixed(3));
}

