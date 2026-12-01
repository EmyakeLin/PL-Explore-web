import type { CreatureId } from '../arena/creatureKits.js';

/** Square navigation cells; dimensions below are cells, not metre-sized rooms. */
export const CELL = 3;
export const PORT = 3;
export type ExplorationMode = 'world' | 'hollow';
type Point = { x: number; z: number };
type Direction = 'north' | 'west' | 'east';
type Kind = 'road' | 'site' | 'fork';
type Template = {
  name: string;
  width: number;
  length: number;
  shape: 'long' | 'court' | 'bank' | 'gallery';
  chance: number;
  group: readonly [number, number];
};
const catalogue: Record<Kind, Template[]> = {
  road: [
    { name: '碎石栈道', width: 7, length: 13, shape: 'long', chance: 0.4, group: [1, 2] },
    { name: '开阔河床', width: 15, length: 11, shape: 'bank', chance: 0.46, group: [2, 4] },
    { name: '巡防长廊', width: 5, length: 15, shape: 'long', chance: 1, group: [1, 2] },
  ],
  site: [
    { name: '狭长岗室', width: 5, length: 9, shape: 'long', chance: 1, group: [1, 3] },
    { name: '蓄水庭', width: 13, length: 13, shape: 'court', chance: 0.48, group: [2, 4] },
    { name: '石柱哨所', width: 11, length: 9, shape: 'gallery', chance: 1, group: [2, 3] },
  ],
  fork: [
    { name: '驿路分岔', width: 9, length: 11, shape: 'bank', chance: 0.5, group: [1, 3] },
    { name: '河岸集散地', width: 13, length: 15, shape: 'gallery', chance: 0.6, group: [2, 3] },
  ],
};
export const STRATA = [
  {
    name: '灰石边庭',
    event: '失散的引路人',
    hint: '找到引路人，补给并标记下行方向',
    color: '#a9d6ad',
    weights: [45, 27, 28],
  },
  {
    name: '沉水渠',
    event: '泄水闸',
    hint: '转动闸轮，露出渠底的捷径',
    color: '#74d3d8',
    weights: [50, 22, 28],
  },
  {
    name: '旧邮路',
    event: '遗失的邮袋',
    hint: '取回邮袋，送至下行台领取补给',
    color: '#e2b07c',
    weights: [38, 33, 29],
  },
  {
    name: '折光回廊',
    event: '双生折光门',
    hint: '点亮晶门，往返入口和回廊深处',
    color: '#c3a1e0',
    weights: [43, 26, 31],
  },
  {
    name: '终场遗址',
    event: '守擂铜钟',
    hint: '鸣钟挑战守擂者，胜出后撤离',
    color: '#e99886',
    weights: [39, 34, 27],
  },
] as const;

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const key = (x: number, z: number) => (x + 2048) * 4096 + z + 2048;
const axis = { north: [0, -1], east: [1, 0], west: [-1, 0] } as const;
export type Frontier = Point & {
  dir: Direction;
  main: boolean;
  step: number;
  remaining: number;
  maxWidth: number;
  bandEnd?: number;
};
export type TerrainPiece = {
  name: string;
  kind: Kind | 'start' | 'exit';
  cells: Point[];
  center: Point;
  width: number;
  length: number;
  order: number;
  depth: number;
  main: boolean;
};
export type Resident = Point & { id: string; weapon: string; champion: boolean; humanoid: boolean };
export const MAX_ENCOUNTER_HUMANOIDS = 2;
export type Marker = Point & { kind: 'event' | 'exit' | 'return' };
export type ExplorationEffect = 'none' | 'heal' | 'descend' | 'complete' | 'warp';
export const metres = (p: Point): Point => ({ x: p.x * CELL, z: p.z * CELL });
const humanoidWeapons = ['one_handed_sword', 'scythe', 'ejector_katana', 'gunblade'];
// Equal-weight slots share the room's existing encounter roll. Terrain favours different silhouettes.
const wildlife: Record<Template['shape'], readonly CreatureId[]> = {
  long: ['shale_crawler', 'copper_ram', 'copper_ram', 'lantern_moth', 'prism_newt'],
  court: ['echo_cup', 'echo_cup', 'shale_crawler', 'prism_newt', 'lantern_moth'],
  bank: ['prism_newt', 'prism_newt', 'lantern_moth', 'echo_cup', 'copper_ram'],
  gallery: ['shale_crawler', 'echo_cup', 'lantern_moth', 'copper_ram', 'prism_newt'],
};

export class ExplorationFloor {
  readonly pieces: TerrainPiece[] = [];
  readonly cells = new Map<number, TerrainPiece>();
  readonly frontiers: Frontier[] = [];
  readonly residents: Resident[] = [];
  readonly markers: Marker[] = [];
  readonly defeated = new Set<string>();
  readonly theme;
  readonly length: number;
  readonly eventDepth: number;
  readonly roll: () => number;
  revision = 0;
  eventState: 'waiting' | 'active' | 'done' = 'waiting';
  warpTo?: Point;
  notice = '';
  private bridge: Point[] = [];
  constructor(
    readonly mode: ExplorationMode,
    readonly floor: number,
    readonly seed: number,
  ) {
    this.theme = STRATA[floor - 1]!;
    if (!this.theme) throw Error('Invalid floor');
    this.roll = random(seed ^ Math.imul(floor, 0x45d9f3b));
    this.length = this.int(10, 14);
    this.eventDepth = this.int(4, this.length - 3);
    const start: TerrainPiece = {
      kind: 'start',
      name: '落脚台',
      cells: [],
      center: { x: 0, z: 0 },
      width: 7,
      length: 7,
      order: 0,
      depth: 0,
      main: true,
    };
    this.pieces.push(start);
    for (let z = -3; z <= 3; z++)
      for (let x = -3; x <= 3; x++) {
        if (Math.abs(x) <= (z === -3 ? 1 : 2)) this.carve(x, z, start);
      }
    this.frontiers.push({ x: 0, z: -3, dir: 'north', main: true, step: 1, remaining: 0, maxWidth: 99 });
    if (floor === 4) this.markers.push({ x: 0, z: 0, kind: 'return' });
    if (mode === 'world') while (this.frontiers.length) this.extend(this.frontiers[0]!);
  }
  private int(a: number, b: number) {
    return a + Math.floor(this.roll() * (b - a + 1));
  }
  private carve(x: number, z: number, piece: TerrainPiece) {
    const k = key(x, z);
    if (!this.cells.has(k)) {
      this.cells.set(k, piece);
      piece.cells.push({ x, z });
    }
  }
  at(x: number, z: number) {
    return this.cells.get(key(Math.round(x / CELL), Math.round(z / CELL)));
  }
  openCell(x: number, z: number) {
    return this.cells.has(key(x, z));
  }

  /** Align the first row of a rotated stamp to the three open cells at a frontier.
   * Northbound bands never overlap. Lateral spurs must fit their parent band's depth. */
  private extend(port: Frontier) {
    this.frontiers.splice(this.frontiers.indexOf(port), 1);
    const end = port.main && port.step === this.length;
    const event = port.main && port.step === this.eventDepth;
    const [road, site, fork] = this.theme.weights;
    const totalWeight = road + site + fork;
    const draw = this.roll() * totalWeight;
    // Keep landmark spacing legible: long stretches acquire a fork, dense forks take a breather.
    const lastFork = this.pieces.filter((p) => p.main && p.kind === 'fork').at(-1)?.depth ?? 0;
    const gap = port.step - lastFork;
    const kind: Kind =
      port.main && port.dir === 'north' && !event && !end && gap >= 4
        ? 'fork'
        : draw < road
          ? 'road'
          : draw < road + site || !port.main || port.dir !== 'north' || (gap === 1 && draw < totalWeight * 0.88)
            ? 'site'
            : 'fork';
    const options = catalogue[kind].filter((t) => t.width <= port.maxWidth);
    let t = options[this.int(0, options.length - 1)]!;
    if (event || end) t = { ...catalogue.site[1]!, name: end ? '下行台' : this.theme.event };
    const half = (t.width - 1) / 2,
      last = t.length - 1;
    const [dx, dz] = axis[port.dir];
    const point = (cross: number, along: number): Point => ({
      x: port.x + dx * (along + 1) - dz * cross,
      z: port.z + dz * (along + 1) + dx * cross,
    });
    const middle = last / 2;
    const center = point(0, middle);
    const piece: TerrainPiece = {
      kind: end ? 'exit' : event ? 'site' : kind,
      name: t.name,
      center,
      cells: [],
      width: t.width,
      length: t.length,
      depth: port.step,
      order: this.pieces.length,
      main: port.main,
    };
    this.pieces.push(piece);
    const add = (cross: number, along: number) => {
      const p = point(cross, along);
      this.carve(p.x, p.z, piece);
    };
    // Interior footprint and sockets are independent. Only three cells touch either end.
    for (let v = 1; v < last; v++) {
      const taper = Math.min(v, last - v);
      const reach =
        t.shape === 'long'
          ? Math.min(half - 1, 1 + taper)
          : t.shape === 'bank'
            ? Math.min(half - 1, 1 + Math.floor(taper * 0.9))
            : half - 1;
      for (let u = -reach; u <= reach; u++) {
        if (t.shape === 'gallery' && Math.abs(u) === 2 && Math.abs(v - middle) === 2) continue;
        if (event && this.floor === 2 && v === middle - 2 && Math.abs(u) <= 1) {
          this.bridge.push(point(u, v));
          continue;
        }
        add(u, v);
      }
    }
    const exitOffset = port.main ? this.int(-Math.min(half - 2, 2), Math.min(half - 2, 2)) : 0;
    const socket = (cross: number, along: number) => {
      for (let u = cross - 1; u <= cross + 1; u++) {
        add(u, along);
        add(u, along === 0 ? 1 : last - 1);
      }
    };
    socket(0, 0);
    const bend =
      port.main &&
      port.dir === 'north' &&
      kind !== 'fork' &&
      !event &&
      !end &&
      port.step + 1 !== this.eventDepth &&
      port.step + 1 !== this.length &&
      this.roll() < 0.43;
    if (bend) {
      const sign = this.roll() < 0.5 ? -1 : 1;
      for (let v = middle - 1; v <= middle + 1; v++) for (let u = 0; u <= half; u++) add(sign * u, v);
      this.frontiers.push({
        ...point(sign * half, middle),
        dir: sign > 0 ? 'east' : 'west',
        main: true,
        step: port.step + 1,
        remaining: 0,
        maxWidth: t.length,
        bandEnd: point(0, last).z,
      });
    } else if (port.main && port.dir !== 'north') {
      // Finish the lateral leg on its reserved row boundary before starting a fresh band.
      const zEnd = port.bandEnd!;
      for (let z = center.z; z >= zEnd; z--) for (let u = -1; u <= 1; u++) this.carve(center.x + u, z, piece);
      this.frontiers.push({
        x: center.x,
        z: zEnd,
        dir: 'north',
        main: true,
        step: port.step + 1,
        remaining: 0,
        maxWidth: 99,
      });
    } else if (!end && (port.main || port.remaining > 1)) {
      socket(exitOffset, last);
      this.frontiers.push({
        ...port,
        ...point(exitOffset, last),
        remaining: port.remaining - 1,
        step: port.step + 1,
      });
    }
    if (port.main && kind === 'fork' && !end && !event) {
      const side = this.roll() < 0.5 ? -1 : 1;
      for (const sign of this.roll() < 0.18 ? [side, -side] : [side]) {
        for (let v = middle - 1; v <= middle + 1; v++) for (let u = 0; u <= half; u++) add(sign * u, v);
        this.frontiers.push({
          ...point(sign * half, middle),
          dir: sign > 0 ? 'east' : 'west',
          main: false,
          step: port.step,
          remaining: this.int(1, 2),
          maxWidth: t.length,
        });
      }
    }
    if (event || end) this.markers.push({ ...center, kind: end ? 'exit' : 'event' });
    const group = this.roll() < t.chance ? this.int(...t.group) : 0;
    const candidates = piece.cells.filter(
      (p) =>
        Math.hypot(p.x - center.x, p.z - center.z) < middle - 1 &&
        Math.abs(p.x - center.x) + Math.abs(p.z - center.z) > 1,
    );
    const bell = event && this.floor === 5;
    const military = t.name === '巡防长廊' || t.name === '狭长岗室' || t.name === '石柱哨所';
    let humanoids = 0;
    const populate = (champion: boolean) => {
      const index = this.int(0, candidates.length - 1);
      const p = candidates.splice(index, 1)[0] ?? center;
      // Reserve the bell's two humanoid places for its wardens. Species and kit share one roll
      // so changing the mix doesn't change the map or the encounter headcounts for a seed.
      const draw = this.roll();
      const humanChance = bell || humanoids >= MAX_ENCOUNTER_HUMANOIDS ? 0 : military ? 0.60 : 0.24;
      const humanoid = champion || draw < humanChance;
      if (humanoid) humanoids++;
      const speciesRoll = (draw - humanChance) / (1 - humanChance);
      this.residents.push({
        ...metres(p),
        id: 'f' + this.floor + '-p' + piece.order + '-' + this.residents.length,
        weapon: humanoid ? humanoidWeapons[Math.floor((champion ? draw : draw / humanChance) * humanoidWeapons.length)]!
          : wildlife[t.shape][Math.floor(speciesRoll * wildlife[t.shape].length)]!,
        champion, humanoid,
      });
    };
    for (let i = 0; i < group; i++) populate(false);
    if (bell) {
      populate(true);
      populate(true);
    }
    if (!port.main) this.offerCrossing(piece);
    this.revision++;
  }

  // A connecting lane can join two explored spurs on the same bank. In a hollow its
  // middle does not exist until the traveller reaches either end of the offered link.
  readonly crossings: { a: Point; b: Point }[] = [];
  private offerCrossing(piece: TerrainPiece) {
    for (const other of this.pieces) {
      const gap = Math.abs(other.depth - piece.depth);
      if (other.main || other.depth === 0 || gap < 1 || gap > 3) continue;
      if (
        this.pieces.some(
          (t) =>
            t.main &&
            t.kind === 'fork' &&
            t.depth > Math.min(other.depth, piece.depth) &&
            t.depth < Math.max(other.depth, piece.depth),
        )
      )
        continue;
      const x = piece.center.x;
      let a = piece.center.z,
        b = other.center.z;
      if (!this.openCell(x, b) || ![-1, 0, 1].every((u) => this.cells.get(key(x + u, b)) === other)) continue;
      const sign = Math.sign(b - a);
      while ([-1, 0, 1].every((u) => this.cells.get(key(x + u, a + sign)) === piece)) a += sign;
      while ([-1, 0, 1].every((u) => this.cells.get(key(x + u, b - sign)) === other)) b -= sign;
      if ((b - a) * sign < 2 || Math.abs(b - a) > 35) continue;
      let clear = true;
      for (let z = a + sign; z !== b; z += sign)
        for (let u = -1; u <= 1; u++) {
          const owner = this.cells.get(key(x + u, z));
          if (owner && owner !== piece && owner !== other) clear = false;
        }
      if (!clear) continue;
      this.crossings.push({ a: { x, z: a }, b: { x, z: b } });
      if (this.mode === 'world') this.join(this.crossings.length - 1);
      break;
    }
  }
  private join(i: number) {
    const { a, b } = this.crossings.splice(i, 1)[0]!;
    const middle = { x: a.x, z: (a.z + b.z) / 2 };
    const lane: TerrainPiece = {
      kind: 'road',
      name: '连岸石桥',
      cells: [],
      center: middle,
      width: PORT,
      length: Math.abs(a.z - b.z) + 1,
      order: this.pieces.length,
      depth: 0,
      main: false,
    };
    this.pieces.push(lane);
    for (let z = Math.min(a.z, b.z); z <= Math.max(a.z, b.z); z++)
      for (let u = -1; u <= 1; u++) this.carve(a.x + u, z, lane);
    this.revision++;
  }
  /** Only a person physically inside the terminal strip can reveal its neighbour. */
  arrive(x: number, z: number) {
    if (this.mode !== 'hollow') return;
    const port = this.frontiers.find((p) => {
      const [dx, dz] = axis[p.dir],
        rx = x / CELL - p.x,
        rz = z / CELL - p.z;
      const along = rx * dx + rz * dz;
      return along >= -0.48 && along <= 0.51 && Math.abs(-rx * dz + rz * dx) <= PORT / 2;
    });
    if (port) {
      this.extend(port);
      return;
    }
    const crossing = this.crossings.findIndex((c) =>
      [c.a, c.b].some((p) => Math.abs(x / CELL - p.x) <= 1.5 && Math.abs(z / CELL - p.z) <= 0.48),
    );
    if (crossing >= 0) this.join(crossing);
  }
  get submergedCells(): readonly Point[] {
    return this.eventState === 'waiting' ? this.bridge : [];
  }
  near(x: number, z: number) {
    return this.markers.find((m) => Math.hypot(x - m.x * CELL, z - m.z * CELL) <= 2.4);
  }
  interact(marker: Marker): ExplorationEffect {
    if (marker.kind === 'exit') {
      if (this.floor === 5 && this.eventState !== 'done') {
        this.notice = '撤离台尚未开启 · 寻找铜钟';
        return 'none';
      }
      if (this.floor === 3 && this.eventState === 'active') {
        this.eventState = 'done';
        this.notice = '邮袋已送达 · 获得补给';
        return 'heal';
      }
      return this.floor === 5 ? 'complete' : 'descend';
    }
    if (marker.kind === 'return' && this.eventState !== 'done') {
      this.notice = '另一端的晶门尚未点亮';
      return 'none';
    }
    if (this.floor === 4) {
      this.eventState = 'done';
      this.warpTo = metres(
        this.markers.find((m) => m.kind === (marker.kind === 'event' ? 'return' : 'event'))!,
      );
      this.notice = '折光门已接通';
      return 'warp';
    }
    if (this.eventState !== 'waiting') {
      this.notice =
        this.eventState === 'done'
          ? '此处的事件已经完成'
          : this.floor === 3
            ? '邮袋尚待送达下行台'
            : '铜钟已鸣 · 击败两名守擂者';
      return 'none';
    }
    if (this.floor === 1) {
      this.eventState = 'done';
      this.notice = '引路人已脱困 · 获得补给，下行方向已标记';
      return 'heal';
    }
    if (this.floor === 2) {
      const piece = this.cells.get(key(marker.x, marker.z))!;
      for (const p of this.bridge) this.carve(p.x, p.z, piece);
      this.revision++;
      this.eventState = 'done';
      this.notice = '水位下降 · 渠底捷径已露出';
    } else if (this.floor === 3) {
      this.eventState = 'active';
      this.notice = '已取回邮袋 · 请送到下行台';
    } else {
      this.eventState = 'active';
      this.notice = '铜钟已鸣 · 击败两名守擂者';
    }
    return 'none';
  }
  defeat(id: string) {
    this.defeated.add(id);
    if (
      this.floor === 5 &&
      this.eventState === 'active' &&
      this.residents.filter((r) => r.champion).every((r) => this.defeated.has(r.id))
    ) {
      this.eventState = 'done';
      this.notice = '守擂者已败 · 撤离台已开启';
    }
  }
  private routes = new Map<string, Point>();
  private routesAt = -1;
  nextStep(ax: number, az: number, bx: number, bz: number): Point {
    if (this.lineOpen(ax, az, bx, bz)) return { x: bx, z: bz };
    if (this.routesAt !== this.revision) {
      this.routes.clear();
      this.routesAt = this.revision;
    }
    const x = Math.round(ax / CELL),
      z = Math.round(az / CELL),
      tx = Math.round(bx / CELL),
      tz = Math.round(bz / CELL);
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
        queue.push({ x: nx, z: nz, first: i === 0 ? metres({ x: nx, z: nz }) : p.first });
      }
    }
    if (this.routes.size > 1024) this.routes.clear();
    this.routes.set(id, result);
    return result;
  }
  lineOpen(ax: number, az: number, bx: number, bz: number) {
    const steps = Math.ceil(Math.hypot(bx - ax, bz - az) / (CELL * 0.45));
    for (let i = 1; i <= steps; i++)
      if (!this.at(ax + ((bx - ax) * i) / steps, az + ((bz - az) * i) / steps)) return false;
    return true;
  }
  /** Circle vs the exposed edges of occupied navigation cells, including concave corners. */
  clamp(x: number, z: number, r: number) {
    let nx = 0,
      nz = 0,
      dist = 2,
      hit = false;
    const cx = Math.round(x / CELL),
      cz = Math.round(z / CELL);
    if (!this.openCell(cx, cz)) {
      let best = Infinity,
        bx = x,
        bz = z;
      for (let i = cx - 1; i <= cx + 1; i++)
        for (let j = cz - 1; j <= cz + 1; j++) {
          if (!this.openCell(i, j)) continue;
          const px = Math.max((i - 0.5) * CELL + r, Math.min((i + 0.5) * CELL - r, x));
          const pz = Math.max((j - 0.5) * CELL + r, Math.min((j + 0.5) * CELL - r, z));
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
        const dx = x - Math.max((i - 0.5) * CELL, Math.min((i + 0.5) * CELL, x));
        const dz = z - Math.max((j - 0.5) * CELL, Math.min((j + 0.5) * CELL, z));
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
    return { x, z, wallDist: Math.max(0, dist), wallNx: nx, wallNz: nz, hitWall: hit || !this.at(x, z) };
  }
}
