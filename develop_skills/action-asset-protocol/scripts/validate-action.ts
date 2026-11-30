/**
 * 光点计划：八角笼 — 统一行动资产协议静态校验与帕累托预算审计脚本
 *
 * 协议版本：v0.2-draft (2026-11-29)
 * 用法：
 *   npx tsx develop_skills/action-asset-protocol/scripts/validate-action.ts <文件或目录> \
 *     [--weapon <weapon.json>] [--vfx-dir <assets/vfx>]
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  CONDITION_OPS,
  COORD_FRAMES,
  DOMAIN_LAYERS,
  EASING_KINDS,
  EFFECT_OPS,
  EVENT_HOOKS,
  HIT_SHAPES,
  PROTOCOL_VERSION,
  REACTIVE_TRIGGERS,
  VERTICAL_PLANES,
  WINDOW_KINDS,
  type ActionAsset,
  type WeaponSpec,
} from '../schema.js';

interface Diagnostic {
  level: 'ERROR' | 'WARN';
  field: string;
  message: string;
}

interface WeaponContext {
  sockets: Set<string>;
  keys: Set<string>;
  vfxBindings: Record<string, string>;
}

const EPS = 1e-6;
const BUILTIN_SOCKETS = new Set(['body', 'weapon_main']);
const PARETO_HEURISTIC_WARN_THRESHOLD = 6.5;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 对象递归合并，数组整体覆写 */
function mergeAsset(base: Record<string, unknown>, child: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(child)) {
    if (k === 'extends') continue;
    const prev = out[k];
    if (isPlainObject(prev) && isPlainObject(v)) {
      out[k] = mergeAsset(prev, v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function loadJson(filePath: string): Record<string, unknown> {
  const raw = fs.readFileSync(filePath, 'utf-8');
  return JSON.parse(raw) as Record<string, unknown>;
}

function loadWithExtends(filePath: string, visited = new Set<string>()): Record<string, unknown> {
  const abs = path.resolve(filePath);
  if (visited.has(abs)) {
    throw new Error(`检测到模板循环继承: ${abs}`);
  }
  visited.add(abs);
  const current = loadJson(abs);
  if (typeof current.extends === 'string' && current.extends.length > 0) {
    const parentPath = path.resolve(path.dirname(abs), current.extends);
    if (!fs.existsSync(parentPath)) {
      throw new Error(`找不到继承模板文件: ${parentPath} (引用自 ${abs})`);
    }
    const parent = loadWithExtends(parentPath, visited);
    return mergeAsset(parent, current);
  }
  return current;
}

function loadVfxIdsFromDir(dirPath: string): Set<string> | undefined {
  if (!fs.existsSync(dirPath)) return undefined;
  const ids = new Set<string>();
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.vfx.json')) {
        try {
          const parsed = loadJson(full);
          if (typeof parsed.id === 'string' && parsed.id.trim().length > 0) ids.add(parsed.id);
        } catch {
          // 交给 validate-vfx.ts 报告格式错误
        }
      }
    }
  };
  walk(dirPath);
  return ids;
}

function checkEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
  diags: Diagnostic[],
): boolean {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    diags.push({
      level: 'ERROR',
      field,
      message: `非法枚举值 "${String(value)}"，允许值: [${allowed.join(', ')}]`,
    });
    return false;
  }
  return true;
}

function checkFiniteNumber(value: unknown, field: string, diags: Diagnostic[]): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    diags.push({ level: 'ERROR', field, message: `必须为有限数值，当前为: ${String(value)}` });
    return false;
  }
  return true;
}

function validateWeaponSpec(
  weapon: WeaponSpec,
  vfxIds: Set<string> | undefined,
  diags: Diagnostic[],
): WeaponContext {
  const sockets = new Set<string>(BUILTIN_SOCKETS);
  const keys = new Set<string>();
  const vfxBindings: Record<string, string> = {};

  if (weapon.protocolVersion !== PROTOCOL_VERSION) {
    diags.push({
      level: 'WARN',
      field: 'weapon.protocolVersion',
      message: `武器协议版本为 "${String(weapon.protocolVersion)}"，当前校验器基准为 "${PROTOCOL_VERSION}"`,
    });
  }
  if (Array.isArray(weapon.sockets)) {
    for (const s of weapon.sockets) {
      if (typeof s.name === 'string' && s.name.length > 0) sockets.add(s.name);
    }
    for (const s of weapon.sockets) {
      if (!sockets.has(s.parent)) {
        diags.push({
          level: 'ERROR',
          field: `weapon.sockets.${s.name}.parent`,
          message: `挂点父节点 "${s.parent}" 不存在`,
        });
      }
    }
  }
  if (isPlainObject(weapon.initialBlackboard)) {
    for (const k of Object.keys(weapon.initialBlackboard)) keys.add(k);
  }
  if (isPlainObject(weapon.vfxBindings)) {
    for (const [slot, vfxId] of Object.entries(weapon.vfxBindings)) {
      if (typeof vfxId !== 'string' || vfxId.trim().length === 0) {
        diags.push({ level: 'ERROR', field: `weapon.vfxBindings.${slot}`, message: '绑定的 VFX 资产 ID 必须为非空字符串' });
        continue;
      }
      vfxBindings[slot] = vfxId;
      if (vfxIds && !vfxIds.has(vfxId)) {
        diags.push({
          level: 'ERROR',
          field: `weapon.vfxBindings.${slot}`,
          message: `绑定的独立特效资产 "${vfxId}" 在 VFX 库中不存在`,
        });
      }
    }
  }
  return { sockets, keys, vfxBindings };
}

function validateActionAsset(
  raw: Record<string, unknown>,
  weaponCtx?: WeaponContext,
  vfxIds?: Set<string>,
): Diagnostic[] {
  const diags: Diagnostic[] = [];
  const asset = raw as unknown as ActionAsset;

  if (asset.protocolVersion !== PROTOCOL_VERSION) {
    diags.push({
      level: 'ERROR',
      field: 'protocolVersion',
      message: `协议版本不匹配: "${String(asset.protocolVersion)}"，期望 "${PROTOCOL_VERSION}"`,
    });
  }

  if ('vfxTracks' in raw) {
    diags.push({
      level: 'ERROR',
      field: 'vfxTracks',
      message: 'v0.2-draft 已废除硬耦合的 vfxTracks，请迁移至语义触发器 vfxCues 并在 assets/vfx/*.vfx.json 定义特效',
    });
  }

  if (typeof asset.id !== 'string' || asset.id.trim().length === 0) {
    diags.push({ level: 'ERROR', field: 'id', message: '必须提供非空 id' });
  }
  if (typeof asset.displayName !== 'string' || asset.displayName.trim().length === 0) {
    diags.push({ level: 'ERROR', field: 'displayName', message: '必须提供非空 displayName' });
  }

  // 1. Timeline
  const phases = asset.timeline?.phases;
  let totalDuration = 0;
  if (!phases) {
    diags.push({ level: 'ERROR', field: 'timeline.phases', message: '缺少 timeline.phases' });
  } else {
    const okS = checkFiniteNumber(phases.startup, 'timeline.phases.startup', diags);
    const okA = checkFiniteNumber(phases.active, 'timeline.phases.active', diags);
    const okR = checkFiniteNumber(phases.recovery, 'timeline.phases.recovery', diags);
    if (okS && phases.startup < 0) diags.push({ level: 'ERROR', field: 'timeline.phases.startup', message: 'startup 不能为负' });
    if (okA && phases.active < 0) diags.push({ level: 'ERROR', field: 'timeline.phases.active', message: 'active 不能为负' });
    if (okR && phases.recovery < 0) diags.push({ level: 'ERROR', field: 'timeline.phases.recovery', message: 'recovery 不能为负' });
    if (okS && okA && okR) {
      totalDuration = phases.startup + phases.active + phases.recovery;
      if (totalDuration <= 0) {
        diags.push({ level: 'ERROR', field: 'timeline.phases', message: '总时长必须大于 0' });
      }
    }
  }

  // 2. Rules
  const rules = asset.rules;
  if (!rules) {
    diags.push({ level: 'ERROR', field: 'rules', message: '缺少 rules 区块' });
  } else {
    for (const [i, cond] of (rules.requires ?? []).entries()) {
      checkEnum(cond.op, CONDITION_OPS, `rules.requires[${i}].op`, diags);
      if (weaponCtx && cond.key) {
        if ((cond.op === 'state_eq' || cond.op === 'state_gte' || cond.op === 'state_lte') && !weaponCtx.keys.has(cond.key)) {
          diags.push({
            level: 'WARN',
            field: `rules.requires[${i}].key`,
            message: `黑板键 "${cond.key}" 未在目标武器 initialBlackboard 中声明`,
          });
        }
        if (cond.op === 'has_socket' && !weaponCtx.sockets.has(cond.key)) {
          diags.push({
            level: 'ERROR',
            field: `rules.requires[${i}].key`,
            message: `目标武器缺少所需挂点 "${cond.key}"`,
          });
        }
      }
    }

    for (const [i, te] of (rules.timedEffects ?? []).entries()) {
      if (checkFiniteNumber(te.t, `rules.timedEffects[${i}].t`, diags) && totalDuration > 0) {
        if (te.t < -EPS || te.t > totalDuration + EPS) {
          diags.push({
            level: 'ERROR',
            field: `rules.timedEffects[${i}].t`,
            message: `定时效果时刻 ${te.t}s 越界 [0, ${totalDuration.toFixed(3)}]`,
          });
        }
      }
      checkEnum(te.effect?.op, EFFECT_OPS, `rules.timedEffects[${i}].effect.op`, diags);
      if (te.effect?.prep?.reactiveTrigger) {
        checkEnum(te.effect.prep.reactiveTrigger, REACTIVE_TRIGGERS, `rules.timedEffects[${i}].effect.prep.reactiveTrigger`, diags);
      }
      if (
        weaponCtx &&
        (te.effect?.op === 'set_state' || te.effect?.op === 'add_state') &&
        te.effect.key &&
        !weaponCtx.keys.has(te.effect.key)
      ) {
        diags.push({
          level: 'WARN',
          field: `rules.timedEffects[${i}].effect.key`,
          message: `定时效果写入的黑板键 "${te.effect.key}" 未在目标武器 initialBlackboard 中声明`,
        });
      }
    }

    for (const [i, he] of (rules.hookedEffects ?? []).entries()) {
      checkEnum(he.hook, EVENT_HOOKS, `rules.hookedEffects[${i}].hook`, diags);
      checkEnum(he.effect?.op, EFFECT_OPS, `rules.hookedEffects[${i}].effect.op`, diags);
      if (he.effect?.prep?.reactiveTrigger) {
        checkEnum(he.effect.prep.reactiveTrigger, REACTIVE_TRIGGERS, `rules.hookedEffects[${i}].effect.prep.reactiveTrigger`, diags);
      }
    }
  }

  // 3. Timeline Windows
  for (const [i, win] of (asset.timeline?.windows ?? []).entries()) {
    checkEnum(win.kind, WINDOW_KINDS, `timeline.windows[${i}].kind`, diags);
    const ok1 = checkFiniteNumber(win.tStart, `timeline.windows[${i}].tStart`, diags);
    const ok2 = checkFiniteNumber(win.tEnd, `timeline.windows[${i}].tEnd`, diags);
    if (ok1 && ok2 && totalDuration > 0) {
      if (win.tStart < -EPS || win.tEnd > totalDuration + EPS || win.tStart >= win.tEnd) {
        diags.push({
          level: 'ERROR',
          field: `timeline.windows[${i}]`,
          message: `时间窗 [${win.tStart}, ${win.tEnd}] 非法或越界 [0, ${totalDuration.toFixed(3)}]`,
        });
      }
    }
  }

  // 4. Motion Tracks
  const bodyKeys = asset.motionTracks?.body ?? [];
  if (bodyKeys.length === 0) {
    diags.push({ level: 'WARN', field: 'motionTracks.body', message: 'body 关键帧为空，角色躯干将无位移动作' });
  }
  let prevBodyT = -Infinity;
  for (const [i, kf] of bodyKeys.entries()) {
    if (checkFiniteNumber(kf.t, `motionTracks.body[${i}].t`, diags)) {
      if (kf.t <= prevBodyT) {
        diags.push({ level: 'ERROR', field: `motionTracks.body[${i}].t`, message: `关键帧时间必须严格递增 (${kf.t} <= ${prevBodyT})` });
      }
      if (totalDuration > 0 && (kf.t < -EPS || kf.t > totalDuration + EPS)) {
        diags.push({ level: 'ERROR', field: `motionTracks.body[${i}].t`, message: `关键帧时间 ${kf.t} 越界 [0, ${totalDuration.toFixed(3)}]` });
      }
      prevBodyT = kf.t;
    }
    checkEnum(kf.ease, EASING_KINDS, `motionTracks.body[${i}].ease`, diags);
  }

  const socketTracks = asset.motionTracks?.sockets ?? {};
  for (const [socketName, kfs] of Object.entries(socketTracks)) {
    if (weaponCtx && !weaponCtx.sockets.has(socketName)) {
      diags.push({
        level: 'ERROR',
        field: `motionTracks.sockets.${socketName}`,
        message: `挂点 "${socketName}" 未在目标武器挂点表中声明`,
      });
    }
    let prevT = -Infinity;
    for (const [i, kf] of kfs.entries()) {
      if (checkFiniteNumber(kf.t, `motionTracks.sockets.${socketName}[${i}].t`, diags)) {
        if (kf.t <= prevT) {
          diags.push({
            level: 'ERROR',
            field: `motionTracks.sockets.${socketName}[${i}].t`,
            message: `关键帧时间必须严格递增 (${kf.t} <= ${prevT})`,
          });
        }
        if (totalDuration > 0 && (kf.t < -EPS || kf.t > totalDuration + EPS)) {
          diags.push({
            level: 'ERROR',
            field: `motionTracks.sockets.${socketName}[${i}].t`,
            message: `关键帧时间 ${kf.t} 越界 [0, ${totalDuration.toFixed(3)}]`,
          });
        }
        prevT = kf.t;
      }
      checkEnum(kf.ease, EASING_KINDS, `motionTracks.sockets.${socketName}[${i}].ease`, diags);
    }
  }

  // 5. Hit Windows + Geometry + SweetSpot + Pareto Budget
  for (const [i, hw] of (asset.hitWindows ?? []).entries()) {
    const p = `hitWindows[${i}]`;
    const okS = checkFiniteNumber(hw.tStart, `${p}.tStart`, diags);
    const okE = checkFiniteNumber(hw.tEnd, `${p}.tEnd`, diags);
    if (okS && okE && totalDuration > 0) {
      if (hw.tStart < -EPS || hw.tEnd > totalDuration + EPS || hw.tStart >= hw.tEnd) {
        diags.push({ level: 'ERROR', field: p, message: `判定窗 [${hw.tStart}, ${hw.tEnd}] 非法或越界` });
      }
      if (phases && Math.abs(hw.tStart - phases.startup) > 0.08 && i === 0) {
        diags.push({
          level: 'WARN',
          field: `${p}.tStart`,
          message: `首段判定窗起点 ${hw.tStart}s 与前摇结束 ${phases.startup}s 偏差超过 0.08s，请检查手感是否错位`,
        });
      }
    }

    const g = hw.geometry;
    if (!g) {
      diags.push({ level: 'ERROR', field: `${p}.geometry`, message: '缺少 geometry' });
    } else {
      checkEnum(g.shape, HIT_SHAPES, `${p}.geometry.shape`, diags);
      checkEnum(g.frame, COORD_FRAMES, `${p}.geometry.frame`, diags);
      checkEnum(g.verticalPlane, VERTICAL_PLANES, `${p}.geometry.verticalPlane`, diags);
      if (g.minReach < 0 || g.maxReach <= 0 || g.minReach > g.maxReach) {
        diags.push({
          level: 'ERROR',
          field: `${p}.geometry`,
          message: `射程非法: minReach=${g.minReach}, maxReach=${g.maxReach}`,
        });
      }
      if (g.shape === 'annular_sector') {
        if (typeof g.arcStartRad !== 'number' || typeof g.arcEndRad !== 'number' || g.arcEndRad <= g.arcStartRad) {
          diags.push({
            level: 'ERROR',
            field: `${p}.geometry`,
            message: 'annular_sector 必须提供合法的 arcStartRad < arcEndRad',
          });
        }
      }
      if (g.shape === 'projectile') {
        if (!(typeof g.projectileSpeed === 'number' && g.projectileSpeed > 0)) {
          diags.push({ level: 'ERROR', field: `${p}.geometry.projectileSpeed`, message: 'projectile 必须提供 >0 的 projectileSpeed' });
        }
        if (!(typeof g.projectileLifetime === 'number' && g.projectileLifetime > 0)) {
          diags.push({ level: 'ERROR', field: `${p}.geometry.projectileLifetime`, message: 'projectile 必须提供 >0 的 projectileLifetime' });
        }
      }
    }

    const sw = hw.sweetSpot;
    if (!sw) {
      diags.push({ level: 'ERROR', field: `${p}.sweetSpot`, message: '缺少 sweetSpot' });
    } else if (g) {
      if (sw.idealMin < g.minReach - EPS || sw.idealMin > sw.idealMax + EPS || sw.idealMax > g.maxReach + EPS) {
        diags.push({
          level: 'ERROR',
          field: `${p}.sweetSpot`,
          message: `甜点区必须满足 minReach(${g.minReach}) <= idealMin(${sw.idealMin}) <= idealMax(${sw.idealMax}) <= maxReach(${g.maxReach})`,
        });
      }
      if (sw.innerEfficiency < 0 || sw.innerEfficiency > 1.2 || sw.sweetBonus < 0.8 || sw.sweetBonus > 2.0) {
        diags.push({
          level: 'WARN',
          field: `${p}.sweetSpot`,
          message: `甜点倍率可能失真 (innerEfficiency=${sw.innerEfficiency}, sweetBonus=${sw.sweetBonus})`,
        });
      }
    }

    const m = hw.math;
    if (!m) {
      diags.push({ level: 'ERROR', field: `${p}.math`, message: '缺少 math' });
    } else {
      checkEnum(m.domainLayer, DOMAIN_LAYERS, `${p}.math.domainLayer`, diags);
      for (const prep of m.prepOps?.grants ?? []) {
        if (prep.reactiveTrigger) {
          checkEnum(prep.reactiveTrigger, REACTIVE_TRIGGERS, `${p}.math.prepOps.grants.reactiveTrigger`, diags);
        }
      }

      if (g && sw && totalDuration > 0 && m.dynamics) {
        const arcSpan =
          g.shape === 'annular_sector' && typeof g.arcStartRad === 'number' && typeof g.arcEndRad === 'number'
            ? Math.min(Math.PI * 2, g.arcEndRad - g.arcStartRad)
            : 0.7;
        const coverageFactor = 0.65 + (g.maxReach / 3.0) * 0.35 + (arcSpan / Math.PI) * 0.35;
        const score = (m.dynamics.impulse * m.dynamics.penetration * coverageFactor * sw.sweetBonus) / totalDuration;
        if (score > PARETO_HEURISTIC_WARN_THRESHOLD) {
          diags.push({
            level: 'WARN',
            field: `${p}.math.dynamics`,
            message: `帕累托效率预算偏高 (估算分=${score.toFixed(2)} > 阈值 ${PARETO_HEURISTIC_WARN_THRESHOLD})，请复核是否挤压其他招式定位`,
          });
        }
      }
    }
  }

  // 6. Decoupled VFX Cues & Echo Spec
  if (!Array.isArray(asset.vfxCues)) {
    diags.push({ level: 'ERROR', field: 'vfxCues', message: '缺少 vfxCues 数组（无特效时请写空数组 []）' });
  } else {
    for (const [i, cue] of asset.vfxCues.entries()) {
      const p = `vfxCues[${i}]`;
      if (typeof cue.id !== 'string' || cue.id.trim().length === 0) {
        diags.push({ level: 'ERROR', field: `${p}.id`, message: 'vfxCue 必须提供非空 id' });
      }
      if (typeof cue.cue !== 'string' || cue.cue.trim().length === 0) {
        diags.push({ level: 'ERROR', field: `${p}.cue`, message: 'vfxCue 必须提供非空语义槽位 cue' });
      }
      // 严禁把颜色或原语写回动作文件
      const rawCue = cue as unknown as Record<string, unknown>;
      for (const forbidden of ['primitive', 'colorHex', 'sweetColorHex', 'hitstopMs', 'shakeAmp']) {
        if (forbidden in rawCue) {
          diags.push({
            level: 'ERROR',
            field: `${p}.${forbidden}`,
            message: `严禁在动作 vfxCues 中硬编码视觉字段 "${forbidden}"，请移入独立 *.vfx.json 资产`,
          });
        }
      }

      if (cue.frame) checkEnum(cue.frame, COORD_FRAMES, `${p}.frame`, diags);
      if (cue.triggerHook) checkEnum(cue.triggerHook, EVENT_HOOKS, `${p}.triggerHook`, diags);

      const okS = checkFiniteNumber(cue.tStart, `${p}.tStart`, diags);
      const okE = checkFiniteNumber(cue.tEnd, `${p}.tEnd`, diags);
      if (okS && okE && totalDuration > 0) {
        if (cue.tStart < -EPS || cue.tEnd > totalDuration + EPS || cue.tStart > cue.tEnd) {
          diags.push({ level: 'ERROR', field: p, message: `特效槽区间 [${cue.tStart}, ${cue.tEnd}] 非法或越界` });
        }
      }
      if (cue.intensity !== undefined && (typeof cue.intensity !== 'number' || cue.intensity <= 0)) {
        diags.push({ level: 'ERROR', field: `${p}.intensity`, message: 'intensity 必须 > 0' });
      }
      if (cue.scale !== undefined && (typeof cue.scale !== 'number' || cue.scale <= 0)) {
        diags.push({ level: 'ERROR', field: `${p}.scale`, message: 'scale 必须 > 0' });
      }

      if (weaponCtx) {
        if (!weaponCtx.sockets.has(cue.socket)) {
          diags.push({ level: 'ERROR', field: `${p}.socket`, message: `特效挂点 "${cue.socket}" 未在目标武器中声明` });
        }
        if (cue.secondarySocket && !weaponCtx.sockets.has(cue.secondarySocket)) {
          diags.push({ level: 'ERROR', field: `${p}.secondarySocket`, message: `特效副挂点 "${cue.secondarySocket}" 未在目标武器中声明` });
        }
      }

      if (vfxIds) {
        if (cue.fallbackVfxId && !vfxIds.has(cue.fallbackVfxId)) {
          diags.push({
            level: 'ERROR',
            field: `${p}.fallbackVfxId`,
            message: `回退特效资产 "${cue.fallbackVfxId}" 在 VFX 库中不存在`,
          });
        }
        const boundId = weaponCtx?.vfxBindings[cue.cue];
        if (!boundId && !cue.fallbackVfxId) {
          diags.push({
            level: 'WARN',
            field: `${p}.cue`,
            message: `语义槽位 "${cue.cue}" 未在武器 vfxBindings 绑定，也未提供 fallbackVfxId`,
          });
        }
      }
    }
  }

  if (!asset.echoSpec) {
    diags.push({ level: 'ERROR', field: 'echoSpec', message: '缺少 echoSpec（因果残影截取规范）' });
  } else if (totalDuration > 0 && (asset.echoSpec.snapshotAt < 0 || asset.echoSpec.snapshotAt > totalDuration)) {
    diags.push({
      level: 'ERROR',
      field: 'echoSpec.snapshotAt',
      message: `残影截取时刻 ${asset.echoSpec.snapshotAt}s 越界 [0, ${totalDuration.toFixed(3)}]`,
    });
  }

  return diags;
}

function collectActionFiles(target: string): string[] {
  const stat = fs.statSync(target);
  if (stat.isFile()) return [target];
  const files: string[] = [];
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectActionFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.action.json')) {
      files.push(full);
    }
  }
  return files;
}

function main(): void {
  const args = process.argv.slice(2);
  let targetPath = '';
  let weaponPath = '';
  let vfxDirPath = '';

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--weapon' && args[i + 1]) {
      weaponPath = args[++i]!;
    } else if (a === '--vfx-dir' && args[i + 1]) {
      vfxDirPath = args[++i]!;
    } else if (!targetPath && a) {
      targetPath = a;
    }
  }

  if (!targetPath) {
    console.error('用法: npx tsx validate-action.ts <action.json或目录> [--weapon <weapon.json>] [--vfx-dir <assets/vfx>]');
    process.exit(1);
  }

  const resolvedVfxDir = vfxDirPath ? path.resolve(vfxDirPath) : path.resolve('assets/vfx');
  const vfxIds = loadVfxIdsFromDir(resolvedVfxDir);

  let weaponCtx: WeaponContext | undefined;
  const globalDiags: Diagnostic[] = [];

  if (weaponPath) {
    const weaponJson = loadJson(path.resolve(weaponPath)) as unknown as WeaponSpec;
    weaponCtx = validateWeaponSpec(weaponJson, vfxIds, globalDiags);
  }

  const files = collectActionFiles(path.resolve(targetPath));
  if (files.length === 0) {
    console.error(`未找到 *.action.json 文件: ${targetPath}`);
    process.exit(1);
  }

  let totalErrors = globalDiags.filter((d) => d.level === 'ERROR').length;
  let totalWarns = globalDiags.filter((d) => d.level === 'WARN').length;

  for (const d of globalDiags) {
    console.log(`[${d.level}] ${d.field}: ${d.message}`);
  }

  for (const file of files) {
    const rel = path.relative(process.cwd(), file);
    try {
      const merged = loadWithExtends(file);
      const diags = validateActionAsset(merged, weaponCtx, vfxIds);
      const errs = diags.filter((d) => d.level === 'ERROR');
      const warns = diags.filter((d) => d.level === 'WARN');
      totalErrors += errs.length;
      totalWarns += warns.length;

      const status = errs.length === 0 ? (warns.length === 0 ? 'PASS' : 'PASS (WITH WARNINGS)') : 'FAIL';
      console.log(`\n=== [${status}] ${rel} ===`);
      for (const d of diags) {
        console.log(`  [${d.level}] ${d.field}: ${d.message}`);
      }
    } catch (err) {
      totalErrors += 1;
      console.log(`\n=== [FAIL] ${rel} ===`);
      console.log(`  [ERROR] load: ${(err as Error).message}`);
    }
  }

  console.log(
    `\n校验汇总: ${files.length} 个资产 | 错误 ${totalErrors} | 警告 ${totalWarns} | 协议基准 ${PROTOCOL_VERSION}${
      vfxIds ? ` | 已核对 VFX 库 (${vfxIds.size} 项)` : ''
    }`,
  );
  if (totalErrors > 0) process.exit(1);
}

main();
