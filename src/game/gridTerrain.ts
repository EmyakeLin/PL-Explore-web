type Point = { x: number; z: number };
const key = (x: number, z: number) => (x + 2048) * 4096 + z + 2048;

/** Four-way ground navigation and circular actor collision on a square grid. */
export abstract class GridTerrain {
  abstract readonly revision: number;
  abstract openCell(x: number, z: number): boolean;

  constructor(readonly cellSize: number) {}

  private walkableAt(x: number, z: number): boolean {
    return this.openCell(Math.round(x / this.cellSize), Math.round(z / this.cellSize));
  }

  protected directPath(ax: number, az: number, bx: number, bz: number): boolean {
    return this.lineOpen(ax, az, bx, bz);
  }

  private routes = new Map<string, Point>();
  private routesAt = -1;
  nextStep(ax: number, az: number, bx: number, bz: number): Point {
    if (this.directPath(ax, az, bx, bz)) return { x: bx, z: bz };
    if (this.routesAt !== this.revision) {
      this.routes.clear();
      this.routesAt = this.revision;
    }
    const x = Math.round(ax / this.cellSize),
      z = Math.round(az / this.cellSize),
      tx = Math.round(bx / this.cellSize),
      tz = Math.round(bz / this.cellSize);
    if (x === tx && z === tz && this.openCell(x, z)) return { x: bx, z: bz };
    const id = key(x, z) + '/' + key(tx, tz);
    const cached = this.routes.get(id);
    if (cached) return cached;
    const queue = [{ x, z, first: { x: ax, z: az } }],
      visited = new Set([key(x, z)]);
    let result = { x: ax, z: az };
    for (let i = 0; i < queue.length; i++) {
      const p = queue[i]!;
      if (p.x === tx && p.z === tz) {
        result = p.first;
        break;
      }
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const nx = p.x + dx,
          nz = p.z + dz,
          k = key(nx, nz);
        if (visited.has(k) || !this.openCell(nx, nz)) continue;
        visited.add(k);
        queue.push({ x: nx, z: nz, first: i === 0 ? { x: nx * this.cellSize, z: nz * this.cellSize } : p.first });
      }
    }
    if (this.routes.size > 1024) this.routes.clear();
    this.routes.set(id, result);
    return result;
  }
  lineOpen(ax: number, az: number, bx: number, bz: number) {
    const steps = Math.ceil(Math.hypot(bx - ax, bz - az) / (this.cellSize * 0.45));
    for (let i = 1; i <= steps; i++)
      if (!this.walkableAt(ax + ((bx - ax) * i) / steps, az + ((bz - az) * i) / steps)) return false;
    return true;
  }
  /** Circle vs the exposed edges of occupied navigation cells, including concave corners. */
  clamp(x: number, z: number, r: number) {
    let nx = 0,
      nz = 0,
      dist = 2,
      hit = false;
    const cx = Math.round(x / this.cellSize),
      cz = Math.round(z / this.cellSize);
    if (!this.openCell(cx, cz)) {
      let best = Infinity,
        bx = x,
        bz = z;
      for (let i = cx - 1; i <= cx + 1; i++)
        for (let j = cz - 1; j <= cz + 1; j++) {
          if (!this.openCell(i, j)) continue;
          const px = Math.max((i - 0.5) * this.cellSize + r, Math.min((i + 0.5) * this.cellSize - r, x));
          const pz = Math.max((j - 0.5) * this.cellSize + r, Math.min((j + 0.5) * this.cellSize - r, z));
          const d = Math.hypot(px - x, pz - z);
          if (d < best) {
            best = d;
            bx = px;
            bz = pz;
          }
        }
      return {
        x: bx,
        z: bz,
        wallDist: 0,
        hitWall: true,
        wallNx: (bx - x) / (best || 1),
        wallNz: (bz - z) / (best || 1),
      };
    }
    for (let i = cx - 1; i <= cx + 1; i++)
      for (let j = cz - 1; j <= cz + 1; j++) {
        if (this.openCell(i, j)) continue;
        const dx = x - Math.max((i - 0.5) * this.cellSize, Math.min((i + 0.5) * this.cellSize, x));
        const dz = z - Math.max((j - 0.5) * this.cellSize, Math.min((j + 0.5) * this.cellSize, z));
        const d = Math.hypot(dx, dz);
        if (d === 0) continue;
        if (d - r < dist) {
          dist = d - r;
          nx = dx / d;
          nz = dz / d;
        }
        if (d < r) {
          x += dx * (r / d - 1);
          z += dz * (r / d - 1);
          hit = true;
        }
      }
    return { x, z, wallDist: Math.max(0, dist), wallNx: nx, wallNz: nz, hitWall: hit || !this.walkableAt(x, z) };
  }
}
