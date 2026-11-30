/**
 * 光点计划：八角笼 — 独立特效资产协议静态校验脚本（validate-vfx.ts）
 *
 * 协议版本：v0.2-draft (2026-11-29)
 * 用法：
 *   npx tsx develop_skills/action-asset-protocol/scripts/validate-vfx.ts <vfx.json或目录>
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  VFX_ALIGN_MODES,
  VFX_BLEND_MODES,
  VFX_CURVE_KINDS,
  VFX_LAYER_KINDS,
  VFX_PROTOCOL_VERSION,
  type VfxAsset,
  type VfxCelPalette,
} from '../vfx.schema.js';

interface Diagnostic {
  level: 'ERROR' | 'WARN';
  field: string;
  message: string;
}

const HEX_COLOR_RE = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;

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

function checkHex(value: unknown, field: string, required: boolean, diags: Diagnostic[]): void {
  if (value === undefined || value === null) {
    if (required) diags.push({ level: 'ERROR', field, message: '缺少必填十六进制颜色字段' });
    return;
  }
  if (typeof value !== 'string' || !HEX_COLOR_RE.test(value)) {
    diags.push({ level: 'ERROR', field, message: `非法颜色格式 "${String(value)}"，期望 #RRGGBB` });
  }
}

function checkPalette(pal: Partial<VfxCelPalette> | undefined, prefix: string, requiredBase: boolean, diags: Diagnostic[]): void {
  if (!pal || typeof pal !== 'object') {
    if (requiredBase) diags.push({ level: 'ERROR', field: prefix, message: '缺少 3渲2 四色阶色板 palette' });
    return;
  }
  checkHex(pal.shadowHex, `${prefix}.shadowHex`, requiredBase, diags);
  checkHex(pal.rimHex, `${prefix}.rimHex`, requiredBase, diags);
  checkHex(pal.coreHex, `${prefix}.coreHex`, requiredBase, diags);
  checkHex(pal.edgeHex, `${prefix}.edgeHex`, requiredBase, diags);
  checkHex(pal.inkHex, `${prefix}.inkHex`, false, diags);
  checkHex(pal.sparkAHex, `${prefix}.sparkAHex`, false, diags);
  checkHex(pal.sparkBHex, `${prefix}.sparkBHex`, false, diags);
}

export function validateVfxAsset(raw: Record<string, unknown>): Diagnostic[] {
  const diags: Diagnostic[] = [];
  const asset = raw as unknown as VfxAsset;

  if (asset.protocolVersion !== VFX_PROTOCOL_VERSION) {
    diags.push({
      level: 'ERROR',
      field: 'protocolVersion',
      message: `协议版本不匹配: "${String(asset.protocolVersion)}"，期望 "${VFX_PROTOCOL_VERSION}"`,
    });
  }
  if (typeof asset.id !== 'string' || asset.id.trim().length === 0) {
    diags.push({ level: 'ERROR', field: 'id', message: '必须提供非空 id' });
  }
  if (typeof asset.displayName !== 'string' || asset.displayName.trim().length === 0) {
    diags.push({ level: 'ERROR', field: 'displayName', message: '必须提供非空 displayName' });
  }
  if (!Array.isArray(asset.tags) || asset.tags.length === 0) {
    diags.push({ level: 'WARN', field: 'tags', message: '建议提供至少 1 个分类标签便于检索' });
  }

  checkPalette(asset.palette, 'palette', true, diags);
  if (asset.echoTintHex !== undefined) {
    checkHex(asset.echoTintHex, 'echoTintHex', false, diags);
  }

  if (!Array.isArray(asset.layers) || asset.layers.length === 0) {
    diags.push({ level: 'ERROR', field: 'layers', message: 'layers 必须为非空数组（至少 1 个特效图层）' });
    return diags;
  }

  const seenLayerIds = new Set<string>();
  for (const [i, layer] of asset.layers.entries()) {
    const p = `layers[${i}]`;
    if (typeof layer.id !== 'string' || layer.id.trim().length === 0) {
      diags.push({ level: 'ERROR', field: `${p}.id`, message: '图层必须提供非空 id' });
    } else if (seenLayerIds.has(layer.id)) {
      diags.push({ level: 'ERROR', field: `${p}.id`, message: `图层 id 重复: "${layer.id}"` });
    } else {
      seenLayerIds.add(layer.id);
    }

    checkEnum(layer.kind, VFX_LAYER_KINDS, `${p}.kind`, diags);
    if (layer.blend !== undefined) checkEnum(layer.blend, VFX_BLEND_MODES, `${p}.blend`, diags);
    if (layer.align !== undefined) checkEnum(layer.align, VFX_ALIGN_MODES, `${p}.align`, diags);

    const delay = layer.delayNorm ?? 0;
    const dur = layer.durationNorm ?? 1 - delay;
    if (typeof delay !== 'number' || delay < 0 || delay >= 1) {
      diags.push({ level: 'ERROR', field: `${p}.delayNorm`, message: `delayNorm=${delay} 必须位于 [0, 1)` });
    }
    if (typeof dur !== 'number' || dur <= 0 || delay + dur > 1 + 1e-6) {
      diags.push({ level: 'ERROR', field: `${p}.durationNorm`, message: `durationNorm=${dur} 非法或 delayNorm+durationNorm > 1` });
    }

    if (layer.offsetLocal !== undefined) {
      if (!Array.isArray(layer.offsetLocal) || layer.offsetLocal.length !== 3 || layer.offsetLocal.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
        diags.push({ level: 'ERROR', field: `${p}.offsetLocal`, message: 'offsetLocal 必须为 3 元有限数值元组 [x, y, z]' });
      }
    }

    if (layer.paletteOverride) {
      checkPalette(layer.paletteOverride, `${p}.paletteOverride`, false, diags);
    }

    const params = layer.params ?? {};
    if (params.fadeCurve !== undefined) checkEnum(params.fadeCurve, VFX_CURVE_KINDS, `${p}.params.fadeCurve`, diags);
    if (params.opacity !== undefined && (params.opacity < 0 || params.opacity > 1)) {
      diags.push({ level: 'ERROR', field: `${p}.params.opacity`, message: 'opacity 必须位于 [0, 1]' });
    }
    if (params.power !== undefined && params.power <= 0) {
      diags.push({ level: 'ERROR', field: `${p}.params.power`, message: 'power 必须 > 0' });
    }
    if (params.sampleCount !== undefined && (params.sampleCount < 8 || params.sampleCount > 96)) {
      diags.push({ level: 'WARN', field: `${p}.params.sampleCount`, message: `sampleCount=${params.sampleCount} 超出建议区间 [8, 96]` });
    }
    if (params.ringCount !== undefined && (params.ringCount < 1 || params.ringCount > 6)) {
      diags.push({ level: 'WARN', field: `${p}.params.ringCount`, message: `ringCount=${params.ringCount} 超出建议区间 [1, 6]` });
    }
    if (params.particleCount !== undefined && (params.particleCount < 1 || params.particleCount > 48)) {
      diags.push({ level: 'WARN', field: `${p}.params.particleCount`, message: `particleCount=${params.particleCount} 超出建议区间 [1, 48]` });
    }
    if (layer.kind === 'camera_cue' && params.hitstopMs === undefined && params.shakeAmp === undefined) {
      diags.push({ level: 'WARN', field: `${p}.params`, message: 'camera_cue 建议至少设置 hitstopMs 或 shakeAmp' });
    }
  }

  return diags;
}

function collectVfxFiles(target: string): string[] {
  const stat = fs.statSync(target);
  if (stat.isFile()) return [target];
  const files: string[] = [];
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) files.push(...collectVfxFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.vfx.json')) files.push(full);
  }
  return files;
}

function main(): void {
  const targetPath = process.argv[2];
  if (!targetPath) {
    console.error('用法: npx tsx validate-vfx.ts <vfx.json或目录>');
    process.exit(1);
  }

  const files = collectVfxFiles(path.resolve(targetPath));
  if (files.length === 0) {
    console.error(`未找到 *.vfx.json 文件: ${targetPath}`);
    process.exit(1);
  }

  let totalErrors = 0;
  let totalWarns = 0;
  const seenIds = new Set<string>();

  for (const file of files) {
    const rel = path.relative(process.cwd(), file);
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as Record<string, unknown>;
      const diags = validateVfxAsset(parsed);
      const id = typeof parsed.id === 'string' ? parsed.id : '';
      if (id) {
        if (seenIds.has(id)) {
          diags.push({ level: 'ERROR', field: 'id', message: `全局 VFX 资产 ID 重复: "${id}"` });
        }
        seenIds.add(id);
      }

      const errs = diags.filter((d) => d.level === 'ERROR');
      const warns = diags.filter((d) => d.level === 'WARN');
      totalErrors += errs.length;
      totalWarns += warns.length;

      const status = errs.length === 0 ? (warns.length === 0 ? 'PASS' : 'PASS (WITH WARNINGS)') : 'FAIL';
      console.log(`\n=== [${status}] ${rel} ===`);
      for (const d of diags) console.log(`  [${d.level}] ${d.field}: ${d.message}`);
    } catch (err) {
      totalErrors += 1;
      console.log(`\n=== [FAIL] ${rel} ===`);
      console.log(`  [ERROR] load: ${(err as Error).message}`);
    }
  }

  console.log(`\nVFX 校验汇总: ${files.length} 个资产 | 错误 ${totalErrors} | 警告 ${totalWarns} | 协议基准 ${VFX_PROTOCOL_VERSION}`);
  if (totalErrors > 0) process.exit(1);
}

main();
