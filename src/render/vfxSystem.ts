/**
 * 统一 3D 3渲2 特效资产渲染器（游戏本体与 3D 查看器 100% 共用）
 *
 * 架构原则（v0.2-draft）：
 * 1. 彻底解除特效与动作、武器种类的硬编码绑定：所有视觉表现均由独立 *.vfx.json (VfxAssetData) 驱动；
 * 2. 动作层只发出语义槽位 VfxCueEvent，由 VfxRegistry 按 [共鸣覆写 > 武器绑定 > 动作回退] 解析出 VfxAssetData；
 * 3. 原生支持 8 种 3渲2 渲染图层原语：
 *    cel_ribbon / cel_arc / cel_lance / cel_ring / cel_glint / cel_burst / cel_cone / camera_cue；
 * 4. 保留底层原语绘制接口（addCelSlashArc / addCelThrustLance 等）以兼容现有高精度 TS 演出模组。
 */

import * as THREE from 'three';
import { nozzles as VECTOR_NOZZLES } from '../weapons/vector_duals/basicTracks.js';

export interface RedEyeEchoRenderItem {
  id: number;
  eyeStartL: THREE.Vector3;
  eyeStartR: THREE.Vector3;
  eyeCurL: THREE.Vector3;
  eyeCurR: THREE.Vector3;
  eyeDestL: THREE.Vector3;
  eyeDestR: THREE.Vector3;
  colorHex: string;
  contributionDepth: number;
  ageRatio: number;
  mergeRatio: number;
  rankIndex: number;
  isConvergence: boolean;
  stationaryEcho?: boolean;
}
import type { ProjectileSnapshot } from '../arena/types.js';
import type {
  ActionAssetData,
  SocketDefinition,
  VfxAssetData,
  VfxAssetId,
  VfxBlendMode,
  VfxCelPalette,
  VfxCueEvent,
  VfxCueSlot,
  VfxCurveKind,
  VfxLayerSpec,
} from './actionTypes.js';
import { VERTICAL_PLANE_BOUNDS } from './hitboxVisualizer.js';
import { evaluateActionPose, type EvaluatedPose } from './rig.js';
import type { KinematicFrame } from './swingRig.js';
import type { VfxRegistry } from './vfxRegistry.js';

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export interface CelSlashPalette {
  steel: THREE.Color; // 内缘暗钢/冷影底色
  rim: THREE.Color; // 过渡锐色（天青/朱红/琥珀）
  core: THREE.Color; // 主核心色带（冰银蓝/鎏金/炽橙）
  white: THREE.Color; // 最外缘炽白锋刃
  ink?: THREE.Color; // 墨黑破风压痕线
  sparkA: THREE.Color; // 菱形火花主色
  sparkB: THREE.Color; // 菱形火花副色
}

export type SlashRenderStyle = 'shader' | 'cel_scar' | 'chiburi_whip' | 'fractured_draw' | 'blunt_smash';

/** 供既有 TS 高精度挥砍模组（oneHandedSwordMoveset / ejectorKatanaMoveset）使用的便捷预设 */
export const SLASH_PALETTES = {
  sword_silver: {
    steel: new THREE.Color(0.24, 0.36, 0.54),
    rim: new THREE.Color(0.18, 0.66, 0.96),
    core: new THREE.Color(0.66, 0.93, 1.0),
    white: new THREE.Color(0.98, 0.99, 1.0),
    sparkA: new THREE.Color(0.96, 0.99, 1.0),
    sparkB: new THREE.Color(0.35, 0.84, 1.0),
  },
  sheath_gold: {
    steel: new THREE.Color(0.28, 0.22, 0.16),
    rim: new THREE.Color(0.85, 0.38, 0.12),
    core: new THREE.Color(1.0, 0.68, 0.18),
    white: new THREE.Color(1.0, 0.96, 0.84),
    ink: new THREE.Color(0.08, 0.10, 0.16),
    sparkA: new THREE.Color(1.0, 0.96, 0.84),
    sparkB: new THREE.Color(1.0, 0.74, 0.20),
  },
  plunge_sovereign: {
    steel: new THREE.Color(0.22, 0.28, 0.44),
    rim: new THREE.Color(0.95, 0.55, 0.14),
    core: new THREE.Color(1.0, 0.86, 0.42),
    white: new THREE.Color(1.0, 0.99, 0.94),
    sparkA: new THREE.Color(1.0, 0.96, 0.76),
    sparkB: new THREE.Color(0.55, 0.88, 1.0),
  },
  katana_amber: {
    steel: new THREE.Color(0.26, 0.31, 0.40),
    rim: new THREE.Color(0.92, 0.16, 0.14),
    core: new THREE.Color(1.0, 0.54, 0.12),
    white: new THREE.Color(0.98, 0.99, 1.0),
    ink: new THREE.Color(0.03, 0.04, 0.08),
    sparkA: new THREE.Color(1.0, 0.96, 0.80),
    sparkB: new THREE.Color(1.0, 0.46, 0.12),
  },
  katana_eject: {
    steel: new THREE.Color(0.32, 0.18, 0.16),
    rim: new THREE.Color(0.92, 0.16, 0.14),
    core: new THREE.Color(1.0, 0.68, 0.18),
    white: new THREE.Color(0.98, 0.99, 1.0),
    ink: new THREE.Color(0.03, 0.04, 0.08),
    sparkA: new THREE.Color(1.0, 0.96, 0.84),
    sparkB: new THREE.Color(1.0, 0.36, 0.14),
  },
  /** 收刀斩①②③④：极光电青 → 紫罗兰 → 炽红三段硬边刀痕 + 外科白刃 + 深黑刀隙 */
  katana_sheath_cyan: {
    steel: new THREE.Color(0.03, 0.03, 0.07),
    rim: new THREE.Color(1.0, 0.16, 0.22),
    core: new THREE.Color(0.08, 0.86, 1.0),
    white: new THREE.Color(0.98, 0.99, 1.0),
    ink: new THREE.Color(0.03, 0.03, 0.07),
    sparkA: new THREE.Color(0.10, 0.88, 1.0),
    sparkB: new THREE.Color(1.0, 0.16, 0.22),
  },
  /** 甩刀振刃（Chiburi）：冰银微青双层纤细弧光 */
  katana_chiburi_silver: {
    steel: new THREE.Color(0.68, 0.88, 1.0),
    rim: new THREE.Color(0.68, 0.88, 1.0),
    core: new THREE.Color(0.97, 0.99, 1.0),
    white: new THREE.Color(0.97, 0.99, 1.0),
    ink: new THREE.Color(0.03, 0.04, 0.08),
    sparkA: new THREE.Color(0.96, 0.99, 1.0),
    sparkB: new THREE.Color(0.68, 0.88, 1.0),
  },
  /** 机关鞘弹射刀·电蓝拔刀居合（电蓝 → 紫 → 绯红裂解锐针 + 碎晶火星） */
  katana_draw_blue: {
    steel: new THREE.Color(0.06, 0.08, 0.14),
    rim: new THREE.Color(0.98, 0.16, 0.20),
    core: new THREE.Color(0.06, 0.68, 1.0),
    white: new THREE.Color(0.96, 0.99, 1.0),
    ink: new THREE.Color(0.06, 0.08, 0.14),
    sparkA: new THREE.Color(0.14, 0.88, 1.0),
    sparkB: new THREE.Color(1.0, 0.16, 0.20),
  },
  /** 战镰·紫月残响（阿尔加利亚苍蓝残响同源 3渲2 贵族紫月色板） */
  scythe_violet: {
    steel: new THREE.Color(0.34, 0.10, 0.60),
    rim: new THREE.Color(0.56, 0.22, 0.90),
    core: new THREE.Color(0.74, 0.34, 1.0),
    white: new THREE.Color(0.98, 0.95, 1.0),
    ink: new THREE.Color(0.06, 0.03, 0.13),
    sparkA: new THREE.Color(0.88, 0.72, 1.0),
    sparkB: new THREE.Color(0.74, 0.34, 1.0),
  },
  /** 枪刃·冷青钢斩（青钢硬边剑术刀光 + 银白锐锋） */
  gunblade_cyan_steel: {
    steel: new THREE.Color(0.15, 0.24, 0.36),
    rim: new THREE.Color(0.10, 0.78, 1.0),
    core: new THREE.Color(0.45, 0.92, 1.0),
    white: new THREE.Color(0.98, 1.0, 1.0),
    ink: new THREE.Color(0.04, 0.06, 0.10),
    sparkA: new THREE.Color(0.70, 0.96, 1.0),
    sparkB: new THREE.Color(0.10, 0.78, 1.0),
  },
  /** 枪刃终结·钴蓝冰白斜斩（四方蓝晶封锁 R 技双阶刀光） */
  gunblade_cobalt: {
    steel: new THREE.Color(0.07, 0.16, 0.42),
    rim: new THREE.Color(0.16, 0.46, 1.0),
    core: new THREE.Color(0.36, 0.78, 1.0),
    white: new THREE.Color(0.96, 0.99, 1.0),
    ink: new THREE.Color(0.03, 0.06, 0.14),
    sparkA: new THREE.Color(0.58, 0.90, 1.0),
    sparkB: new THREE.Color(0.22, 0.58, 1.0),
  },
  vector_jade: {
    steel: new THREE.Color('#194941'), rim: new THREE.Color('#29C892'),
    core: new THREE.Color('#70F4BC'), white: new THREE.Color('#E6FFF4'),
    ink: new THREE.Color('#102E32'), sparkA: new THREE.Color('#B2FFDB'), sparkB: new THREE.Color('#27AF84'),
  },
} satisfies Record<string, CelSlashPalette>;

export type SlashPaletteKey = keyof typeof SLASH_PALETTES;

export interface CameraCueFeedback {
  hitstopMs: number;
  shakeAmp: number;
}

export interface SlashArcSample {
  pIn: THREE.Vector3;
  pOut: THREE.Vector3;
  edgeDir: THREE.Vector3;
  tipDir: THREE.Vector3;
  u: number;
}

export interface CelRibbonRenderOptions {
  inkLine?: boolean;
  sparkDensity?: number;
  opacity?: number;
  blend?: VfxBlendMode;
  renderStyle?: SlashRenderStyle;
  camPos?: THREE.Vector3;
}

type SrgbRgb = [number, number, number];

const convertedVertexColor = new THREE.Color();
function pushSrgbVertexColor(out: number[], rgb: SrgbRgb): void {
  const c = convertedVertexColor.setRGB(rgb[0], rgb[1], rgb[2], THREE.SRGBColorSpace);
  out.push(c.r, c.g, c.b);
}

/** 轻量 100% 不透明硬边 3D 几何三角批处理器（消除重复并保证 3渲2 零软化锐边） */
class SolidCelTriBatch {
  readonly pos: number[] = [];
  readonly col: number[] = [];

  tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, rgb: SrgbRgb): void {
    this.pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    pushSrgbVertexColor(this.col, rgb);
    pushSrgbVertexColor(this.col, rgb);
    pushSrgbVertexColor(this.col, rgb);
  }

  quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, rgb: SrgbRgb): void {
    this.tri(a, b, c, rgb);
    this.tri(a, c, d, rgb);
  }

  flushToGroup(group: THREE.Group, renderOrder = 10): void {
    if (this.pos.length === 0) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: false,
      depthTest: true,
      depthWrite: true,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = renderOrder;
    group.add(mesh);
  }
}

const DEFAULT_CAM_POS = new THREE.Vector3(0, 8, 9);

function drawVectorExhaust(
  batch: SolidCelTriBatch, blade: THREE.Matrix4, jets: ReadonlyArray<readonly [string, number]>,
  camera: THREE.Vector3, time: number,
): void {
  const layers: Array<readonly [number, number, SrgbRgb]> = [
    [1, 1, [.06,.42,.33]], [.78,.68,[.15,.86,.58]], [.50,.35,[.83,1,.88]],
  ];
  for (const [name, power] of jets) {
    const nozzle = VECTOR_NOZZLES[name];
    if (!nozzle || power <= .02) continue;
    const origin = new THREE.Vector3(...nozzle.pos).applyMatrix4(blade);
    if (origin.y <= .015) continue;
    const axis = new THREE.Vector3(...nozzle.dir).transformDirection(blade);
    const width = .054 * nozzle.scale * Math.min(1.45, power);
    const flicker = .9 + .14 * Math.sin(time * 64 + name.length * 3.1);
    const naturalLength = .44 * nozzle.scale * power * flicker;
    const length = axis.y < -.05 ? Math.min(naturalLength, (origin.y - .015) / -axis.y) : naturalLength;
    const cameraDir = camera.clone().sub(origin).normalize();
    const across = new THREE.Vector3().crossVectors(axis, cameraDir);
    if (across.lengthSq() < .006) across.crossVectors(axis, Math.abs(axis.y) < .8 ? new THREE.Vector3(0,1,0) : new THREE.Vector3(1,0,0));
    across.normalize();
    for (const [i, [l, w, color]] of layers.entries()) {
      const point = (fraction: number, radius: number) => origin.clone().addScaledVector(cameraDir, i * .007)
        .addScaledVector(axis, fraction * length * l).addScaledVector(across, radius * width * w);
      batch.quad(point(0,-.55),point(0,.55),point(.16,1.08),point(.16,-1.08),color);
      batch.quad(point(.16,-1.08),point(.16,1.08),point(.55,.65),point(.55,-.65),color);
      batch.tri(point(.55,-.65),point(.55,.65),point(1,0),color);
    }
    const green: SrgbRgb = [.15,.86,.58], mint: SrgbRgb = [.83,1,.88];
    const up = new THREE.Vector3().crossVectors(axis, across).normalize();
    const ringPoint = (along: number, radius: number, angle: number) => {
      const p = origin.clone().addScaledVector(axis, along)
        .addScaledVector(across, Math.cos(angle)*radius).addScaledVector(up, Math.sin(angle)*radius);
      p.y = Math.max(.012, p.y);
      return p;
    };
    const complete = length >= naturalLength;
    if (complete && length > .22) {
      const diamond = origin.clone().addScaledVector(axis, .58*length).addScaledVector(cameraDir,.023);
      batch.quad(diamond.clone().addScaledVector(axis,.12*length), diamond.clone().addScaledVector(across,.28*width),
        diamond.clone().addScaledVector(axis,-.12*length), diamond.clone().addScaledVector(across,-.28*width), mint);
    }
    for (let j=0; j<10; j++) {
      const a = j*Math.PI/5, b = (j+1)*Math.PI/5;
      batch.tri(origin.clone().addScaledVector(axis,.006),ringPoint(.006,width*.54,a),ringPoint(.006,width*.54,b),mint);
      for (const [f, r] of complete && length>.26 ? [[.24,1.22],[.54,.88]] as const : [[.45,1.10]] as const) {
        batch.quad(ringPoint(length*f,width*r,a),ringPoint(length*f,width*r,b),
          ringPoint(length*f,width*r*.64,b),ringPoint(length*f,width*r*.64,a), f === .54 ? green : mint);
      }
    }
    if (power > .75) {
      for (let j=0; j<6; j++) {
        const p = (time*6.5 + j*.17 + name.length*.3)%1;
        const center = ringPoint(length*(.22+p*.78),width*(.6+p*1.3),j*1.047+name.length);
        const l = .075*(1-p)*Math.min(1.6,power), w = .011*(1-p);
        batch.quad(center.clone().addScaledVector(axis,l), center.clone().addScaledVector(across,w),
          center.clone().addScaledVector(axis,-l), center.clone().addScaledVector(across,-w), j%2 ? green : mint);
      }
    }
    // At grazing incidence the plume terminates in a flat, outward splash.
    if (length < naturalLength) {
      const hit = origin.clone().addScaledVector(axis, length);
      for (let i=0; i<6; i++) {
        const theta = i * Math.PI/3 + time;
        const d = new THREE.Vector3(Math.cos(theta),0,Math.sin(theta));
        const p = new THREE.Vector3(-d.z,0,d.x);
        batch.tri(hit.clone().addScaledVector(p,width*.28),hit.clone().addScaledVector(p,-width*.28),
          hit.clone().addScaledVector(d,width*(2.5+i%2)),[.36,.91,.66]);
      }
    }
  }
}
const hash1 = (n: number): number => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

const DEFAULT_INK_COLOR = new THREE.Color('#121724');

export function resolveCelPalette(base: VfxCelPalette, override?: Partial<VfxCelPalette>): CelSlashPalette {
  const shadowHex = override?.shadowHex ?? base.shadowHex;
  const rimHex = override?.rimHex ?? base.rimHex;
  const coreHex = override?.coreHex ?? base.coreHex;
  const edgeHex = override?.edgeHex ?? base.edgeHex;
  const inkHex = override?.inkHex ?? base.inkHex ?? '#121724';
  const sparkAHex = override?.sparkAHex ?? base.sparkAHex ?? edgeHex;
  const sparkBHex = override?.sparkBHex ?? base.sparkBHex ?? coreHex;
  return {
    steel: new THREE.Color(shadowHex),
    rim: new THREE.Color(rimHex),
    core: new THREE.Color(coreHex),
    white: new THREE.Color(edgeHex),
    ink: new THREE.Color(inkHex),
    sparkA: new THREE.Color(sparkAHex),
    sparkB: new THREE.Color(sparkBHex),
  };
}

export function evalVfxCurve(u: number, kind: VfxCurveKind = 'ease_out'): number {
  const x = clamp01(u);
  if (kind === 'linear') return 1 - x;
  if (kind === 'ease_in') return 1 - x * x;
  if (kind === 'bell') return Math.sin(x * Math.PI);
  if (kind === 'spike') return x < 0.18 ? x / 0.18 : clamp01(1 - (x - 0.18) / 0.82);
  // ease_out
  return Math.pow(1 - x, 1.45);
}

const CEL_SLASH_VS = /* glsl */ `
  attribute vec2 aSlashUv;
  varying vec2 vUv;
  void main() {
    vUv = aSlashUv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const CEL_SLASH_FS = /* glsl */ `
  precision mediump float;
  varying vec2 vUv;
  uniform float uDecay;
  uniform float uPower;
  uniform float uOpacity;
  uniform float uInkEnabled;
  uniform vec3 uColSteel;
  uniform vec3 uColRim;
  uniform vec3 uColCore;
  uniform vec3 uColWhite;
  uniform vec3 uColInk;

  void main() {
    float u = vUv.x; // 0 = 刀锋前沿 -> 1 = 尾迹末端
    float v = vUv.y; // 0 = 内缘 -> 1 = 外刃极尖

    // 1) 弯月极锋轮廓（前沿针尖收束 + 尾端极速拉尖）
    float headShape = smoothstep(0.0, 0.055, u);
    float tailTaper = pow(u, 1.32);
    float vMin = mix(0.76, 0.05, headShape) + tailTaper * 0.78 + uDecay * 0.42;
    float vMax = 1.0 - (1.0 - headShape) * 0.05 - uDecay * 0.08;

    // 2) 高速挥剑撕裂空气的硬边气痕缺口
    float streakA = sin(v * 24.0 + u * 2.5);
    float streakB = sin(v * 52.0 - u * 4.0);
    float notch = (step(0.25, streakA) * 0.14 + step(0.55, streakB) * 0.10) * smoothstep(0.18, 0.85, u);
    float vEdgeIn = vMin + notch;

    // 3渲2 硬剪裁遮罩
    float inMask = smoothstep(vEdgeIn - 0.018, vEdgeIn + 0.018, v);
    float outMask = 1.0 - smoothstep(vMax - 0.014, vMax + 0.010, v);
    float tailCut = 1.0 - smoothstep(0.86 - uDecay * 0.35, 1.0 - uDecay * 0.25, u);
    float mask = inMask * outMask * tailCut;
    if (mask < 0.04) discard;

    float wBand = clamp((v - vEdgeIn) / max(0.04, vMax - vEdgeIn), 0.0, 1.0);

    // 3) 4 色阶硬边 3渲2 刀光：内暗钢 -> 墨黑破风断线 -> 锐过渡色 -> 核心高亮带 -> 炽白极刃
    vec3 col = uColSteel;
    if (uInkEnabled > 0.5) {
      float inkBand = smoothstep(0.22, 0.27, wBand) * (1.0 - smoothstep(0.42, 0.47, wBand));
      float inkDash = 1.0 - smoothstep(0.55, 0.92, u) * step(0.15, sin(u * 26.0));
      col = mix(col, uColInk, inkBand * inkDash * 0.92);
    }

    col = mix(col, uColRim, smoothstep(0.44, 0.49, wBand));
    col = mix(col, uColCore, smoothstep(0.56, 0.61, wBand));

    float whiteStart = mix(0.75, 0.87, u) - (uPower - 1.0) * 0.14;
    col = mix(col, uColWhite, smoothstep(whiteStart, whiteStart + 0.04, wBand));

    float alpha = mask * mix(0.96, 0.78, u * 0.6) * (1.0 - uDecay * 0.55) * uOpacity;
    gl_FragColor = vec4(col, alpha);
  }
`;

export class VfxSystem {
  readonly group = new THREE.Group();

  constructor() {
    this.group.name = 'VfxSystemGroup';
  }

  clear(): void {
    while (this.group.children.length > 0) {
      const child = this.group.children.pop()!;
      child.traverse((o) => {
        if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) {
          o.geometry.dispose();
          if (Array.isArray(o.material)) o.material.forEach((m) => m.dispose());
          else o.material.dispose();
        }
      });
    }
  }

  /**
   * 绘制硬边 3渲2 四色阶弯月刀光 + 切线飞溅菱形切风火花（支持直接传自定义 CelSlashPalette 或预设键）
   */
  addCelSlashArc(
    samples: SlashArcSample[],
    decay: number,
    power: number,
    paletteOrKey: SlashPaletteKey | CelSlashPalette,
    opts: CelRibbonRenderOptions = {},
  ): void {
    if (samples.length < 2) return;
    const renderStyle = opts.renderStyle ?? 'shader';
    if (renderStyle !== 'shader') {
      this.addHardEdgedSlashGeometry(samples, decay, power, paletteOrKey, renderStyle, opts.camPos ?? DEFAULT_CAM_POS);
      return;
    }
    const pal: CelSlashPalette =
      typeof paletteOrKey === 'string' ? SLASH_PALETTES[paletteOrKey] : paletteOrKey;
    const inkEnabled = opts.inkLine ?? true;
    const sparkDensity = opts.sparkDensity ?? 1.0;
    const opacity = opts.opacity ?? 1.0;
    const blending = opts.blend === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending;

    const positions: number[] = [];
    const uvs: number[] = [];
    const n = samples.length - 1;
    for (let i = 0; i < n; i++) {
      const a = samples[i]!;
      const b = samples[i + 1]!;
      positions.push(
        a.pIn.x, a.pIn.y, a.pIn.z,
        a.pOut.x, a.pOut.y, a.pOut.z,
        b.pOut.x, b.pOut.y, b.pOut.z,
        a.pIn.x, a.pIn.y, a.pIn.z,
        b.pOut.x, b.pOut.y, b.pOut.z,
        b.pIn.x, b.pIn.y, b.pIn.z,
      );
      uvs.push(a.u, 0, a.u, 1, b.u, 1, a.u, 0, b.u, 1, b.u, 0);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('aSlashUv', new THREE.Float32BufferAttribute(uvs, 2));

    const mat = new THREE.ShaderMaterial({
      vertexShader: CEL_SLASH_VS,
      fragmentShader: CEL_SLASH_FS,
      transparent: true,
      depthWrite: false,
      blending,
      side: THREE.DoubleSide,
      uniforms: {
        uDecay: { value: decay },
        uPower: { value: power },
        uOpacity: { value: opacity },
        uInkEnabled: { value: inkEnabled ? 1.0 : 0.0 },
        uColSteel: { value: pal.steel.clone() },
        uColRim: { value: pal.rim.clone() },
        uColCore: { value: pal.core.clone() },
        uColWhite: { value: pal.white.clone() },
        uColInk: { value: (pal.ink ?? DEFAULT_INK_COLOR).clone() },
      },
    });
    const slashMesh = new THREE.Mesh(geo, mat);
    slashMesh.renderOrder = 10;
    this.group.add(slashMesh);

    if (decay < 0.85 && sparkDensity > 0.05) {
      const stride = Math.max(3, Math.round(9 / clamp01(sparkDensity * 0.5 + 0.5)));
      const sPos: number[] = [];
      const sCol: number[] = [];
      for (let idx = 4; idx < samples.length; idx += stride) {
        const sp = samples[idx]!;
        if (sp.u >= 0.74) continue;
        const life = clamp01(1.0 - decay * 1.15 - sp.u * 0.6);
        if (life <= 0.05) continue;
        const hash = Math.sin(idx * 12.9898 + power * 78.233) * 43758.5453;
        const frac = hash - Math.floor(hash);
        const fly = (0.06 + sp.u * 0.34 + decay * 0.28) * (0.75 + frac * 0.5);
        const sideN = new THREE.Vector3().crossVectors(sp.edgeDir, sp.tipDir).normalize();
        const dir = sp.tipDir
          .clone()
          .multiplyScalar(0.55 + frac * 0.4)
          .addScaledVector(sp.edgeDir, -0.82)
          .normalize();
        const center = sp.pOut
          .clone()
          .addScaledVector(dir, fly)
          .addScaledVector(sideN, (frac - 0.5) * 0.08);
        const len = (0.095 + 0.075 * frac) * life * power;
        const wid = 0.018 * life;

        const pF = center.clone().addScaledVector(dir, len);
        const pB = center.clone().addScaledVector(dir, -len * 0.45);
        const pL = center.clone().addScaledVector(sp.tipDir, wid);
        const pR = center.clone().addScaledVector(sp.tipDir, -wid);

        const c = frac > 0.45 ? pal.sparkA : pal.sparkB;
        sPos.push(
          pF.x, pF.y, pF.z, pL.x, pL.y, pL.z, pB.x, pB.y, pB.z,
          pF.x, pF.y, pF.z, pB.x, pB.y, pB.z, pR.x, pR.y, pR.z,
        );
        for (let k = 0; k < 6; k++) sCol.push(c.r, c.g, c.b);
      }
      if (sPos.length > 0) {
        const sg = new THREE.BufferGeometry();
        sg.setAttribute('position', new THREE.Float32BufferAttribute(sPos, 3));
        sg.setAttribute('color', new THREE.Float32BufferAttribute(sCol, 3));
        const sm = new THREE.MeshBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity: 0.94 * (1 - decay * 0.6) * opacity,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const sparkMesh = new THREE.Mesh(sg, sm);
        sparkMesh.renderOrder = 11;
        this.group.add(sparkMesh);
      }
    }
  }

  /**
   * 3渲2 穿心光枪 + 破风音爆环（支持按 VfxCelPalette 完全数据化配色）
   */
  addCelThrustLance(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    length: number,
    progress: number,
    decay: number,
    palette?: CelSlashPalette,
    ringCount = 2,
    radiusScale = 1.0,
    opacity = 1.0,
  ): void {
    const fade = clamp01(1 - decay);
    if (fade <= 0.02) return;
    const d = dir.clone().normalize();
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
    const curLen = length * (0.35 + 0.65 * Math.min(1, progress * 1.45));

    const coreCol = palette ? palette.white : new THREE.Color(0xfffdf2);
    const outerCol = palette ? palette.core : new THREE.Color(0x7ce8ff);
    const ringColA = palette ? palette.rim : new THREE.Color(0xffd479);
    const ringColB = palette ? palette.core : new THREE.Color(0xa5f3fc);

    const core = new THREE.Mesh(
      new THREE.ConeGeometry(0.068 * fade * radiusScale, curLen, 12, 1, false),
      new THREE.MeshBasicMaterial({
        color: coreCol,
        transparent: true,
        opacity: 0.96 * fade * opacity,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    core.position.copy(origin).addScaledVector(d, curLen * 0.42);
    core.quaternion.copy(quat);
    core.renderOrder = 12;
    this.group.add(core);

    const outer = new THREE.Mesh(
      new THREE.ConeGeometry(0.155 * (0.65 + 0.35 * fade) * radiusScale, curLen * 0.92, 14, 1, true),
      new THREE.MeshBasicMaterial({
        color: outerCol,
        transparent: true,
        opacity: 0.56 * fade * opacity,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    );
    outer.position.copy(origin).addScaledVector(d, curLen * 0.38);
    outer.quaternion.copy(quat);
    outer.renderOrder = 11;
    this.group.add(outer);

    const rings = Math.max(0, Math.min(6, Math.round(ringCount)));
    for (let k = 0; k < rings; k++) {
      const dist = curLen * (0.12 + k * 0.28 + decay * 0.15);
      const r = (0.14 + k * 0.09 + progress * 0.24 + decay * 0.18) * (1 - k * 0.1) * radiusScale;
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(Math.max(0.04, r - 0.036 * radiusScale), r, 28),
        new THREE.MeshBasicMaterial({
          color: k % 2 === 0 ? ringColA : ringColB,
          transparent: true,
          opacity: 0.9 * fade * opacity,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      );
      ring.position.copy(origin).addScaledVector(d, dist);
      ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), d);
      ring.renderOrder = 12;
      this.group.add(ring);
    }
  }

  /**
   * 3渲2 枪口 / 喷口双层硬边焰锥（外焰锥 + 内炽白核）
   */
  addCelMuzzleCone(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    length: number,
    radius: number,
    progress: number,
    palette: CelSlashPalette,
    opacity = 1.0,
    blend: VfxBlendMode = 'additive',
  ): void {
    const fade = evalVfxCurve(progress, 'spike');
    if (fade <= 0.02) return;
    const d = dir.clone().normalize();
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
    const curLen = length * (0.55 + 0.45 * Math.sin(clamp01(progress) * Math.PI));
    const curRad = radius * (0.65 + 0.55 * progress);
    const blending = blend === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending;

    // 外焰层
    const outer = new THREE.Mesh(
      new THREE.ConeGeometry(curRad, curLen, 10, 1, true),
      new THREE.MeshBasicMaterial({
        color: palette.rim,
        transparent: true,
        opacity: 0.85 * fade * opacity,
        depthWrite: false,
        blending,
        side: THREE.DoubleSide,
      }),
    );
    outer.position.copy(origin).addScaledVector(d, curLen * 0.5);
    outer.quaternion.copy(quat);
    outer.renderOrder = 12;
    this.group.add(outer);

    // 内核心亮焰
    const inner = new THREE.Mesh(
      new THREE.ConeGeometry(curRad * 0.52, curLen * 0.68, 8, 1, false),
      new THREE.MeshBasicMaterial({
        color: palette.white,
        transparent: true,
        opacity: 0.96 * fade * opacity,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    inner.position.copy(origin).addScaledVector(d, curLen * 0.34);
    inner.quaternion.copy(quat);
    inner.renderOrder = 13;
    this.group.add(inner);
  }

  /**
   * 3渲2 蓄压闪芒星芒（十字星芒 + 中心晶核）
   */
  addChargeGlint(
    pos: THREE.Vector3,
    intensity: number,
    colorHex = '#FFE38A',
    coreHex = '#FFFFFF',
  ): void {
    if (intensity <= 0.03) return;
    const col = new THREE.Color(colorHex);
    const s = 0.28 * intensity;
    const pts = [
      pos.x - s, pos.y, pos.z, pos.x + s, pos.y, pos.z,
      pos.x, pos.y - s, pos.z, pos.x, pos.y + s, pos.z,
      pos.x, pos.y, pos.z - s, pos.x, pos.y, pos.z + s,
    ];
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const lines = new THREE.LineSegments(
      geo,
      new THREE.LineBasicMaterial({
        color: col,
        transparent: true,
        opacity: Math.min(1, intensity),
        depthWrite: false,
      }),
    );
    lines.renderOrder = 13;
    this.group.add(lines);

    const core = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.065 * intensity, 0),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(coreHex),
        transparent: true,
        opacity: Math.min(1, intensity),
        depthWrite: false,
      }),
    );
    core.position.copy(pos);
    core.renderOrder = 13;
    this.group.add(core);
  }

  /**
   * 3渲2 硬边扩散波环（支持单层/多层同心环、贴地或按法向对齐）
   */
  addImpactShockRing(
    pos: THREE.Vector3,
    progress: number,
    colorHex = '#FFD479',
    maxRadius = 1.45,
    opts: {
      startRadius?: number;
      width?: number;
      ringCount?: number;
      secondaryHex?: string;
      normalDir?: THREE.Vector3;
      opacity?: number;
      blend?: VfxBlendMode;
    } = {},
  ): void {
    const p = clamp01(progress);
    const fade = 1 - p;
    if (fade <= 0.02) return;

    const ringCount = Math.max(1, Math.min(6, Math.round(opts.ringCount ?? 1)));
    const startR = opts.startRadius ?? 0.18;
    const baseThick = opts.width ?? 0.16;
    const opacity = opts.opacity ?? 0.9;
    const blending = opts.blend === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending;

    for (let k = 0; k < ringCount; k++) {
      const kp = clamp01(p - k * 0.14);
      const kFade = 1 - kp;
      if (kFade <= 0.02) continue;
      const r = startR + Math.pow(kp, 0.55) * maxRadius * (1 - k * 0.18);
      const thickness = Math.max(0.025, baseThick * kFade);
      const col = new THREE.Color(k % 2 === 0 ? colorHex : opts.secondaryHex ?? colorHex);
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(Math.max(0.03, r - thickness), r, 36),
        new THREE.MeshBasicMaterial({
          color: col,
          transparent: true,
          opacity: opacity * kFade,
          depthWrite: false,
          blending,
          side: THREE.DoubleSide,
        }),
      );
      if (opts.normalDir) {
        ring.position.copy(pos);
        ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), opts.normalDir.clone().normalize());
      } else {
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(pos.x, Math.max(0.025, pos.y), pos.z);
      }
      ring.renderOrder = 10;
      this.group.add(ring);
    }
  }

  /**
   * 3渲2 命中/弹反/拼刀爆裂火星（放射状菱形锋芒 + 中心闪核）
   */
  addHitSparkBurst(
    pos: THREE.Vector3,
    progress: number,
    colorHex = '#FFE082',
    scale = 1.0,
    seed = 1,
    opts: { particleCount?: number; primaryHex?: string; opacity?: number } = {},
  ): void {
    const p = clamp01(progress);
    const fade = 1 - p;
    if (fade <= 0.02) return;
    const colA = new THREE.Color(opts.primaryHex ?? '#FFFFFF');
    const colB = new THREE.Color(colorHex);
    const opacity = opts.opacity ?? 0.96;

    const sPos: number[] = [];
    const sCol: number[] = [];
    const count = Math.max(3, Math.min(48, Math.round(opts.particleCount ?? 12)));
    for (let i = 0; i < count; i++) {
      const h1 = Math.sin((i + 1) * 19.31 + seed * 73.17) * 43758.5453;
      const f1 = h1 - Math.floor(h1);
      const h2 = Math.sin((i + 7) * 41.73 + seed * 29.41) * 43758.5453;
      const f2 = h2 - Math.floor(h2);

      const az = (i / count) * Math.PI * 2 + f1 * 0.45;
      const el = (f2 - 0.38) * 1.15;
      const dir = new THREE.Vector3(
        Math.cos(az) * Math.cos(el),
        Math.sin(el),
        Math.sin(az) * Math.cos(el),
      ).normalize();
      const perp = new THREE.Vector3(-dir.z, 0.25, dir.x).normalize();

      const dist = (0.06 + Math.pow(p, 0.52) * (0.72 + f1 * 0.58)) * scale;
      const len = (0.14 + f2 * 0.14) * fade * scale;
      const wid = 0.024 * fade * scale;

      const c = pos.clone().addScaledVector(dir, dist);
      const pF = c.clone().addScaledVector(dir, len);
      const pB = c.clone().addScaledVector(dir, -len * 0.45);
      const pL = c.clone().addScaledVector(perp, wid);
      const pR = c.clone().addScaledVector(perp, -wid);

      const col = i % 3 === 0 ? colA : colB;
      sPos.push(
        pF.x, pF.y, pF.z, pL.x, pL.y, pL.z, pB.x, pB.y, pB.z,
        pF.x, pF.y, pF.z, pB.x, pB.y, pB.z, pR.x, pR.y, pR.z,
      );
      for (let k = 0; k < 6; k++) sCol.push(col.r, col.g, col.b);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(sPos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(sCol, 3));
    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: opacity * fade,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    mesh.renderOrder = 14;
    this.group.add(mesh);

    if (p < 0.35) {
      this.addChargeGlint(pos, (1 - p / 0.35) * 1.3 * scale, colorHex, opts.primaryHex ?? '#FFFFFF');
    }
  }

  /**
   * 3渲2 扇形硬边弧光（使用统一四色阶 CelSlashShader，不再使用扁平纯色网格）
   */
  private addCelSweptArc(
    asset: ActionAssetData,
    pose: EvaluatedPose,
    progress: number,
    palette: CelSlashPalette,
    width: number,
    power: number,
    opts: CelRibbonRenderOptions = {},
  ): void {
    const hw = asset.hitWindows[0];
    const [y0, y1] = VERTICAL_PLANE_BOUNDS[hw?.geometry.verticalPlane ?? 'mid'];
    const ym = (y0 + y1) * 0.5;
    const rMax = (hw?.geometry.maxReach ?? 2.2) - 0.06;
    const rMin = Math.max(0.2, rMax - width);
    const a0 = hw?.geometry.arcStartRad ?? -1.1;
    const a1 = lerp(a0, hw?.geometry.arcEndRad ?? 1.1, Math.min(1, progress * 1.45));

    const steps = 36;
    const samples: SlashArcSample[] = [];
    const rotM = new THREE.Matrix3().setFromMatrix4(pose.bodyRootMatrix);

    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      // u=0 为前沿 a1，u=1 为尾迹 a0
      const ang = lerp(a1, a0, u);
      const localIn = new THREE.Vector3(Math.sin(ang) * rMin, ym, Math.cos(ang) * rMin);
      const localOut = new THREE.Vector3(Math.sin(ang) * rMax, ym, Math.cos(ang) * rMax);
      const pIn = localIn.applyMatrix4(pose.bodyRootMatrix);
      const pOut = localOut.applyMatrix4(pose.bodyRootMatrix);
      const tipDir = new THREE.Vector3(Math.sin(ang), 0, Math.cos(ang)).applyMatrix3(rotM).normalize();
      const edgeDir = new THREE.Vector3(Math.cos(ang), 0, -Math.sin(ang)).applyMatrix3(rotM).normalize();
      samples.push({ pIn, pOut, edgeDir, tipDir, u });
    }
    this.addCelSlashArc(samples, clamp01((progress - 0.45) * 1.8), power, palette, opts);
  }

  /**
   * 消费独立 VfxAssetData 的全部图层，按统一协议渲染
   */
  private renderVfxAssetLayer(
    layer: VfxLayerSpec,
    vfxAsset: VfxAssetData,
    cue: VfxCueEvent,
    actionAsset: ActionAssetData,
    weaponSockets: SocketDefinition[] | undefined,
    pose: EvaluatedPose,
    t: number,
    cueProgress: number,
    worldAnchor: THREE.Matrix4 | undefined,
    cameraOut: CameraCueFeedback,
  ): void {
    const delay = clamp01(layer.delayNorm ?? 0);
    const dur = Math.max(0.01, Math.min(1 - delay, layer.durationNorm ?? 1 - delay));
    if (cueProgress < delay || cueProgress > delay + dur) return;
    const lp = clamp01((cueProgress - delay) / dur);

    const pal = resolveCelPalette(vfxAsset.palette, layer.paletteOverride);
    const p = layer.params ?? {};
    const cueIntensity = cue.intensity ?? 1.0;
    const cueScale = cue.scale ?? 1.0;
    const power = (p.power ?? 1.0) * cueIntensity;
    const scale = (p.scale ?? 1.0) * cueScale;
    const opacity = clamp01(p.opacity ?? 0.96);
    const curveVal = evalVfxCurve(lp, p.fadeCurve ?? 'ease_out');

    const primarySock = pose.sockets[cue.socket] ?? pose.sockets.weapon_main ?? pose.sockets.body;
    const secondarySock = cue.secondarySocket ? pose.sockets[cue.secondarySocket] : undefined;

    const getOrigin = (): THREE.Vector3 => {
      const base = primarySock ? primarySock.position.clone() : new THREE.Vector3();
      if (layer.offsetLocal && primarySock) {
        const off = new THREE.Vector3(...layer.offsetLocal).applyQuaternion(primarySock.quaternion);
        base.add(off);
      } else if (layer.offsetLocal) {
        base.add(new THREE.Vector3(...layer.offsetLocal));
      }
      return base;
    };

    const getDir = (): THREE.Vector3 => {
      const align = layer.align ?? (secondarySock ? 'socket_pair' : 'socket_forward');
      if (align === 'socket_pair' && primarySock && secondarySock) {
        const diff = secondarySock.position.clone().sub(primarySock.position);
        if (diff.lengthSq() > 1e-6) return diff.normalize();
      }
      if (align === 'actor_facing') {
        const rot = new THREE.Matrix3().setFromMatrix4(pose.bodyRootMatrix);
        return new THREE.Vector3(0, 0, 1).applyMatrix3(rot).normalize();
      }
      if (primarySock) {
        return new THREE.Vector3(0, 0, 1).applyQuaternion(primarySock.quaternion).normalize();
      }
      return new THREE.Vector3(0, 0, 1);
    };

    if (layer.kind === 'cel_ribbon') {
      if (!cue.secondarySocket) {
        this.addCelSweptArc(actionAsset, pose, lp, pal, (p.width ?? 0.36) * scale, power, {
          inkLine: p.inkLine ?? true,
          sparkDensity: p.sparkDensity ?? 1.0,
          opacity,
          blend: layer.blend,
        });
        return;
      }
      const steps = Math.max(8, Math.min(96, Math.round(p.sampleCount ?? 48)));
      const samples: SlashArcSample[] = [];
      const layerStartT = lerp(cue.tStart, cue.tEnd, delay);
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const st = lerp(t, layerStartT, u);
        const sp = evaluateActionPose(actionAsset, weaponSockets, st, worldAnchor);
        const a = sp.sockets[cue.socket];
        const b = sp.sockets[cue.secondarySocket];
        if (a && b) {
          const tipDir = b.position.clone().sub(a.position).normalize();
          const edgeDir = new THREE.Vector3(1, 0, 0).applyQuaternion(a.quaternion).normalize();
          samples.push({ pIn: a.position.clone(), pOut: b.position.clone(), edgeDir, tipDir, u });
        }
      }
      this.addCelSlashArc(samples, lp * 0.48, power, pal, {
        inkLine: p.inkLine ?? true,
        sparkDensity: p.sparkDensity ?? 1.0,
        opacity,
        blend: layer.blend,
        renderStyle: p.styleMode ?? 'shader',
      });
    } else if (layer.kind === 'cel_arc') {
      this.addCelSweptArc(actionAsset, pose, lp, pal, (p.width ?? 0.42) * scale, power, {
        inkLine: p.inkLine ?? true,
        sparkDensity: p.sparkDensity ?? 0.9,
        opacity,
        blend: layer.blend,
      });
    } else if (layer.kind === 'cel_lance') {
      const origin = getOrigin();
      const dir = getDir();
      const len = (p.length ?? 2.35) * scale;
      const decay = Math.max(0, (lp - 0.48) / 0.52);
      this.addCelThrustLance(origin, dir, len, lp, decay, pal, p.ringCount ?? 2, scale, opacity);
    } else if (layer.kind === 'cel_ring') {
      const origin = getOrigin();
      const isGround = (layer.align ?? 'world_up') === 'world_up';
      this.addImpactShockRing(origin, lp, `#${pal.core.getHexString()}`, (p.maxRadius ?? 1.35) * scale, {
        startRadius: (p.radius ?? 0.16) * scale,
        width: (p.width ?? 0.15) * scale,
        ringCount: p.ringCount ?? 1,
        secondaryHex: `#${pal.rim.getHexString()}`,
        normalDir: isGround ? undefined : getDir(),
        opacity,
        blend: layer.blend,
      });
    } else if (layer.kind === 'cel_glint') {
      const origin = getOrigin();
      this.addChargeGlint(
        origin,
        curveVal * power * scale,
        `#${pal.core.getHexString()}`,
        `#${pal.white.getHexString()}`,
      );
    } else if (layer.kind === 'cel_burst') {
      const origin = getOrigin();
      this.addHitSparkBurst(origin, lp, `#${pal.sparkB.getHexString()}`, scale * Math.sqrt(power), p.seed ?? 1, {
        particleCount: p.particleCount ?? 12,
        primaryHex: `#${pal.sparkA.getHexString()}`,
        opacity,
      });
    } else if (layer.kind === 'cel_cone') {
      const origin = getOrigin();
      const dir = getDir();
      this.addCelMuzzleCone(
        origin,
        dir,
        (p.length ?? 0.65) * scale,
        (p.radius ?? 0.16) * scale,
        lp,
        pal,
        opacity,
        layer.blend ?? 'additive',
      );
    } else if (layer.kind === 'camera_cue') {
      cameraOut.hitstopMs = Math.max(cameraOut.hitstopMs, (p.hitstopMs ?? 0) * cueIntensity);
      cameraOut.shakeAmp = Math.max(cameraOut.shakeAmp, (p.shakeAmp ?? 0) * cueIntensity * curveVal);
    }
  }

  /**
   * 驱动解耦后的 ActionAssetData.vfxCues（通过 VfxRegistry 路由至独立 *.vfx.json）
   */
  updateForAction(
    asset: ActionAssetData,
    weaponSockets: SocketDefinition[] | undefined,
    pose: EvaluatedPose,
    t: number,
    registry: VfxRegistry,
    weaponBindings?: Record<VfxCueSlot, VfxAssetId> | null,
    overrideBindings?: Record<VfxCueSlot, VfxAssetId> | null,
    worldAnchor?: THREE.Matrix4,
  ): CameraCueFeedback {
    this.clear();
    const feedback: CameraCueFeedback = { hitstopMs: 0, shakeAmp: 0 };

    for (const cue of asset.vfxCues ?? []) {
      if (t < cue.tStart || t > cue.tEnd) continue;
      const vfxAsset = registry.resolveCue(cue, weaponBindings, overrideBindings);
      if (!vfxAsset) continue;

      const cueProgress = clamp01((t - cue.tStart) / Math.max(1e-4, cue.tEnd - cue.tStart));
      for (const layer of vfxAsset.layers) {
        this.renderVfxAssetLayer(
          layer,
          vfxAsset,
          cue,
          asset,
          weaponSockets,
          pose,
          t,
          cueProgress,
          worldAnchor,
          feedback,
        );
      }
    }

    return feedback;
  }

  /**
   * 100% 不透明硬边 3渲2 刀光几何条带（严格对齐 artifacts：cel_scar / chiburi_whip / fractured_draw / blunt_smash）
   */
  private addHardEdgedSlashGeometry(
    samples: SlashArcSample[],
    decay: number,
    power: number,
    paletteOrKey: SlashPaletteKey | CelSlashPalette,
    style: Exclude<SlashRenderStyle, 'shader'>,
    camPos: THREE.Vector3,
  ): void {
    const batch = new SolidCelTriBatch();
    const n = samples.length;
    const tmpA = new THREE.Vector3();
    const tmpB = new THREE.Vector3();
    const tmpC = new THREE.Vector3();
    const tmpD = new THREE.Vector3();
    const camDir = new THREE.Vector3();

    const pushLayerStrip = (
      rInOff: (u: number) => number,
      rOutOff: (u: number) => number,
      colFn: (u: number) => SrgbRgb,
      camOffset: number,
      skipFn?: (u: number, idx: number) => boolean,
    ) => {
      for (let i = 0; i < n - 1; i++) {
        const s0 = samples[i]!;
        const s1 = samples[i + 1]!;
        if (skipFn && skipFn(s0.u, i)) continue;
        camDir.copy(camPos).sub(s0.pOut).normalize();
        const z0 = camOffset;
        camDir.multiplyScalar(z0);
        tmpA.copy(s0.pOut).addScaledVector(s0.tipDir, rInOff(s0.u)).add(camDir);
        tmpB.copy(s0.pOut).addScaledVector(s0.tipDir, rOutOff(s0.u)).add(camDir);

        camDir.copy(camPos).sub(s1.pOut).normalize().multiplyScalar(z0);
        tmpC.copy(s1.pOut).addScaledVector(s1.tipDir, rInOff(s1.u)).add(camDir);
        tmpD.copy(s1.pOut).addScaledVector(s1.tipDir, rOutOff(s1.u)).add(camDir);

        const c = colFn(s0.u);
        batch.tri(tmpA, tmpB, tmpD, c);
        batch.tri(tmpA, tmpD, tmpC, c);
      }
    };

    const isPaletteObj = typeof paletteOrKey !== 'string';
    const palKey = typeof paletteOrKey === 'string' ? paletteOrKey : '';
    const isSheathCyan = palKey === 'katana_sheath_cyan';
    const isScytheViolet = palKey === 'scythe_violet';
    const isCustomPalette = !isSheathCyan && palKey !== 'katana_amber' && palKey !== 'katana_eject';

    if (style === 'chiburi_whip') {
      const shrink = Math.pow(1.0 - clamp01(decay), 1.45);
      if (shrink < 0.03) return;
      const env = (u: number) => Math.pow(Math.sin(u * Math.PI), 0.76) * (1.0 - 0.14 * u);
      pushLayerStrip(
        (u) => -0.09 * env(u) * shrink,
        (u) => +0.012 * env(u) * shrink,
        () => [0.68, 0.88, 1.0],
        0.000,
      );
      pushLayerStrip(
        (u) => -0.042 * env(u) * shrink,
        (u) => +0.006 * env(u) * shrink,
        () => [0.97, 0.99, 1.0],
        0.010,
      );
      batch.flushToGroup(this.group, 10);
      return;
    }

    if (style === 'blunt_smash') {
      const shrink = 1.0 - clamp01(decay) * 0.92;
      if (shrink < 0.03) return;
      pushLayerStrip(
        (u) => -0.09 * Math.sin(u * Math.PI) * shrink,
        (u) => +0.04 * Math.sin(u * Math.PI),
        () => [1.0, 0.96, 0.84],
        0.012,
        (u, i) => u > 0.78 && i % 2 === 0,
      );
      pushLayerStrip(
        (u) => -0.24 * Math.sin(u * Math.PI) * shrink,
        (u) => -0.06 * Math.sin(u * Math.PI) * shrink,
        (u) => (u > 0.55 ? [0.85, 0.38, 0.12] : [1.0, 0.68, 0.18]),
        0.000,
        (u, i) => u > 0.65 && i % 3 === 1,
      );
      pushLayerStrip(
        (u) => -0.32 * Math.sin(u * Math.PI) * shrink,
        (u) => -0.25 * Math.sin(u * Math.PI) * shrink,
        () => [0.08, 0.10, 0.16],
        -0.010,
        (u, i) => u > 0.58 || i % 4 === 0,
      );
      batch.flushToGroup(this.group, 10);
      return;
    }

    if (style === 'fractured_draw') {
      const shrink = 1.0 - clamp01(decay) * 0.92;
      if (shrink < 0.03) return;
      // Layer 1 (+0.010): Pure white razor primary cutting needle
      pushLayerStrip(
        (u) => {
          const e = Math.sin(clamp01(u * 1.05) * Math.PI);
          return -(0.015 + 0.14 * Math.pow(e, 0.7)) * shrink * power;
        },
        () => 0,
        (u) => (u + decay * 1.1 > 0.82 ? [1.0, 0.34, 0.28] : [0.96, 0.99, 1.0]),
        0.010,
        (u, i) => u > 0.78 && i % 3 === 0,
      );
      // Layer 2 (+0.000): Fractured electric blue -> violet -> crimson inner shear blade
      pushLayerStrip(
        (u) => {
          const e = Math.sin(u * Math.PI);
          const tooth = Math.floor(u * 18) % 2 === 0 ? 0.07 : 0.0;
          const w = (0.02 + 0.24 * Math.pow(e, 0.85) - tooth * u) * shrink * power;
          return -0.02 - Math.max(0, w);
        },
        () => -0.02,
        (u) => {
          const rShift = u * 0.6 + decay * 1.25;
          if (rShift > 0.90) return [0.98, 0.16, 0.20];
          if (rShift > 0.62) return [0.68, 0.18, 0.96];
          return [0.06, 0.68, 1.0];
        },
        0.000,
        (u, i) => (u > 0.62 && i % 4 === 1) || (u > 0.82 && i % 2 === 0),
      );
      // Layer 3 (-0.010): Crisp ink graphic contour blade
      pushLayerStrip(
        (u) => -0.22 - (0.012 + 0.065 * Math.sin(u * Math.PI)) * shrink,
        () => -0.22,
        () => [0.06, 0.08, 0.14],
        -0.010,
        (u, i) => u > 0.58 || i % 5 === 2,
      );
      // Layer 4 (+0.018): Outer detached ultra-thin high-speed needle arc (+14cm outside tip)
      pushLayerStrip(
        (u) => 0.14 - 0.032 * Math.sin(u * Math.PI) * shrink,
        (u) => 0.14 + 0.012 * Math.sin(u * Math.PI) * shrink,
        (u) => (u + decay > 0.72 ? [1.0, 0.22, 0.24] : [0.22, 0.88, 1.0]),
        0.018,
        (u, i) => u < 0.08 || u > 0.76 || i % 6 === 0,
      );

      // Shattering blue -> red crystal shard needles along the draw arc
      if (decay < 0.86) {
        const upVec = new THREE.Vector3(0, 1, 0);
        const right = new THREE.Vector3();
        const up = new THREE.Vector3();
        const vDir = new THREE.Vector3();
        const velDir = new THREE.Vector3();
        const center = new THREE.Vector3();
        for (let idx = 2; idx < n; idx += 2) {
          const sp = samples[idx]!;
          const age = clamp01(decay * 1.1 + sp.u * 0.68);
          if (age >= 0.96) continue;
          const h1 = hash1(idx * 11.3);
          const h2 = hash1(idx * 27.9);
          const h3 = hash1(idx * 43.1);
          const drift = (1 - Math.exp(-age * 3.8)) * (0.24 + h3 * 0.44);
          velDir
            .copy(sp.tipDir)
            .multiplyScalar(0.45 + h2 * 0.4)
            .addScaledVector(sp.edgeDir, -0.58)
            .add(new THREE.Vector3(0, 0.48 + h1 * 0.35, 0))
            .normalize();
          center.copy(sp.pOut).addScaledVector(sp.tipDir, -0.25 + h1 * 0.35).addScaledVector(velDir, drift);
          const size = (0.048 + 0.045 * h2) * Math.pow(1 - age, 1.25);
          if (size < 0.005) continue;
          vDir.copy(camPos).sub(center).normalize();
          right.crossVectors(upVec, vDir).normalize();
          up.crossVectors(vDir, right).normalize();
          const aSpin = h2 * Math.PI + age * 3.2;
          const ax = right.clone().multiplyScalar(Math.cos(aSpin)).addScaledVector(up, Math.sin(aSpin));
          const orAxis = right.clone().multiplyScalar(-Math.sin(aSpin)).addScaledVector(up, Math.cos(aSpin));
          const shardCol: SrgbRgb =
            age < 0.28 ? [0.14, 0.88, 1.0] : age < 0.44 ? [0.74, 0.20, 0.98] : [1.0, 0.16, 0.20];
          const p0 = center.clone().addScaledVector(ax, size * 2.1);
          const p1 = center.clone().addScaledVector(orAxis, size * 0.38);
          const p2 = center.clone().addScaledVector(ax, -size * 1.1);
          const p3 = center.clone().addScaledVector(orAxis, -size * 0.28);
          batch.tri(p0, p1, p2, shardCol);
          batch.tri(p0, p2, p3, shardCol);
        }
      }
      batch.flushToGroup(this.group, 10);
      return;
    }

    // style === 'cel_scar' (普攻 1~3 段 炽橙刃痕 & 收刀斩 ①②③④ 极光电青→绯红刃痕)
    const shrink = Math.pow(1.0 - clamp01(decay), 1.45);
    if (shrink < 0.03) return;
    const isHeavy = power >= 1.2;
    const env = (u: number) => Math.pow(Math.sin(u * Math.PI), 0.76) * (1.0 - 0.14 * u);
    const pal = typeof paletteOrKey === 'string' ? SLASH_PALETTES[paletteOrKey] : paletteOrKey;

    // Layer 1 (+0.000): Outer crescent
    pushLayerStrip(
      (u) => -(isSheathCyan ? 0.29 : isScytheViolet ? 0.40 : 0.28) * env(u) * shrink * power,
      (u) => +(isSheathCyan ? 0.026 : isScytheViolet ? 0.028 : 0.022) * env(u) * shrink,
      (u) => {
        if (isSheathCyan) {
          const shift = u * 0.62 + decay * 0.95;
          if (shift > 0.84) return [1.0, 0.16, 0.22];
          if (shift > 0.64) return [0.66, 0.24, 1.0];
          return [0.08, 0.86, 1.0];
        }
        const shift = u * 0.65 + decay * 0.85;
        if (isCustomPalette && pal) {
          if (shift > 0.72) return [pal.steel.r, pal.steel.g, pal.steel.b];
          if (shift > 0.45) return [pal.rim.r, pal.rim.g, pal.rim.b];
          return [pal.core.r, pal.core.g, pal.core.b];
        }
        if (shift > 0.78) return pal ? [pal.rim.r, pal.rim.g, pal.rim.b] : [0.92, 0.16, 0.14];
        return isHeavy ? [1.0, 0.68, 0.18] : [1.0, 0.54, 0.12];
      },
      0.000,
    );

    // Layer 2 (+0.010): Surgical pure-white razor cutting edge
    pushLayerStrip(
      (u) => -(isSheathCyan ? 0.125 : isScytheViolet ? 0.16 : 0.12) * env(u) * shrink * power,
      (u) => +(isSheathCyan ? 0.010 : isScytheViolet ? 0.012 : 0.008) * env(u) * shrink,
      () => (isCustomPalette && pal ? [pal.white.r, pal.white.g, pal.white.b] : [0.98, 0.99, 1.0]),
      0.010,
    );

    // Layer 3 (+0.020): Stark pitch-black deep blade-scar slit inside the white edge
    const palInk = isCustomPalette && pal ? (pal as Partial<CelSlashPalette>).ink : undefined;
    pushLayerStrip(
      (u) => -(isSheathCyan ? 0.205 : isScytheViolet ? 0.25 : 0.19) * env(u) * shrink * power,
      (u) => -(isSheathCyan ? 0.100 : isScytheViolet ? 0.135 : 0.095) * env(u) * shrink * power,
      () => (palInk ? [palInk.r, palInk.g, palInk.b] : [0.03, 0.04, 0.08]),
      0.020,
    );

    // Layer 4 (+0.028): Heavy 3rd hit, Sheath-slash & Scythe detached outer blade-wind needle!
    if (isHeavy || isSheathCyan || isScytheViolet) {
      const needleOff = isScytheViolet ? 0.14 : isSheathCyan ? 0.105 : 0.10;
      pushLayerStrip(
        (u) => needleOff - 0.028 * env(u) * shrink,
        (u) => needleOff + 0.012 * env(u) * shrink,
        (u) => {
          if (isSheathCyan) return u + decay > 0.68 ? [1.0, 0.18, 0.24] : [0.16, 0.88, 1.0];
          if (isCustomPalette && pal) {
            return u + decay > 0.66
              ? [pal.core.r, pal.core.g, pal.core.b]
              : [pal.sparkA.r, pal.sparkA.g, pal.sparkA.b];
          }
          return u + decay > 0.65 ? [1.0, 0.36, 0.14] : [1.0, 0.96, 0.84];
        },
        0.028,
      );
    }

    // The vector blades have nozzle exhaust on a swing. Their sparks come from contact.
    if (decay < 0.82 && paletteOrKey !== 'vector_jade') {
      const sideN = new THREE.Vector3();
      const dir = new THREE.Vector3();
      const center = new THREE.Vector3();
      const perpS = new THREE.Vector3();
      for (let idx = 2; idx < n; idx += 6) {
        const sp = samples[idx]!;
        if (sp.u >= 0.72) continue;
        const life = clamp01(1.0 - decay * 1.18 - sp.u * 0.55);
        if (life <= 0.08) continue;
        const hash = Math.sin(idx * 12.9898 + power * 78.233) * 43758.5453;
        const frac = hash - Math.floor(hash);
        const fly = (0.06 + sp.u * 0.34 + decay * 0.30) * (0.75 + frac * 0.5);
        sideN.crossVectors(sp.edgeDir, sp.tipDir).normalize();
        dir
          .copy(sp.tipDir)
          .multiplyScalar(0.50 + frac * 0.35)
          .addScaledVector(sp.edgeDir, -0.84)
          .normalize();
        center.copy(sp.pOut).addScaledVector(dir, fly).addScaledVector(sideN, (frac - 0.5) * 0.07);
        const sz = Math.pow(life, 1.35);
        const len = (0.11 + 0.08 * frac) * sz * power;
        const wid = 0.013 * sz;
        if (len < 0.008) continue;
        perpS.crossVectors(dir, camPos.clone().sub(center)).normalize();
        const pF = center.clone().addScaledVector(dir, len);
        const pB = center.clone().addScaledVector(dir, -len * 0.55);
        const pL = center.clone().addScaledVector(perpS, wid);
        const pR = center.clone().addScaledVector(perpS, -wid);
        const cCore: SrgbRgb = isSheathCyan
          ? sp.u + decay > 0.62
            ? [1.0, 0.16, 0.22]
            : [0.10, 0.88, 1.0]
          : isCustomPalette && pal
            ? frac > 0.42
              ? [pal.sparkA.r, pal.sparkA.g, pal.sparkA.b]
              : [pal.sparkB.r, pal.sparkB.g, pal.sparkB.b]
            : frac > 0.42
              ? [1.0, 0.96, 0.80]
              : [1.0, 0.46, 0.12];
        batch.tri(pF, pL, pB, cCore);
        batch.tri(pF, pB, pR, cCore);
      }
    }

    batch.flushToGroup(this.group, 10);
  }

  /**
   * 机关鞘握柄解锁闪 / 咔嗒锁止星芒 + 碎裂扩圈（完全对齐 drawLockFlash / drawSheathEnergyFX）
   */
  addTriggerStarburst(
    center: THREE.Vector3,
    camPos: THREE.Vector3,
    intensity: number,
    scale = 1.0,
    fractureRing = true,
  ): void {
    const f = clamp01(intensity);
    if (f <= 0.04) return;
    const batch = new SolidCelTriBatch();
    const vDir = camPos.clone().sub(center).normalize();
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), vDir).normalize();
    const up = new THREE.Vector3().crossVectors(vDir, right).normalize();
    const p = 1 - f;
    const rLen = (0.14 + p * 0.28) * f * scale;
    const rWid = 0.022 * f * scale;
    const cWhite: SrgbRgb = [0.98, 1.0, 1.0];
    const cCyan: SrgbRgb = [0.12, 0.88, 1.0];
    const d1 = right.clone().add(up).normalize();
    const d2 = right.clone().sub(up).normalize();

    for (const [axis, ortho, mult, c] of [
      [right, up, 1.65, cWhite],
      [up, right, 1.12, cWhite],
      [d1, d2, 0.82, cCyan],
      [d2, d1, 0.82, cCyan],
    ] as const) {
      const p0 = center.clone().addScaledVector(axis, rLen * mult);
      const p1 = center.clone().addScaledVector(ortho, rWid * 0.72);
      const p2 = center.clone().addScaledVector(axis, -rLen * mult);
      const p3 = center.clone().addScaledVector(ortho, -rWid * 0.72);
      batch.tri(p0, p1, p2, c);
      batch.tri(p0, p2, p3, c);
    }

    const r0 = (0.06 + p * 0.20) * scale;
    const r1 = r0 + 0.023 * f * scale;
    if (r1 - r0 > 0.003) {
      const segs = 16;
      for (let i = 0; i < segs; i++) {
        if (fractureRing && f < 0.55 && i % 3 === 1) continue;
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = ((i + 1) / segs) * Math.PI * 2;
        const dir0 = right.clone().multiplyScalar(Math.cos(a0)).addScaledVector(up, Math.sin(a0));
        const dir1 = right.clone().multiplyScalar(Math.cos(a1)).addScaledVector(up, Math.sin(a1));
        batch.quad(
          center.clone().addScaledVector(dir0, r0),
          center.clone().addScaledVector(dir0, r1),
          center.clone().addScaledVector(dir1, r1),
          center.clone().addScaledVector(dir1, r0),
          cCyan,
        );
      }
    }
    batch.flushToGroup(this.group, 13);
  }

  /**
   * 整鞘缠绕电青脉冲流光（从鞘尾 y=0.98 涌向鞘口 y=-0.02）
   */
  addSheathEnergyStreaks(sheathMatrix: THREE.Matrix4, energy: number, time: number): void {
    if (energy <= 0.04) return;
    const batch = new SolidCelTriBatch();
    const rot = new THREE.Matrix3().setFromMatrix4(sheathMatrix);
    const axisY = new THREE.Vector3(0, 1, 0).applyMatrix3(rot).normalize();
    const axisX = new THREE.Vector3(1, 0, 0).applyMatrix3(rot).normalize();
    const axisZ = new THREE.Vector3(0, 0, 1).applyMatrix3(rot).normalize();
    const amp = Math.min(1, energy);

    for (let i = 0; i < 16; i++) {
      const h = hash1(i * 3.7);
      const flow = (h + time * (2.2 + energy * 1.4)) % 1.0;
      const ly = lerp(0.98, -0.02, flow);
      const ang = h * Math.PI * 2 + flow * 5.2 + time * 4.0;
      const rad = 0.075 + 0.035 * Math.sin(flow * Math.PI) * energy;
      const center = new THREE.Vector3(Math.cos(ang) * rad, ly, Math.sin(ang) * rad).applyMatrix4(sheathMatrix);
      const len = (0.07 + 0.09 * hash1(i * 9.1)) * amp;
      const wid = 0.015 * amp;
      const perp = axisX.clone().multiplyScalar(-Math.sin(ang)).addScaledVector(axisZ, Math.cos(ang)).normalize();
      const c: SrgbRgb = i % 3 === 0 ? [0.92, 0.99, 1.0] : [0.16, 0.78, 1.0];
      const pF = center.clone().addScaledVector(axisY, -len);
      const pB = center.clone().addScaledVector(axisY, len * 0.55);
      const pL = center.clone().addScaledVector(perp, wid);
      const pR = center.clone().addScaledVector(perp, -wid);
      batch.tri(pF, pL, pB, c);
      batch.tri(pF, pB, pR, c);
    }
    batch.flushToGroup(this.group, 12);
  }

  /**
   * 鞘尾高压喷口 8 枚逆向锐刺喷流（弹射爆发瞬间）
   */
  addEjectorExhaustDarts(sheathMatrix: THREE.Matrix4, localY: number, intensity: number): void {
    const eb = clamp01(intensity);
    if (eb <= 0.04) return;
    const batch = new SolidCelTriBatch();
    const noz = new THREE.Vector3(0, localY, 0).applyMatrix4(sheathMatrix);
    const rot = new THREE.Matrix3().setFromMatrix4(sheathMatrix);
    const jetDir = new THREE.Vector3(0, 1, 0).applyMatrix3(rot).normalize();
    const axX = new THREE.Vector3(1, 0, 0).applyMatrix3(rot).normalize();
    const axZ = new THREE.Vector3(0, 0, 1).applyMatrix3(rot).normalize();

    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.3;
      const spread = axX.clone().multiplyScalar(Math.cos(a)).addScaledVector(axZ, Math.sin(a)).normalize();
      const dir = jetDir.clone().addScaledVector(spread, 0.32).normalize();
      const d = (0.06 + (1 - eb) * 0.42) * (0.7 + 0.5 * hash1(i * 5.1));
      const p0 = noz.clone().addScaledVector(dir, d);
      const p1 = p0.clone().addScaledVector(dir, 0.16 * eb);
      const pL = p0.clone().addScaledVector(spread, 0.022 * eb);
      const pR = p0.clone().addScaledVector(spread, -0.022 * eb);
      batch.tri(p1, pL, pR, i % 2 === 0 ? [0.85, 0.98, 1.0] : [0.22, 0.78, 1.0]);
    }
    batch.flushToGroup(this.group, 12);
  }

  /**
   * 重砸 10 枚径向硬边鎏金/白炽棘刺爆裂（对齐 drawBashVFX #2）
   */
  addRadialImpactSpikes(tailPos: THREE.Vector3, progress: number): void {
    const p = clamp01(progress);
    const imp = 1 - p;
    if (imp <= 0.04) return;
    const batch = new SolidCelTriBatch();
    const gy = Math.max(0.025, tailPos.y * 0.25);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + 0.2;
      const rBase = 0.08 + p * 0.42;
      const rTip = rBase + (0.28 + 0.14 * hash1(i * 5.3)) * imp;
      const wid = 0.042 * imp;
      const dx = Math.cos(a);
      const dz = Math.sin(a);
      const px = -dz;
      const pz = dx;
      const c: SrgbRgb = i % 2 === 0 ? [1.0, 0.74, 0.20] : [1.0, 0.96, 0.84];
      batch.tri(
        new THREE.Vector3(tailPos.x + dx * rBase + px * wid, gy + 0.02, tailPos.z + dz * rBase + pz * wid),
        new THREE.Vector3(tailPos.x + dx * rTip, gy + 0.04 + 0.08 * imp, tailPos.z + dz * rTip),
        new THREE.Vector3(tailPos.x + dx * rBase - px * wid, gy + 0.02, tailPos.z + dz * rBase - pz * wid),
        c,
      );
    }
    batch.flushToGroup(this.group, 11);
  }

  /**
   * 实心鞘直刺：6 道硬边鎏金白炽矛戟风翼 + 2 道碎裂压力环（对齐 drawBashVFX #3）
   */
  addSheathThrustSpearFins(sheathMatrix: THREE.Matrix4, localTipY: number, progress: number): void {
    if (progress <= 0.04 || progress >= 1.75) return;
    const life = progress <= 1.0 ? Math.min(1, progress * 3.0) : clamp01(1 - (progress - 1.0) / 0.75);
    if (life <= 0.03) return;
    const batch = new SolidCelTriBatch();
    const tipPos = new THREE.Vector3(0, localTipY, 0).applyMatrix4(sheathMatrix);
    const rot = new THREE.Matrix3().setFromMatrix4(sheathMatrix);
    const fwd = new THREE.Vector3(0, 1, 0).applyMatrix3(rot).normalize();
    const axX = new THREE.Vector3(1, 0, 0).applyMatrix3(rot).normalize();
    const axZ = new THREE.Vector3(0, 0, 1).applyMatrix3(rot).normalize();

    const len = 0.92 * Math.min(1, progress * 1.4) * (0.4 + 0.6 * life);
    const rad = 0.18 * life;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.25;
      const out = axX.clone().multiplyScalar(Math.cos(a)).addScaledVector(axZ, Math.sin(a));
      const side = axX.clone().multiplyScalar(-Math.sin(a)).addScaledVector(axZ, Math.cos(a));
      const base = tipPos.clone().addScaledVector(fwd, -len * (0.78 + 0.22 * (i % 2)));
      const pOut = base.clone().addScaledVector(out, rad);
      const pS1 = tipPos.clone().addScaledVector(fwd, -len * 0.22).addScaledVector(side, 0.022 * life);
      const pS2 = tipPos.clone().addScaledVector(fwd, -len * 0.22).addScaledVector(side, -0.022 * life);
      const c: SrgbRgb = i % 2 === 0 ? [1.0, 0.96, 0.84] : [1.0, 0.66, 0.16];
      batch.tri(tipPos, pOut, pS1, c);
      batch.tri(tipPos, pS2, pOut, c);
    }

    for (const [offset, mult] of [[0.22, 1.0], [0.54, 0.72]] as const) {
      const rc = tipPos.clone().addScaledVector(fwd, -len * offset);
      const r0 = (0.09 + Math.min(1.4, progress) * 0.24) * mult;
      const r1 = r0 + 0.026 * life * mult;
      const colR: SrgbRgb = offset < 0.3 ? [1.0, 0.96, 0.84] : [1.0, 0.66, 0.16];
      for (let i = 0; i < 16; i++) {
        if (life < 0.6 && i % 3 === 1) continue;
        const a0 = (i / 16) * Math.PI * 2;
        const a1 = ((i + 1) / 16) * Math.PI * 2;
        const d0 = axX.clone().multiplyScalar(Math.cos(a0)).addScaledVector(axZ, Math.sin(a0));
        const d1 = axX.clone().multiplyScalar(Math.cos(a1)).addScaledVector(axZ, Math.sin(a1));
        batch.quad(
          rc.clone().addScaledVector(d0, r0),
          rc.clone().addScaledVector(d0, r1),
          rc.clone().addScaledVector(d1, r1),
          rc.clone().addScaledVector(d1, r0),
          colR,
        );
      }
    }
    batch.flushToGroup(this.group, 12);
  }

  /**
   * 突进拔刀斩路径多段斜向空间刀痕残影与碎裂音爆环（对齐 drawDashPathScars）
   */
  addDashPathScarsAndSonicRings(
    scars: Array<{ pos: THREE.Vector3; roll: number; yaw: number; age: number; rad: number }>,
    rings: Array<{ pos: THREE.Vector3; age: number; radiusStart?: number; radiusGrow?: number }>,
    camPos: THREE.Vector3,
    actorWorldM: THREE.Matrix4,
    stripZ: THREE.Matrix4,
  ): void {
    const batch = new SolidCelTriBatch();
    const rotM = new THREE.Matrix3().setFromMatrix4(actorWorldM);
    const rightVec = new THREE.Vector3();
    const upVec = new THREE.Vector3();
    const vDir = new THREE.Vector3();

    for (let sIdx = 0; sIdx < scars.length; sIdx++) {
      const sc = scars[sIdx]!;
      const age = clamp01(sc.age);
      if (age <= 0.001 || age >= 0.99) continue;
      const localM = new THREE.Matrix4()
        .makeTranslation(sc.pos.x, sc.pos.y, sc.pos.z)
        .multiply(new THREE.Matrix4().makeRotationY(sc.yaw))
        .multiply(new THREE.Matrix4().makeRotationZ(sc.roll));
      const worldM = actorWorldM.clone().multiply(stripZ).multiply(localM);
      const snap = 1 - Math.pow(2, -10 * clamp01(age * 6.0));
      const close = Math.pow(1 - age, 1.35);
      const halfL = sc.rad * (0.85 + 0.22 * snap);
      const halfW = 0.085 * snap * close;
      if (halfW > 0.004) {
        const SEGS = 12;
        const cLip: SrgbRgb = age < 0.30 ? [0.12, 0.86, 1.0] : age < 0.48 ? [0.80, 0.24, 1.0] : [1.0, 0.16, 0.20];
        const cCore: SrgbRgb = age < 0.16 ? [0.96, 1.0, 1.0] : [0.06, 0.07, 0.14];
        for (let i = 0; i < SEGS; i++) {
          const u0 = i / SEGS;
          const u1 = (i + 1) / SEGS;
          const x0 = lerp(-halfL, halfL, u0);
          const x1 = lerp(-halfL, halfL, u1);
          const z0 = Math.cos((u0 - 0.5) * 1.4) * 0.22 - 0.18;
          const z1 = Math.cos((u1 - 0.5) * 1.4) * 0.22 - 0.18;
          const w0 = halfW * Math.sin(u0 * Math.PI);
          const w1 = halfW * Math.sin(u1 * Math.PI);
          const j0 = (i % 2 === 0 ? 0.025 : -0.015) * close;
          const j1 = ((i + 1) % 2 === 0 ? 0.025 : -0.015) * close;

          const a0 = new THREE.Vector3(x0, -w0 - j0, z0).applyMatrix4(worldM);
          const b0 = new THREE.Vector3(x0, w0 + j0, z0).applyMatrix4(worldM);
          const a1 = new THREE.Vector3(x1, -w1 - j1, z1).applyMatrix4(worldM);
          const b1 = new THREE.Vector3(x1, w1 + j1, z1).applyMatrix4(worldM);
          batch.quad(a0, b0, b1, a1, cLip);

          const ca0 = new THREE.Vector3(x0, -w0 * 0.52, z0 + 0.012).applyMatrix4(worldM);
          const cb0 = new THREE.Vector3(x0, w0 * 0.52, z0 + 0.012).applyMatrix4(worldM);
          const ca1 = new THREE.Vector3(x1, -w1 * 0.52, z1 + 0.012).applyMatrix4(worldM);
          const cb1 = new THREE.Vector3(x1, w1 * 0.52, z1 + 0.012).applyMatrix4(worldM);
          batch.quad(ca0, cb0, cb1, ca1, cCore);
        }
      }

      for (let k = 0; k < 8; k++) {
        const u = (k + 0.5) / 8;
        const h1 = hash1(sIdx * 31 + k * 7.3);
        const h2 = hash1(sIdx * 17 + k * 13.1);
        const basePt = new THREE.Vector3(lerp(-halfL * 0.8, halfL * 0.8, u), (h1 - 0.5) * 0.10, 0).applyMatrix4(worldM);
        const drift = age * (0.30 + h2 * 0.40);
        const center = basePt.add(new THREE.Vector3((h1 - 0.5) * drift, drift * (0.45 + h2 * 0.4), (h2 - 0.5) * drift));
        const cc: SrgbRgb = age < 0.30 ? [0.14, 0.86, 1.0] : [1.0, 0.16, 0.22];
        const sz = (0.042 + 0.028 * h1) * Math.pow(1 - age, 1.3);
        if (sz < 0.004) continue;
        vDir.copy(camPos).sub(center).normalize();
        rightVec.crossVectors(new THREE.Vector3(0, 1, 0), vDir).normalize();
        upVec.crossVectors(vDir, rightVec).normalize();
        const pTop = center.clone().addScaledVector(upVec, sz * 1.7);
        const pBot = center.clone().addScaledVector(upVec, -sz * 1.3);
        batch.tri(pTop, center.clone().addScaledVector(rightVec, sz * 0.42), pBot, cc);
        batch.tri(pTop, pBot, center.clone().addScaledVector(rightVec, -sz * 0.42), cc);
      }
    }

    const rAx = new THREE.Vector3(1, 0, 0).applyMatrix3(rotM).normalize();
    const uAx = new THREE.Vector3(0, 1, 0);
    for (const rg of rings) {
      const age = clamp01(rg.age);
      if (age <= 0.001 || age >= 0.99) continue;
      const rc = rg.pos.clone().applyMatrix4(stripZ).applyMatrix4(actorWorldM);
      const r0 = (rg.radiusStart ?? 0.26) + (1 - Math.pow(2, -10 * age)) * (rg.radiusGrow ?? 0.62);
      const r1 = r0 + 0.028 * (1 - age);
      const cc: SrgbRgb = age < 0.45 ? [0.22, 0.88, 1.0] : [1.0, 0.20, 0.24];
      for (let i = 0; i < 16; i++) {
        if (i % 4 === 1 && age > 0.45) continue;
        const a0 = (i / 16) * Math.PI * 2;
        const a1 = ((i + 1) / 16) * Math.PI * 2;
        const d0 = rAx.clone().multiplyScalar(Math.cos(a0)).addScaledVector(uAx, Math.sin(a0));
        const d1 = rAx.clone().multiplyScalar(Math.cos(a1)).addScaledVector(uAx, Math.sin(a1));
        batch.quad(
          rc.clone().addScaledVector(d0, r0),
          rc.clone().addScaledVector(d0, r1),
          rc.clone().addScaledVector(d1, r1),
          rc.clone().addScaledVector(d1, r0),
          cc,
        );
      }
    }
    batch.flushToGroup(this.group, 11);
  }

  /**
   * 大招「出鞘闪」：垂直横向直线空间斩裂痕（预告细线 + 电青→紫→绯红极锐直痕爆裂 + 切线余烬针芒）
   */
  addVectorCleave(center: THREE.Vector3, yaw: number, progress: number, camera: THREE.Vector3): void {
    const batch = new SolidCelTriBatch();
    const tangent = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const side = new THREE.Vector3(tangent.z, 0, -tangent.x);
    const toCamera = camera.clone().sub(center).normalize();
    const normal = new THREE.Vector3().crossVectors(tangent, toCamera);
    if (normal.lengthSq() < .001) normal.set(0,1,0);
    normal.normalize();
    const life = 1 - progress;
    const length = (1.2 + 1.4 * Math.min(1, 6 * progress)) * Math.min(1, life * 2);
    const point = (along: number, across: number, depth: number) =>
      center.clone().addScaledVector(tangent, along).addScaledVector(normal, across).addScaledVector(toCamera, depth);
    const layers: Array<readonly [number, number, SrgbRgb]> = [
      [.095,0,[.03,.12,.13]], [.060,.008,[.13,.86,.59]], [.018,.016,[.89,1,.94]],
    ];
    for (const [width, depth, color] of layers) {
      batch.quad(point(-length,0,depth),point(-.14,width*life,depth),
        point(length,0,depth),point(.12,-width*life,depth),color);
    }
    for (let i=0; i<76; i++) {
      const long = i < 36;
      const h = hash1(i*3.71+1), v = hash1(i*7.23+5);
      const dir = tangent.clone().multiplyScalar((h>.5?1:-1)*(long ? 1 : .5))
        .addScaledVector(side,(v-.5)*(long ? .6 : 1.6));
      dir.y = hash1(i*13.1+8)*(long ? .55 : 1.15);
      dir.normalize();
      const p = center.clone().addScaledVector(tangent, (hash1(i+18)-.5)*1.35)
        .addScaledVector(dir,(.18+v*1.3)*(1-(1-progress)**2));
      p.y = Math.max(.025, p.y - .6 * progress * progress);
      const width = (.008+.020*v)*life;
      const tip = dir.clone().multiplyScalar((long ? .20+.22*h : .04+.1*h)*life);
      batch.quad(p.clone().sub(tip),p.clone().addScaledVector(normal,width),p.clone().add(tip),
        p.clone().addScaledVector(normal,-width), i%3===0 ? [.84,1,.94] : [.16,.72+.20*h,.54]);
    }
    batch.flushToGroup(this.group, 14);
  }

  addStraightSpatialBladeScar(
    centerWorld: THREE.Vector3,
    dirWorld: THREE.Vector3,
    halfLen: number,
    phase: 'telegraph' | 'detonate',
    progress: number,
    camPos: THREE.Vector3,
  ): void {
    const batch = new SolidCelTriBatch();
    const rDir = dirWorld.clone().normalize();
    const toCam = camPos.clone().sub(centerWorld).normalize();
    let perp = new THREE.Vector3().crossVectors(rDir, toCam);
    if (perp.lengthSq() < 1e-6) perp = new THREE.Vector3().crossVectors(rDir, new THREE.Vector3(0, 1, 0));
    perp.normalize();
    const fwdCam = new THREE.Vector3().crossVectors(perp, rDir).normalize();

    const pushSpindle = (
      cPt: THREE.Vector3,
      halfL: number,
      maxW: number,
      depthOff: number,
      rgb: SrgbRgb,
      segs = 32,
      power = 0.78,
    ) => {
      if (maxW < 0.002) return;
      const off = fwdCam.clone().multiplyScalar(depthOff);
      for (let i = 0; i < segs; i++) {
        const u0 = i / segs;
        const u1 = (i + 1) / segs;
        const w0 = maxW * Math.pow(Math.sin(u0 * Math.PI), power) * (1.0 - 0.12 * (u0 - 0.5));
        const w1 = maxW * Math.pow(Math.sin(u1 * Math.PI), power) * (1.0 - 0.12 * (u1 - 0.5));
        const b0 = cPt.clone().add(off).addScaledVector(rDir, lerp(-halfL, halfL, u0));
        const b1 = cPt.clone().add(off).addScaledVector(rDir, lerp(-halfL, halfL, u1));
        batch.quad(
          b0.clone().addScaledVector(perp, -w0),
          b0.clone().addScaledVector(perp, w0),
          b1.clone().addScaledVector(perp, w1),
          b1.clone().addScaledVector(perp, -w1),
          rgb,
        );
      }
    };

    if (phase === 'telegraph') {
      const u = clamp01(progress);
      const openU = 1 - Math.pow(2, -10 * clamp01(u * 2.2));
      const lenCur = lerp(0.4, halfLen * 2.0, openU);
      const lineCenter = centerWorld.clone().addScaledVector(rDir, -halfLen + lenCur * 0.5);
      const wCore = 0.013 + 0.012 * u;
      pushSpindle(lineCenter, lenCur * 0.5, wCore + 0.011, 0.000, [0.04, 0.05, 0.10], 18, 0.55);
      pushSpindle(lineCenter, lenCur * 0.5, wCore, 0.010, [0.98, 1.0, 1.0], 18, 0.55);
      batch.flushToGroup(this.group, 12);
      return;
    }

    const age = clamp01(progress);
    if (age < 0.05) {
      pushSpindle(centerWorld, halfLen * 1.24, 0.068, 0.036, [1.0, 1.0, 1.0], 20, 0.55);
    }

    const openCurve =
      age < 0.055
        ? 1 - Math.pow(2, -10 * (age / 0.055))
        : age < 0.52
          ? lerp(1.0, 0.86, (age - 0.055) / 0.465)
          : Math.pow(clamp01(1 - (age - 0.52) / 0.38), 2.1);

    const cOuter: SrgbRgb =
      age < 0.36 ? [0.08, 0.86, 1.0] : age < 0.47 ? [0.68, 0.22, 1.0] : [1.0, 0.15, 0.22];
    const cWhite: SrgbRgb = [0.98, 0.99, 1.0];
    const cCore: SrgbRgb = [0.03, 0.03, 0.06];

    if (openCurve > 0.015) {
      const curHalfL = halfLen * (0.94 + 0.12 * openCurve);
      const wCore = 0.132 * openCurve;
      const wWhite = wCore + 0.028 * openCurve + 0.004;
      const wOuter = wWhite + 0.048 * openCurve + 0.005;

      pushSpindle(centerWorld, curHalfL * 1.02, wOuter, 0.000, cOuter, 32, 0.78);
      pushSpindle(centerWorld, curHalfL * 1.00, wWhite, 0.012, cWhite, 32, 0.78);
      pushSpindle(centerWorld, curHalfL * 0.96, wCore, 0.024, cCore, 32, 0.82);

      if (age < 0.14) {
        pushSpindle(centerWorld, curHalfL * 0.88, 0.026 * (1 - age / 0.14), 0.032, cWhite, 24, 0.65);
      }

      if (age < 0.56) {
        const spAge = age / 0.56;
        const spLife = Math.pow(1.0 - spAge, 1.5);
        const colFilamentB: SrgbRgb = age < 0.32 ? cWhite : [1.0, 0.18, 0.24];
        for (const [side, dist0, lenFrac, slideSpeed, colS] of [
          [1, 0.21, 0.62, 0.55, cOuter],
          [-1, 0.19, 0.54, 0.38, colFilamentB],
        ] as const) {
          const cPt = centerWorld
            .clone()
            .addScaledVector(perp, side * (dist0 + spAge * 0.08))
            .addScaledVector(rDir, lerp(-0.32, 0.42, spAge) * slideSpeed * 2.0);
          pushSpindle(cPt, curHalfL * lenFrac * (0.55 + 0.45 * spLife), 0.015 * spLife, 0.018, colS, 16, 0.60);
        }
      }
    }

    for (let i = 0; i < 32; i++) {
      const h1 = hash1(i * 13.7);
      const h2 = hash1(i * 29.3);
      const h3 = hash1(i * 53.1);
      const pAge = clamp01((age - h1 * 0.10) / 0.90);
      if (pAge <= 0.01 || pAge >= 1) continue;
      const side = i % 2 === 0 ? 1 : -1;
      const along0 = lerp(-halfLen * 0.88, halfLen * 0.88, i / 31);
      const shearFwd = (1 - Math.exp(-pAge * 4.8)) * (0.38 + h3 * 0.72);
      const driftOut = (1 - Math.exp(-pAge * 3.6)) * (0.10 + h2 * 0.28);
      const c = centerWorld
        .clone()
        .addScaledVector(rDir, along0 + shearFwd)
        .addScaledVector(perp, side * (0.08 + driftOut))
        .addScaledVector(fwdCam, 0.02 + (h1 - 0.5) * 0.10);
      c.y = Math.max(0.06, c.y);

      const cc: SrgbRgb = pAge < 0.28 ? [0.10, 0.88, 1.0] : pAge < 0.44 ? [0.76, 0.22, 1.0] : [1.0, 0.16, 0.22];
      const shrink = Math.pow(1 - pAge, 1.45);
      const lenN = (0.14 + 0.16 * h2) * shrink;
      const widN = (0.013 + 0.008 * h3) * shrink;
      if (lenN < 0.008) continue;
      const pTip = c.clone().addScaledVector(rDir, lenN);
      const pBak = c.clone().addScaledVector(rDir, -lenN * 0.75);
      const pUp = c.clone().addScaledVector(perp, widN);
      const pDn = c.clone().addScaledVector(perp, -widN);
      batch.tri(pTip, pUp, pBak, cc);
      batch.tri(pTip, pBak, pDn, cc);
    }

    batch.flushToGroup(this.group, 12);
  }

  /**
   * 统一驱动 KinematicFrame 上的机关鞘/刀刃补充 3D 几何特效（供游戏本体与 3D 查看器共用，零逻辑重复）
   */
  addKinematicFrameExtras(
    kf: KinematicFrame,
    ctx: { actorWorldM: THREE.Matrix4; stripZ: THREE.Matrix4; camPos: THREE.Vector3; time: number },
  ): void {
    const actorRotM = new THREE.Matrix3().setFromMatrix4(ctx.actorWorldM);
    const worldSheathM = ctx.actorWorldM.clone().multiply(kf.sheathMatrix);
    const worldBladeM = ctx.actorWorldM.clone().multiply(kf.bladeMatrix);

    if (kf.vectorJets) {
      const exhaust = new SolidCelTriBatch();
      drawVectorExhaust(exhaust, worldBladeM, kf.vectorJets.right, ctx.camPos, ctx.time);
      drawVectorExhaust(exhaust, worldSheathM, kf.vectorJets.left, ctx.camPos, ctx.time);
      exhaust.flushToGroup(this.group, 12);
    } else if ((kf.sheathEnergy ?? 0) > 0.04) {
      this.addSheathEnergyStreaks(worldSheathM, kf.sheathEnergy!, ctx.time);
    }
    if (kf.gripFlash && kf.gripFlash.intensity > 0.03) {
      const p = new THREE.Vector3(0, kf.gripFlash.localY, 0).applyMatrix4(worldSheathM);
      this.addTriggerStarburst(p, ctx.camPos, kf.gripFlash.intensity, 1.0, false);
    }
    if (kf.lockFlash && kf.lockFlash.intensity > 0.03) {
      const p = new THREE.Vector3(0, kf.lockFlash.localY, 0).applyMatrix4(worldSheathM);
      this.addTriggerStarburst(p, ctx.camPos, kf.lockFlash.intensity, 1.05, true);
    }
    if (kf.bladeFlashGlint && kf.bladeFlashGlint.intensity > 0.05) {
      const p = kf.bladeFlashGlint.localPos.clone().applyMatrix4(worldBladeM);
      this.addTriggerStarburst(p, ctx.camPos, kf.bladeFlashGlint.intensity, 1.15, false);
    }
    if (kf.ejectExhaust && kf.ejectExhaust.intensity > 0.04) {
      this.addEjectorExhaustDarts(worldSheathM, kf.ejectExhaust.localY, kf.ejectExhaust.intensity);
    }
    if (kf.smashSpikes) {
      const worldTip = kf.smashSpikes.pos.clone().applyMatrix4(ctx.actorWorldM);
      this.addRadialImpactSpikes(worldTip, kf.smashSpikes.progress);
    }
    if (kf.sheathThrustBurst) {
      this.addSheathThrustSpearFins(worldSheathM, kf.sheathThrustBurst.localTipY, kf.sheathThrustBurst.progress);
    }
    if ((kf.dashPathScars && kf.dashPathScars.length > 0) || (kf.sonicRings && kf.sonicRings.length > 0)) {
      this.addDashPathScarsAndSonicRings(
        kf.dashPathScars ?? [],
        kf.sonicRings ?? [],
        ctx.camPos,
        ctx.actorWorldM,
        ctx.stripZ,
      );
    }
    if (kf.straightBladeScar) {
      const s = kf.straightBladeScar;
      const wCenter = s.center.clone().applyMatrix4(ctx.actorWorldM);
      const wDir = s.dir.clone().applyMatrix3(actorRotM).normalize();
      this.addStraightSpatialBladeScar(wCenter, wDir, s.halfLen, s.phase, s.progress, ctx.camPos);
    }
    if (kf.pullStreams) {
      this.addPullStreams(kf.pullStreams, ctx.camPos, ctx.actorWorldM);
    }
    if (kf.celGroundRings && kf.celGroundRings.length > 0) {
      for (const rg of kf.celGroundRings) {
        const wCenter = rg.center.clone().applyMatrix4(ctx.stripZ).applyMatrix4(ctx.actorWorldM);
        this.addCelGroundRing(wCenter, rg.progress, rg.maxRadius, rg.thin, rg.inward, rg.grand, rg.colorHex);
      }
    }
    if (kf.celStarGlints && kf.celStarGlints.length > 0) {
      for (const gl of kf.celStarGlints) {
        const wPos = gl.pos.clone().applyMatrix4(ctx.stripZ).applyMatrix4(ctx.actorWorldM);
        this.addCelStarGlint4(wPos, ctx.camPos, gl.size, gl.rot ?? 0, gl.colorHex);
      }
    }
    if (kf.muzzleShotBeam) {
      const b = kf.muzzleShotBeam;
      const wOrig = b.origin.clone().applyMatrix4(ctx.stripZ).applyMatrix4(ctx.actorWorldM);
      const wDir = b.dir.clone().applyMatrix3(actorRotM).normalize();
      this.addMuzzleShotBeam(wOrig, wDir, b.length, b.width, b.progress, b.colorHex, b.coreHex ?? '#FFFFFF', ctx.camPos);
    }
    if (kf.celExplosionBurst) {
      const ex = kf.celExplosionBurst;
      const wPos = ex.pos.clone().applyMatrix4(ctx.stripZ).applyMatrix4(ctx.actorWorldM);
      const wDir = ex.dir.clone().applyMatrix3(actorRotM).normalize();
      this.addCelExplosionBurst(wPos, wDir, ex.progress, ex.scale ?? 1.0, ex.colorHex ?? '#FF6B1A', ctx.camPos);
    }
  }

  /**
   * 极简光滑渐变细丝拖尾（严格共享顶点，供残影眼眸归位曳光使用，零折线零糊屏）
   */
  private addSlenderEyeTrail(
    fromPt: THREE.Vector3,
    toPt: THREE.Vector3,
    halfW: number,
    colorHex: string,
    brightness: number,
    opacity: number,
    camPos: THREE.Vector3,
  ): void {
    const span = toPt.distanceTo(fromPt);
    if (span < 0.04 || halfW <= 0.001 || opacity <= 0.02) return;

    const SEGS = 12;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= SEGS; i++) {
      const t = i / SEGS;
      pts.push(fromPt.clone().lerp(toPt, t));
    }

    const n = pts.length;
    const buildLayer = (wMult: number, col: THREE.Color, op: number, lift: number, order: number): void => {
      const positions = new Float32Array(n * 2 * 3);
      const indices: number[] = [];
      const tangent = new THREE.Vector3();
      const toCam = new THREE.Vector3();
      const side = new THREE.Vector3();

      for (let i = 0; i < n; i++) {
        const u = i / (n - 1);
        // 尾部针尖消失、前端连向眼眸点略收窄成锐利曳光流线
        const taper = Math.sin(u * Math.PI * 0.85) * (0.25 + 0.75 * u);
        const w = halfW * wMult * taper;
        const pPrev = pts[Math.max(0, i - 1)]!;
        const pNext = pts[Math.min(n - 1, i + 1)]!;
        tangent.copy(pNext).sub(pPrev).normalize();
        toCam.copy(camPos).sub(pts[i]!).normalize();
        side.crossVectors(tangent, toCam);
        if (side.lengthSq() < 1e-5) side.set(0, 1, 0);
        else side.normalize();

        const px = pts[i]!.x + toCam.x * lift;
        const py = pts[i]!.y + toCam.y * lift;
        const pz = pts[i]!.z + toCam.z * lift;
        const idx = i * 6;
        positions[idx] = px - side.x * w;
        positions[idx + 1] = py - side.y * w;
        positions[idx + 2] = pz - side.z * w;
        positions[idx + 3] = px + side.x * w;
        positions[idx + 4] = py + side.y * w;
        positions[idx + 5] = pz + side.z * w;
        if (i < n - 1) {
          const a = i * 2;
          indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setIndex(indices);
      const mesh = new THREE.Mesh(
        geo,
        new THREE.MeshBasicMaterial({
          color: col,
          transparent: true,
          opacity: op,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
        }),
      );
      mesh.renderOrder = order;
      this.group.add(mesh);
    };

    const outerCol = new THREE.Color(colorHex).multiplyScalar(0.55 + 0.65 * brightness);
    const coreCol = new THREE.Color('#ffffff').multiplyScalar(0.45 + 0.55 * brightness);
    buildLayer(1.0, outerCol, opacity * 0.82, 0.045, 19);
    buildLayer(0.38, coreCol, opacity, 0.055, 20);
  }

  /**
   * 单个眼眸的「红眼型」锐利菱形裂瞳星芒（随贡献度精确调整辉光亮度、长短与炽白芯强弱，绝不糊屏）
   */
  private addSingleEyeGlare(
    eyePos: THREE.Vector3,
    camPos: THREE.Vector3,
    halfLen: number,
    halfThick: number,
    colorHex: string,
    brightness: number,
    opacity: number,
    includeCrossCore: boolean,
  ): void {
    if (halfLen <= 0.015 || opacity <= 0.02) return;
    const toCam = camPos.clone().sub(eyePos).normalize();
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), toCam);
    if (right.lengthSq() < 1e-5) right.set(1, 0, 0);
    else right.normalize();
    const up = new THREE.Vector3().crossVectors(toCam, right).normalize();

    const buildGlintLayer = (
      hLen: number,
      hWid: number,
      vLen: number,
      col: THREE.Color,
      op: number,
      camPull: number,
      order: number,
    ): void => {
      const c = eyePos.clone().addScaledVector(toCam, camPull);
      const pos: number[] = [];
      // 主横向裂瞳极锋细线
      const rTip = c.clone().addScaledVector(right, hLen);
      const lTip = c.clone().addScaledVector(right, -hLen);
      const uPt = c.clone().addScaledVector(up, hWid);
      const dPt = c.clone().addScaledVector(up, -hWid);
      pos.push(
        rTip.x, rTip.y, rTip.z, uPt.x, uPt.y, uPt.z, lTip.x, lTip.y, lTip.z,
        rTip.x, rTip.y, rTip.z, lTip.x, lTip.y, lTip.z, dPt.x, dPt.y, dPt.z,
      );
      if (vLen > 0.01) {
        const vu = c.clone().addScaledVector(up, vLen);
        const vd = c.clone().addScaledVector(up, -vLen);
        const vr = c.clone().addScaledVector(right, hWid * 0.72);
        const vl = c.clone().addScaledVector(right, -hWid * 0.72);
        pos.push(
          vu.x, vu.y, vu.z, vl.x, vl.y, vl.z, vd.x, vd.y, vd.z,
          vu.x, vu.y, vu.z, vd.x, vd.y, vd.z, vr.x, vr.y, vr.z,
        );
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      const mesh = new THREE.Mesh(
        geo,
        new THREE.MeshBasicMaterial({
          color: col,
          transparent: true,
          opacity: op,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
        }),
      );
      mesh.renderOrder = order;
      this.group.add(mesh);
    };

    const rimCol = new THREE.Color(colorHex).multiplyScalar(0.55 + 0.70 * brightness);
    const coreCol = new THREE.Color('#ffffff').multiplyScalar(0.40 + 0.60 * brightness);
    const vLen = includeCrossCore ? halfLen * lerp(0.24, 0.36, brightness) : 0;

    buildGlintLayer(halfLen, halfThick, vLen, rimCol, opacity * lerp(0.45, 0.96, brightness), 0.055, 21);
    buildGlintLayer(
      halfLen * lerp(0.45, 0.72, brightness),
      halfThick * 0.45,
      vLen * 0.65,
      coreCol,
      opacity * lerp(0.22, 1.0, brightness),
      0.065,
      22,
    );
  }

  /**
   * 「红眼式 · 残影归一」唯一光效演绎：
   * - 仅在各旧招残影的真正双眼锚点（Eye_L / Eye_R）绽放随贡献度严格明暗分级的眼眸光锋；
   * - 残影向施招者本体/终结落点聚拢时，双眸拉出两道干净纤细的眼眸曳光丝精准合流回本体双眼并爆发一次凝练汇合闪光，零糊屏、零杂乱折线。
   */
  addRedEyeConvergenceBatch(items: readonly RedEyeEchoRenderItem[], camPos: THREE.Vector3): void {
    if (items.length === 0) return;

    const fuseGroups = new Map<
      string,
      {
        eyeL: THREE.Vector3;
        eyeR: THREE.Vector3;
        maxMerge: number;
        maxDepth: number;
        leadColor: string;
        anyConvergence: boolean;
      }
    >();

    for (const it of items) {
      const u = clamp01(it.ageRatio);
      const depth = clamp01(it.contributionDepth);
      const flareEnv =
        u < 0.08
          ? u / 0.08
          : u < 0.66
            ? lerp(1.0, 0.72, (u - 0.08) / 0.58)
            : Math.pow(clamp01(1 - (u - 0.66) / 0.34), 1.4);

      if (flareEnv > 0.03) {
        const eyeHalfLen = lerp(0.11, 0.42, depth) * flareEnv * (1 - 0.25 * it.mergeRatio);
        const eyeHalfThick = lerp(0.008, 0.022, depth) * flareEnv;
        const opacity = lerp(0.32, 1.0, depth) * flareEnv;
        const cross = depth >= 0.45;
        this.addSingleEyeGlare(it.eyeCurL, camPos, eyeHalfLen, eyeHalfThick, it.colorHex, depth, opacity, cross);
        this.addSingleEyeGlare(it.eyeCurR, camPos, eyeHalfLen, eyeHalfThick, it.colorHex, depth, opacity, cross);
      }

      // 眼眸拽丝直连归位：尾端随合流收缩进施招者双眼，清晰表达「万瞳归一」
      // 远程静止残影本体不移动，仅由双眸射出细丝流光直贯施招者双眼
      if (it.mergeRatio > 0.03 && u < 0.84) {
        const trailFade = clamp01(1 - Math.max(0, u - 0.58) / 0.26);
        const tailFrac = clamp01((it.mergeRatio - 0.20) / 0.80);
        const headL = it.stationaryEcho ? it.eyeStartL.clone().lerp(it.eyeDestL, it.mergeRatio) : it.eyeCurL;
        const headR = it.stationaryEcho ? it.eyeStartR.clone().lerp(it.eyeDestR, it.mergeRatio) : it.eyeCurR;
        const tailL = it.eyeStartL.clone().lerp(headL, tailFrac * 0.92);
        const tailR = it.eyeStartR.clone().lerp(headR, tailFrac * 0.92);
        const halfW = lerp(0.0045, 0.014, depth) * trailFade;
        const trailOp = lerp(0.28, 0.94, depth) * trailFade;
        this.addSlenderEyeTrail(tailL, headL, halfW, it.colorHex, depth, trailOp, camPos);
        this.addSlenderEyeTrail(tailR, headR, halfW, it.colorHex, depth, trailOp, camPos);
      }

      const key = `${it.eyeDestL.x.toFixed(2)},${it.eyeDestL.z.toFixed(2)}`;
      let g = fuseGroups.get(key);
      if (!g) {
        g = {
          eyeL: it.eyeDestL,
          eyeR: it.eyeDestR,
          maxMerge: it.mergeRatio,
          maxDepth: depth,
          leadColor: it.colorHex,
          anyConvergence: it.isConvergence,
        };
        fuseGroups.set(key, g);
      } else {
        g.maxMerge = Math.max(g.maxMerge, it.mergeRatio);
        if (depth > g.maxDepth) {
          g.maxDepth = depth;
          g.leadColor = it.colorHex;
        }
        if (it.isConvergence) g.anyConvergence = true;
      }
    }

    // 合流归位一瞬：施招者本体双眸爆出唯一一次凝练锐利红眼/金眼归宗闪光
    for (const g of fuseGroups.values()) {
      if (g.maxMerge < 0.72) continue;
      const fuseU = clamp01((g.maxMerge - 0.72) / 0.28);
      const snapEnv = Math.sin(fuseU * Math.PI);
      if (snapEnv <= 0.04) continue;
      const col = g.anyConvergence ? '#FFE066' : g.leadColor;
      const len = lerp(0.28, 0.56, g.maxDepth) * snapEnv;
      const wid = lerp(0.015, 0.026, g.maxDepth) * snapEnv;
      this.addSingleEyeGlare(g.eyeL, camPos, len, wid, col, 1.0, snapEnv, true);
      this.addSingleEyeGlare(g.eyeR, camPos, len, wid, col, 1.0, snapEnv, true);
    }
  }

  /** 绘制脱手后独立飞行的远程实体弹丸与尾迹（支持月弧剑气波 / 炽橙爆散 / 极速弹道线） */
  addProjectileEntities(projectiles: readonly ProjectileSnapshot[], camPos: THREE.Vector3): void {
    for (const p of projectiles) {
      const pos = new THREE.Vector3(p.x, p.y, p.z);
      const speed = Math.hypot(p.vx, p.vy, p.vz) || 1;
      const fwd = new THREE.Vector3(p.vx / speed, p.vy / speed, p.vz / speed);

      if (p.visualStyle === 'crescent_wave') {
        this.addCrescentWaveProjectile(
          pos,
          fwd,
          p.rollRad ?? 0,
          p.age,
          p.maxLifetime,
          p.waveRadius ?? Math.max(0.82, p.radius * 1.45),
          p.waveSpanRad ?? 1.56,
          p.colorHex,
          camPos,
        );
        continue;
      }

      if (p.visualStyle === 'scatter_pellet') {
        const tail = pos.clone().addScaledVector(fwd, -Math.max(0.55, p.trailLen * 0.72));
        this.addSlenderEyeTrail(tail, pos, Math.max(0.036, p.radius * 0.24), p.colorHex, 1.0, 0.96, camPos);
        this.addCelStarGlint4(pos, camPos, Math.max(0.24, p.radius * 1.25), p.age * 8, p.colorHex);
        continue;
      }

      const tail = pos.clone().addScaledVector(fwd, -p.trailLen);
      this.addSlenderEyeTrail(tail, pos, Math.max(0.025, p.radius * 0.36), p.colorHex, 0.92, 0.96, camPos);
      this.addSingleEyeGlare(pos, camPos, Math.max(0.22, p.radius * 1.65), Math.max(0.016, p.radius * 0.14), p.colorHex, 1.0, 0.98, true);
    }
  }

  /** 硬边 3渲2 飞行月弧剑气波（对齐 scythe_skills_preview drawCrescentWave） */
  private addCrescentWaveProjectile(
    center: THREE.Vector3,
    fwd: THREE.Vector3,
    rollRad: number,
    age: number,
    dur: number,
    radius: number,
    spanRad: number,
    colorHex: string,
    camPos: THREE.Vector3,
  ): void {
    const p = clamp01(age / Math.max(0.05, dur));
    const fade = Math.pow(1.0 - p, 1.35);
    if (fade < 0.04) return;

    let right0 = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), fwd);
    if (right0.lengthSq() < 0.01) right0.set(1, 0, 0);
    else right0.normalize();
    const up0 = new THREE.Vector3().crossVectors(fwd, right0).normalize();

    const cr = Math.cos(rollRad);
    const sr = Math.sin(rollRad);
    const axisArc = up0.clone().multiplyScalar(cr).addScaledVector(right0, sr).normalize();
    const axisNorm = new THREE.Vector3().crossVectors(fwd, axisArc).normalize();

    const R = radius * (0.82 + 0.44 * (1 - Math.pow(1 - p, 3)));
    const maxThick = 0.34 * fade;
    const SEGS = 22;
    const baseC = new THREE.Color(colorHex);
    const colMain: SrgbRgb = [baseC.r, baseC.g, baseC.b];
    const colDark: SrgbRgb = [baseC.r * 0.52, baseC.g * 0.38, baseC.b * 0.72];
    const colWhite: SrgbRgb = [0.98, 0.95, 1.0];
    const colSlit: SrgbRgb = [0.06, 0.02, 0.14];

    const batch = new SolidCelTriBatch();
    const pushStrip = (inScale: number, outOff: number, normOff: number, colFn: (u: number) => SrgbRgb) => {
      const nBias = axisNorm.clone();
      if (nBias.dot(camPos.clone().sub(center)) < 0) nBias.negate();
      const off = nBias.multiplyScalar(normOff);
      const ptArc = (a: number, rOff: number) =>
        center
          .clone()
          .add(off)
          .addScaledVector(fwd, (Math.cos(a) - 1.0) * R + rOff * Math.cos(a))
          .addScaledVector(axisArc, Math.sin(a) * (R + rOff));

      for (let i = 0; i < SEGS; i++) {
        const u0 = i / SEGS;
        const u1 = (i + 1) / SEGS;
        const a0 = lerp(-spanRad * 0.5, spanRad * 0.5, u0);
        const a1 = lerp(-spanRad * 0.5, spanRad * 0.5, u1);
        const e0 = Math.pow(Math.sin(u0 * Math.PI), 0.72);
        const e1 = Math.pow(Math.sin(u1 * Math.PI), 0.72);
        const v0 = ptArc(a0, -maxThick * inScale * e0);
        const v1 = ptArc(a0, outOff * e0);
        const v2 = ptArc(a1, outOff * e1);
        const v3 = ptArc(a1, -maxThick * inScale * e1);
        batch.quad(v0, v1, v2, v3, colFn((u0 + u1) * 0.5));
      }
    };

    pushStrip(1.0, 0.03, 0.0, (u) => (Math.abs(u - 0.5) * 2 > 0.62 ? colDark : colMain));
    pushStrip(0.38, 0.02, 0.012, () => colWhite);
    pushStrip(0.66, -0.10 * fade, 0.022, () => colSlit);

    for (let k = 0; k < 4; k++) {
      const ang = lerp(-spanRad * 0.34, spanRad * 0.34, k / 3);
      const back = 0.25 + k * 0.12 + p * 0.45;
      const mc = center
        .clone()
        .addScaledVector(fwd, (Math.cos(ang) - 1.0) * R - back)
        .addScaledVector(axisArc, Math.sin(ang) * R * 0.92);
      const len = 0.18 * fade;
      const wid = 0.018 * fade;
      const perp = new THREE.Vector3().crossVectors(fwd, camPos.clone().sub(mc)).normalize();
      const pF = mc.clone().addScaledVector(fwd, len);
      const pB = mc.clone().addScaledVector(fwd, -len * 0.8);
      const pL = mc.clone().addScaledVector(perp, wid);
      const pR = mc.clone().addScaledVector(perp, -wid);
      const cm = k % 2 === 0 ? colWhite : colMain;
      batch.tri(pF, pL, pB, cm);
      batch.tri(pF, pB, pR, cm);
    }

    batch.flushToGroup(this.group, 11);
  }

  /** 地面扩散/向内聚能 3渲2 硬边冲击环 */
  private addCelGroundRing(
    center: THREE.Vector3,
    progress: number,
    maxR: number,
    thin = false,
    inward = false,
    grand = false,
    colorHex = '#B855FF',
  ): void {
    const p = clamp01(progress);
    const shrink = inward ? Math.sin(p * Math.PI) : Math.pow(1.0 - p, 1.3);
    if (shrink < 0.04) return;
    const easeOut = 1 - Math.pow(1 - p, 3);
    const rOut = lerp(thin ? 0.16 : 0.45, maxR, inward ? p : easeOut);
    const width = (thin ? 0.06 : grand ? 0.28 : 0.20) * shrink;
    const rIn = Math.max(0.02, rOut - width);

    const colObj = new THREE.Color(colorHex);
    const cMain: SrgbRgb = [colObj.r, colObj.g, colObj.b];
    const cOuter: SrgbRgb = [0.98, 0.95, 1.0];
    const cDark: SrgbRgb = [0.10, 0.04, 0.22];
    const batch = new SolidCelTriBatch();
    const SEGS = 44;

    const addBand = (ri: number, ro: number, yOff: number, rgb: SrgbRgb) => {
      if (ro - ri < 0.004) return;
      for (let i = 0; i < SEGS; i++) {
        const a0 = (i / SEGS) * Math.PI * 2;
        const a1 = ((i + 1) / SEGS) * Math.PI * 2;
        const p0 = new THREE.Vector3(center.x + Math.sin(a0) * ri, center.y + yOff, center.z + Math.cos(a0) * ri);
        const p1 = new THREE.Vector3(center.x + Math.sin(a0) * ro, center.y + yOff, center.z + Math.cos(a0) * ro);
        const p2 = new THREE.Vector3(center.x + Math.sin(a1) * ro, center.y + yOff, center.z + Math.cos(a1) * ro);
        const p3 = new THREE.Vector3(center.x + Math.sin(a1) * ri, center.y + yOff, center.z + Math.cos(a1) * ri);
        batch.quad(p0, p1, p2, p3, rgb);
      }
    };

    addBand(rIn, rOut, 0.0, cMain);
    addBand(rOut - width * 0.38, rOut + 0.008, 0.006, cOuter);
    if (!thin) {
      addBand(rIn + width * 0.14, rIn + width * 0.44, 0.011, cDark);
      const r2 = rOut + 0.30 * easeOut;
      addBand(r2 - 0.032 * shrink, r2, 0.009, cOuter);
      if (grand) {
        const r3 = Math.max(0.15, rIn - 0.26 * easeOut);
        addBand(r3 - 0.045 * shrink, r3, 0.007, [0.88, 0.70, 1.0]);
      }
    }
    batch.flushToGroup(this.group, 10);
  }

  /** 锐利 4 芒星闪（勾刃锁咬、悬月顶点、枪刃切弹/爆破） */
  private addCelStarGlint4(
    center: THREE.Vector3,
    camPos: THREE.Vector3,
    size: number,
    rotRad = 0,
    colorHex = '#BD57FF',
  ): void {
    if (size < 0.03) return;
    const toCam = camPos.clone().sub(center).normalize();
    let right0 = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), toCam);
    if (right0.lengthSq() < 1e-4) right0.set(1, 0, 0);
    else right0.normalize();
    const up0 = new THREE.Vector3().crossVectors(toCam, right0).normalize();
    const cr = Math.cos(rotRad);
    const sr = Math.sin(rotRad);
    const R = right0.clone().multiplyScalar(cr).addScaledVector(up0, sr);
    const U = up0.clone().multiplyScalar(cr).addScaledVector(right0, -sr);

    const col = new THREE.Color(colorHex);
    const cOuter: SrgbRgb = [col.r, col.g, col.b];
    const cWhite: SrgbRgb = [0.98, 0.97, 1.0];
    const batch = new SolidCelTriBatch();

    const addStar = (lenH: number, lenV: number, wid: number, zOff: number, rgb: SrgbRgb) => {
      const ctr = center.clone().addScaledVector(toCam, zOff);
      const rays: Array<[THREE.Vector3, THREE.Vector3]> = [
        [R.clone().multiplyScalar(lenH), U.clone().multiplyScalar(wid)],
        [R.clone().multiplyScalar(-lenH), U.clone().multiplyScalar(wid)],
        [U.clone().multiplyScalar(lenV), R.clone().multiplyScalar(wid)],
        [U.clone().multiplyScalar(-lenV), R.clone().multiplyScalar(wid)],
      ];
      for (const [tipV, sideV] of rays) {
        batch.tri(ctr.clone().add(tipV), ctr.clone().add(sideV), ctr.clone().sub(sideV), rgb);
      }
    };
    addStar(size * 1.15, size * 0.72, size * 0.13, 0.0, cOuter);
    addStar(size * 0.85, size * 0.52, size * 0.08, 0.02, cWhite);
    batch.flushToGroup(this.group, 13);
  }

  /** 勾月曳拉向内急抽 4 条高速紫白牵引流线 */
  private addPullStreams(
    ps: { fromZ: number; toZ: number; y: number; progress: number; colorHex?: string },
    camPos: THREE.Vector3,
    actorWorldM: THREE.Matrix4,
  ): void {
    const p = clamp01(ps.progress);
    const shrink = Math.pow(1.0 - p, 1.25);
    if (shrink < 0.05) return;
    const baseC = new THREE.Color(ps.colorHex ?? '#BD57FF');
    const cOuter: SrgbRgb = [baseC.r, baseC.g, baseC.b];
    const cInner: SrgbRgb = [0.98, 0.95, 1.0];
    const batch = new SolidCelTriBatch();
    const lanes = [
      { x0: -0.52, x1: -0.24, yOff: 0.20, phase: 0.0, w: 0.042 },
      { x0: 0.18, x1: -0.10, yOff: 0.02, phase: 0.08, w: 0.056 },
      { x0: 0.62, x1: 0.16, yOff: -0.14, phase: 0.14, w: 0.045 },
      { x0: -0.18, x1: -0.34, yOff: 0.34, phase: 0.05, w: 0.032 },
    ];
    for (const ln of lanes) {
      const lp = clamp01((p - ln.phase) / (1.0 - ln.phase));
      if (lp <= 0.02) continue;
      const eOut = 1 - Math.pow(1 - lp, 3);
      const headZ = lerp(ps.fromZ, ps.toZ, eOut);
      const tailZ = lerp(ps.fromZ + 0.35, ps.toZ + 0.55, Math.pow(lp, 1.45));
      if (tailZ - headZ < 0.08) continue;
      const pH = new THREE.Vector3(lerp(ln.x0, ln.x1, eOut), ps.y + ln.yOff, headZ).applyMatrix4(actorWorldM);
      const pT = new THREE.Vector3(lerp(ln.x0 * 1.15, ln.x1, Math.pow(lp, 1.45)), ps.y + ln.yOff, tailZ).applyMatrix4(actorWorldM);
      const mid = pH.clone().lerp(pT, 0.32);
      const dir = pH.clone().sub(pT).normalize();
      const side = new THREE.Vector3().crossVectors(dir, camPos.clone().sub(mid)).normalize();
      const wOuter = ln.w * shrink;
      const wCore = wOuter * 0.45;
      batch.tri(pH, mid.clone().addScaledVector(side, wOuter), pT, cOuter);
      batch.tri(pH, pT, mid.clone().addScaledVector(side, -wOuter), cOuter);

      const bias = camPos.clone().sub(mid).normalize().multiplyScalar(0.015);
      const iH = pH.clone().add(bias);
      const iT = pH.clone().lerp(pT, 0.72).add(bias);
      const iM = mid.clone().add(bias);
      batch.tri(iH, iM.clone().addScaledVector(side, wCore), iT, cInner);
      batch.tri(iH, iT, iM.clone().addScaledVector(side, -wCore), cInner);
    }
    batch.flushToGroup(this.group, 12);
  }

  /** 枪刃枪口瞬射光束 / 超速音爆环 / 爆散前喷炎锥 */
  private addMuzzleShotBeam(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    length: number,
    width: number,
    progress: number,
    colorHex: string,
    coreHex: string,
    camPos: THREE.Vector3,
  ): void {
    const p = clamp01(progress);
    const fade = Math.pow(1 - p, 1.3);
    if (fade < 0.05) return;
    const tip = origin.clone().addScaledVector(dir, length);
    const mid = origin.clone().lerp(tip, 0.25);
    const side = new THREE.Vector3().crossVectors(dir, camPos.clone().sub(mid)).normalize();
    const wOut = width * fade;
    const cMain = new THREE.Color(colorHex);
    const cCore = new THREE.Color(coreHex);
    const batch = new SolidCelTriBatch();
    batch.tri(origin, mid.clone().addScaledVector(side, wOut), tip, [cMain.r, cMain.g, cMain.b]);
    batch.tri(origin, tip, mid.clone().addScaledVector(side, -wOut), [cMain.r, cMain.g, cMain.b]);
    const wIn = wOut * 0.45;
    batch.tri(origin, mid.clone().addScaledVector(side, wIn), tip, [cCore.r, cCore.g, cCore.b]);
    batch.tri(origin, tip, mid.clone().addScaledVector(side, -wIn), [cCore.r, cCore.g, cCore.b]);
    batch.flushToGroup(this.group, 12);
    this.addCelStarGlint4(origin, camPos, 0.28 * fade, p * 1.8, colorHex);
  }

  /** 枪刃 Q「穿刺爆散」体内锯齿爆裂核 + 目标背后贯出 3 层爆炎锥 */
  private addCelExplosionBurst(
    center: THREE.Vector3,
    dir: THREE.Vector3,
    progress: number,
    scale: number,
    colorHex: string,
    camPos: THREE.Vector3,
  ): void {
    const p = clamp01(progress);
    const fade = Math.pow(1 - p, 1.25);
    if (fade < 0.05) return;
    const batch = new SolidCelTriBatch();
    const mainC = new THREE.Color(colorHex);
    const cOrange: SrgbRgb = [mainC.r, mainC.g, mainC.b];
    const cWhite: SrgbRgb = [1.0, 0.96, 0.84];
    const cDark: SrgbRgb = [0.14, 0.04, 0.02];

    const toCam = camPos.clone().sub(center).normalize();
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), toCam).normalize();
    const up = new THREE.Vector3().crossVectors(toCam, right).normalize();

    // 锯齿 10 角爆裂星核
    const SPIKES = 10;
    const rBig = (0.36 + 0.56 * p) * scale * fade;
    const rSmall = rBig * 0.36;
    for (let i = 0; i < SPIKES; i++) {
      const a0 = (i / SPIKES) * Math.PI * 2;
      const a1 = ((i + 0.5) / SPIKES) * Math.PI * 2;
      const a2 = ((i + 1) / SPIKES) * Math.PI * 2;
      const p0 = center.clone().addScaledVector(right, Math.cos(a0) * rSmall).addScaledVector(up, Math.sin(a0) * rSmall);
      const pTip = center.clone().addScaledVector(right, Math.cos(a1) * rBig).addScaledVector(up, Math.sin(a1) * rBig);
      const p2 = center.clone().addScaledVector(right, Math.cos(a2) * rSmall).addScaledVector(up, Math.sin(a2) * rSmall);
      batch.tri(center, p0, pTip, cOrange);
      batch.tri(center, pTip, p2, cOrange);
      const pInner = center.clone().addScaledVector(right, Math.cos(a1) * rBig * 0.58).addScaledVector(up, Math.sin(a1) * rBig * 0.58);
      batch.tri(center.clone().addScaledVector(toCam, 0.02), p0, pInner, cWhite);
      batch.tri(center.clone().addScaledVector(toCam, 0.02), pInner, p2, cWhite);
    }

    // 背后三层贯出爆炎锥
    const perp = new THREE.Vector3().crossVectors(dir, toCam).normalize();
    for (const [lenM, widM, offM, rgb] of [
      [1.45, 0.44, 0.0, cDark],
      [1.22, 0.32, 0.015, cOrange],
      [0.88, 0.16, 0.025, cWhite],
    ] as const) {
      const tip = center.clone().addScaledVector(dir, lenM * scale * (0.45 + 0.65 * p)).addScaledVector(toCam, offM);
      const baseC = center.clone().addScaledVector(dir, 0.08 * scale).addScaledVector(toCam, offM);
      const bL = baseC.clone().addScaledVector(perp, widM * scale * fade);
      const bR = baseC.clone().addScaledVector(perp, -widM * scale * fade);
      batch.tri(bL, tip, bR, rgb);
    }

    batch.flushToGroup(this.group, 13);
  }

  /** 枪刃大招 R「斜斩·四方蓝晶封锁」：7 根多面蓝色晶刺自四面八方狠狠扎入目标 + 倒计时锁环 */
  addCrystalPrisonSpikes(
    targetChestWorld: THREE.Vector3,
    progress: number,
    camPos: THREE.Vector3,
    colorHex = '#38B6FF',
  ): void {
    const p = clamp01(progress);
    const snapIn = 1 - Math.pow(1 - Math.min(1, p * 5.2), 3);
    const holdFade = p > 0.88 ? 1 - (p - 0.88) / 0.12 : 1.0;
    if (holdFade <= 0.04) return;

    const baseC = new THREE.Color(colorHex);
    const cLight: SrgbRgb = [0.84, 0.96, 1.0];
    const cMid: SrgbRgb = [baseC.r, baseC.g, baseC.b];
    const cDeep: SrgbRgb = [baseC.r * 0.25, baseC.g * 0.42, baseC.b * 0.85];
    const batch = new SolidCelTriBatch();

    // 7 个方向：前左 / 前右 / 后左 / 后右 / 左翼 / 右翼 / 正上方
    const dirs: Array<[number, number, number]> = [
      [-0.72, 0.28, 0.64],
      [0.72, 0.28, 0.64],
      [-0.72, 0.34, -0.64],
      [0.72, 0.34, -0.64],
      [-0.95, 0.18, 0.0],
      [0.95, 0.18, 0.0],
      [0.06, 0.98, 0.12],
    ];

    for (let i = 0; i < dirs.length; i++) {
      const d = new THREE.Vector3(...dirs[i]!).normalize();
      const tip = targetChestWorld.clone().addScaledVector(d, lerp(1.35, 0.18, snapIn));
      const root = tip.clone().addScaledVector(d, (1.15 + (i === 6 ? 0.22 : 0)) * holdFade);
      let refU = new THREE.Vector3(0, 1, 0);
      if (Math.abs(d.dot(refU)) > 0.9) refU = new THREE.Vector3(1, 0, 0);
      const axA = new THREE.Vector3().crossVectors(d, refU).normalize();
      const axB = new THREE.Vector3().crossVectors(d, axA).normalize();
      const baseR = 0.095 * holdFade;
      const ringPts: THREE.Vector3[] = [];
      for (let k = 0; k < 4; k++) {
        const ang = (k / 4) * Math.PI * 2 + 0.4;
        ringPts.push(
          root.clone().addScaledVector(axA, Math.cos(ang) * baseR).addScaledVector(axB, Math.sin(ang) * baseR),
        );
      }
      for (let k = 0; k < 4; k++) {
        const p0 = ringPts[k]!;
        const p1 = ringPts[(k + 1) % 4]!;
        const facetC: SrgbRgb = k === 0 ? cLight : k === 2 ? cDeep : cMid;
        batch.tri(tip, p0, p1, facetC);
      }
    }
    batch.flushToGroup(this.group, 12);

    // 脚下与腰部倒计时蓝白封锁环
    const groundPt = new THREE.Vector3(targetChestWorld.x, 0.04, targetChestWorld.z);
    const waistPt = new THREE.Vector3(targetChestWorld.x, targetChestWorld.y - 0.12, targetChestWorld.z);
    this.addCelGroundRing(groundPt, p, 1.05, false, true, false, colorHex);
    this.addCelGroundRing(waistPt, 1 - p, 0.64, true, false, false, '#DDF6FF');
    void camPos;
  }
}
