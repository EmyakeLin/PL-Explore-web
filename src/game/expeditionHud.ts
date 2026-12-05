import { CELL, type ExplorationFloor } from './exploration.js';
import type { ExpeditionRun } from './expeditionRun.js';
import type { FighterSnapshot } from '../arena/types.js';

type Rect = { x: number; y: number; w: number; h: number };
const inside = (x: number, y: number, r: Rect) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
const ink = '#111e26',
  paper = '#e8e9d8',
  muted = '#aabcb7',
  gold = '#edc68a';
export class ExpeditionHud {
  menu = false;
  map = false;
  private atlas?: {
    floor: ExplorationFloor;
    rev: number;
    image: HTMLCanvasElement;
    minX: number;
    minZ: number;
  };
  private readonly ctx: CanvasRenderingContext2D;
  constructor(private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }
  private get w() {
    return this.canvas.clientWidth;
  }
  private get h() {
    return this.canvas.clientHeight;
  }
  private text(s: string, x: number, y: number, size = 13, color = paper, weight = 500) {
    this.ctx.font = weight + ' ' + size + 'px "Microsoft YaHei",sans-serif';
    this.ctx.fillStyle = color;
    this.ctx.fillText(s, x, y);
  }
  private box(r: Rect, fill: string, edge?: string) {
    const c = this.ctx;
    c.fillStyle = fill;
    c.fillRect(r.x, r.y, r.w, r.h);
    if (edge) {
      c.strokeStyle = edge;
      c.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
    }
  }
  private menuButton(): Rect {
    return { x: this.w - 216, y: 154, w: 182, h: 26 };
  }
  private cards(): Rect[] {
    const w = Math.min(450, this.w - 36),
      x = (this.w - w) / 2,
      top = (this.h - 312) / 2 + 79;
    return [0, 1, 2].map((i) => ({ x, y: top + i * 70, w, h: 57 }));
  }
  private controls() {
    const w = Math.min(218, this.w * 0.34);
    return { x: this.w - w - 16, y: 18, w, h: 158 };
  }
  private prompt(): Rect {
    return { x: this.w / 2 - 108, y: this.h - 117, w: 216, h: 36 };
  }
  hit(x: number, y: number, run?: ExpeditionRun): string | undefined {
    if (this.menu) {
      const i = this.cards().findIndex((r) => inside(x, y, r));
      return ['world', 'hollow', 'arena'][i] ?? 'close';
    }
    if (!run) return inside(x, y, this.menuButton()) ? 'menu' : undefined;
    if (this.map) return 'map';
    if (run.state !== 'playing') return 'menu';
    const controls = this.controls();
    if (inside(x, y, { ...controls, h: 32 })) return 'menu';
    if (inside(x, y, controls)) return 'map';
    if (
      inside(x, y, this.prompt()) &&
      run.floor.near(run.world.getSnapshots()[0]!.x, run.world.getSnapshots()[0]!.z)
    )
      return 'use';
    return undefined;
  }
  private getAtlas(f: ExplorationFloor) {
    if (this.atlas?.floor === f && this.atlas.rev === f.revision) return this.atlas;
    const cells = f.pieces.flatMap((p) => p.cells);
    let minX = 0,
      maxX = 0,
      minZ = 0,
      maxZ = 0;
    for (const p of cells) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z);
      maxZ = Math.max(maxZ, p.z);
    }
    const image = document.createElement('canvas');
    image.width = maxX - minX + 1;
    image.height = maxZ - minZ + 1;
    const ctx = image.getContext('2d')!;
    for (const p of f.pieces) {
      ctx.fillStyle = p.kind === 'site' ? '#82928a' : p.kind === 'fork' ? '#718e87' : '#5b7371';
      for (const c of p.cells) ctx.fillRect(c.x - minX, c.z - minZ, 1, 1);
    }
    return (this.atlas = { floor: f, rev: f.revision, image, minX, minZ });
  }
  private drawMap(f: ExplorationFloor, player: FighterSnapshot, r: Rect, full: boolean) {
    const a = this.getAtlas(f),
      c = this.ctx;
    const scale = full
      ? Math.min((r.w - 16) / a.image.width, (r.h - 16) / a.image.height, 8)
      : Math.min(r.w / 22, r.h / 20);
    const mx = full ? a.minX + a.image.width / 2 : player.x / CELL + 0.5,
      mz = full ? a.minZ + a.image.height / 2 : player.z / CELL + 0.5;
    const px = (x: number) => r.x + r.w / 2 + (x + 0.5 - mx) * scale,
      py = (z: number) => r.y + r.h / 2 + (z + 0.5 - mz) * scale;
    c.save();
    c.beginPath();
    c.rect(r.x, r.y, r.w, r.h);
    c.clip();
    c.imageSmoothingEnabled = false;
    c.drawImage(a.image, px(a.minX - 0.5), py(a.minZ - 0.5), a.image.width * scale, a.image.height * scale);
    for (const p of f.frontiers) {
      c.fillStyle = '#d1ead8';
      c.fillRect(px(p.x) - 2, py(p.z) - 2, 4, 4);
    }
    for (const p of f.markers) {
      const x = px(p.x),
        y = py(p.z);
      c.fillStyle = p.kind === 'exit' ? gold : '#c2a7e8';
      c.beginPath();
      c.moveTo(x, y - 5);
      c.lineTo(x + 5, y);
      c.lineTo(x, y + 5);
      c.lineTo(x - 5, y);
      c.fill();
    }
    const x = px(player.x / CELL),
      y = py(player.z / CELL);
    c.fillStyle = '#f5f6e3';
    c.strokeStyle = '#172b2b';
    c.beginPath();
    c.arc(x, y, 4, 0, 2 * Math.PI);
    c.fill();
    c.stroke();
    c.restore();
  }
  draw(run?: ExpeditionRun, player?: FighterSnapshot) {
    const c = this.ctx;
    c.save();
    c.setTransform(this.canvas.width / this.w, 0, 0, this.canvas.height / this.h, 0, 0);
    c.textAlign = 'left';
    c.textBaseline = 'alphabetic';
    c.globalAlpha = 1;
    if (!run) {
      const r = this.menuButton();
      this.box(r, ink, '#718a80');
      this.text('[F6]  探索肉鸽', r.x + 14, r.y + 18, 13);
    }
    if (run && player) {
      const f = run.floor,
        r = this.controls(),
        left = 16;
      this.box({ x: left, y: 18, w: Math.min(282, this.w - r.w - 48), h: 79 }, 'rgba(16,30,35,.92)');
      this.text(
        (run.mode === 'world' ? '世界探索' : '光点密度空洞') +
          '    ' +
          String(f.floor).padStart(2, '0') +
          ' / 05',
        left + 12,
        39,
        12,
        f.theme.color,
      );
      this.text(f.theme.name, left + 11, 66, 24, paper, 700);
      if (f.floor === 1 && f.eventState === 'done') this.text('↑ 下行', left + 125, 85, 12, gold);
      this.text(f.at(player.x, player.z)?.name ?? '落脚台', left + 12, 86, 12, muted);
      this.box(r, 'rgba(15,29,34,.94)', '#485f60');
      this.text('探索菜单  F6', r.x + 10, r.y + 21, 12);
      this.drawMap(f, player, { x: r.x + 6, y: r.y + 30, w: r.w - 12, h: r.h - 52 }, false);
      this.text('地图 M   ·   滚轮 / [ ] 转视角', r.x + 10, r.y + r.h - 7, 11, muted);
      const m = f.near(player.x, player.z);
      if (m && run.state === 'playing') {
        const label =
          m.kind === 'exit'
            ? f.floor === 3 && f.eventState === 'active'
              ? '交付邮袋'
              : f.floor === 5
                ? '撤离'
                : '前往下一层'
            : m.kind === 'return'
              ? '触碰折光门'
              : f.eventState === 'waiting'
                ? f.theme.event
                : f.floor === 4
                  ? '穿过折光门'
                  : '查看事件';
        const p = this.prompt();
        this.box(p, ink, f.theme.color);
        this.text('[G]  ' + label, p.x + 12, p.y + 24, 15);
      }
      if (run.messageUntil > run.world.elapsedWorldTime && f.notice) {
        const w = Math.min(400, this.w - 24);
        this.box({ x: (this.w - w) / 2, y: 103, w, h: 32 }, ink);
        c.textAlign = 'center';
        this.text(f.notice, this.w / 2, 125, 13, gold);
        c.textAlign = 'left';
      }
      if (this.map) {
        this.box({ x: 0, y: 0, w: this.w, h: this.h }, 'rgba(10,22,28,.96)');
        this.text(f.theme.name + '   /   ' + f.floor + ' 层', 28, 43, 23, paper, 700);
        this.text('M / Esc  收起地图', 28, 70, 13, muted);
        this.drawMap(f, player, { x: 24, y: 83, w: this.w - 48, h: this.h - 166 }, true);
        this.text('●  当前位置', 28, this.h - 53, 13, paper);
        this.text('◆  事件', 115, this.h - 53, 13, '#c2a7e8');
        this.text('◆  下行台', 180, this.h - 53, 13, gold);
        this.text(
          f.eventState === 'done' ? '本层事件已完成' : f.theme.hint,
          28,
          this.h - 30,
          13,
          f.theme.color,
        );
      }
      if (run.state !== 'playing' && !this.menu) {
        this.box({ x: 0, y: 0, w: this.w, h: this.h }, 'rgba(10,22,28,.85)');
        c.textAlign = 'center';
        this.text(
          run.state === 'complete' ? '已从第五层撤离' : '探索止于第 ' + f.floor + ' 层',
          this.w / 2,
          this.h / 2,
          31,
          paper,
          700,
        );
        this.text('Enter  再次出发     ·     F6  探索菜单', this.w / 2, this.h / 2 + 38, 15, muted);
        c.textAlign = 'left';
      }
    }
    if (this.menu) {
      this.box({ x: 0, y: 0, w: this.w, h: this.h }, 'rgba(8,19,24,.91)');
      const cards = this.cards(),
        first = cards[0]!;
      this.text('探索肉鸽', first.x, first.y - 33, 30, paper, 700);
      const names = ['世界探索', '光点密度空洞', '返回角斗场'];
      const subs = [
        '完整地形已形成，可查看全层地图',
        '抵达道路尽头，未知地形才会形成',
        '进入当前选择的角斗场对局',
      ];
      cards.forEach((r, i) => {
        this.box(r, i === 2 ? '#1b292f' : '#273d3e', i === 2 ? '#3a4b50' : '#68877e');
        this.text(String(i + 1), r.x + 15, r.y + 34, 19, gold);
        this.text(names[i]!, r.x + 51, r.y + 23, 16, paper, 700);
        this.text(subs[i]!, r.x + 51, r.y + 44, 12, muted);
      });
      this.text('1 / 2  开始新探索     ·     Esc  继续当前游戏', first.x, cards[2]!.y + 84, 12, muted);
    }
    c.restore();
  }
}
