import { GridTerrain } from './gridTerrain.js';

export const TRIAL_SIZE = 100;
export const TRIAL_ENEMY_RADIUS = 20;
export const HEAL_RADIUS = 2.8;
export const HEAL_FRACTION_PER_SECOND = 0.05;
export const healingPads = [
  { x: -9, z: 9 }, { x: 23, z: 27 }, { x: -28, z: -24 }, { x: 28, z: -26 },
];

// Each barrier occupies whole 4 m navigation cells. Rendering and collision use these same bounds.
export const trialCover = [
  { x: -8, z: 0, w: 4, d: 12 }, { x: 8, z: -8, w: 12, d: 4 },
  { x: 12, z: 12, w: 4, d: 12 }, { x: -16, z: 20, w: 12, d: 4 },
  { x: -28, z: -16, w: 12, d: 4 }, { x: -24, z: -32, w: 4, d: 12 },
  { x: 28, z: -16, w: 4, d: 12 }, { x: 16, z: -32, w: 12, d: 4 },
  { x: 28, z: 24, w: 4, d: 12 }, { x: 12, z: 36, w: 12, d: 4 },
  { x: -32, z: 28, w: 4, d: 12 }, { x: -40, z: 4, w: 4, d: 12 },
];

export function onHealingPad(x: number, z: number): boolean {
  return healingPads.some(p => (x - p.x) ** 2 + (z - p.z) ** 2 <= HEAL_RADIUS ** 2);
}

class TrialTerrain extends GridTerrain {
  readonly revision = 0;
  private readonly blocked = new Set<number>();

  constructor() {
    super(4);
    for (const c of trialCover) {
      for (let x = c.x - c.w / 2 + 2; x < c.x + c.w / 2; x += 4) {
        for (let z = c.z - c.d / 2 + 2; z < c.z + c.d / 2; z += 4) {
          this.blocked.add(this.cellId(x / 4, z / 4));
        }
      }
    }
  }

  private cellId(x: number, z: number) { return (x + 12) * 25 + z + 12; }

  openCell(x: number, z: number) {
    return Math.abs(x) <= 12 && Math.abs(z) <= 12 && !this.blocked.has(this.cellId(x, z));
  }

  healingRateAt(x: number, z: number) { return onHealingPad(x, z) ? HEAL_FRACTION_PER_SECOND : 0; }

  // Exact segment/rectangle overlap also catches a shot clipping the corner between two grid samples.
  private clearSegment(ax: number, az: number, bx: number, bz: number, margin: number) {
    const limit = TRIAL_SIZE / 2 - margin;
    if (Math.max(Math.abs(ax), Math.abs(az), Math.abs(bx), Math.abs(bz)) > limit) return false;
    const dx = bx - ax, dz = bz - az;
    for (const c of trialCover) {
      const hw = c.w / 2 + margin, hd = c.d / 2 + margin;
      if (Math.max(ax, bx) < c.x - hw || Math.min(ax, bx) > c.x + hw ||
          Math.max(az, bz) < c.z - hd || Math.min(az, bz) > c.z + hd) continue;
      if (!dx || !dz) return false;
      const x1 = (c.x - hw - ax) / dx, x2 = (c.x + hw - ax) / dx;
      const z1 = (c.z - hd - az) / dz, z2 = (c.z + hd - az) / dz;
      if (Math.max(0, Math.min(x1, x2), Math.min(z1, z2)) <=
          Math.min(1, Math.max(x1, x2), Math.max(z1, z2))) return false;
    }
    return true;
  }

  lineOpen(ax: number, az: number, bx: number, bz: number) { return this.clearSegment(ax, az, bx, bz, 0); }
  protected directPath(ax: number, az: number, bx: number, bz: number) {
    return this.clearSegment(ax, az, bx, bz, 0.75);
  }
}

export const trialTerrain = new TrialTerrain();
