/**
 * 统一 3D 攻击判定体、甜点区高亮带与推拉向量可视化器
 * 供 3D 动作查看器（常显/激活）与未来游戏实机「子弹时间战术预判」共用同一套几何构造。
 */

import * as THREE from 'three';
import type { HitWindowSpec, VerticalPlane } from './actionTypes.js';
import type { EvaluatedPose } from './rig.js';
import { resolveEffectiveHitWindowSpan, type KinematicMoveSpec } from './swingRig.js';

export const VERTICAL_PLANE_BOUNDS: Record<VerticalPlane, [number, number]> = {
  low: [0.05, 0.52],
  mid: [0.55, 1.32],
  high: [1.32, 2.05],
  all: [0.05, 2.05],
};

function buildAnnularPrismGeometry(
  rMin: number,
  rMax: number,
  aStart: number,
  aEnd: number,
  y0: number,
  y1: number,
  segs = 28,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const pushQuad = (a: number[], b: number[], c: number[], d: number[]) => {
    positions.push(...a, ...b, ...c, ...a, ...c, ...d);
  };
  for (let i = 0; i < segs; i++) {
    const t0 = aStart + (aEnd - aStart) * (i / segs);
    const t1 = aStart + (aEnd - aStart) * ((i + 1) / segs);
    const s0 = Math.sin(t0), c0 = Math.cos(t0);
    const s1 = Math.sin(t1), c1 = Math.cos(t1);
    const i0b = [s0 * rMin, y0, c0 * rMin], o0b = [s0 * rMax, y0, c0 * rMax];
    const i1b = [s1 * rMin, y0, c1 * rMin], o1b = [s1 * rMax, y0, c1 * rMax];
    const i0t = [s0 * rMin, y1, c0 * rMin], o0t = [s0 * rMax, y1, c0 * rMax];
    const i1t = [s1 * rMin, y1, c1 * rMin], o1t = [s1 * rMax, y1, c1 * rMax];
    pushQuad(i0t, o0t, o1t, i1t);
    pushQuad(o0b, i0b, i1b, o1b);
    pushQuad(o0b, o1b, o1t, o0t);
    if (rMin > 0.02) pushQuad(i1b, i0b, i0t, i1t);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

export class HitboxVisualizer {
  readonly group = new THREE.Group();

  constructor() {
    this.group.name = 'HitboxVisualizerGroup';
  }

  clear(): void {
    while (this.group.children.length > 0) {
      const child = this.group.children.pop()!;
      child.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          if (Array.isArray(o.material)) o.material.forEach((m) => m.dispose());
          else o.material.dispose();
        }
      });
    }
  }

  update(
    pose: EvaluatedPose,
    hitWindows: HitWindowSpec[],
    t: number,
    showGhost: boolean,
    kinematic?: Pick<KinematicMoveSpec, 'dur' | 'slashWindows'>,
  ): void {
    this.clear();

    for (const hw of hitWindows) {
      const span = kinematic ? resolveEffectiveHitWindowSpan(kinematic, hw) : { tStart: hw.tStart, tEnd: hw.tEnd };
      const isActive = t >= span.tStart && t <= span.tEnd;
      if (!isActive && !showGhost) continue;

      const anchor = new THREE.Group();
      anchor.matrixAutoUpdate = false;
      anchor.matrix.copy(pose.bodyRootMatrix);

      const g = hw.geometry;
      const sw = hw.sweetSpot;
      const [y0, y1] = VERTICAL_PLANE_BOUNDS[g.verticalPlane] ?? VERTICAL_PLANE_BOUNDS.mid;

      const baseMat = new THREE.MeshBasicMaterial({
        color: 0xfb7185,
        transparent: true,
        opacity: isActive ? 0.24 : 0.06,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const sweetMat = new THREE.MeshBasicMaterial({
        color: 0xfde047,
        transparent: true,
        opacity: isActive ? 0.36 : 0.11,
        depthWrite: false,
        side: THREE.DoubleSide,
      });

      if (g.shape === 'annular_sector') {
        const a0 = g.arcStartRad ?? -1.0;
        const a1 = g.arcEndRad ?? 1.0;
        anchor.add(new THREE.Mesh(buildAnnularPrismGeometry(g.minReach, g.maxReach, a0, a1, y0, y1), baseMat));
        if (sw) {
          anchor.add(
            new THREE.Mesh(
              buildAnnularPrismGeometry(sw.idealMin, sw.idealMax, a0, a1, y0 + 0.015, y1 + 0.015),
              sweetMat,
            ),
          );
        }
      } else if (g.shape === 'transverse_line') {
        const spanW = g.width ?? 4.6;
        const depth = Math.max(0.18, (g.radius ?? 0.24) * 2);
        const fwd = g.offsetForward ?? (g.minReach + g.maxReach) * 0.5;
        const lineBox = new THREE.Mesh(new THREE.BoxGeometry(spanW, y1 - y0, depth), baseMat);
        lineBox.position.set(0, (y0 + y1) * 0.5, fwd);
        anchor.add(lineBox);
        if (sw) {
          const sweetW = Math.min(spanW, Math.max(0.2, sw.idealMax * 2));
          const swBox = new THREE.Mesh(new THREE.BoxGeometry(sweetW, (y1 - y0) * 1.04, depth * 1.08), sweetMat);
          swBox.position.set(0, (y0 + y1) * 0.5, fwd);
          anchor.add(swBox);
        }
      } else if (g.shape === 'capsule_sweep' || g.shape === 'ray') {
        const len = Math.max(0.05, g.maxReach - g.minReach);
        const w = g.width ?? 0.34;
        const mainBox = new THREE.Mesh(new THREE.BoxGeometry(w, y1 - y0, len), baseMat);
        mainBox.position.set(0, (y0 + y1) * 0.5, (g.minReach + g.maxReach) * 0.5);
        anchor.add(mainBox);
        if (sw) {
          const swLen = Math.max(0.05, sw.idealMax - sw.idealMin);
          const swBox = new THREE.Mesh(new THREE.BoxGeometry(w * 1.08, (y1 - y0) * 1.04, swLen), sweetMat);
          swBox.position.set(0, (y0 + y1) * 0.5, (sw.idealMin + sw.idealMax) * 0.5);
          anchor.add(swBox);
        }
      } else if (g.shape === 'circle_zone') {
        const rad = g.radius ?? g.maxReach ?? 1.5;
        const cyl = new THREE.Mesh(buildAnnularPrismGeometry(0.01, rad, 0, Math.PI * 2, y0, y1, 32), baseMat);
        cyl.position.z = g.offsetForward ?? 0;
        anchor.add(cyl);
      } else if (g.shape === 'projectile') {
        const dist = isActive
          ? Math.min(g.maxReach, Math.max(0, t - hw.tStart) * (g.projectileSpeed ?? 20))
          : 1.5;
        const projMesh = new THREE.Mesh(
          new THREE.SphereGeometry(0.12, 12, 10),
          new THREE.MeshBasicMaterial({
            color: 0xfde047,
            transparent: true,
            opacity: isActive ? 0.95 : 0.3,
            depthWrite: false,
          }),
        );
        projMesh.scale.set(1, 1, 2.2);
        projMesh.position.set(0, (y0 + y1) * 0.5, dist);
        anchor.add(projMesh);
      }

      // 3D 推/拉向量箭头 (pushAngleRad + forceRetreat)
      if (isActive && hw.math.shaping.forceRetreat > 0.05) {
        const midR = sw ? (sw.idealMin + sw.idealMax) * 0.5 : g.maxReach * 0.7;
        const ym = (y0 + y1) * 0.5;
        const ang = hw.math.shaping.pushAngleRad || 0;
        const dir = new THREE.Vector3(Math.sin(ang), 0, Math.cos(ang)).normalize();
        const len = Math.min(1.25, hw.math.shaping.forceRetreat);
        const origin = new THREE.Vector3(0, ym, midR);
        const arrow = new THREE.ArrowHelper(dir, origin, len, 0xfde047, 0.24, 0.16);
        anchor.add(arrow);
      }

      this.group.add(anchor);
    }
  }
}
