import { BufferGeometry, Float32BufferAttribute, Group, Line, LineBasicMaterial, LineSegments, Vector3 } from 'three';
import type { FighterSnapshot } from '../../arena/types.js';
import { VECTOR_CATCH_RANGE } from './moveset.js';

/** Ground HUD for the player: a dashed dash limit and a tether to the real buried tip. */
export class VectorAnchorGuide {
  readonly group = new Group();
  private readonly material = new LineBasicMaterial({ color: '#85EABD', transparent: true, opacity: .70, depthWrite: false });
  private readonly circle = new BufferGeometry();
  private readonly tether = new BufferGeometry();
  private readonly endPoints = new Float32BufferAttribute([0,.034,0, 0,.034,0], 3);

  constructor() {
    const points: Vector3[] = [];
    for (let i = 0; i < 64; i++) {
      for (const phase of [i, i + .60]) {
        const angle = phase * Math.PI / 32;
        points.push(new Vector3(Math.cos(angle)*VECTOR_CATCH_RANGE,.034,Math.sin(angle)*VECTOR_CATCH_RANGE));
      }
    }
    this.circle.setFromPoints(points);
    this.tether.setAttribute('position', this.endPoints);
    const link = new Line(this.tether, this.material);
    link.frustumCulled = false;
    this.group.add(new LineSegments(this.circle, this.material), link);
  }

  update(f: FighterSnapshot): void {
    const b = f.weaponState;
    this.group.visible = f.weaponId === 'vector_duals' && f.state !== 'dead' && b.offhandPhase === 'pinned' &&
      typeof b.offhandX === 'number' && typeof b.offhandZ === 'number';
    if (!this.group.visible) return;
    const dx = Number(b.offhandX) - f.x, dz = Number(b.offhandZ) - f.z;
    const c = Math.cos(f.yaw), s = Math.sin(f.yaw);
    this.endPoints.setXYZ(1,c*dx-s*dz,.034,s*dx+c*dz);
    this.endPoints.needsUpdate = true;
    this.material.color.set(Math.hypot(dx,dz) <= VECTOR_CATCH_RANGE ? '#168A68' : '#AF6529');
  }

  dispose(): void {
    this.circle.dispose();
    this.tether.dispose();
    this.material.dispose();
  }
}
