/**
 * 光点计划：八角笼 — 100% 零 DOM 纯手绘 Canvas 2D 动作游戏 HUD
 *
 * 设计原则：
 * - 极简克制：不在角色头顶与屏幕中心堆叠冗余血条、锯齿辅助线与令人困惑的术语标签；
 * - 一眼清晰：护盾（青）/ 生命（红/碧）/ 架势或体力，破盾与爆发用高对比视觉光环与大号打击字直观传达；
 * - 常规自动锁敌菱形框 vs 子弹时间鼠标瞄准准星。
 */

import {
  ATTRIBUTE_KEYS,
  ATTRIBUTE_META,
  CHARACTER_ARCHETYPES,
  attributeModifier,
  computeRemainingPoints,
  computeStatsForBuild,
  formatModifier,
  getAttributeMaxForLevel,
  getAttributeMin,
  getNextPointCost,
  getOriginBonusForAttribute,
  getTotalPointBudgetForLevel,
  type ArenaFrameOutput,
  type AttributeKey,
  type CharacterBuildConfig,
  type FighterSnapshot,
  type PlayerPointerState,
} from '../arena/index.js';
import { getWeaponKit, listWeaponKits } from '../arena/weaponRegistry.js';
import { getWeaponDefense } from '../arena/weaponSkills.js';
import type { ScreenProjection } from '../render/arenaRenderer.js';
import { clamp01 } from '../render/swingRig.js';
import type { MatchPreset } from './matchPresets.js';
import { healingPads, onHealingPad, TRIAL_ENEMY_RADIUS, TRIAL_SIZE, trialCover } from './trialTerrain.js';
import type { ReplaySpeedOption, ReplayViewState } from './replayRecorder.js';

export interface HudRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DebugStageHudState {
  open: boolean;
  currentStageId: string;
  playerWeaponId: string;
  presets: readonly MatchPreset[];
}

export interface CharacterSheetHudState {
  open: boolean;
  build: CharacterBuildConfig;
  weaponId: string;
  opponentLevel: number;
  syncOpponentLevel: boolean;
}

export interface CharacterSheetHitTargets {
  previousWeapon: HudRect;
  nextWeapon: HudRect;
  panelRect: HudRect;
  closeRect: HudRect;
  applyRect: HudRect;
  resetRect: HudRect;
  levelStepButtons: Array<{ delta: number; label: string; rect: HudRect }>;
  levelPresetButtons: Array<{ level: number; rect: HudRect }>;
  enemySyncRect: HudRect;
  enemyLevelStepButtons: Array<{ delta: number; label: string; rect: HudRect }>;
  archetypeButtons: Array<{ archetypeId: string; label: string; accentHex: string; rect: HudRect }>;
  attrRows: Array<{
    key: AttributeKey;
    rowRect: HudRect;
    originMajorRect: HudRect;
    originMinorRect: HudRect;
    minusRect: HudRect;
    plusRect: HudRect;
  }>;
}

export interface StageSelectHudHitTargets {
  panelRect: HudRect;
  closeRect: HudRect;
  weaponButtons: Array<{ weaponId: string; label: string; rect: HudRect }>;
  stageCards: Array<{ presetId: string; index: number; rect: HudRect }>;
}

export interface ReplayHudHitTargets {
  timelineRect: HudRect;
  playPauseRect: HudRect;
  prevFrameRect: HudRect;
  nextFrameRect: HudRect;
  restartRect: HudRect;
  exportRect: HudRect;
  exitRect: HudRect;
  speedButtons: Array<{ speed: ReplaySpeedOption; rect: HudRect }>;
}

export function isPointInRect(px: number, py: number, r: HudRect): boolean {
  return px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
}

function drawSkewRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  skew = -9,
): void {
  ctx.beginPath();
  ctx.moveTo(x - skew, y);
  ctx.lineTo(x + w - skew, y);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x, y + h);
  ctx.closePath();
}

function drawDiamond(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(cx, cy - r);
  ctx.lineTo(cx + r, cy);
  ctx.lineTo(cx, cy + r);
  ctx.lineTo(cx - r, cy);
  ctx.closePath();
}

function drawCrispText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fillStyle: string,
  strokeWidth = 3,
): void {
  ctx.lineJoin = 'round';
  ctx.lineWidth = strokeWidth;
  ctx.strokeStyle = 'rgba(10, 14, 22, 0.88)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fillStyle;
  ctx.fillText(text, x, y);
}

export class GameHudCanvas {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private width = 1280;
  private height = 720;
  private dpr = 1;
  private pulseClock = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法初始化 2D HUD Canvas 上下文');
    this.ctx = ctx;
    this.resize(window.innerWidth, window.innerHeight);
  }

  getHpLockButtonRect(): HudRect {
    return { x: Math.max(12, this.width - 216), y: 26, w: 182, h: 26 };
  }

  getReplayToggleButtonRect(): HudRect {
    return { x: Math.max(12, this.width - 216), y: 58, w: 182, h: 26 };
  }

  getStageSelectButtonRect(): HudRect {
    return { x: Math.max(12, this.width - 216), y: 90, w: 182, h: 26 };
  }

  getCharacterSheetButtonRect(): HudRect {
    return { x: Math.max(12, this.width - 216), y: 122, w: 182, h: 26 };
  }

  getCharacterSheetHitTargets(): CharacterSheetHitTargets {
    const panelW = Math.min(920, Math.max(660, this.width - 56));
    const panelH = Math.min(604, Math.max(516, this.height - 48));
    const panelX = Math.round((this.width - panelW) * 0.5);
    const panelY = Math.round((this.height - panelH) * 0.5);
    const padX = 22;

    const closeRect: HudRect = {
      x: panelX + panelW - padX - 88,
      y: panelY + 16,
      w: 88,
      h: 26,
    };

    // Row 1: 玩家等级控制 + 快捷等级 + 对手等级控制
    const r1Y = panelY + 52;
    let lx = panelX + padX + 58;
    const levelStepDefs = [
      { delta: -5, label: '-5', w: 30 },
      { delta: -1, label: '-1', w: 28 },
      { delta: 1, label: '+1', w: 28 },
      { delta: 5, label: '+5', w: 30 },
    ];
    const levelStepButtons = levelStepDefs.map((d, idx) => {
      if (idx === 2) lx += 54; // 留给中间 "Lv.XX" 读数
      const rect: HudRect = { x: lx, y: r1Y, w: d.w, h: 24 };
      lx += d.w + 4;
      return { delta: d.delta, label: d.label, rect };
    });

    lx += 10;
    const quickLevels = [1, 5, 10, 15, 20, 25];
    const levelPresetButtons = quickLevels.map((lv) => {
      const w = lv >= 10 ? 34 : 30;
      const rect: HudRect = { x: lx, y: r1Y, w, h: 24 };
      lx += w + 4;
      return { level: lv, rect };
    });

    const rightEdge = panelX + panelW - padX;
    const enemyStepDefs = [
      { delta: -3, label: '-3', w: 28 },
      { delta: -1, label: '-1', w: 26 },
      { delta: 1, label: '+1', w: 26 },
      { delta: 3, label: '+3', w: 28 },
    ];
    const enemyStepsTotalW = 28 + 4 + 26 + 4 + 54 + 26 + 4 + 28;
    let ex = rightEdge - enemyStepsTotalW;
    const enemySyncRect: HudRect = { x: ex - 78, y: r1Y, w: 72, h: 24 };
    const enemyLevelStepButtons = enemyStepDefs.map((d, idx) => {
      if (idx === 2) ex += 54;
      const rect: HudRect = { x: ex, y: r1Y, w: d.w, h: 24 };
      ex += d.w + 4;
      return { delta: d.delta, label: d.label, rect };
    });

    // Row 2: 预设流派原型 + 洗点重置
    const r2Y = panelY + 86;
    let ax = panelX + padX + 58;
    const resetRect: HudRect = { x: rightEdge - 86, y: r2Y, w: 86, h: 24 };
    const archAvailW = Math.max(300, resetRect.x - 10 - ax);
    const archGap = 6;
    const archBtnW = Math.floor((archAvailW - archGap * (CHARACTER_ARCHETYPES.length - 1)) / CHARACTER_ARCHETYPES.length);
    const archetypeButtons = CHARACTER_ARCHETYPES.map((a) => {
      const rect: HudRect = { x: ax, y: r2Y, w: archBtnW, h: 24 };
      ax += archBtnW + archGap;
      return { archetypeId: a.id, label: `${a.name}`, accentHex: a.accentHex, rect };
    });

    // 主体左栏：7 维属性购点行
    const bodyTop = panelY + 148;
    const footerH = 48;
    const leftW = Math.round((panelW - padX * 2 - 18) * 0.56);
    const availH = Math.max(280, panelY + panelH - footerH - bodyTop - 6);
    const rowGap = 6;
    const rowH = Math.floor((availH - rowGap * (ATTRIBUTE_KEYS.length - 1)) / ATTRIBUTE_KEYS.length);

    const attrRows = ATTRIBUTE_KEYS.map((key, idx) => {
      const ry = bodyTop + idx * (rowH + rowGap);
      const rowRect: HudRect = { x: panelX + padX, y: ry, w: leftW, h: rowH };
      const btnY = ry + Math.round((rowH - 22) * 0.5);
      const plusRect: HudRect = { x: rowRect.x + rowRect.w - 48, y: btnY, w: 42, h: 22 };
      const minusRect: HudRect = { x: plusRect.x - 32, y: btnY, w: 28, h: 22 };
      const originMinorRect: HudRect = { x: rowRect.x + 118, y: ry + 4, w: 28, h: 16 };
      const originMajorRect: HudRect = { x: originMinorRect.x - 32, y: ry + 4, w: 28, h: 16 };
      return { key, rowRect, originMajorRect, originMinorRect, minusRect, plusRect };
    });

    const applyRect: HudRect = {
      x: rightEdge - 178,
      y: panelY + panelH - 36,
      w: 178,
      h: 26,
    };

    return {
      panelRect: { x: panelX, y: panelY, w: panelW, h: panelH },
      closeRect,
      applyRect,
      resetRect,
      previousWeapon: { x: rightEdge - 189, y: panelY + 116, w: 28, h: 24 },
      nextWeapon: { x: rightEdge - 28, y: panelY + 116, w: 28, h: 24 },
      levelStepButtons,
      levelPresetButtons,
      enemySyncRect,
      enemyLevelStepButtons,
      archetypeButtons,
      attrRows,
    };
  }

  getStageSelectHitTargets(presets: readonly MatchPreset[]): StageSelectHudHitTargets {
    const cols = 2;
    const rows = Math.max(1, Math.ceil(presets.length / cols));
    const panelW = Math.min(760, Math.max(540, this.width - 72));
    const padX = 22;
    const gapX = 14;
    const gapY = this.height < 740 ? 6 : 12;
    const kits = listWeaponKits();
    const weaponColumns = Math.max(1, Math.floor((panelW - 104 - padX) / 105));
    const headerH = 92 + (Math.ceil(kits.length / weaponColumns) - 1) * 28;
    const footerH = 38;
    const cardH = Math.min(76, Math.max(54, Math.floor((this.height - headerH - footerH - 16 - (rows - 1) * gapY) / rows)));
    const panelH = headerH + rows * cardH + Math.max(0, rows - 1) * gapY + footerH;
    const panelX = Math.round((this.width - panelW) * 0.5);
    const panelY = Math.round((this.height - panelH) * 0.5);

    const closeRect: HudRect = {
      x: panelX + panelW - padX - 88,
      y: panelY + 18,
      w: 88,
      h: 26,
    };

    const weaponButtons = kits.map((kit, i) => {
      const rect = { x: panelX + 104 + i % weaponColumns * 105,
        y: panelY + 54 + Math.floor(i / weaponColumns) * 28, w: 98, h: 24 };
      return { weaponId: kit.weaponId, label: kit.displayName, rect };
    });

    const cardW = (panelW - padX * 2 - gapX) / cols;
    const stageCards = presets.map((p, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      return {
        presetId: p.id,
        index: idx,
        rect: {
          x: panelX + padX + col * (cardW + gapX),
          y: panelY + headerH + row * (cardH + gapY),
          w: cardW,
          h: cardH,
        },
      };
    });

    return {
      panelRect: { x: panelX, y: panelY, w: panelW, h: panelH },
      closeRect,
      weaponButtons,
      stageCards,
    };
  }

  getReplayHudHitTargets(): ReplayHudHitTargets {
    const dockW = Math.min(640, Math.max(520, this.width - 48));
    const dockH = 68;
    const dockX = this.width - 34 - dockW;
    const dockY = this.height - 22 - dockH;

    const timelineRect: HudRect = {
      x: dockX + 14,
      y: dockY + 10,
      w: dockW - 28,
      h: 16,
    };

    const rowY = dockY + 35;
    const rowH = 22;
    let cx = dockX + 14;
    const nextBtn = (w: number, gap = 6): HudRect => {
      const r: HudRect = { x: cx, y: rowY, w, h: rowH };
      cx += w + gap;
      return r;
    };

    const playPauseRect = nextBtn(66, 6);
    const prevFrameRect = nextBtn(46, 4);
    const nextFrameRect = nextBtn(46, 6);
    const restartRect = nextBtn(44, 10);
    const speeds: ReplaySpeedOption[] = [0.25, 0.5, 1, 2];
    const rightReserve = 66 + 6 + 50 + 18;
    const speedW = Math.max(38, Math.floor((dockW - (cx - dockX) - rightReserve - (speeds.length - 1) * 5) / speeds.length));
    const speedButtons = speeds.map((speed) => ({ speed, rect: nextBtn(speedW, 5) }));
    const exitRect: HudRect = { x: dockX + dockW - 14 - 50, y: rowY, w: 50, h: rowH };
    const exportRect: HudRect = { x: exitRect.x - 6 - 66, y: rowY, w: 66, h: rowH };

    return {
      timelineRect,
      playPauseRect,
      prevFrameRect,
      nextFrameRect,
      restartRect,
      exportRect,
      exitRect,
      speedButtons,
    };
  }

  getCanvasElement(): HTMLCanvasElement {
    return this.canvas;
  }

  resize(width: number, height: number, forceDpr?: number): void {
    this.dpr = forceDpr ?? Math.min(window.devicePixelRatio || 1, 2);
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
  }

  render(
    frame: ArenaFrameOutput,
    pointer: PlayerPointerState,
    project: (x: number, y: number, z: number) => ScreenProjection,
    rawDt: number,
    replay?: ReplayViewState,
    recordedDurationSec = 0,
    fxDt = rawDt,
    stageSelect?: DebugStageHudState,
    opts?: { exportCleanHud?: boolean },
    characterSheet?: CharacterSheetHudState,
  ): void {
    this.pulseClock += fxDt;
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    const player = frame.fighters.find((f) => f.controllerKind === 'player') ?? null;
    const inReplay = Boolean(replay?.active);
    const inStageModal = Boolean(stageSelect?.open);
    const inCharModal = Boolean(characterSheet?.open);
    const inAnyModal = inStageModal || inCharModal;
    const cleanExport = Boolean(opts?.exportCleanHud);

    // 1. 子弹时间 / 「残影归一」慢动作边缘取景晕影（二者可叠加，确保子弹时间内残影归一同样压暗加黑）
    if (frame.bulletTimeActive) {
      this.drawBulletTimeOverlay();
    }
    if (frame.echoSlowActive && frame.echoSlowFactor > 0.02) {
      this.drawConvergenceSlowOverlay(frame.echoSlowFactor);
    }

    // 2. 敌方出刀前摇刃口闪光 + 轻缘晕影
    if (frame.telegraphCue) {
      this.drawEnemyTelegraphGlint(frame.telegraphCue, project);
    }

    // 3. 世界空间目标锁敌菱形
    const enemies = frame.fighters.filter((f) => f.controllerKind !== 'player' && f.state !== 'dead');
    const showOverheadBars = enemies.length > 1;
    for (const f of enemies) {
      const isLocked = !frame.bulletTimeActive && player?.lockedTargetId === f.id;
      this.drawWorldUnitCue(f, isLocked, showOverheadBars, project);
    }

    // 4. 世界空间清晰数值与简洁事件浮字
    this.drawFloatingCallouts(frame, project);

    // 5. 顶部主敌对目标战况条
    const allEnemies = frame.fighters.filter((f) => !player || f.team !== player.team);
    const featuredEnemy =
      allEnemies.length === 1
        ? allEnemies[0]
        : allEnemies.find((e) => e.id === player?.lockedTargetId) ?? allEnemies[0];
    if (featuredEnemy) {
      this.drawTopDuelBossBar(featuredEnemy, frame, player?.team ?? 0);
    }

    // 6. 左下角玩家核心仪轨
    if (player) {
      this.drawPlayerVitalCluster(player, frame, featuredEnemy ?? null);
    }

    if (cleanExport) {
      return;
    }
    if (frame.trial && player && !inAnyModal && frame.winnerTeam === null) this.drawTrialMap(frame, player);

    // 7. 右上角调试/回放/选关/角色数值入口 + 底部操作栏或回放控制台
    this.drawTopRightActions(frame, pointer, inReplay, recordedDurationSec, inStageModal, inCharModal);
    if (inReplay && replay) {
      this.drawReplayControls(replay, pointer);
    } else {
      this.drawCornerControls(frame);
    }

    // 8. 胜负拉幕（仅实战态且击杀 3s 后渐显；回放/弹窗中不叠盖）
    if (!inReplay && !inAnyModal && frame.winnerTeam !== null) {
      this.drawVictoryCurtain(frame, player);
    }

    // 8.5 调试选关面板弹窗
    if (inStageModal && stageSelect) {
      this.drawStageSelectModal(stageSelect, pointer);
    }

    // 8.6 手绘角色数值与七维购点弹窗
    if (inCharModal && characterSheet) {
      this.drawCharacterSheetModal(characterSheet, pointer);
    }

    // 9. 自定义矢量准星
    if (pointer.hasPointer) {
      this.drawTacticalReticle(pointer, player, frame, inReplay || inAnyModal);
    }
  }

  private drawTrialMap(frame: ArenaFrameOutput, player: FighterSnapshot): void {
    const ctx = this.ctx, trial = frame.trial!;
    const side = Math.min(138, Math.max(90, this.width * 0.15));
    const x = 18, y = 20, scale = side / TRIAL_SIZE;
    ctx.save();
    ctx.fillStyle = 'rgba(17, 31, 39, 0.90)';
    ctx.fillRect(x - 5, y - 5, side + 10, side + 55);
    ctx.strokeStyle = '#829699';
    ctx.strokeRect(x, y, side, side);
    ctx.translate(x + side / 2, y + side / 2);
    ctx.save();
    ctx.beginPath(); ctx.rect(-side / 2, -side / 2, side, side); ctx.clip();
    ctx.strokeStyle = 'rgba(190, 232, 224, 0.48)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(player.x * scale, player.z * scale, TRIAL_ENEMY_RADIUS * scale, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
    ctx.fillStyle = '#788995';
    for (const c of trialCover) ctx.fillRect((c.x - c.w / 2) * scale, (c.z - c.d / 2) * scale, c.w * scale, c.d * scale);
    ctx.fillStyle = '#90f2c6';
    for (const p of healingPads) {
      ctx.fillRect(p.x * scale - 3, p.z * scale - 1, 6, 2);
      ctx.fillRect(p.x * scale - 1, p.z * scale - 3, 2, 6);
    }
    ctx.fillStyle = '#ff977e';
    for (const enemy of frame.fighters) {
      if (enemy.team === player.team || enemy.state === 'dead') continue;
      ctx.beginPath(); ctx.arc(enemy.x * scale, enemy.z * scale, 2.5, 0, Math.PI * 2); ctx.fill();
    }
    ctx.save();
    ctx.translate(player.x * scale, player.z * scale);
    ctx.rotate(-player.yaw);
    ctx.fillStyle = '#f5ffff';
    ctx.beginPath(); ctx.moveTo(0, 5); ctx.lineTo(-3, -3); ctx.lineTo(3, -3); ctx.closePath(); ctx.fill();
    ctx.restore();
    ctx.font = '600 12px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#f5ffff';
    ctx.textAlign = 'left';
    ctx.fillText(TRIAL_ENEMY_RADIUS + 'm 内 ' + trial.alive + '  ·  增援 ' + Math.ceil(trial.nextSpawnSec) + 's', -side / 2, side / 2 + 19, side);
    ctx.fillStyle = '#90f2c6';
    ctx.fillText(onHealingPad(player.x, player.z) ? (player.hp < player.maxHp ? '正在回血' : '生命已满') : '＋  回血区', -side / 2, side / 2 + 39);
    ctx.restore();
  }

  private drawEnemyTelegraphGlint(
    cue: NonNullable<ArenaFrameOutput['telegraphCue']>,
    project: (x: number, y: number, z: number) => ScreenProjection,
  ): void {
    const ctx = this.ctx;
    const p = clamp01(cue.age / Math.max(0.01, cue.duration));
    const spike = p < 0.18 ? p / 0.18 : Math.pow(clamp01(1 - (p - 0.18) / 0.82), 1.35);
    if (spike <= 0.02) return;

    const scr = project(cue.worldX, cue.worldY, cue.worldZ);
    if (!scr.visible) return;

    const isUlt = Boolean(cue.isUltimate);
    const scale = isUlt ? 1.42 : cue.heavy ? 1.24 : 0.96;
    const armH = (58 + 36 * spike) * scale * spike;
    const armV = (28 + 18 * spike) * scale * spike;
    const diag = armV * 0.56;

    ctx.save();
    ctx.translate(scr.x, scr.y);
    ctx.globalAlpha = Math.min(1, spike * 1.15);

    const drawStarPoly = (hx: number, hy: number, waist: number, fill: string): void => {
      ctx.beginPath();
      ctx.moveTo(0, -hy);
      ctx.lineTo(waist, -waist);
      ctx.lineTo(hx, 0);
      ctx.lineTo(waist, waist);
      ctx.lineTo(0, hy);
      ctx.lineTo(-waist, waist);
      ctx.lineTo(-hx, 0);
      ctx.lineTo(-waist, -waist);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    };

    if (isUlt) {
      // 大招专属纯几何蚀日警示环：外圈快速收束 + 黑金菱核 + 紫金十字星（绝不出现文字）
      const ringR = 74 + (15 - 74) * p;
      ctx.strokeStyle = cue.colorHex;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(0, 0, ringR, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = '#FFD866';
      ctx.lineWidth = 1.6;
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2 + p * 0.7;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * (ringR - 6), Math.sin(a) * (ringR - 6));
        ctx.lineTo(Math.cos(a) * (ringR + 9), Math.sin(a) * (ringR + 9));
        ctx.stroke();
      }

      ctx.save();
      ctx.rotate(Math.PI / 4);
      drawStarPoly(diag * 1.38, diag * 1.38, 2.8 * spike * scale, cue.colorHex);
      ctx.restore();

      drawStarPoly(armH, armV, 4.6 * spike * scale, cue.colorHex);
      drawDiamond(ctx, 0, 0, 14 * spike);
      ctx.fillStyle = '#14071F';
      ctx.fill();
      ctx.strokeStyle = '#FFD866';
      ctx.lineWidth = 2.0;
      ctx.stroke();
      drawStarPoly(armH * 0.56, armV * 0.52, 2.0 * spike * scale, '#FFF3B0');
      ctx.restore();
      return;
    }

    ctx.save();
    ctx.rotate(Math.PI / 4);
    drawStarPoly(diag, diag, 2.0 * spike * scale, cue.colorHex);
    ctx.restore();

    drawStarPoly(armH, armV, 4.0 * spike * scale, cue.colorHex);
    drawStarPoly(armH * 0.72, armV * 0.68, 2.0 * spike * scale, '#ffffff');
    ctx.restore();
  }

  private fillScreenVignette(innerFrac: number, outerColor: string): void {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const grad = ctx.createRadialGradient(
      w * 0.5,
      h * 0.5,
      Math.min(w, h) * innerFrac,
      w * 0.5,
      h * 0.5,
      Math.max(w, h) * 0.78,
    );
    grad.addColorStop(0, 'rgba(10, 16, 28, 0)');
    grad.addColorStop(1, outerColor);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }

  private drawBulletTimeOverlay(): void {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    this.fillScreenVignette(0.34, 'rgba(10, 22, 38, 0.42)');

    const m = 22;
    const len = 24;
    ctx.strokeStyle = 'rgba(125, 232, 255, 0.52)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(m, m + len); ctx.lineTo(m, m); ctx.lineTo(m + len, m);
    ctx.moveTo(w - m - len, m); ctx.lineTo(w - m, m); ctx.lineTo(w - m, m + len);
    ctx.moveTo(m, h - m - len); ctx.lineTo(m, h - m); ctx.lineTo(m + len, h - m);
    ctx.moveTo(w - m - len, h - m); ctx.lineTo(w - m, h - m); ctx.lineTo(w - m, h - m - len);
    ctx.stroke();
  }

  private drawConvergenceSlowOverlay(factor: number): void {
    const f = clamp01(factor);
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    this.fillScreenVignette(0.26, `rgba(6, 10, 22, ${(0.56 * f).toFixed(3)})`);

    // 电影化上下遮幅细条（紧随慢动作强度顺滑收放）
    const barH = 22 * f;
    if (barH > 0.5) {
      ctx.fillStyle = `rgba(6, 9, 18, ${(0.88 * f).toFixed(3)})`;
      ctx.fillRect(0, 0, w, barH);
      ctx.fillRect(0, h - barH, w, barH);
    }
  }

  private drawWorldUnitCue(
    f: FighterSnapshot,
    isLocked: boolean,
    showBar: boolean,
    project: (x: number, y: number, z: number) => ScreenProjection,
  ): void {
    const ctx = this.ctx;

    if (isLocked) {
      const mid = project(f.x, 0.92, f.z);
      if (mid.visible) {
        const pulse = 1 + Math.sin(this.pulseClock * 5.0) * 0.06;
        const r = 12 * pulse;
        ctx.save();
        ctx.translate(mid.x, mid.y);
        drawDiamond(ctx, 0, 0, r);
        ctx.strokeStyle = 'rgba(255, 214, 102, 0.78)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = '#fff3b0';
        ctx.fillRect(-1.5, -1.5, 3, 3);
        ctx.restore();
      }
    }

    if (!showBar) return;

    const p = project(f.x, 1.98, f.z);
    if (!p.visible) return;
    const bw = 60;
    const x = p.x - bw * 0.5;
    const y = p.y - 16;

    ctx.fillStyle = 'rgba(11, 15, 22, 0.80)';
    ctx.fillRect(x - 1, y - 1, bw + 2, 11);

    if (f.shieldOverloadTimer <= 0 && f.shield > 0) {
      const shRatio = clamp01(f.shield / Math.max(1, f.maxShield));
      ctx.fillStyle = '#5be6ff';
      ctx.fillRect(x, y, bw * shRatio, 2.5);
    }

    const hpY = y + 3.5;
    const trailRatio = clamp01(f.hpTrail / Math.max(1, f.maxHp));
    ctx.fillStyle = 'rgba(255, 240, 215, 0.84)';
    ctx.fillRect(x, hpY, bw * trailRatio, 5.5);

    const hpRatio = clamp01(f.hp / Math.max(1, f.maxHp));
    ctx.fillStyle = f.teamColorHex;
    ctx.fillRect(x, hpY, bw * hpRatio, 5.5);
  }

  private drawTopDuelBossBar(enemy: FighterSnapshot, frame: ArenaFrameOutput, playerTeam: number): void {
    const ctx = this.ctx;
    const barW = Math.min(400, this.width * 0.40);
    const x = (this.width - barW) * 0.5;
    const y = 42;
    const canShatter =
      enemy.state !== 'dead' &&
      enemy.valleyScore >= 0.56 &&
      frame.liveIntents.some((m) => m.team === playerTeam && m.targetId === enemy.id);

    // 标题行
    ctx.textAlign = 'left';
    ctx.font = '700 13px "Microsoft YaHei", sans-serif';
    drawCrispText(ctx, `${enemy.name}   Lv.${enemy.level}`, x + 4, y - 8, '#f1f5f9', 3);

    ctx.textAlign = 'right';
    ctx.font = '600 12px "Microsoft YaHei", sans-serif';
    drawCrispText(
      ctx,
      canShatter ? `${enemy.weaponName}  ·  破势可斩` : enemy.weaponName,
      x + barW - 4,
      y - 8,
      canShatter ? '#ffe066' : enemy.weaponAccentHex,
      3,
    );

    // 1. 护盾条（外层亮青防护；击破后闪烁破盾倒计时）
    const shY = y;
    drawSkewRect(ctx, x - 3, shY - 1.5, barW + 6, 8, -7);
    ctx.fillStyle = 'rgba(11, 16, 24, 0.86)';
    ctx.fill();
    if (enemy.shieldOverloadTimer > 0) {
      const blink = 0.5 + 0.5 * Math.sin(this.pulseClock * 10);
      drawSkewRect(ctx, x, shY, barW, 5, -7);
      ctx.fillStyle = `rgba(255, 102, 58, ${(0.28 + 0.32 * blink).toFixed(2)})`;
      ctx.fill();
      ctx.textAlign = 'center';
      ctx.font = '700 9.5px "Microsoft YaHei", sans-serif';
      drawCrispText(ctx, `破盾 ${enemy.shieldOverloadTimer.toFixed(1)}s`, this.width * 0.5, shY + 5.8, '#ffd6c4', 2.4);
    } else {
      const shW = barW * clamp01(enemy.shield / Math.max(1, enemy.maxShield));
      if (shW > 0.5) {
        drawSkewRect(ctx, x, shY, shW, 5, -7);
        ctx.fillStyle = '#5be6ff';
        ctx.fill();
      }
    }

    // 2. 主生命条
    const hpY = shY + 10;
    const isBroken = enemy.state === 'stagger' || enemy.shieldOverloadTimer > 0;
    drawSkewRect(ctx, x - 3, hpY - 2, barW + 6, 15, -8);
    ctx.fillStyle = 'rgba(11, 16, 24, 0.86)';
    ctx.fill();
    ctx.strokeStyle =
      isBroken || canShatter
        ? `rgba(255, 224, 102, ${(0.72 + 0.28 * Math.sin(this.pulseClock * 10)).toFixed(2)})`
        : 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = isBroken || canShatter ? 1.8 : 1;
    ctx.stroke();

    const trailW = barW * clamp01(enemy.hpTrail / Math.max(1, enemy.maxHp));
    if (trailW > 0.5) {
      drawSkewRect(ctx, x, hpY, trailW, 11, -8);
      ctx.fillStyle = 'rgba(255, 236, 210, 0.86)';
      ctx.fill();
    }

    const hpW = barW * clamp01(enemy.hp / Math.max(1, enemy.maxHp));
    if (hpW > 0.5) {
      drawSkewRect(ctx, x, hpY, hpW, 11, -8);
      ctx.fillStyle = '#e84855';
      ctx.fill();
    }

    this.drawScarStatus(enemy, x + barW - 10, hpY + 9);

    // 3. 居中细架势条
    const py = hpY + 16;
    const poiseW = barW * 0.68;
    const px = (this.width - poiseW) * 0.5;
    drawSkewRect(ctx, px - 2, py - 1, poiseW + 4, 5.5, -5);
    ctx.fillStyle = 'rgba(11, 16, 24, 0.78)';
    ctx.fill();

    const curPoiseW = poiseW * clamp01(enemy.poise / Math.max(1, enemy.maxPoise));
    if (curPoiseW > 0.5) {
      drawSkewRect(ctx, px, py, curPoiseW, 3.5, -5);
      ctx.fillStyle = enemy.state === 'stagger' ? '#ff7b00' : '#f4c553';
      ctx.fill();
    }

    if (enemy.state === 'attack' && enemy.activeMove) {
      ctx.textAlign = 'center';
      ctx.font = '600 11px "Microsoft YaHei", sans-serif';
      drawCrispText(ctx, enemy.activeMove.name, this.width * 0.5, py + 17, '#ffd782', 2.8);
    }
  }

  private drawScarStatus(f: FighterSnapshot, right: number, baseline: number): void {
    if (!f.scars) return;
    const seconds = Math.ceil(f.tearRemaining ?? 0);
    const status = seconds > 0 ? `伤痕 ×${f.scars} · 撕裂 ${seconds}s` : `伤痕 ×${f.scars}`;
    const ctx = this.ctx;
    ctx.save();
    ctx.textAlign = 'right';
    ctx.font = '700 10px "Microsoft YaHei", sans-serif';
    drawCrispText(ctx, status, right, baseline, seconds > 0 ? '#ffb0a4' : '#ffe0b5', 2.5);
    ctx.restore();
  }

  private drawPlayerVitalCluster(
    player: FighterSnapshot,
    frame: ArenaFrameOutput,
    featuredEnemy: FighterSnapshot | null,
  ): void {
    const ctx = this.ctx;
    const baseX = this.width < 700 ? 16 : 34;
    const baseY = this.height - 148;
    const barW = Math.min(276, Math.max(170, this.width * 0.26));

    // 铭牌 + 武器姿态徽标
    ctx.textAlign = 'left';
    ctx.font = '700 13px "Microsoft YaHei", sans-serif';
    drawCrispText(ctx, `${player.name} Lv.${player.level}`, baseX + 4, baseY - 10, '#f8fafc', 3.4);

    ctx.font = '700 12px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'right';
    const badgeText = player.weaponStateBadge?.label ?? player.weaponName;
    drawCrispText(
      ctx,
      badgeText,
      baseX + barW + 4,
      baseY - 10,
      player.weaponStateBadge?.colorHex ?? player.weaponAccentHex,
      3.2,
    );

    // 1. 护盾条
    drawSkewRect(ctx, baseX - 3, baseY - 2, barW + 6, 9, -8);
    ctx.fillStyle = 'rgba(11, 16, 24, 0.86)';
    ctx.fill();
    if (player.shieldOverloadTimer > 0) {
      const blink = 0.5 + 0.5 * Math.sin(this.pulseClock * 10);
      drawSkewRect(ctx, baseX, baseY, barW, 5.5, -8);
      ctx.fillStyle = `rgba(255, 102, 58, ${(0.32 + 0.34 * blink).toFixed(2)})`;
      ctx.fill();
      ctx.font = '700 9.5px "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'left';
      drawCrispText(ctx, `破盾 ${player.shieldOverloadTimer.toFixed(1)}s`, baseX + 8, baseY + 5.5, '#ffd6c4', 2.2);
    } else {
      const shW = barW * clamp01(player.shield / Math.max(1, player.maxShield));
      if (shW > 0.5) {
        drawSkewRect(ctx, baseX, baseY, shW, 5.5, -8);
        ctx.fillStyle = '#5be6ff';
        ctx.fill();
      }
      ctx.font = '700 9px "Segoe UI", sans-serif';
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(224, 247, 255, 0.90)';
      ctx.fillText(`盾 ${Math.ceil(player.shield)}`, baseX + barW - 4, baseY + 5.2);
    }

    // 2. 生命主条
    const hpY = baseY + 11;
    drawSkewRect(ctx, baseX - 3, hpY - 2, barW + 6, 16, -9);
    ctx.fillStyle = 'rgba(11, 16, 24, 0.88)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const trailW = barW * clamp01(player.hpTrail / Math.max(1, player.maxHp));
    if (trailW > 0.5) {
      drawSkewRect(ctx, baseX, hpY, trailW, 12, -9);
      ctx.fillStyle = 'rgba(255, 244, 224, 0.85)';
      ctx.fill();
    }
    const hpW = barW * clamp01(player.hp / Math.max(1, player.maxHp));
    if (hpW > 0.5) {
      drawSkewRect(ctx, baseX, hpY, hpW, 12, -9);
      ctx.fillStyle = hpW / barW < 0.32 ? '#ff595e' : '#2ec4b6';
      ctx.fill();
    }

    ctx.font = '700 10.5px "Segoe UI", sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.fillText(`${Math.ceil(player.hp)} / ${player.maxHp}`, baseX + 10, hpY + 9.8);

    this.drawScarStatus(player, baseX + barW - 10, hpY + 9.8);

    // 3. 平衡值条（金：归零即失衡破防）
    const bpY = hpY + 16;
    const bpW = barW * 0.88;
    drawSkewRect(ctx, baseX - 2, bpY - 1, bpW + 4, 7, -6);
    ctx.fillStyle = 'rgba(11, 16, 24, 0.82)';
    ctx.fill();
    const curBpW = bpW * clamp01(player.poise / Math.max(1, player.maxPoise));
    if (curBpW > 0.5) {
      drawSkewRect(ctx, baseX, bpY, curBpW, 5, -6);
      ctx.fillStyle = player.state === 'stagger' ? '#ff7b00' : '#f4c553';
      ctx.fill();
    }
    ctx.font = '700 8.5px "Segoe UI", sans-serif';
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(254, 243, 199, 0.92)';
    ctx.fillText(`衡 ${Math.ceil(player.poise)}/${player.maxPoise}`, baseX + bpW - 2, bpY + 4.8);

    // 特攻与战技使用冷却；守备和终结技在下方直接显示能量。
    const bt = frame.bulletTimePreview;
    const hasReactive = player.preparations.some((p) => p.reactive && p.remaining > 0);
    const hasOffPrep = player.preparations.some((p) => !p.reactive && p.remaining > 0);
    const enemyInShatter =
      featuredEnemy !== null &&
      featuredEnemy.state !== 'dead' &&
      featuredEnemy.valleyScore >= 0.56 &&
      frame.liveIntents.some((m) => m.team === player.team && m.targetId === featuredEnemy.id);
    const badgeY = baseY + 18;
    const badgeX1 = baseX + barW + 34;
    const badgeX2 = badgeX1 + 54;

    this.drawSkillDiamond(
      badgeX1,
      badgeY,
      'RMB',
      player.specialMoveLabel,
      player.specialCd,
      player.specialMaxCd,
      player.weaponStateBadge?.colorHex ?? player.weaponAccentHex,
      Boolean((bt && bt.special.instinctChoice) || enemyInShatter),
    );
    this.drawSkillDiamond(
      badgeX2,
      badgeY,
      'Q',
      player.skillMoveLabel,
      player.skillCd,
      player.skillMaxCd,
      '#5be6ff',
      Boolean((bt && bt.skill.instinctChoice) || hasOffPrep || enemyInShatter),
    );

    // 状态提示行：简明扼要，只保留玩家一看就懂的状态
    ctx.textAlign = 'left';
    if (player.pendingCommand) {
      ctx.font = '700 12px "Microsoft YaHei", sans-serif';
      drawCrispText(ctx, '指令已接收 · 等待出招', baseX + 2, bpY + 21, '#7de8ff', 3);
    } else if (player.state === 'attack' && player.activeMove) {
      ctx.font = '700 12px "Microsoft YaHei", sans-serif';
      drawCrispText(ctx, player.activeMove.name, baseX + 2, bpY + 21, player.weaponAccentHex, 3.0);
    } else if (frame.bulletTimeActive) {
      ctx.font = '600 11px "Microsoft YaHei", sans-serif';
      drawCrispText(ctx, '子弹时间 · 鼠标瞄准', baseX + 2, bpY + 21, '#7de8ff', 2.8);
    } else if (hasReactive) {
      ctx.font = '600 11px "Microsoft YaHei", sans-serif';
      drawCrispText(ctx, '自动锁定 · 闪避蓄势', baseX + 2, bpY + 21, '#9be7ff', 2.8);
    } else {
      ctx.font = '600 11px "Microsoft YaHei", sans-serif';
      drawCrispText(ctx, '武者本能', baseX + 2, bpY + 21, '#cbd5e1', 2.8);
    }

    if (player.defenseEnergy !== undefined) {
      const recovery = getWeaponDefense(player.defenseRecoveryWeaponId ?? player.weaponId);
      const trigger = recovery.recoveryOn;
      const recoveryLabel = recovery.recoveryPerSecond === 0 && trigger
        ? ({ manualGuard: '格挡', manualEvade: '闪避', light: '普攻' }[trigger.event] + ' +' + trigger.amount)
        : '';
      const phaseLabel = { ready: '就绪', waiting: '待反击', active: '执行中', recovering: recoveryLabel }[player.defensePhase];
      this.drawEnergyMeter(baseX, baseY + 79, barW, 'Space  ' + player.defenseLabel, phaseLabel, player.defenseEnergy, '#72dcd0');
    }
    // 已保存的旧回放帧仅存有终结技剩余秒数。
    const ultimate = player.ultimateEnergy ?? 100 * (1 - player.ultimateCd / Math.max(.01, player.ultimateMaxCd));
    const recallOnE = player.weaponId === 'vector_duals' && player.weaponState.offhandDeployed && player.activeMove?.slot !== 'ultimate';
    const ultimateStatus = recallOnE ? '召回免耗' : ultimate >= 100 ? '就绪' : player.activeMove?.slot === 'ultimate' ? '执行中'
      : (player.ultimateRecoverySec ?? player.ultimateMaxCd) + ' 秒基础';
    this.drawEnergyMeter(baseX, baseY + 107, barW, 'E  ' + player.ultimateMoveLabel, ultimateStatus, ultimate, '#ffd08b');
    if (player.weaponOrder?.length > 1) {
      ctx.textAlign = 'left';
      ctx.font = '600 11px "Microsoft YaHei", sans-serif';
      drawCrispText(ctx, '中键 / B  切武器   ' + player.weaponName + '   ' + (player.weaponOrder.indexOf(player.weaponId) + 1) + '/' + player.weaponOrder.length,
        baseX, baseY + 134, '#cbd5e1', 2.8);
    }
  }

  private drawEnergyMeter(x: number, y: number, w: number, label: string, state: string, energy: number, color: string) {
    const ctx = this.ctx, value = 100 * clamp01(energy / 100);
    ctx.font = '600 11px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'left';
    const readout = (state ? state + '  ' : '') + Math.floor(value) + '/100';
    const textW = Math.max(44, w - ctx.measureText(readout).width - 12);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y - 16, textW, 20);
    ctx.clip();
    drawCrispText(ctx, label, x, y - 2, color, 2.5);
    ctx.restore();
    ctx.textAlign = 'right';
    drawCrispText(ctx, readout, x + w, y - 2, '#e4eaf0', 2.5);
    ctx.fillStyle = '#12202b';
    ctx.fillRect(x, y + 2, w, 5);
    ctx.fillStyle = color;
    ctx.fillRect(x, y + 2, w * value / 100, 4);
  }

  private drawSkillDiamond(
    cx: number,
    cy: number,
    keyLabel: string,
    name: string,
    cd: number,
    maxCd: number,
    accentHex: string,
    empowered: boolean,
  ): void {
    const ctx = this.ctx;
    const r = 19;
    const ready = cd <= 0.02;

    drawDiamond(ctx, cx, cy, r);
    ctx.fillStyle = ready ? 'rgba(14, 20, 30, 0.90)' : 'rgba(12, 16, 22, 0.78)';
    ctx.fill();

    if (!ready) {
      ctx.save();
      drawDiamond(ctx, cx, cy, r);
      ctx.clip();
      const frac = clamp01(cd / Math.max(0.1, maxCd));
      ctx.fillStyle = 'rgba(0, 0, 0, 0.58)';
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2 * frac);
      ctx.restore();
    }

    drawDiamond(ctx, cx, cy, r);
    ctx.strokeStyle = ready ? (empowered ? '#ffe066' : accentHex) : 'rgba(148, 163, 184, 0.55)';
    ctx.lineWidth = ready && empowered ? 2.4 : ready ? 1.8 : 1.1;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.font = '700 10px "Segoe UI", sans-serif';
    ctx.fillStyle = ready ? '#f8fafc' : 'rgba(203, 213, 225, 0.85)';
    ctx.fillText(ready ? keyLabel : cd.toFixed(1), cx, cy + 3.5);

    ctx.font = '600 10px "Microsoft YaHei", sans-serif';
    drawCrispText(ctx, name, cx, cy + r + 13, ready ? '#f1f5f9' : '#cbd5e1', 2.8);
  }

  private drawPillButton(
    rect: HudRect,
    label: string,
    hovered: boolean,
    active: boolean,
    accentHex: string,
    fillActive: string,
    textColor: string,
    dotColor?: string,
  ): void {
    const ctx = this.ctx;
    drawSkewRect(ctx, rect.x, rect.y, rect.w, rect.h, -7);
    ctx.fillStyle = active
      ? fillActive
      : hovered
        ? 'rgba(24, 34, 48, 0.90)'
        : 'rgba(11, 16, 24, 0.82)';
    ctx.fill();
    ctx.strokeStyle = active ? accentHex : hovered ? '#94a3b8' : 'rgba(148, 163, 184, 0.45)';
    ctx.lineWidth = active ? 1.8 : 1.1;
    ctx.stroke();

    if (dotColor) {
      ctx.fillStyle = dotColor;
      ctx.beginPath();
      ctx.arc(rect.x + 14, rect.y + rect.h * 0.5, 3.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.textAlign = 'right';
      ctx.font = '700 11px "Microsoft YaHei", sans-serif';
      drawCrispText(ctx, label, rect.x + rect.w - 10, rect.y + rect.h * 0.5 + 4, textColor, 2.6);
    } else {
      ctx.textAlign = 'center';
      ctx.font = '700 11px "Segoe UI", "Microsoft YaHei", sans-serif';
      drawCrispText(ctx, label, rect.x + rect.w * 0.5 - 3, rect.y + rect.h * 0.5 + 4, textColor, 2.5);
    }
  }

  private drawTopRightActions(
    frame: ArenaFrameOutput,
    pointer: PlayerPointerState,
    inReplay: boolean,
    recordedDurationSec: number,
    inStageModal: boolean,
    inCharModal = false,
  ): void {
    if (!inReplay) {
      const hpRect = this.getHpLockButtonRect();
      const hpHov = pointer.hasPointer && isPointInRect(pointer.screenX, pointer.screenY, hpRect);
      this.drawPillButton(
        hpRect,
        frame.hpLocked ? '[F2] 调试·锁血不死：开' : '[F2] 调试·锁血不死：关',
        hpHov,
        frame.hpLocked,
        '#38ef7d',
        hpHov ? 'rgba(20, 74, 54, 0.92)' : 'rgba(14, 58, 42, 0.86)',
        frame.hpLocked ? '#80ffba' : '#cbd5e1',
        frame.hpLocked ? '#38ef7d' : '#64748b',
      );
    }

    const repRect = this.getReplayToggleButtonRect();
    const repHov = pointer.hasPointer && isPointInRect(pointer.screenX, pointer.screenY, repRect);
    const hasFootage = recordedDurationSec >= 0.2;
    const isEnded = frame.winnerTeam !== null;
    this.drawPillButton(
      repRect,
      inReplay
        ? '[F3] 退出回放'
        : hasFootage
          ? `[F3] 对局回放 (${recordedDurationSec.toFixed(1)}s)`
          : '[F3] 录制中...',
      repHov,
      inReplay || isEnded,
      inReplay ? '#ffd166' : '#5be6ff',
      inReplay ? 'rgba(64, 46, 16, 0.90)' : 'rgba(14, 48, 68, 0.88)',
      inReplay ? '#ffe599' : hasFootage ? '#9bf0ff' : '#94a3b8',
      inReplay ? '#ffd166' : hasFootage ? '#5be6ff' : '#475569',
    );

    if (!inReplay) {
      const stRect = this.getStageSelectButtonRect();
      const stHov = pointer.hasPointer && isPointInRect(pointer.screenX, pointer.screenY, stRect);
      this.drawPillButton(
        stRect,
        inStageModal ? '[F4] 关闭选关界面' : '[F4] 调试·选择关卡',
        stHov,
        inStageModal,
        '#ffd166',
        'rgba(62, 46, 16, 0.90)',
        inStageModal ? '#ffe599' : '#e2e8f0',
        inStageModal ? '#ffd166' : '#94a3b8',
      );

      const chRect = this.getCharacterSheetButtonRect();
      const chHov = pointer.hasPointer && isPointInRect(pointer.screenX, pointer.screenY, chRect);
      this.drawPillButton(
        chRect,
        inCharModal ? '[F5] 关闭数值构筑' : '[F5] 角色数值与加点',
        chHov,
        inCharModal,
        '#b197fc',
        'rgba(48, 30, 74, 0.92)',
        inCharModal ? '#e5dbff' : '#e2e8f0',
        inCharModal ? '#b197fc' : '#94a3b8',
      );
    }
  }

  private drawStageSelectModal(stageSelect: DebugStageHudState, pointer: PlayerPointerState): void {
    const ctx = this.ctx;
    const targets = this.getStageSelectHitTargets(stageSelect.presets);
    const panel = targets.panelRect;
    const hov = (r: HudRect): boolean => pointer.hasPointer && isPointInRect(pointer.screenX, pointer.screenY, r);

    // 暗幕衬底
    ctx.fillStyle = 'rgba(6, 10, 18, 0.72)';
    ctx.fillRect(0, 0, this.width, this.height);

    // 主面板轮廓
    drawSkewRect(ctx, panel.x, panel.y, panel.w, panel.h, -10);
    ctx.fillStyle = 'rgba(13, 19, 30, 0.95)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 209, 102, 0.55)';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // 顶标题与关闭按钮
    ctx.textAlign = 'left';
    ctx.font = '800 16px "Microsoft YaHei", sans-serif';
    drawCrispText(ctx, '调试模式 · 选择试验关卡', panel.x + 22, panel.y + 34, '#ffe599', 3.2);

    this.drawPillButton(
      targets.closeRect,
      '[Esc] 关闭',
      hov(targets.closeRect),
      false,
      '#94a3b8',
      'rgba(30, 41, 59, 0.9)',
      '#cbd5e1',
    );

    // 玩家武器快捷切换行
    ctx.textAlign = 'left';
    ctx.font = '600 11.5px "Microsoft YaHei", sans-serif';
    drawCrispText(ctx, '玩家武器：', panel.x + 22, panel.y + 70, '#94a3b8', 2.4);
    for (const wb of targets.weaponButtons) {
      const isSelected = stageSelect.playerWeaponId === wb.weaponId;
      this.drawPillButton(
        wb.rect,
        wb.label,
        hov(wb.rect),
        isSelected,
        '#5be6ff',
        'rgba(14, 52, 72, 0.92)',
        isSelected ? '#8ceeff' : '#cbd5e1',
      );
    }

    // 2 列调试关卡卡片
    for (const card of targets.stageCards) {
      const preset = stageSelect.presets[card.index]!;
      const r = card.rect;
      const isCurrent = preset.id === stageSelect.currentStageId;
      const isHovered = hov(r);

      drawSkewRect(ctx, r.x, r.y, r.w, r.h, -7);
      ctx.fillStyle = isCurrent
        ? 'rgba(48, 42, 20, 0.88)'
        : isHovered
          ? 'rgba(22, 34, 52, 0.92)'
          : 'rgba(15, 22, 34, 0.84)';
      ctx.fill();
      ctx.strokeStyle = isCurrent
        ? '#ffd166'
        : isHovered
          ? '#7de8ff'
          : 'rgba(148, 163, 184, 0.34)';
      ctx.lineWidth = isCurrent ? 2.0 : isHovered ? 1.5 : 1.0;
      ctx.stroke();

      // 标题 + 右侧场地标签
      ctx.textAlign = 'left';
      ctx.font = '700 13px "Microsoft YaHei", sans-serif';
      const numStr = String(card.index + 1).padStart(2, '0');
      drawCrispText(
        ctx,
        `${numStr} · ${preset.name}`,
        r.x + 14,
        r.y + 24,
        isCurrent ? '#ffe599' : '#f1f5f9',
        2.8,
      );

      ctx.textAlign = 'right';
      ctx.font = '600 10.5px "Segoe UI", "Microsoft YaHei", sans-serif';
      drawCrispText(
        ctx,
        preset.arenaLabel,
        r.x + r.w - 12,
        r.y + 24,
        isCurrent ? '#ffd166' : '#7de8ff',
        2.4,
      );

      // 简介自动折行（最多 2 行防越界）
      ctx.textAlign = 'left';
      ctx.font = '500 11px "Microsoft YaHei", sans-serif';
      ctx.fillStyle = 'rgba(203, 213, 225, 0.86)';
      const maxTextW = r.w - 28;
      let line1 = preset.summary;
      let line2 = '';
      if (ctx.measureText(line1).width > maxTextW) {
        let cut = line1.length;
        while (cut > 8 && ctx.measureText(line1.slice(0, cut)).width > maxTextW) {
          cut -= 1;
        }
        line2 = line1.slice(cut);
        line1 = line1.slice(0, cut);
      }
      const summaryY = r.y + Math.min(46, r.h - 18);
      ctx.fillText(line1, r.x + 14, summaryY);
      if (line2) {
        ctx.fillText(line2, r.x + 14, summaryY + 15);
      }
    }

    // 底部操作提示
    ctx.textAlign = 'center';
    ctx.font = '600 11px "Microsoft YaHei", sans-serif';
    drawCrispText(
      ctx,
      `点击卡片开局  ·  1–9 / 0 快速选关  ·  T 百米生存试炼  ·  F4 / Esc 关闭`,
      panel.x + panel.w * 0.5,
      panel.y + panel.h - 14,
      '#94a3b8',
      2.4,
    );
  }

  private drawCharacterSheetModal(sheet: CharacterSheetHudState, pointer: PlayerPointerState): void {
    const ctx = this.ctx;
    const targets = this.getCharacterSheetHitTargets();
    const panel = targets.panelRect;
    const padX = 22;
    const hov = (r: HudRect): boolean => pointer.hasPointer && isPointInRect(pointer.screenX, pointer.screenY, r);

    const build = sheet.build;
    const totalBudget = getTotalPointBudgetForLevel(build.level);
    const remaining = computeRemainingPoints(build);
    let weaponName = sheet.weaponId;
    let reqStr = 8;
    try {
      const kit = getWeaponKit(sheet.weaponId);
      weaponName = kit.displayName;
      reqStr = kit.requiredStrength ?? 8;
    } catch {
      // ignore fallback
    }
    const derived = computeStatsForBuild(build, reqStr);

    // 1. 暗幕衬底 + 主面板
    ctx.fillStyle = 'rgba(6, 10, 18, 0.76)';
    ctx.fillRect(0, 0, this.width, this.height);

    drawSkewRect(ctx, panel.x, panel.y, panel.w, panel.h, -10);
    ctx.fillStyle = 'rgba(13, 19, 30, 0.96)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(177, 151, 252, 0.62)';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // 标题栏
    ctx.textAlign = 'left';
    ctx.font = '800 16px "Microsoft YaHei", sans-serif';
    drawCrispText(ctx, '代理人数值构筑 · 等级与七维购点 (Lv.1–25)', panel.x + padX, panel.y + 34, '#e5dbff', 3.2);

    this.drawPillButton(
      targets.closeRect,
      '[Esc] 关闭',
      hov(targets.closeRect),
      false,
      '#94a3b8',
      'rgba(30, 41, 59, 0.9)',
      '#cbd5e1',
    );

    // Row 1：玩家等级 & 快捷等级 & 敌方等级同步
    const r1Y = panel.y + 52;
    ctx.textAlign = 'left';
    ctx.font = '700 11.5px "Microsoft YaHei", sans-serif';
    drawCrispText(ctx, '角色等级', panel.x + padX, r1Y + 16, '#94a3b8', 2.4);

    for (const lb of targets.levelStepButtons) {
      this.drawPillButton(lb.rect, lb.label, hov(lb.rect), false, '#5be6ff', 'rgba(16, 54, 74, 0.9)', '#e2e8f0');
    }
    const lvCenterX = (targets.levelStepButtons[1]!.rect.x + targets.levelStepButtons[1]!.rect.w + targets.levelStepButtons[2]!.rect.x) * 0.5;
    ctx.textAlign = 'center';
    ctx.font = '800 14px "Segoe UI", sans-serif';
    drawCrispText(ctx, `Lv.${build.level}`, lvCenterX, r1Y + 17, '#ffe066', 2.8);

    for (const pb of targets.levelPresetButtons) {
      const isCur = build.level === pb.level;
      this.drawPillButton(
        pb.rect,
        `${pb.level}`,
        hov(pb.rect),
        isCur,
        '#ffd166',
        'rgba(58, 44, 16, 0.92)',
        isCur ? '#ffe599' : '#cbd5e1',
      );
    }

    this.drawPillButton(
      targets.enemySyncRect,
      sheet.syncOpponentLevel ? '敌: 同级' : '敌: 自定',
      hov(targets.enemySyncRect),
      sheet.syncOpponentLevel,
      '#5be6ff',
      'rgba(16, 54, 74, 0.92)',
      sheet.syncOpponentLevel ? '#7de8ff' : '#cbd5e1',
    );

    const effEnemyLv = sheet.syncOpponentLevel ? build.level : sheet.opponentLevel;
    for (const eb of targets.enemyLevelStepButtons) {
      this.drawPillButton(
        eb.rect,
        eb.label,
        hov(eb.rect),
        false,
        '#ff6b57',
        'rgba(74, 24, 24, 0.9)',
        sheet.syncOpponentLevel ? '#64748b' : '#fecaca',
      );
    }
    const enemyCenterX =
      (targets.enemyLevelStepButtons[1]!.rect.x + targets.enemyLevelStepButtons[1]!.rect.w + targets.enemyLevelStepButtons[2]!.rect.x) * 0.5;
    ctx.textAlign = 'center';
    ctx.font = '700 12.5px "Segoe UI", "Microsoft YaHei", sans-serif';
    drawCrispText(ctx, `敌Lv.${effEnemyLv}`, enemyCenterX, r1Y + 16.5, '#ff8787', 2.6);

    // Row 2：流派原型预设 & 洗点重置
    const r2Y = panel.y + 86;
    ctx.textAlign = 'left';
    ctx.font = '700 11.5px "Microsoft YaHei", sans-serif';
    drawCrispText(ctx, '流派原型', panel.x + padX, r2Y + 16, '#94a3b8', 2.4);

    for (const ab of targets.archetypeButtons) {
      const isCur = build.archetypeId === ab.archetypeId;
      this.drawPillButton(
        ab.rect,
        ab.label,
        hov(ab.rect),
        isCur,
        ab.accentHex,
        'rgba(30, 38, 58, 0.95)',
        isCur ? ab.accentHex : '#cbd5e1',
      );
    }
    this.drawPillButton(
      targets.resetRect,
      '洗点重置',
      hov(targets.resetRect),
      false,
      '#ff8787',
      'rgba(72, 24, 30, 0.9)',
      '#fecaca',
    );

    // 购点预算条说明
    const infoY = panel.y + 132;
    ctx.textAlign = 'left';
    ctx.font = '700 12px "Microsoft YaHei", sans-serif';
    const remColor = remaining > 0 ? '#ffd166' : '#63e6be';
    drawCrispText(
      ctx,
      `可用购点：${remaining} / ${totalBudget}  （建卡25 · 常规+1 · 5/10/15/20级+5 · 25级+10）`,
      panel.x + padX,
      infoY,
      remColor,
      2.6,
    );

    for (const [rect, label] of [[targets.previousWeapon, '←'], [targets.nextWeapon, '→']] as const) {
      this.drawPillButton(rect, label, hov(rect), false, '#5be6ff', 'rgba(14,52,72,.92)', '#8ceeff');
    }
    ctx.textAlign = 'center';
    ctx.font = '700 12px "Microsoft YaHei", sans-serif';
    drawCrispText(ctx, `武器 · ${weaponName}`, (targets.previousWeapon.x + 28 + targets.nextWeapon.x) / 2,
      infoY, '#8ceeff', 2.6);

    // 左栏：7 维属性行
    for (const row of targets.attrRows) {
      const meta = ATTRIBUTE_META[row.key];
      const score = build.attributes[row.key];
      const mod = attributeModifier(score);
      const bonus = getOriginBonusForAttribute(row.key, build.originMajor, build.originMinor);
      const minScore = getAttributeMin(bonus);
      const maxScore = getAttributeMaxForLevel(build.level, bonus);
      const nextCost = getNextPointCost(score, bonus);
      const canDec = score > minScore;
      const canInc = score < maxScore && remaining >= nextCost;

      drawSkewRect(ctx, row.rowRect.x, row.rowRect.y, row.rowRect.w, row.rowRect.h, -6);
      ctx.fillStyle = 'rgba(17, 25, 39, 0.86)';
      ctx.fill();
      ctx.strokeStyle = bonus > 0 ? `${meta.accentHex}88` : 'rgba(148, 163, 184, 0.24)';
      ctx.lineWidth = bonus > 0 ? 1.3 : 1;
      ctx.stroke();

      // 名称 & 代号
      ctx.textAlign = 'left';
      ctx.font = '700 12.5px "Microsoft YaHei", sans-serif';
      drawCrispText(ctx, `${meta.label}`, row.rowRect.x + 12, row.rowRect.y + 17, meta.accentHex, 2.4);
      ctx.font = '600 10px "Segoe UI", sans-serif';
      ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
      ctx.fillText(meta.code, row.rowRect.x + 12 + (meta.label.length >= 4 ? 54 : 32), row.rowRect.y + 16.5);

      // 出身 +2 / +1 快捷切换小徽章
      const isMaj = build.originMajor === row.key;
      const isMin = build.originMinor === row.key;
      this.drawPillButton(
        row.originMajorRect,
        '+2',
        hov(row.originMajorRect),
        isMaj,
        '#ffd166',
        'rgba(66, 48, 16, 0.94)',
        isMaj ? '#ffe599' : '#64748b',
      );
      this.drawPillButton(
        row.originMinorRect,
        '+1',
        hov(row.originMinorRect),
        isMin,
        '#5be6ff',
        'rgba(16, 52, 70, 0.94)',
        isMin ? '#7de8ff' : '#64748b',
      );

      // 数值与调整值 + 进度条
      const valX = row.rowRect.x + 160;
      ctx.textAlign = 'left';
      ctx.font = '800 14px "Segoe UI", sans-serif';
      drawCrispText(ctx, `${score}`, valX, row.rowRect.y + 18, '#f8fafc', 2.6);
      ctx.font = '700 11px "Segoe UI", sans-serif';
      ctx.fillStyle = mod > 0 ? '#63e6be' : mod < 0 ? '#ff8787' : '#94a3b8';
      ctx.fillText(`(${formatModifier(mod)})`, valX + 24, row.rowRect.y + 17.5);

      // 细进度条 (6 -> 20)
      const barX = valX + 64;
      const barW = Math.max(40, row.minusRect.x - 10 - barX);
      const barY = row.rowRect.y + 11;
      ctx.fillStyle = 'rgba(30, 41, 59, 0.92)';
      ctx.fillRect(barX, barY, barW, 5);
      ctx.fillStyle = meta.accentHex;
      ctx.fillRect(barX, barY, barW * clamp01((score - 6) / 14), 5);

      // 底部一句话实战作用提示
      ctx.textAlign = 'left';
      ctx.font = '500 10px "Microsoft YaHei", sans-serif';
      ctx.fillStyle = 'rgba(203, 213, 225, 0.78)';
      ctx.fillText(meta.summary, row.rowRect.x + 12, row.rowRect.y + row.rowRect.h - 6);

      // - / + 按钮
      this.drawPillButton(
        row.minusRect,
        '-',
        canDec && hov(row.minusRect),
        false,
        '#94a3b8',
        'rgba(30, 41, 59, 0.9)',
        canDec ? '#f8fafc' : '#475569',
      );
      const plusLabel = score >= maxScore ? 'MAX' : `+${nextCost}`;
      this.drawPillButton(
        row.plusRect,
        plusLabel,
        canInc && hov(row.plusRect),
        false,
        meta.accentHex,
        'rgba(30, 41, 59, 0.9)',
        canInc ? '#f8fafc' : '#475569',
      );
    }

    // 右栏：实时衍生战斗面板（清晰区分本体生存条 vs 制式装备 vs 战斗系数）
    const firstRow = targets.attrRows[0]!.rowRect;
    const lastRow = targets.attrRows[targets.attrRows.length - 1]!.rowRect;
    const rightX = firstRow.x + firstRow.w + 18;
    const rightW = panel.x + panel.w - padX - rightX;
    const rightY = firstRow.y;
    const rightH = lastRow.y + lastRow.h - rightY;

    drawSkewRect(ctx, rightX, rightY, rightW, rightH, -7);
    ctx.fillStyle = 'rgba(15, 22, 35, 0.90)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(91, 230, 255, 0.32)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    let cy = rightY + 22;
    const lx = rightX + 16;
    const rx = rightX + rightW - 14;

    const drawSectionTitle = (title: string, color: string): void => {
      ctx.textAlign = 'left';
      ctx.font = '700 11.5px "Microsoft YaHei", sans-serif';
      drawCrispText(ctx, title, lx, cy, color, 2.4);
      cy += 6;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(lx, cy);
      ctx.lineTo(rx, cy);
      ctx.stroke();
      cy += 16;
    };

    const drawStatRow = (label: string, value: string, valColor = '#f8fafc'): void => {
      ctx.textAlign = 'left';
      ctx.font = '500 11px "Microsoft YaHei", sans-serif';
      ctx.fillStyle = 'rgba(203, 213, 225, 0.88)';
      ctx.fillText(label, lx, cy);
      ctx.textAlign = 'right';
      ctx.font = '700 11.5px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.fillStyle = valColor;
      ctx.fillText(value, rx, cy);
      cy += 19;
    };

    drawSectionTitle('一 · 角色本体生存条（即时追溯）', '#63e6be');
    drawStatRow('生命值上限 HP', `${derived.maxHp} · 血肉承伤 ${Math.round(derived.constitutionFactor * 100)}%`, '#38d9a9');
    drawStatRow(
      '平衡值上限 BP',
      `${derived.maxPoise}  (+${2 * (build.attributes.perception + build.attributes.lightcoreResilience)}/级)`,
      '#ffd166',
    );
    drawStatRow(
      '形态群完整度',
      `${derived.maxFormIntegrity} / 20`,
      '#9be7ff',
    );
    cy += 4;

    drawSectionTitle(`二 · ${derived.gear.label}（制式装备 · 无关形态韧性）`, '#5be6ff');
    drawStatRow('制式偏转护盾 / 充能', `${derived.maxShield}  ·  ${derived.shieldRegenRate.toFixed(1)}/s`, '#5be6ff');
    drawStatRow('制式物理护甲上限', `${derived.maxArmor}`, '#cbd5e1');
    cy += 4;

    drawSectionTitle(`三 · 实时战斗衍生系数（${weaponName}）`, '#e5dbff');
    drawStatRow(
      '武器驾驭比 η / 拼刀冲量',
      `${(derived.weaponHandlingRatio * 100).toFixed(0)}%  /  ${derived.clashImpulseMult.toFixed(2)}×`,
      derived.weaponHandlingRatio < 0.99 ? '#ff8787' : '#ffe066',
    );
    drawStatRow(
      '移速 / 闪避冷却',
      `${derived.moveSpeed.toFixed(2)}m/s  ·  ${derived.evadeCooldown.toFixed(2)}s`,
      '#4cc9f0',
    );
    drawStatRow(
      '弹反窗 / 闪避无敌帧',
      `${Math.round(derived.parryWindowSec * 1000)}ms  /  ${Math.round(derived.evadeInvulnSec * 1000)}ms`,
      '#ffd166',
    );
    drawStatRow(
      '残影记忆窗 / 最多归一',
      `${derived.intentMemorySec.toFixed(1)}s  ·  ${derived.maxEchoLinks} 影`,
      '#b197fc',
    );
    drawStatRow(
      '技能冷却 / 友军合击',
      `${Math.round(derived.skillCooldownScale * 100)}%  ·  ${derived.allyComboMult.toFixed(2)}×`,
      '#ff8fab',
    );
    drawStatRow(
      '强控失衡时长 / 免伤阈值',
      `${Math.round(derived.controlDurationScale * 100)}%  ·  < ${derived.scarThreshold}`,
      '#63e6be',
    );

    // 底部操作栏
    ctx.textAlign = 'left';
    ctx.font = '600 11px "Microsoft YaHei", sans-serif';
    drawCrispText(
      ctx,
      '↑↓ 选流派　←→ 选首发武器　点击 +2 / +1 调整出身',
      panel.x + padX,
      panel.y + panel.h - 19,
      '#94a3b8',
      2.4,
    );

    this.drawPillButton(
      targets.applyRect,
      '[Enter] 应用构筑并开局',
      hov(targets.applyRect),
      true,
      '#63e6be',
      'rgba(18, 68, 56, 0.94)',
      '#c3fae8',
    );
  }

  private drawReplayControls(replay: ReplayViewState, pointer: PlayerPointerState): void {
    const ctx = this.ctx;
    const targets = this.getReplayHudHitTargets();
    const tRect = targets.timelineRect;
    const dockX = tRect.x - 14;
    const dockY = tRect.y - 10;
    const dockW = tRect.w + 28;
    const dockH = 68;

    // 1. 左上角纯净回放标识
    const badgeW = 204;
    drawSkewRect(ctx, 34, 26, badgeW, 28, -7);
    ctx.fillStyle = 'rgba(12, 18, 30, 0.86)';
    ctx.fill();
    ctx.strokeStyle = replay.paused ? '#ffd166' : '#ff595e';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    const blink = replay.paused ? 1 : 0.45 + 0.55 * Math.sin(this.pulseClock * 6);
    ctx.fillStyle = replay.paused ? '#ffd166' : `rgba(255, 89, 94, ${blink.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(49, 40, 4.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.font = '700 12px "Segoe UI", "Microsoft YaHei", sans-serif';
    drawCrispText(
      ctx,
      `${replay.paused ? '回放暂停' : '对局回放'}  ${replay.currentTimeSec.toFixed(1)}s / ${replay.totalTimeSec.toFixed(1)}s`,
      60,
      44,
      '#f8fafc',
      2.6,
    );

    // 2. 右下角紧凑回放面板背景
    drawSkewRect(ctx, dockX, dockY, dockW, dockH, -8);
    ctx.fillStyle = 'rgba(10, 15, 24, 0.88)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(125, 232, 255, 0.36)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // 3. 进度条轨道与关键残影/破势/终结标记
    const trackY = tRect.y + tRect.h * 0.5 - 2.5;
    ctx.fillStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.fillRect(tRect.x, trackY, tRect.w, 5);

    const progress = replay.totalTimeSec > 1e-4 ? clamp01(replay.currentTimeSec / replay.totalTimeSec) : 0;
    ctx.fillStyle = '#5be6ff';
    ctx.fillRect(tRect.x, trackY, tRect.w * progress, 5);

    for (const m of replay.markers) {
      const mr = replay.totalTimeSec > 1e-4 ? clamp01(m.timeSec / replay.totalTimeSec) : 0;
      const mx = tRect.x + tRect.w * mr;
      ctx.fillStyle = m.colorHex;
      ctx.fillRect(mx - 1.2, trackY - 3, 2.4, 11);
    }

    const thumbX = tRect.x + tRect.w * progress;
    drawDiamond(ctx, thumbX, trackY + 2.5, 6.2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#0c1220';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // 4. 播放/暂停、单帧、重播、倍速与退出按钮
    const hov = (r: HudRect): boolean => pointer.hasPointer && isPointInRect(pointer.screenX, pointer.screenY, r);
    this.drawPillButton(
      targets.playPauseRect,
      replay.paused ? '▶ 播放' : '⏸ 暂停',
      hov(targets.playPauseRect),
      !replay.paused,
      '#5be6ff',
      'rgba(16, 54, 74, 0.90)',
      '#f8fafc',
    );
    this.drawPillButton(
      targets.prevFrameRect,
      '← 帧',
      hov(targets.prevFrameRect),
      false,
      '#94a3b8',
      'rgba(24, 34, 48, 0.9)',
      '#e2e8f0',
    );
    this.drawPillButton(
      targets.nextFrameRect,
      '帧 →',
      hov(targets.nextFrameRect),
      false,
      '#94a3b8',
      'rgba(24, 34, 48, 0.9)',
      '#e2e8f0',
    );
    this.drawPillButton(
      targets.restartRect,
      '重播',
      hov(targets.restartRect),
      false,
      '#94a3b8',
      'rgba(24, 34, 48, 0.9)',
      '#e2e8f0',
    );
    for (const sb of targets.speedButtons) {
      const isCur = replay.speed === sb.speed;
      this.drawPillButton(
        sb.rect,
        `${sb.speed}×`,
        hov(sb.rect),
        isCur,
        '#5be6ff',
        'rgba(16, 54, 74, 0.92)',
        isCur ? '#7de8ff' : '#cbd5e1',
      );
    }
    this.drawPillButton(
      targets.exportRect,
      '导出 MP4',
      hov(targets.exportRect),
      false,
      '#5be6ff',
      'rgba(14, 52, 72, 0.94)',
      '#7de8ff',
    );
    this.drawPillButton(
      targets.exitRect,
      '退出',
      hov(targets.exitRect),
      false,
      '#ffd166',
      'rgba(58, 44, 18, 0.9)',
      '#ffd166',
    );
  }

  private drawCornerControls(frame: ArenaFrameOutput): void {
    const ctx = this.ctx;
    const rx = this.width - 24;
    const by = this.width >= 820 ? this.height - 25 : Math.min(294, this.height * .49);

    const pillW = 148;
    const pillX = rx - pillW;
    const pillY = by - 64;

    drawSkewRect(ctx, pillX, pillY, pillW, 22, -7);
    ctx.fillStyle = frame.bulletTimeActive ? 'rgba(14, 46, 68, 0.88)' : 'rgba(11, 16, 24, 0.80)';
    ctx.fill();
    ctx.strokeStyle = frame.bulletTimeActive ? '#7de8ff' : 'rgba(148, 163, 184, 0.45)';
    ctx.lineWidth = frame.bulletTimeActive ? 1.5 : 1;
    ctx.stroke();

    ctx.textAlign = 'right';
    ctx.font = '700 11px "Microsoft YaHei", sans-serif';
    drawCrispText(
      ctx,
      frame.bulletTimeActive ? '[R] 子弹时间 · 开' : '[R] 子弹时间',
      rx - 10,
      pillY + 14.5,
      frame.bulletTimeActive ? '#7de8ff' : '#e2e8f0',
      2.6,
    );

    ctx.font = '600 11px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'right';
    drawCrispText(ctx, 'WASD 移动   左键/J 普攻   右键/K 特攻   Q 战技   E 终结技', rx, by - 22, '#e2e8f0', 2.8);
    drawCrispText(ctx, 'Shift 闪避   F 格挡   Space 守备   Tab 共鸣（预留）   滚轮 / [ ] 转视角', rx, by - 6, '#e2e8f0', 2.8);
    drawCrispText(ctx, '中键/B 切武器   C 切弹   X 换弹   V 留手', rx, by + 10, '#cbd5e1', 2.8);
  }

  private drawFloatingCallouts(
    frame: ArenaFrameOutput,
    project: (x: number, y: number, z: number) => ScreenProjection,
  ): void {
    const ctx = this.ctx;
    for (const c of frame.callouts) {
      const p = project(c.worldX, c.worldY, c.worldZ);
      if (!p.visible) continue;
      const u = clamp01(c.age / Math.max(0.05, c.duration));
      const pop = u < 0.14 ? 0.7 + (u / 0.14) * 0.45 : 1.15 - Math.min(0.15, (u - 0.14) * 0.4);
      const alpha = u > 0.65 ? clamp01(1 - (u - 0.65) / 0.35) : 1;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(p.x, p.y);
      ctx.scale(pop * c.scale, pop * c.scale);
      ctx.textAlign = 'center';
      ctx.font = '800 18px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(10, 14, 20, 0.92)';
      ctx.strokeText(c.text, 0, 0);
      ctx.fillStyle = c.colorHex;
      ctx.fillText(c.text, 0, 0);
      ctx.restore();
    }
  }

  private drawVictoryCurtain(frame: ArenaFrameOutput, player: FighterSnapshot | null): void {
    // 击杀后保留 3s 纯净慢动作收尾与定格观察期，3s 后再逐步渐显终局 UI
    if (frame.matchEndElapsed < 3.0) return;
    const fadeU = clamp01((frame.matchEndElapsed - 3.0) / 0.85);
    const curtainAlpha = fadeU * fadeU * (3 - 2 * fadeU);
    if (curtainAlpha <= 0.01) return;

    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const cy = h * 0.48;
    const isWin = player !== null && frame.winnerTeam === player.team;

    ctx.save();
    ctx.globalAlpha = curtainAlpha;

    const grad = ctx.createLinearGradient(0, cy - 95, 0, cy + 95);
    grad.addColorStop(0, 'rgba(9, 13, 20, 0)');
    grad.addColorStop(0.2, 'rgba(9, 13, 20, 0.86)');
    grad.addColorStop(0.8, 'rgba(9, 13, 20, 0.86)');
    grad.addColorStop(1, 'rgba(9, 13, 20, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, cy - 95, w, 190);

    const accent = isWin ? '#ffd166' : '#ff595e';
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(w * 0.24, cy - 62);
    ctx.lineTo(w * 0.76, cy - 62);
    ctx.moveTo(w * 0.24, cy + 62);
    ctx.lineTo(w * 0.76, cy + 62);
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.font = '800 38px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = accent;
    ctx.fillText(isWin ? '胜 利' : '战 败', w * 0.5, cy - 8);

    const s = frame.matchStats;
    ctx.font = '600 13px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = 'rgba(226, 232, 240, 0.92)';
    ctx.fillText(
      `耗时 ${s.elapsedSec.toFixed(1)}s  ·  命中 ${s.hitsLanded}  ·  拼刀 ${s.clashes}  ·  弹反 ${s.perfectParries}  ·  闪避 ${s.perfectEvades}`,
      w * 0.5,
      cy + 24,
    );

    const blink = 0.55 + 0.45 * Math.sin(this.pulseClock * 4.5);
    ctx.font = '700 13px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = `rgba(248, 250, 252, ${blink.toFixed(2)})`;
    ctx.fillText('按 Enter 开启新局  ·  按 F3 观看本局回放', w * 0.5, cy + 49);
    ctx.restore();
  }

  private drawTacticalReticle(
    pointer: PlayerPointerState,
    player: FighterSnapshot | null,
    frame: ArenaFrameOutput,
    inReplay = false,
  ): void {
    const ctx = this.ctx;
    const x = pointer.screenX;
    const y = pointer.screenY;

    ctx.save();
    ctx.translate(x, y);

    if (!inReplay && frame.bulletTimeActive) {
      const r = 12;
      drawDiamond(ctx, 0, 0, r);
      ctx.strokeStyle = '#7de8ff';
      ctx.lineWidth = 1.8;
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-1.5, -1.5, 3, 3);

      ctx.strokeStyle = 'rgba(125, 232, 255, 0.85)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(-r - 6, 0); ctx.lineTo(-r - 1, 0);
      ctx.moveTo(r + 1, 0); ctx.lineTo(r + 6, 0);
      ctx.moveTo(0, -r - 6); ctx.lineTo(0, -r - 1);
      ctx.moveTo(0, r + 1); ctx.lineTo(0, r + 6);
      ctx.stroke();
    } else {
      const r = 6;
      drawDiamond(ctx, 0, 0, r);
      ctx.strokeStyle = player?.weaponAccentHex ? `${player.weaponAccentHex}88` : 'rgba(248, 250, 252, 0.45)';
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.fillRect(-1, -1, 2, 2);
    }

    ctx.restore();
  }
}
