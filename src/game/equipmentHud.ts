import { BASIC_ULTIMATE_GAINS } from '../arena/energyRules.js';
import { listWeaponKits } from '../arena/weaponRegistry.js';
import type { FighterSnapshot } from '../arena/types.js';
import { getWeaponDefense } from '../arena/weaponSkills.js';
import { isPointInRect, type HudRect } from './hudCanvas.js';

const margin = 24;
const width = 680;
const rowHeight = 34;

export class EquipmentHud {
  open = false;
  private order: string[] = [];
  private held = '';
  private selected = '';
  private fighter?: FighterSnapshot;
  private readonly kits = listWeaponKits();
  private readonly ctx: CanvasRenderingContext2D;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }

  show(equippedIds: readonly string[], currentWeaponId: string, fighter?: FighterSnapshot) {
    const known = new Set(this.kits.map(k => k.weaponId));
    this.order = [...new Set(equippedIds)].filter(id => known.has(id));
    if (!this.order.length) this.order.push(known.has(currentWeaponId) ? currentWeaponId : this.kits[0]!.weaponId);
    this.held = currentWeaponId;
    this.fighter = fighter;
    this.selected = this.order.includes(currentWeaponId) ? currentWeaponId : this.order[0]!;
    this.open = true;
  }

  private rows() {
    return [...this.order, ...this.kits.map(k => k.weaponId).filter(id => !this.order.includes(id))];
  }

  private move(delta: number) {
    const from = this.order.indexOf(this.selected);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= this.order.length) return;
    this.order.splice(from, 1);
    this.order.splice(to, 0, this.selected);
  }

  private toggleSelected() {
    const i = this.order.indexOf(this.selected);
    if (i < 0) this.order.push(this.selected);
    else if (this.selected !== this.held && this.order.length > 1) this.order.splice(i, 1);
  }

  key(code: string): string[] | undefined {
    if (!this.open) return;
    if (code === 'Escape' || code === 'KeyI' || code === 'F7') this.open = false;
    else if (code === 'Enter' || code === 'NumpadEnter') {
      this.open = false;
      return [...this.order];
    } else if (code === 'Space') this.toggleSelected();
    else if (code === 'ArrowLeft' || code === 'ArrowRight') this.move(code === 'ArrowLeft' ? -1 : 1);
    else if (code === 'ArrowUp' || code === 'ArrowDown') {
      const rows = this.rows();
      const i = rows.indexOf(this.selected);
      this.selected = rows[(i + (code === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length]!;
    }
    return;
  }

  private get height() {
    return Math.max(410, 150 + this.kits.length * rowHeight);
  }

  private layout() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    const scale = Math.min(1, (w - 12) / width, (h - 12) / this.height);
    return { scale, x: (w - width * scale) / 2, y: (h - this.height * scale) / 2 };
  }

  private buttonRect(exploration: boolean): HudRect {
    return exploration
      ? { x: this.canvas.clientWidth - Math.min(218, this.canvas.clientWidth * .34) - 16, y: 182, w: 102, h: 26 }
      : { x: Math.max(12, this.canvas.clientWidth - 216), y: 186, w: 182, h: 26 };
  }

  buttonHit(x: number, y: number, exploration = false) {
    return isPointInRect(x, y, this.buttonRect(exploration));
  }

  private canvasSpace() {
    this.ctx.setTransform(this.canvas.width / this.canvas.clientWidth, 0, 0, this.canvas.height / this.canvas.clientHeight, 0, 0);
    this.ctx.textAlign = 'left';
    this.ctx.textBaseline = 'middle';
    this.ctx.globalAlpha = 1;
  }

  private box(r: HudRect, fill: string, stroke?: string) {
    const c = this.ctx;
    c.fillStyle = fill;
    c.fillRect(r.x, r.y, r.w, r.h);
    if (stroke) {
      c.lineWidth = 1;
      c.strokeStyle = stroke;
      c.strokeRect(r.x + .5, r.y + .5, r.w - 1, r.h - 1);
    }
  }

  private text(s: string, x: number, y: number, size = 13, color = '#e5edee', weight = 500) {
    this.ctx.font = weight + ' ' + size + 'px "Microsoft YaHei", sans-serif';
    this.ctx.fillStyle = color;
    this.ctx.fillText(s, x, y);
  }

  drawButton(exploration = false) {
    const c = this.ctx, r = this.buttonRect(exploration);
    c.save();
    this.canvasSpace();
    this.box(r, 'rgba(15,26,34,.94)', '#586e78');
    this.text('[I]  武器装备', r.x + 12, r.y + r.h / 2, 12);
    c.restore();
  }

  private rowRect(i: number): HudRect {
    return { x: margin, y: 82 + i * rowHeight, w: 254, h: rowHeight - 3 };
  }

  private actions() {
    const i = this.order.indexOf(this.selected), y = this.height - 85;
    return [
      { key: 'Space', label: this.selected === this.held ? '正在持用' : i < 0 ? '装备' : '卸下', enabled: i < 0 || (this.selected !== this.held && this.order.length > 1), rect: { x: 302, y, w: 88, h: 30 } },
      { key: 'ArrowLeft', label: '← 提前', enabled: i > 0, rect: { x: 398, y, w: 88, h: 30 } },
      { key: 'ArrowRight', label: '后移 →', enabled: i >= 0 && i < this.order.length - 1, rect: { x: 494, y, w: 88, h: 30 } },
      { key: 'Enter', label: '应用  Enter', enabled: true, rect: { x: width - margin - 112, y: this.height - 41, w: 112, h: 28 } },
      { key: 'Escape', label: '关闭  Esc', enabled: true, rect: { x: width - margin - 88, y: 17, w: 88, h: 26 } },
    ];
  }

  pointer(clientX: number, clientY: number): string[] | undefined {
    if (!this.open) return;
    const l = this.layout(), x = (clientX - l.x) / l.scale, y = (clientY - l.y) / l.scale;
    for (const act of this.actions()) {
      if (act.enabled && isPointInRect(x, y, act.rect)) return this.key(act.key);
    }
    const row = this.rows().find((_, i) => isPointInRect(x, y, this.rowRect(i)));
    if (row) this.selected = row;
    return;
  }

  draw() {
    if (!this.open) return;
    const c = this.ctx, l = this.layout();
    c.save();
    this.canvasSpace();
    this.box({ x: 0, y: 0, w: this.canvas.clientWidth, h: this.canvas.clientHeight }, 'rgba(5,13,19,.78)');
    c.translate(l.x, l.y);
    c.scale(l.scale, l.scale);
    this.box({ x: 0, y: 0, w: width, h: this.height }, '#17222d', '#526676');
    this.text('武器装备', margin, 31, 23, '#edf5f3', 700);
    this.text('装备顺序  ·  中键 / B 循环切换', margin, 65, 13, '#a1b3bd');
    const rows = this.rows();
    rows.forEach((id, i) => {
      const kit = this.kits.find(k => k.weaponId === id)!;
      const r = this.rowRect(i), selected = id === this.selected, equipped = i < this.order.length;
      this.box(r, selected ? '#293c49' : '#1c2a35', selected ? kit.accentColorHex : undefined);
      this.text(equipped ? String(i + 1).padStart(2, '0') : '—', r.x + 10, r.y + r.h / 2, 12, equipped ? '#d9bc82' : '#82939d');
      this.text(kit.displayName, r.x + 39, r.y + r.h / 2, 14, equipped ? '#e9f1f0' : '#a6b6c0');
      if (id === this.held) this.text('在手', r.x + r.w - 40, r.y + r.h / 2, 11, '#9ed9cf');
    });
    const kit = this.kits.find(k => k.weaponId === this.selected)!;
    const defense = getWeaponDefense(kit.weaponId);
    const held = this.fighter?.weaponId === kit.weaponId;
    const state = (held ? this.fighter?.weaponState : this.fighter?.stowedWeaponStates?.[kit.weaponId]) ?? kit.initialWeaponState;
    const skill = kit.resolveSkillMove(state), special = kit.resolveSpecialMove(state, held ? this.fighter?.comboStep : 0), ult = kit.resolveUltimateMove(state);
    const x = 302;
    this.text(kit.displayName, x, 69, 19, kit.accentColorHex, 700);
    this.text('Space  守备', x, 103, 12, '#a2b1bd');
    this.text(defense.label + '  ·  ' + ({ guard: '格挡', evade: '闪避', counter: '反击' }[defense.kind]), x, 126, 16);
    const recover: string[] = [];
    if (defense.recoveryPerSecond > 0) recover.push('每秒 +' + Number(defense.recoveryPerSecond.toFixed(1)));
    if (defense.recoveryOn) {
      const event = { manualGuard: '手动格挡成功', manualEvade: '手动闪避成功', light: '普攻' }[defense.recoveryOn.event];
      recover.push(event + ' +' + defense.recoveryOn.amount);
    }
    this.text('守备回能  ' + recover.join('  ·  '), x, 150, 12, '#adc2cd');
    this.text('E  终结技', x, 185, 12, '#a2b1bd');
    this.text(ult.name, x, 208, 16);
    this.text('基础冷却 ' + ult.cooldown + ' 秒  ·  100 点就绪', x, 232, 12, '#dfbf95');
    this.text(`普攻 +${BASIC_ULTIMATE_GAINS.light}  ·  手动闪避 +${BASIC_ULTIMATE_GAINS.manualEvade} / 格挡 +${BASIC_ULTIMATE_GAINS.manualGuard}（成功时）`, x, 258, 12, '#adc2cd');
    this.text('Q  ' + skill.name + '   命中 +' + (skill.ultimateGainOnHit ?? 0), x, 281, 12, '#adc2cd');
    this.text('右键  ' + special.name + '   命中 +' + (special.ultimateGainOnHit ?? 0), x, 302, 12, '#adc2cd');
    for (const act of this.actions()) {
      const primary = act.key === 'Enter', r = act.rect;
      this.box(r, !act.enabled ? '#1c2933' : primary ? '#a0d8ca' : '#2c404c', act.enabled ? primary ? '#b4e4d7' : '#496170' : undefined);
      c.textAlign = 'center';
      this.text(act.label, r.x + r.w / 2, r.y + r.h / 2, 12, !act.enabled ? '#687985' : primary ? '#132e2e' : '#dce8eb', 600);
      c.textAlign = 'left';
    }
    this.text('↑ ↓ 选择武器    Space 装卸    ← → 调整顺序', margin, this.height - 26, 12, '#a7b7c2');
    c.restore();
  }
}
