import type { ArenaRenderer } from '../render/arenaRenderer.js';
import type { GameHudCanvas } from './hudCanvas.js';
import {
  computeTargetBitrate,
  detectMp4ExportCapability,
  estimateMp4SizeMB,
  exportReplayVideo,
  resolveExportDimensions,
  type Mp4EncoderCapability,
  type ReplayExportFps,
  type ReplayExportProgress,
  type ReplayExportQuality,
  type ReplayExportResolutionPreset,
  type ReplayExportResult,
} from './replayExporter.js';
import type { MatchReplayController } from './replayRecorder.js';
import {
  buildPresetHighlightKeyframes,
  buildReplayExportSchedule,
  clampReplaySpeed,
  createDefaultEditPlan,
  normalizeEditPlan,
  type ReplayCutRange,
  type ReplayEditPlan,
  type ReplaySpeedEasing,
  type ReplaySpeedKeyframe,
} from './replayTimeline.js';

const STUDIO_STYLES = `
#replay-export-backdrop {
  position: fixed;
  inset: 0;
  z-index: 120;
  pointer-events: none;
  background: transparent;
  font-family: "Segoe UI", "Microsoft YaHei", sans-serif;
  --st-bg: rgba(11, 18, 30, 0.95);
  --st-surface: #131f33;
  --st-surface-2: #192942;
  --st-border: rgba(91, 230, 255, 0.36);
  --st-border-soft: rgba(148, 163, 184, 0.22);
  --st-cyan: #5be6ff;
  --st-cyan-bg: rgba(18, 78, 104, 0.92);
  --st-amber: #ffd166;
  --st-green: #38e59d;
  --st-red: #ff595e;
  --st-text: #f1f5f9;
  --st-muted: #94a3b8;
}
#replay-export-backdrop[hidden] {
  display: none;
}
.re-panel {
  position: fixed;
  top: 46px;
  right: 16px;
  width: min(548px, calc(100vw - 32px));
  max-height: calc(100vh - 96px);
  display: flex;
  flex-direction: column;
  background: var(--st-bg);
  border: 1px solid var(--st-border);
  box-shadow: 0 22px 56px rgba(0, 0, 0, 0.66);
  color: var(--st-text);
  overflow: hidden;
  pointer-events: auto;
  z-index: 121;
}
.re-panel.collapsed .re-body,
.re-panel.collapsed .re-footer {
  display: none;
}
.re-header {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  background: var(--st-surface);
  border-bottom: 1px solid var(--st-border-soft);
  cursor: move;
}
.re-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.re-title {
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.25px;
  white-space: nowrap;
}
.re-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px;
  font-size: 11px;
  font-weight: 600;
  border: 1px solid rgba(56, 229, 157, 0.45);
  background: rgba(16, 62, 50, 0.55);
  color: var(--st-green);
  white-space: nowrap;
  max-width: 215px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.re-badge.warn {
  border-color: rgba(255, 209, 102, 0.45);
  background: rgba(74, 56, 18, 0.55);
  color: var(--st-amber);
}
.re-badge.err {
  border-color: rgba(255, 89, 94, 0.55);
  background: rgba(78, 22, 28, 0.65);
  color: var(--st-red);
}
.re-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.re-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 1px solid var(--st-border-soft);
  background: var(--st-surface-2);
  color: var(--st-text);
  cursor: pointer;
}
.re-icon-btn:hover:not(:disabled) {
  border-color: var(--st-cyan);
  color: var(--st-cyan);
}
.re-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 9px 11px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.re-card {
  flex-shrink: 0;
  background: var(--st-surface);
  border: 1px solid var(--st-border-soft);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.re-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.re-card-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--st-text);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.re-transport-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}
.re-time-readout {
  font-size: 12px;
  font-weight: 700;
  color: var(--st-cyan);
  font-variant-numeric: tabular-nums;
}
.re-legend {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 11px;
  color: var(--st-muted);
}
.re-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.re-dot {
  width: 7px;
  height: 7px;
  display: inline-block;
}
.re-timeline-stage {
  position: relative;
}
.re-svg-track {
  width: 100%;
  height: 86px;
  display: block;
  background: #080e18;
  border: 1px solid rgba(148, 163, 184, 0.24);
  cursor: crosshair;
  touch-action: none;
}
.re-track-hint {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--st-muted);
  gap: 8px;
}
.re-drag-tip {
  position: absolute;
  top: 4px;
  right: 6px;
  padding: 2px 6px;
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  background: rgba(8, 14, 24, 0.92);
  border: 1px solid var(--st-cyan);
  color: var(--st-cyan);
  pointer-events: none;
}
.re-drag-tip[hidden] {
  display: none;
}
.re-segmented {
  display: inline-flex;
  border: 1px solid var(--st-border-soft);
  background: #0a111d;
}
.re-seg-btn {
  padding: 4px 10px;
  font-size: 12px;
  font-weight: 600;
  border: none;
  background: transparent;
  color: var(--st-muted);
  cursor: pointer;
}
.re-seg-btn.active {
  background: var(--st-cyan-bg);
  color: #ffffff;
}
.re-seg-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.re-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.re-grid-settings {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px 10px;
}
.re-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--st-muted);
}
.re-field-stack {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11px;
  color: var(--st-muted);
}
.re-input, .re-select {
  background: #09101b;
  border: 1px solid var(--st-border-soft);
  color: var(--st-text);
  padding: 4px 7px;
  font-size: 12px;
  width: 66px;
  font-variant-numeric: tabular-nums;
  user-select: text;
  -webkit-user-select: text;
}
.re-select {
  width: 100%;
  cursor: pointer;
}
.re-input:focus, .re-select:focus {
  outline: none;
  border-color: var(--st-cyan);
}
.re-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 4px 8px;
  font-size: 12px;
  font-weight: 600;
  border: 1px solid var(--st-border-soft);
  background: var(--st-surface-2);
  color: var(--st-text);
  cursor: pointer;
  white-space: nowrap;
}
.re-btn:hover:not(:disabled) {
  border-color: var(--st-cyan);
  color: var(--st-cyan);
}
.re-btn.active {
  border-color: var(--st-cyan);
  background: var(--st-cyan-bg);
  color: #ffffff;
}
.re-btn.primary {
  border-color: var(--st-cyan);
  background: #126f94;
  color: #ffffff;
  padding: 6px 14px;
  font-size: 12.5px;
}
.re-btn.primary:hover:not(:disabled) {
  background: #1787b3;
  color: #ffffff;
}
.re-btn.warn {
  border-color: rgba(255, 209, 102, 0.52);
  color: var(--st-amber);
}
.re-btn.success {
  border-color: rgba(56, 229, 157, 0.52);
  background: rgba(16, 70, 54, 0.85);
  color: var(--st-green);
}
.re-btn.danger {
  border-color: rgba(255, 89, 94, 0.5);
  color: var(--st-red);
}
.re-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.re-table {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 136px;
  overflow-y: auto;
}
.re-table-row {
  display: grid;
  grid-template-columns: auto auto auto 1fr auto;
  align-items: center;
  gap: 7px;
  padding: 5px 7px;
  background: #0c1422;
  border: 1px solid rgba(148, 163, 184, 0.14);
}
.re-empty {
  font-size: 11.5px;
  color: var(--st-muted);
  padding: 3px 0;
}
.re-result-card {
  background: #0b1624;
  border: 1px solid rgba(56, 229, 157, 0.48);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.re-result-card[hidden] {
  display: none;
}
.re-result-video {
  width: 100%;
  max-height: 196px;
  background: #05080f;
  border: 1px solid rgba(148, 163, 184, 0.24);
  display: block;
}
.re-result-meta {
  font-size: 11.5px;
  color: var(--st-muted);
  font-variant-numeric: tabular-nums;
}
.re-footer {
  flex: 0 0 auto;
  padding: 9px 11px;
  background: var(--st-surface);
  border-top: 1px solid var(--st-border-soft);
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.re-footer-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.re-summary {
  font-size: 12px;
  color: var(--st-cyan);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.re-progress-wrap {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.re-progress-wrap[hidden] {
  display: none;
}
.re-progress-line {
  display: flex;
  align-items: center;
  gap: 8px;
}
.re-progress-bar {
  flex: 1;
  height: 8px;
  background: #080e18;
  border: 1px solid rgba(91, 230, 255, 0.34);
  overflow: hidden;
}
.re-progress-fill {
  height: 100%;
  width: 0%;
  background: var(--st-cyan);
  transition: width 70ms linear;
}
.re-status-text {
  font-size: 11.5px;
  color: var(--st-amber);
  font-variant-numeric: tabular-nums;
}
`;

const SVG_ICONS = {
  close: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 3l10 10M13 3L3 13"/></svg>',
  film: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="1.5" y="2.5" width="13" height="11"/><path d="M4.5 2.5v11M11.5 2.5v11M1.5 6h3M1.5 10h3M11.5 6h3M11.5 10h3"/></svg>',
  plus: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M8 2.5v11M2.5 8h11"/></svg>',
  trash: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2.5 4.5h11M6 4.5V2.8h4v1.7M4.5 4.5l.6 9h5.8l.6-9"/></svg>',
  play: '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M4 2.8l9 5.2-9 5.2z"/></svg>',
  pause: '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><rect x="3.5" y="2.8" width="3.2" height="10.4"/><rect x="9.3" y="2.8" width="3.2" height="10.4"/></svg>',
  download: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M8 2.2v8.2M4.5 7.4L8 10.9l3.5-3.5M2.5 13.5h11"/></svg>',
  scissors: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="4.2" cy="4.5" r="2"/><circle cx="4.2" cy="11.5" r="2"/><path d="M5.8 5.6L13.5 11.5M5.8 10.4L13.5 4.5"/></svg>',
  sliders: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2.5 4h11M2.5 8h11M2.5 12h11"/><circle cx="5.5" cy="4" r="1.4" fill="currentColor"/><circle cx="10.5" cy="8" r="1.4" fill="currentColor"/><circle cx="7" cy="12" r="1.4" fill="currentColor"/></svg>',
};

const SVG_W = 800;
const SVG_H = 104;
const TRACK_PAD_Y_TOP = 14;
const TRACK_PAD_Y_BOTTOM = 16;

type TimelineDragState =
  | { kind: 'playhead' }
  | { kind: 'trim_start' }
  | { kind: 'trim_end' }
  | { kind: 'keyframe'; kfId: string };

function fmtSec(sec: number): string {
  return `${sec.toFixed(2)}s`;
}

function fmtSizeMB(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return mb >= 10 ? `${mb.toFixed(1)} MB` : `${mb.toFixed(2)} MB`;
}

function fmtEta(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '估算中...';
  const sec = Math.max(0, Math.ceil(ms / 1000));
  if (sec < 60) return `剩余约 ${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `剩余约 ${m}m ${s}s`;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15_000);
}

export class ReplayExportStudio {
  private readonly replay: MatchReplayController;
  private readonly renderer: ArenaRenderer;
  private readonly hud: GameHudCanvas;
  private readonly onPreviewRequested: (plan: ReplayEditPlan) => void;
  private readonly onClosed?: () => void;

  private readonly backdrop: HTMLDivElement;
  private panelEl!: HTMLDivElement;
  private collapseBtnEl!: HTMLButtonElement;
  private encoderBadgeEl!: HTMLSpanElement;
  private collapsed = false;
  private lastPlayheadSec = -1;
  private lastPausedState = true;

  private plan: ReplayEditPlan | null = null;
  private resolutionPreset: ReplayExportResolutionPreset = '1080p';
  private fps: ReplayExportFps = 60;
  private quality: ReplayExportQuality = 'balanced';
  private includeHud = true;

  private exporting = false;
  private abortController: AbortController | null = null;
  private capability: Mp4EncoderCapability | null = null;
  private capabilityProbeSeq = 0;

  private lastExportResult: ReplayExportResult | null = null;
  private lastExportObjectUrl: string | null = null;

  private playPauseBtnEl!: HTMLButtonElement;
  private timeReadoutEl!: HTMLSpanElement;
  private timelineSvg!: SVGSVGElement;
  private dragTipEl!: HTMLDivElement;
  private editorAreaEl!: HTMLDivElement;
  private resolutionSelectEl!: HTMLSelectElement;
  private fpsSelectEl!: HTMLSelectElement;
  private qualitySelectEl!: HTMLSelectElement;
  private includeHudCheckboxEl!: HTMLInputElement;
  private summaryEl!: HTMLSpanElement;
  private previewBtnEl!: HTMLButtonElement;
  private exportBtnEl!: HTMLButtonElement;
  private progressWrapEl!: HTMLDivElement;
  private progressFillEl!: HTMLDivElement;
  private statusTextEl!: HTMLSpanElement;
  private cancelExportBtnEl!: HTMLButtonElement;
  private resultCardEl!: HTMLDivElement;
  private resultVideoEl!: HTMLVideoElement;
  private resultMetaEl!: HTMLDivElement;
  private redownloadBtnEl!: HTMLButtonElement;

  private seqId = 0;

  constructor(opts: {
    replay: MatchReplayController;
    renderer: ArenaRenderer;
    hud: GameHudCanvas;
    onPreviewRequested: (plan: ReplayEditPlan) => void;
    onClosed?: () => void;
  }) {
    this.replay = opts.replay;
    this.renderer = opts.renderer;
    this.hud = opts.hud;
    this.onPreviewRequested = opts.onPreviewRequested;
    this.onClosed = opts.onClosed;

    if (!document.getElementById('replay-export-studio-style')) {
      const style = document.createElement('style');
      style.id = 'replay-export-studio-style';
      style.textContent = STUDIO_STYLES;
      document.head.appendChild(style);
    }

    this.backdrop = document.createElement('div');
    this.backdrop.id = 'replay-export-backdrop';
    this.backdrop.hidden = true;
    this.buildDOM();
    document.body.appendChild(this.backdrop);
  }

  isOpen(): boolean {
    return !this.backdrop.hidden;
  }

  isExporting(): boolean {
    return this.exporting;
  }

  resetPlan(): void {
    this.plan = null;
    this.clearExportResult();
    if (this.progressWrapEl) {
      this.progressWrapEl.hidden = true;
      this.progressFillEl.style.width = '0%';
      this.statusTextEl.textContent = '';
    }
  }

  onViewportResized(): void {
    if (!this.isOpen() || this.exporting) return;
    if (this.resolutionPreset === 'viewport') {
      this.renderFooterSummary();
      void this.probeEncoderCapability();
    }
  }

  open(): void {
    if (!this.replay.canReplay()) return;
    this.replay.setPaused(true);
    const totalSec = this.replay.getRecordedDurationSec();
    const curSpeed = this.replay.getViewState().speed;
    if (!this.plan || this.plan.trimEndSec > totalSec + 0.05) {
      this.plan = createDefaultEditPlan(totalSec, curSpeed);
    }
    this.setCollapsed(false);
    this.backdrop.hidden = false;
    document.body.classList.add('export-modal-open');
    this.renderAll();
    void this.probeEncoderCapability();
  }

  close(): void {
    if (this.exporting) {
      this.abortController?.abort();
      return;
    }
    this.backdrop.hidden = true;
    document.body.classList.remove('export-modal-open');
    if (this.resultVideoEl) {
      this.resultVideoEl.pause();
    }
    this.onClosed?.();
  }

  syncPlayhead(): void {
    if (!this.isOpen()) return;
    const vs = this.replay.getViewState();
    const timeChanged = Math.abs(vs.currentTimeSec - this.lastPlayheadSec) > 0.005;
    const pauseChanged = vs.paused !== this.lastPausedState;
    if (timeChanged || pauseChanged) {
      this.renderTransportState();
      this.renderTimelineSvg();
    }
  }

  private setCollapsed(collapsed: boolean): void {
    this.collapsed = collapsed;
    this.panelEl.classList.toggle('collapsed', collapsed);
    this.collapseBtnEl.textContent = collapsed ? '展开' : '收起';
  }

  private nextId(prefix: string): string {
    this.seqId += 1;
    return `${prefix}_${this.seqId}`;
  }

  private clearExportResult(): void {
    if (this.lastExportObjectUrl) {
      URL.revokeObjectURL(this.lastExportObjectUrl);
      this.lastExportObjectUrl = null;
    }
    this.lastExportResult = null;
    if (this.resultVideoEl) {
      this.resultVideoEl.pause();
      this.resultVideoEl.removeAttribute('src');
      this.resultVideoEl.load();
    }
    if (this.resultCardEl) {
      this.resultCardEl.hidden = true;
    }
  }

  private ensurePlan(): ReplayEditPlan {
    const totalSec = this.replay.getRecordedDurationSec();
    if (!this.plan) {
      this.plan = createDefaultEditPlan(totalSec, this.replay.getViewState().speed);
    }
    const norm = normalizeEditPlan(this.plan, totalSec);
    this.plan.mode = norm.mode;
    this.plan.fixedSpeed = norm.fixedSpeed;
    this.plan.trimStartSec = norm.trimStartSec;
    this.plan.trimEndSec = norm.trimEndSec;
    this.plan.keyframes = norm.keyframes;
    this.plan.cuts = norm.cuts;
    return this.plan;
  }

  private async probeEncoderCapability(): Promise<void> {
    const seq = ++this.capabilityProbeSeq;
    const dims = resolveExportDimensions(this.resolutionPreset, window.innerWidth, window.innerHeight);
    this.encoderBadgeEl.className = 're-badge warn';
    this.encoderBadgeEl.textContent = 'MP4 编码器探测中...';
    const cap = await detectMp4ExportCapability(dims.width, dims.height, this.fps, this.quality);
    if (seq !== this.capabilityProbeSeq) return;
    this.capability = cap;
    if (cap.supported) {
      this.encoderBadgeEl.className = 're-badge';
      this.encoderBadgeEl.textContent = cap.label;
      this.encoderBadgeEl.title = `当前 MP4 编码方案：${cap.label}`;
    } else {
      this.encoderBadgeEl.className = 're-badge err';
      this.encoderBadgeEl.textContent = '浏览器不支持 MP4 编码';
      this.encoderBadgeEl.title = cap.reason ?? '';
    }
    this.exportBtnEl.disabled = this.exporting || !cap.supported;
  }

  private speedToSvgY(speed: number): number {
    const norm = Math.max(0, Math.min(1, (Math.min(4, speed) - 0.1) / 3.9));
    return SVG_H - TRACK_PAD_Y_BOTTOM - norm * (SVG_H - TRACK_PAD_Y_TOP - TRACK_PAD_Y_BOTTOM);
  }

  private svgYToSpeed(svgY: number): number {
    const span = SVG_H - TRACK_PAD_Y_TOP - TRACK_PAD_Y_BOTTOM;
    const norm = Math.max(0, Math.min(1, (SVG_H - TRACK_PAD_Y_BOTTOM - svgY) / span));
    return clampReplaySpeed(Math.round((0.1 + norm * 3.9) * 20) / 20);
  }

  private buildDOM(): void {
    const panel = document.createElement('div');
    panel.className = 're-panel';
    this.panelEl = panel;

    // 1. Header（可拖拽定位 + 编码器状态徽章 + 折叠/关闭）
    const header = document.createElement('div');
    header.className = 're-header';

    const titleGroup = document.createElement('div');
    titleGroup.className = 're-title-group';
    titleGroup.innerHTML = `${SVG_ICONS.film}<span class="re-title">回放剪辑 · MP4 导出</span>`;

    const badge = document.createElement('span');
    badge.className = 're-badge warn';
    badge.textContent = 'MP4 (H.264)';
    this.encoderBadgeEl = badge;
    titleGroup.appendChild(badge);

    const headerActions = document.createElement('div');
    headerActions.className = 're-header-actions';

    const collapseBtn = document.createElement('button');
    collapseBtn.className = 're-btn';
    collapseBtn.style.padding = '3px 8px';
    collapseBtn.textContent = '收起';
    collapseBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    collapseBtn.addEventListener('click', () => this.setCollapsed(!this.collapsed));
    this.collapseBtnEl = collapseBtn;

    const closeBtn = document.createElement('button');
    closeBtn.className = 're-icon-btn';
    closeBtn.title = '关闭 [Esc]';
    closeBtn.innerHTML = SVG_ICONS.close;
    closeBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    closeBtn.addEventListener('click', () => this.close());

    headerActions.append(collapseBtn, closeBtn);
    header.append(titleGroup, headerActions);

    let dragActive = false;
    let dragOffsetX = 0;
    let dragOffsetY = 0;
    header.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const rect = panel.getBoundingClientRect();
      dragActive = true;
      dragOffsetX = e.clientX - rect.left;
      dragOffsetY = e.clientY - rect.top;
      panel.style.left = `${rect.left}px`;
      panel.style.top = `${rect.top}px`;
      panel.style.right = 'auto';
      header.setPointerCapture(e.pointerId);
    });
    header.addEventListener('pointermove', (e) => {
      if (!dragActive) return;
      const rect = panel.getBoundingClientRect();
      const maxX = Math.max(8, window.innerWidth - rect.width - 8);
      const maxY = Math.max(8, window.innerHeight - 46);
      panel.style.left = `${Math.max(8, Math.min(maxX, e.clientX - dragOffsetX))}px`;
      panel.style.top = `${Math.max(8, Math.min(maxY, e.clientY - dragOffsetY))}px`;
    });
    header.addEventListener('pointerup', (e) => {
      dragActive = false;
      if (header.hasPointerCapture(e.pointerId)) header.releasePointerCapture(e.pointerId);
    });

    // 2. Body
    const body = document.createElement('div');
    body.className = 're-body';

    // 2A. 交互式时间轴与微控制条
    const timelineCard = document.createElement('div');
    timelineCard.className = 're-card';

    const transport = document.createElement('div');
    transport.className = 're-transport-bar';

    const leftControls = document.createElement('div');
    leftControls.className = 're-row';
    leftControls.style.gap = '5px';

    const playPauseBtn = document.createElement('button');
    playPauseBtn.className = 're-btn';
    playPauseBtn.innerHTML = `${SVG_ICONS.play}<span>播放</span>`;
    playPauseBtn.addEventListener('click', () => {
      if (this.exporting) return;
      this.replay.togglePaused();
      this.renderTransportState();
    });
    this.playPauseBtnEl = playPauseBtn;

    const prevFrameBtn = document.createElement('button');
    prevFrameBtn.className = 're-btn';
    prevFrameBtn.textContent = '← 帧';
    prevFrameBtn.addEventListener('click', () => {
      if (this.exporting) return;
      this.replay.stepFrame(-1);
      this.renderTransportState();
      this.renderTimelineSvg();
    });

    const nextFrameBtn = document.createElement('button');
    nextFrameBtn.className = 're-btn';
    nextFrameBtn.textContent = '帧 →';
    nextFrameBtn.addEventListener('click', () => {
      if (this.exporting) return;
      this.replay.stepFrame(1);
      this.renderTransportState();
      this.renderTimelineSvg();
    });

    const setInBtn = document.createElement('button');
    setInBtn.className = 're-btn';
    setInBtn.title = '将当前播放头设为导出入点';
    setInBtn.textContent = '设入点';
    setInBtn.addEventListener('click', () => {
      if (this.exporting) return;
      const plan = this.ensurePlan();
      plan.trimStartSec = Math.min(plan.trimEndSec - 0.05, this.replay.getViewState().currentTimeSec);
      this.renderAll();
    });

    const setOutBtn = document.createElement('button');
    setOutBtn.className = 're-btn';
    setOutBtn.title = '将当前播放头设为导出出点';
    setOutBtn.textContent = '设出点';
    setOutBtn.addEventListener('click', () => {
      if (this.exporting) return;
      const plan = this.ensurePlan();
      plan.trimEndSec = Math.max(plan.trimStartSec + 0.05, this.replay.getViewState().currentTimeSec);
      this.renderAll();
    });

    leftControls.append(playPauseBtn, prevFrameBtn, nextFrameBtn, setInBtn, setOutBtn);

    const timeReadout = document.createElement('span');
    timeReadout.className = 're-time-readout';
    timeReadout.textContent = '0.00s / 0.00s';
    this.timeReadoutEl = timeReadout;

    transport.append(leftControls, timeReadout);

    const stage = document.createElement('div');
    stage.className = 're-timeline-stage';

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', `0 0 ${SVG_W} ${SVG_H}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.classList.add('re-svg-track');
    this.timelineSvg = svg;

    const dragTip = document.createElement('div');
    dragTip.className = 're-drag-tip';
    dragTip.hidden = true;
    this.dragTipEl = dragTip;

    this.bindTimelineInteractions(svg);
    stage.append(svg, dragTip);

    const trackHint = document.createElement('div');
    trackHint.className = 're-track-hint';
    trackHint.innerHTML = `
      <span>拖蓝边裁首尾 · 拖画面定帧 · 关键帧模式可拖菱形/双击加点</span>
      <div class="re-legend">
        <span class="re-legend-item"><i class="re-dot" style="background:#5be6ff"></i>残影</span>
        <span class="re-legend-item"><i class="re-dot" style="background:#ffe066"></i>破势</span>
        <span class="re-legend-item"><i class="re-dot" style="background:#ff595e"></i>KO/删减</span>
      </div>
    `;

    timelineCard.append(transport, stage, trackHint);

    // 2B. 动态剪辑区（变速 + 首尾裁剪 + 中间删减）
    const editorArea = document.createElement('div');
    editorArea.style.display = 'flex';
    editorArea.style.flexDirection = 'column';
    editorArea.style.gap = '8px';
    this.editorAreaEl = editorArea;

    // 2C. MP4 输出规格卡片
    const outputCard = document.createElement('div');
    outputCard.className = 're-card';
    const outHead = document.createElement('div');
    outHead.className = 're-card-head';
    outHead.innerHTML = `<span class="re-card-title">${SVG_ICONS.sliders}MP4 输出规格（H.264 FastStart）</span>`;

    const hudLabel = document.createElement('label');
    hudLabel.className = 're-field';
    hudLabel.style.cursor = 'pointer';
    const hudCb = document.createElement('input');
    hudCb.type = 'checkbox';
    hudCb.checked = this.includeHud;
    hudCb.addEventListener('change', () => {
      this.includeHud = hudCb.checked;
    });
    this.includeHudCheckboxEl = hudCb;
    hudLabel.append(hudCb, document.createTextNode('包含战斗 HUD（自动隐藏回放条）'));
    outHead.appendChild(hudLabel);

    const settingsGrid = document.createElement('div');
    settingsGrid.className = 're-grid-settings';

    const resWrap = document.createElement('label');
    resWrap.className = 're-field-stack';
    resWrap.appendChild(document.createTextNode('分辨率'));
    const resSel = document.createElement('select');
    resSel.className = 're-select';
    resSel.innerHTML = `
      <option value="1080p">1920×1080 (1080p 推荐)</option>
      <option value="720p">1280×720 (720p 轻量)</option>
      <option value="viewport">当前窗口原始比例</option>
      <option value="portrait_1080">1080×1920 (9:16 竖屏)</option>
      <option value="1440p">2560×1440 (2K 超清)</option>
    `;
    resSel.value = this.resolutionPreset;
    resSel.addEventListener('change', () => {
      this.resolutionPreset = resSel.value as ReplayExportResolutionPreset;
      this.renderFooterSummary();
      void this.probeEncoderCapability();
    });
    this.resolutionSelectEl = resSel;
    resWrap.appendChild(resSel);

    const fpsWrap = document.createElement('label');
    fpsWrap.className = 're-field-stack';
    fpsWrap.appendChild(document.createTextNode('输出帧率'));
    const fpsSel = document.createElement('select');
    fpsSel.className = 're-select';
    fpsSel.innerHTML = `
      <option value="60">60 fps（极顺滑慢镜）</option>
      <option value="30">30 fps（体积更小）</option>
    `;
    fpsSel.value = String(this.fps);
    fpsSel.addEventListener('change', () => {
      this.fps = fpsSel.value === '30' ? 30 : 60;
      this.renderFooterSummary();
      void this.probeEncoderCapability();
    });
    this.fpsSelectEl = fpsSel;
    fpsWrap.appendChild(fpsSel);

    const qualWrap = document.createElement('label');
    qualWrap.className = 're-field-stack';
    qualWrap.appendChild(document.createTextNode('画质 / 码率档位'));
    const qualSel = document.createElement('select');
    qualSel.className = 're-select';
    qualSel.innerHTML = `
      <option value="high">极清（高码率，适合二次剪辑）</option>
      <option value="balanced">标准（画质与体积均衡）</option>
      <option value="compact">轻量（小体积，适合即时分享）</option>
    `;
    qualSel.value = this.quality;
    qualSel.addEventListener('change', () => {
      this.quality = qualSel.value as ReplayExportQuality;
      this.renderFooterSummary();
      void this.probeEncoderCapability();
    });
    this.qualitySelectEl = qualSel;
    qualWrap.appendChild(qualSel);

    const fmtInfoWrap = document.createElement('div');
    fmtInfoWrap.className = 're-field-stack';
    fmtInfoWrap.innerHTML = `<span>容器与兼容性</span><div class="re-input" style="width:100%;color:#38e59d;cursor:default;">标准 .mp4 (H.264 / FastStart)</div>`;

    settingsGrid.append(resWrap, fpsWrap, qualWrap, fmtInfoWrap);
    outputCard.append(outHead, settingsGrid);

    // 2D. 成片 MP4 即时回看卡片（导出完成后自动展开）
    const resultCard = document.createElement('div');
    resultCard.className = 're-result-card';
    resultCard.hidden = true;

    const resultHead = document.createElement('div');
    resultHead.className = 're-card-head';
    resultHead.innerHTML = `<span class="re-card-title" style="color:#38e59d;">成片 MP4 预览（已自动触发下载）</span>`;
    const resultActions = document.createElement('div');
    resultActions.className = 're-row';
    resultActions.style.gap = '5px';

    const redownloadBtn = document.createElement('button');
    redownloadBtn.className = 're-btn success';
    redownloadBtn.innerHTML = `${SVG_ICONS.download}<span>再次下载 MP4</span>`;
    redownloadBtn.addEventListener('click', () => {
      if (this.lastExportResult) {
        triggerBlobDownload(this.lastExportResult.blob, this.lastExportResult.filename);
      }
    });
    this.redownloadBtnEl = redownloadBtn;

    const dismissResBtn = document.createElement('button');
    dismissResBtn.className = 're-btn';
    dismissResBtn.textContent = '收起预览';
    dismissResBtn.addEventListener('click', () => this.clearExportResult());

    resultActions.append(redownloadBtn, dismissResBtn);
    resultHead.appendChild(resultActions);

    const resultVideo = document.createElement('video');
    resultVideo.className = 're-result-video';
    resultVideo.controls = true;
    resultVideo.loop = true;
    resultVideo.muted = true;
    resultVideo.playsInline = true;
    this.resultVideoEl = resultVideo;

    const resultMeta = document.createElement('div');
    resultMeta.className = 're-result-meta';
    this.resultMetaEl = resultMeta;

    resultCard.append(resultHead, resultVideo, resultMeta);
    this.resultCardEl = resultCard;

    body.append(timelineCard, editorArea, outputCard, resultCard);

    // 3. Footer
    const footer = document.createElement('div');
    footer.className = 're-footer';

    const summary = document.createElement('span');
    summary.className = 're-summary';
    this.summaryEl = summary;

    const actionRow = document.createElement('div');
    actionRow.className = 're-footer-row';

    const previewBtn = document.createElement('button');
    previewBtn.className = 're-btn warn';
    previewBtn.innerHTML = `${SVG_ICONS.play}<span>预览剪辑效果</span>`;
    previewBtn.addEventListener('click', () => {
      if (this.exporting) return;
      const plan = this.ensurePlan();
      this.setCollapsed(true);
      this.onPreviewRequested(plan);
    });
    this.previewBtnEl = previewBtn;

    const exportBtn = document.createElement('button');
    exportBtn.className = 're-btn primary';
    exportBtn.innerHTML = `${SVG_ICONS.download}<span>导出 MP4 视频</span>`;
    exportBtn.addEventListener('click', () => void this.startExport());
    this.exportBtnEl = exportBtn;

    actionRow.append(previewBtn, exportBtn);

    const progressWrap = document.createElement('div');
    progressWrap.className = 're-progress-wrap';
    progressWrap.hidden = true;

    const progressLine = document.createElement('div');
    progressLine.className = 're-progress-line';
    const progressBar = document.createElement('div');
    progressBar.className = 're-progress-bar';
    const progressFill = document.createElement('div');
    progressFill.className = 're-progress-fill';
    progressBar.appendChild(progressFill);

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 're-btn danger';
    cancelBtn.textContent = '取消';
    cancelBtn.addEventListener('click', () => this.abortController?.abort());
    progressLine.append(progressBar, cancelBtn);

    const statusText = document.createElement('span');
    statusText.className = 're-status-text';

    progressWrap.append(progressLine, statusText);
    this.progressWrapEl = progressWrap;
    this.progressFillEl = progressFill;
    this.statusTextEl = statusText;
    this.cancelExportBtnEl = cancelBtn;

    footer.append(summary, actionRow, progressWrap);
    panel.append(header, body, footer);
    this.backdrop.appendChild(panel);
  }

  private bindTimelineInteractions(svg: SVGSVGElement): void {
    let drag: TimelineDragState | null = null;

    const pointerToSvg = (e: PointerEvent): { x: number; y: number; timeSec: number } => {
      const rect = svg.getBoundingClientRect();
      const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
      const total = Math.max(0.05, this.replay.getRecordedDurationSec());
      return { x: nx * SVG_W, y: ny * SVG_H, timeSec: nx * total };
    };

    const showTip = (text: string): void => {
      this.dragTipEl.textContent = text;
      this.dragTipEl.hidden = false;
    };

    const hideTip = (): void => {
      this.dragTipEl.hidden = true;
    };

    svg.addEventListener('pointerdown', (e) => {
      if (this.exporting || e.button !== 0) return;
      const plan = this.ensurePlan();
      const total = Math.max(0.05, this.replay.getRecordedDurationSec());
      const pt = pointerToSvg(e);
      const toX = (t: number): number => (Math.max(0, Math.min(total, t)) / total) * SVG_W;

      // 1. 关键帧模式下优先命中菱形关键帧节点
      if (plan.mode === 'keyframes') {
        let nearestKf: ReplaySpeedKeyframe | null = null;
        let nearestDist = 18;
        for (const kf of plan.keyframes) {
          const kx = toX(kf.timeSec);
          const ky = this.speedToSvgY(kf.speed);
          const d = Math.hypot(pt.x - kx, pt.y - ky);
          if (d < nearestDist) {
            nearestDist = d;
            nearestKf = kf;
          }
        }
        if (nearestKf) {
          drag = { kind: 'keyframe', kfId: nearestKf.id };
          svg.setPointerCapture(e.pointerId);
          this.replay.setPaused(true);
          this.replay.seekToSec(nearestKf.timeSec);
          showTip(`关键帧 ${fmtSec(nearestKf.timeSec)} · ${nearestKf.speed.toFixed(2)}×`);
          this.renderTimelineSvg();
          return;
        }
      }

      // 2. 命中左右入点/出点拖拽手柄
      const trimLX = toX(plan.trimStartSec);
      const trimRX = toX(plan.trimEndSec);
      const distL = Math.abs(pt.x - trimLX);
      const distR = Math.abs(pt.x - trimRX);
      if (distL <= 14 && distL <= distR) {
        drag = { kind: 'trim_start' };
        svg.setPointerCapture(e.pointerId);
        this.replay.setPaused(true);
        showTip(`入点 ${fmtSec(plan.trimStartSec)}`);
        return;
      }
      if (distR <= 14) {
        drag = { kind: 'trim_end' };
        svg.setPointerCapture(e.pointerId);
        this.replay.setPaused(true);
        showTip(`出点 ${fmtSec(plan.trimEndSec)}`);
        return;
      }

      // 3. 否则拖拽播放头实时预览画面
      drag = { kind: 'playhead' };
      svg.setPointerCapture(e.pointerId);
      this.replay.setPaused(true);
      this.replay.seekToSec(pt.timeSec);
      showTip(`定位 ${fmtSec(pt.timeSec)}`);
      this.renderTransportState();
      this.renderTimelineSvg();
    });

    svg.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const plan = this.ensurePlan();
      const total = Math.max(0.05, this.replay.getRecordedDurationSec());
      const pt = pointerToSvg(e);

      if (drag.kind === 'playhead') {
        this.replay.seekToSec(pt.timeSec);
        showTip(`定位 ${fmtSec(pt.timeSec)}`);
        this.renderTransportState();
        this.renderTimelineSvg();
      } else if (drag.kind === 'trim_start') {
        const nextStart = Math.max(0, Math.min(plan.trimEndSec - 0.05, Number(pt.timeSec.toFixed(2))));
        plan.trimStartSec = nextStart;
        this.replay.seekToSec(nextStart);
        showTip(`入点 ${fmtSec(nextStart)}`);
        this.renderTransportState();
        this.refreshVisualsOnly();
      } else if (drag.kind === 'trim_end') {
        const nextEnd = Math.min(total, Math.max(plan.trimStartSec + 0.05, Number(pt.timeSec.toFixed(2))));
        plan.trimEndSec = nextEnd;
        this.replay.seekToSec(nextEnd);
        showTip(`出点 ${fmtSec(nextEnd)}`);
        this.renderTransportState();
        this.refreshVisualsOnly();
      } else if (drag.kind === 'keyframe') {
        const kfId = drag.kfId;
        const kf = plan.keyframes.find((k) => k.id === kfId);
        if (kf) {
          kf.timeSec = Math.max(0, Math.min(total, Number(pt.timeSec.toFixed(2))));
          kf.speed = this.svgYToSpeed(pt.y);
          plan.keyframes.sort((a, b) => a.timeSec - b.timeSec);
          this.replay.seekToSec(kf.timeSec);
          showTip(`关键帧 ${fmtSec(kf.timeSec)} · ${kf.speed.toFixed(2)}×`);
          this.renderTransportState();
          this.refreshVisualsOnly();
        }
      }
    });

    const endDrag = (e: PointerEvent): void => {
      if (!drag) return;
      const endedKind = drag.kind;
      drag = null;
      hideTip();
      if (svg.hasPointerCapture(e.pointerId)) {
        svg.releasePointerCapture(e.pointerId);
      }
      if (endedKind !== 'playhead') {
        this.renderEditorArea();
        this.renderFooterSummary();
      }
    };
    svg.addEventListener('pointerup', endDrag);
    svg.addEventListener('pointercancel', endDrag);

    // 关键帧模式下双击轨道空白处直接插入新关键帧
    svg.addEventListener('dblclick', (e) => {
      if (this.exporting) return;
      const plan = this.ensurePlan();
      if (plan.mode !== 'keyframes') return;
      const rect = svg.getBoundingClientRect();
      const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
      const total = Math.max(0.05, this.replay.getRecordedDurationSec());
      const t = Number((nx * total).toFixed(2));
      const speed = this.svgYToSpeed(ny * SVG_H);
      plan.keyframes.push({
        id: this.nextId('kf'),
        timeSec: t,
        speed,
        easing: 'linear',
      });
      this.replay.seekToSec(t);
      this.renderAll();
    });
  }

  private renderAll(): void {
    this.ensurePlan();
    this.renderTransportState();
    this.renderTimelineSvg();
    this.renderEditorArea();
    this.renderFooterSummary();
  }

  private refreshVisualsOnly(): void {
    this.renderTimelineSvg();
    this.renderFooterSummary();
  }

  private renderTransportState(): void {
    const vs = this.replay.getViewState();
    this.lastPausedState = vs.paused;
    this.lastPlayheadSec = vs.currentTimeSec;
    this.playPauseBtnEl.innerHTML = vs.paused
      ? `${SVG_ICONS.play}<span>播放</span>`
      : `${SVG_ICONS.pause}<span>暂停</span>`;
    this.timeReadoutEl.textContent = `${vs.currentTimeSec.toFixed(2)}s / ${vs.totalTimeSec.toFixed(2)}s`;
  }

  private renderTimelineSvg(): void {
    const plan = this.ensurePlan();
    const total = Math.max(0.05, this.replay.getRecordedDurationSec());
    const toX = (t: number): number => (Math.max(0, Math.min(total, t)) / total) * SVG_W;

    const parts: string[] = [];

    // 速率网格参考线（0.5x / 1x / 2x）
    for (const refSpeed of [0.5, 1.0, 2.0]) {
      const ry = this.speedToSvgY(refSpeed);
      const isOne = refSpeed === 1.0;
      parts.push(
        `<line x1="0" y1="${ry.toFixed(1)}" x2="${SVG_W}" y2="${ry.toFixed(1)}" stroke="${isOne ? 'rgba(148,163,184,0.36)' : 'rgba(148,163,184,0.14)'}" stroke-dasharray="${isOne ? '5 4' : '3 5'}" stroke-width="1"/>`,
      );
      parts.push(
        `<text x="6" y="${(ry - 2.5).toFixed(1)}" fill="rgba(148,163,184,0.58)" font-size="10" font-family="Segoe UI, sans-serif">${refSpeed}x</text>`,
      );
    }

    // 裁剪外部暗遮罩
    const trimL = toX(plan.trimStartSec);
    const trimR = toX(plan.trimEndSec);
    if (trimL > 0.5) {
      parts.push(`<rect x="0" y="0" width="${trimL.toFixed(1)}" height="${SVG_H}" fill="rgba(0,0,0,0.62)"/>`);
    }
    if (trimR < SVG_W - 0.5) {
      parts.push(`<rect x="${trimR.toFixed(1)}" y="0" width="${(SVG_W - trimR).toFixed(1)}" height="${SVG_H}" fill="rgba(0,0,0,0.62)"/>`);
    }

    // 中间删减红区
    for (const c of plan.cuts) {
      const x1 = toX(c.startSec);
      const x2 = toX(c.endSec);
      parts.push(
        `<rect x="${x1.toFixed(1)}" y="0" width="${Math.max(3, x2 - x1).toFixed(1)}" height="${SVG_H}" fill="rgba(255,89,94,0.28)" stroke="rgba(255,89,94,0.65)" stroke-width="1"/>`,
      );
    }

    // 高光事件竖线
    for (const m of this.replay.getMarkers()) {
      const mx = toX(m.timeSec);
      parts.push(
        `<line x1="${mx.toFixed(1)}" y1="0" x2="${mx.toFixed(1)}" y2="${SVG_H}" stroke="${m.colorHex}" stroke-opacity="0.72" stroke-width="1.6"/>`,
      );
    }

    // 速率曲线与关键帧菱形节点
    if (plan.mode === 'fixed') {
      const yFixed = this.speedToSvgY(plan.fixedSpeed);
      parts.push(
        `<line x1="${trimL.toFixed(1)}" y1="${yFixed.toFixed(1)}" x2="${trimR.toFixed(1)}" y2="${yFixed.toFixed(1)}" stroke="#5be6ff" stroke-width="2.6"/>`,
      );
    } else if (plan.keyframes.length > 0) {
      const pts: string[] = [];
      const first = plan.keyframes[0]!;
      pts.push(`0,${this.speedToSvgY(first.speed).toFixed(1)}`);
      for (let i = 0; i < plan.keyframes.length; i++) {
        const cur = plan.keyframes[i]!;
        const x = toX(cur.timeSec);
        const y = this.speedToSvgY(cur.speed);
        if (i > 0 && plan.keyframes[i - 1]!.easing === 'step') {
          pts.push(`${x.toFixed(1)},${this.speedToSvgY(plan.keyframes[i - 1]!.speed).toFixed(1)}`);
        }
        pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
      }
      const last = plan.keyframes[plan.keyframes.length - 1]!;
      pts.push(`${SVG_W},${this.speedToSvgY(last.speed).toFixed(1)}`);
      parts.push(`<polyline points="${pts.join(' ')}" fill="none" stroke="#5be6ff" stroke-width="2.4"/>`);

      for (const kf of plan.keyframes) {
        const x = toX(kf.timeSec);
        const y = this.speedToSvgY(kf.speed);
        parts.push(
          `<polygon points="${x.toFixed(1)},${(y - 6).toFixed(1)} ${(x + 6).toFixed(1)},${y.toFixed(1)} ${x.toFixed(1)},${(y + 6).toFixed(1)} ${(x - 6).toFixed(1)},${y.toFixed(1)}" fill="#ffd166" stroke="#080e18" stroke-width="1.4"/>`,
        );
      }
    }

    // 入点/出点可抓手柄
    parts.push(`<line x1="${trimL.toFixed(1)}" y1="0" x2="${trimL.toFixed(1)}" y2="${SVG_H}" stroke="#5be6ff" stroke-width="2.5"/>`);
    parts.push(`<rect x="${Math.max(0, trimL - 1).toFixed(1)}" y="0" width="9" height="16" fill="#5be6ff"/>`);
    parts.push(`<line x1="${trimR.toFixed(1)}" y1="0" x2="${trimR.toFixed(1)}" y2="${SVG_H}" stroke="#5be6ff" stroke-width="2.5"/>`);
    parts.push(`<rect x="${Math.min(SVG_W - 9, trimR - 8).toFixed(1)}" y="0" width="9" height="16" fill="#5be6ff"/>`);

    // 播放头
    const curT = this.replay.getViewState().currentTimeSec;
    this.lastPlayheadSec = curT;
    const curX = toX(curT);
    parts.push(`<line x1="${curX.toFixed(1)}" y1="0" x2="${curX.toFixed(1)}" y2="${SVG_H}" stroke="#ffffff" stroke-width="2"/>`);
    parts.push(`<polygon points="${(curX - 5).toFixed(1)},0 ${(curX + 5).toFixed(1)},0 ${curX.toFixed(1)},8" fill="#ffffff"/>`);

    this.timelineSvg.innerHTML = parts.join('');
  }

  private renderEditorArea(): void {
    const plan = this.ensurePlan();
    this.editorAreaEl.innerHTML = '';
    this.editorAreaEl.append(this.buildSpeedCard(plan), this.buildTrimAndCutsCard(plan));
  }

  private buildSpeedCard(plan: ReplayEditPlan): HTMLDivElement {
    const card = document.createElement('div');
    card.className = 're-card';

    const head = document.createElement('div');
    head.className = 're-card-head';
    head.innerHTML = `<span class="re-card-title">速度节奏</span>`;

    const seg = document.createElement('div');
    seg.className = 're-segmented';
    const mkModeBtn = (mode: ReplayEditPlan['mode'], label: string): HTMLButtonElement => {
      const b = document.createElement('button');
      b.className = `re-seg-btn${plan.mode === mode ? ' active' : ''}`;
      b.textContent = label;
      b.disabled = this.exporting;
      b.addEventListener('click', () => {
        plan.mode = mode;
        this.renderAll();
      });
      return b;
    };
    seg.append(mkModeBtn('fixed', '固定倍率'), mkModeBtn('keyframes', '关键帧变速'));
    head.appendChild(seg);
    card.appendChild(head);

    if (plan.mode === 'fixed') {
      const row = document.createElement('div');
      row.className = 're-row';
      for (const s of [0.25, 0.5, 0.75, 1, 1.5, 2]) {
        const btn = document.createElement('button');
        btn.className = `re-btn${Math.abs(plan.fixedSpeed - s) < 0.01 ? ' active' : ''}`;
        btn.textContent = `${s}×`;
        btn.disabled = this.exporting;
        btn.addEventListener('click', () => {
          plan.fixedSpeed = s;
          this.renderAll();
        });
        row.appendChild(btn);
      }

      const customLabel = document.createElement('label');
      customLabel.className = 're-field';
      customLabel.textContent = '自定义';
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.step = '0.05';
      inp.min = '0.1';
      inp.max = '8';
      inp.value = String(Number(plan.fixedSpeed.toFixed(2)));
      inp.className = 're-input';
      inp.disabled = this.exporting;
      inp.addEventListener('input', () => {
        const v = Number(inp.value);
        if (!Number.isFinite(v)) return;
        plan.fixedSpeed = clampReplaySpeed(v);
        this.refreshVisualsOnly();
      });
      inp.addEventListener('change', () => {
        const v = Number(inp.value);
        plan.fixedSpeed = clampReplaySpeed(Number.isFinite(v) ? v : 1);
        inp.value = String(Number(plan.fixedSpeed.toFixed(2)));
        this.renderAll();
      });
      customLabel.appendChild(inp);
      row.appendChild(customLabel);
      card.appendChild(row);
      return card;
    }

    // 关键帧模式
    const actions = document.createElement('div');
    actions.className = 're-row';

    const addKfBtn = document.createElement('button');
    addKfBtn.className = 're-btn';
    addKfBtn.innerHTML = `${SVG_ICONS.plus}<span>在当前帧插关键帧</span>`;
    addKfBtn.disabled = this.exporting;
    addKfBtn.addEventListener('click', () => {
      const curT = Number(this.replay.getViewState().currentTimeSec.toFixed(2));
      plan.keyframes.push({ id: this.nextId('kf'), timeSec: curT, speed: 0.35, easing: 'linear' });
      this.renderAll();
    });

    const autoBtn = document.createElement('button');
    autoBtn.className = 're-btn warn';
    autoBtn.textContent = '一键自动高光慢镜';
    autoBtn.disabled = this.exporting;
    autoBtn.addEventListener('click', () => {
      plan.keyframes = buildPresetHighlightKeyframes(this.replay.getMarkers(), this.replay.getRecordedDurationSec());
      this.renderAll();
    });

    const resetBtn = document.createElement('button');
    resetBtn.className = 're-btn';
    resetBtn.textContent = '重置 1×';
    resetBtn.disabled = this.exporting;
    resetBtn.addEventListener('click', () => {
      const total = this.replay.getRecordedDurationSec();
      plan.keyframes = [
        { id: this.nextId('kf'), timeSec: 0, speed: 1, easing: 'linear' },
        { id: this.nextId('kf'), timeSec: Number(total.toFixed(2)), speed: 1, easing: 'linear' },
      ];
      this.renderAll();
    });

    actions.append(addKfBtn, autoBtn, resetBtn);
    card.appendChild(actions);

    const table = document.createElement('div');
    table.className = 're-table';
    const maxDur = this.replay.getRecordedDurationSec();

    for (const kf of plan.keyframes) {
      const row = document.createElement('div');
      row.className = 're-table-row';

      const tField = document.createElement('label');
      tField.className = 're-field';
      const tInp = document.createElement('input');
      tInp.type = 'number';
      tInp.step = '0.05';
      tInp.min = '0';
      tInp.max = String(maxDur.toFixed(2));
      tInp.value = kf.timeSec.toFixed(2);
      tInp.className = 're-input';
      tInp.disabled = this.exporting;
      tInp.addEventListener('input', () => {
        const v = Number(tInp.value);
        if (!Number.isFinite(v)) return;
        kf.timeSec = Math.max(0, Math.min(maxDur, v));
        plan.keyframes.sort((a, b) => a.timeSec - b.timeSec);
        this.refreshVisualsOnly();
      });
      tInp.addEventListener('change', () => {
        const v = Number(tInp.value);
        kf.timeSec = Number.isFinite(v) ? Math.max(0, Math.min(maxDur, v)) : 0;
        tInp.value = kf.timeSec.toFixed(2);
        plan.keyframes.sort((a, b) => a.timeSec - b.timeSec);
        this.refreshVisualsOnly();
      });
      tField.append(document.createTextNode('时间'), tInp);

      const sField = document.createElement('label');
      sField.className = 're-field';
      const sInp = document.createElement('input');
      sInp.type = 'number';
      sInp.step = '0.05';
      sInp.min = '0.1';
      sInp.max = '8';
      sInp.value = kf.speed.toFixed(2);
      sInp.className = 're-input';
      sInp.disabled = this.exporting;
      sInp.addEventListener('input', () => {
        const v = Number(sInp.value);
        if (!Number.isFinite(v)) return;
        kf.speed = clampReplaySpeed(v);
        this.refreshVisualsOnly();
      });
      sInp.addEventListener('change', () => {
        const v = Number(sInp.value);
        kf.speed = clampReplaySpeed(Number.isFinite(v) ? v : 1);
        sInp.value = kf.speed.toFixed(2);
        this.refreshVisualsOnly();
      });
      sField.append(document.createTextNode('倍率'), sInp);

      const eSel = document.createElement('select');
      eSel.className = 're-select';
      eSel.style.width = '78px';
      eSel.innerHTML = `<option value="linear">线性</option><option value="step">阶跃</option>`;
      eSel.value = kf.easing;
      eSel.disabled = this.exporting;
      eSel.addEventListener('change', () => {
        kf.easing = eSel.value as ReplaySpeedEasing;
        this.refreshVisualsOnly();
      });

      const jumpBtn = document.createElement('button');
      jumpBtn.className = 're-btn';
      jumpBtn.textContent = '定位';
      jumpBtn.disabled = this.exporting;
      jumpBtn.addEventListener('click', () => {
        this.replay.seekToSec(kf.timeSec);
        this.renderTransportState();
        this.renderTimelineSvg();
      });

      const delBtn = document.createElement('button');
      delBtn.className = 're-icon-btn';
      delBtn.title = '删除关键帧';
      delBtn.innerHTML = SVG_ICONS.trash;
      delBtn.disabled = this.exporting || plan.keyframes.length <= 1;
      delBtn.addEventListener('click', () => {
        plan.keyframes = plan.keyframes.filter((x) => x.id !== kf.id);
        this.renderAll();
      });

      row.append(tField, sField, eSel, jumpBtn, delBtn);
      table.appendChild(row);
    }

    card.appendChild(table);
    return card;
  }

  private buildTrimAndCutsCard(plan: ReplayEditPlan): HTMLDivElement {
    const card = document.createElement('div');
    card.className = 're-card';
    const total = this.replay.getRecordedDurationSec();

    const head = document.createElement('div');
    head.className = 're-card-head';
    head.innerHTML = `<span class="re-card-title">${SVG_ICONS.scissors}首尾裁剪与中间删减</span>`;

    const headActions = document.createElement('div');
    headActions.className = 're-row';
    headActions.style.gap = '5px';

    const addCutBtn = document.createElement('button');
    addCutBtn.className = 're-btn';
    addCutBtn.innerHTML = `${SVG_ICONS.plus}<span>当前帧删 1s</span>`;
    addCutBtn.disabled = this.exporting;
    addCutBtn.addEventListener('click', () => {
      const cur = this.replay.getViewState().currentTimeSec;
      const startSec = Math.max(0, Number((cur - 0.5).toFixed(2)));
      const endSec = Math.min(total, Number((startSec + 1.0).toFixed(2)));
      const newCut: ReplayCutRange = {
        id: this.nextId('cut'),
        startSec,
        endSec: Math.max(startSec + 0.1, endSec),
      };
      plan.cuts.push(newCut);
      this.renderAll();
    });

    const resetTrimBtn = document.createElement('button');
    resetTrimBtn.className = 're-btn';
    resetTrimBtn.textContent = '还原全段';
    resetTrimBtn.disabled = this.exporting;
    resetTrimBtn.addEventListener('click', () => {
      plan.trimStartSec = 0;
      plan.trimEndSec = total;
      plan.cuts = [];
      this.renderAll();
    });

    headActions.append(addCutBtn, resetTrimBtn);
    head.appendChild(headActions);

    // 入点 / 出点微调行
    const trimRow = document.createElement('div');
    trimRow.className = 're-row';

    const startInp = document.createElement('input');
    startInp.type = 'number';
    startInp.step = '0.05';
    startInp.min = '0';
    startInp.max = String(total.toFixed(2));
    startInp.value = plan.trimStartSec.toFixed(2);
    startInp.className = 're-input';
    startInp.disabled = this.exporting;
    startInp.addEventListener('input', () => {
      const v = Number(startInp.value);
      if (!Number.isFinite(v)) return;
      plan.trimStartSec = Math.max(0, Math.min(plan.trimEndSec - 0.05, v));
      this.refreshVisualsOnly();
    });
    startInp.addEventListener('change', () => {
      const v = Number(startInp.value);
      plan.trimStartSec = Number.isFinite(v) ? Math.max(0, Math.min(plan.trimEndSec - 0.05, v)) : 0;
      startInp.value = plan.trimStartSec.toFixed(2);
      this.refreshVisualsOnly();
    });

    const endInp = document.createElement('input');
    endInp.type = 'number';
    endInp.step = '0.05';
    endInp.min = '0.05';
    endInp.max = String(total.toFixed(2));
    endInp.value = plan.trimEndSec.toFixed(2);
    endInp.className = 're-input';
    endInp.disabled = this.exporting;
    endInp.addEventListener('input', () => {
      const v = Number(endInp.value);
      if (!Number.isFinite(v)) return;
      plan.trimEndSec = Math.min(total, Math.max(plan.trimStartSec + 0.05, v));
      this.refreshVisualsOnly();
    });
    endInp.addEventListener('change', () => {
      const v = Number(endInp.value);
      plan.trimEndSec = Number.isFinite(v) ? Math.min(total, Math.max(plan.trimStartSec + 0.05, v)) : total;
      endInp.value = plan.trimEndSec.toFixed(2);
      this.refreshVisualsOnly();
    });

    const inField = document.createElement('label');
    inField.className = 're-field';
    inField.append(document.createTextNode('入点(s)'), startInp);

    const outField = document.createElement('label');
    outField.className = 're-field';
    outField.append(document.createTextNode('出点(s)'), endInp);

    const spanBadge = document.createElement('span');
    spanBadge.className = 're-field';
    spanBadge.textContent = `保留源长 ${fmtSec(Math.max(0, plan.trimEndSec - plan.trimStartSec))}`;

    trimRow.append(inField, outField, spanBadge);
    card.append(head, trimRow);

    // 中间删减列表
    if (plan.cuts.length > 0) {
      const cutTable = document.createElement('div');
      cutTable.className = 're-table';
      for (const c of plan.cuts) {
        const row = document.createElement('div');
        row.className = 're-table-row';

        const aInp = document.createElement('input');
        aInp.type = 'number';
        aInp.step = '0.05';
        aInp.value = c.startSec.toFixed(2);
        aInp.className = 're-input';
        aInp.disabled = this.exporting;

        const bInp = document.createElement('input');
        bInp.type = 'number';
        bInp.step = '0.05';
        bInp.value = c.endSec.toFixed(2);
        bInp.className = 're-input';
        bInp.disabled = this.exporting;

        const lenSpan = document.createElement('span');
        lenSpan.className = 're-field';
        lenSpan.textContent = `删 ${Math.max(0, c.endSec - c.startSec).toFixed(2)}s`;

        const syncCut = (): void => {
          lenSpan.textContent = `删 ${Math.max(0, c.endSec - c.startSec).toFixed(2)}s`;
          this.refreshVisualsOnly();
        };

        aInp.addEventListener('input', () => {
          const v = Number(aInp.value);
          if (!Number.isFinite(v)) return;
          c.startSec = Math.max(0, Math.min(total, v));
          syncCut();
        });
        aInp.addEventListener('change', () => {
          const v = Number(aInp.value);
          c.startSec = Number.isFinite(v) ? Math.max(0, Math.min(total, v)) : 0;
          aInp.value = c.startSec.toFixed(2);
          syncCut();
        });

        bInp.addEventListener('input', () => {
          const v = Number(bInp.value);
          if (!Number.isFinite(v)) return;
          c.endSec = Math.max(0, Math.min(total, v));
          syncCut();
        });
        bInp.addEventListener('change', () => {
          const v = Number(bInp.value);
          c.endSec = Number.isFinite(v) ? Math.max(0, Math.min(total, v)) : total;
          bInp.value = c.endSec.toFixed(2);
          syncCut();
        });

        const aField = document.createElement('label');
        aField.className = 're-field';
        aField.append(document.createTextNode('起'), aInp);

        const bField = document.createElement('label');
        bField.className = 're-field';
        bField.append(document.createTextNode('止'), bInp);

        const jumpBtn = document.createElement('button');
        jumpBtn.className = 're-btn';
        jumpBtn.textContent = '看起点';
        jumpBtn.disabled = this.exporting;
        jumpBtn.addEventListener('click', () => {
          this.replay.seekToSec(c.startSec);
          this.renderTransportState();
          this.renderTimelineSvg();
        });

        const delBtn = document.createElement('button');
        delBtn.className = 're-icon-btn';
        delBtn.title = '移除删减';
        delBtn.innerHTML = SVG_ICONS.trash;
        delBtn.disabled = this.exporting;
        delBtn.addEventListener('click', () => {
          plan.cuts = plan.cuts.filter((x) => x.id !== c.id);
          this.renderAll();
        });

        row.append(aField, bField, lenSpan, jumpBtn, delBtn);
        cutTable.appendChild(row);
      }
      card.appendChild(cutTable);
    }

    return card;
  }

  private renderFooterSummary(): void {
    const plan = this.ensurePlan();
    const total = this.replay.getRecordedDurationSec();
    const schedule = buildReplayExportSchedule(plan, total, this.fps);
    const dims = resolveExportDimensions(this.resolutionPreset, window.innerWidth, window.innerHeight);
    const bitrate = computeTargetBitrate(dims.width, dims.height, this.fps, this.quality);
    const estMB = estimateMp4SizeMB(schedule.outputDurationSec, bitrate);
    this.summaryEl.textContent = `MP4 成片 ${schedule.outputDurationSec.toFixed(2)}s · ${schedule.totalOutputFrames} 帧 · ${dims.width}×${dims.height} · ${this.fps}fps · 约 ${estMB.toFixed(1)} MB`;
  }

  private setExportingUi(active: boolean): void {
    this.exporting = active;
    this.cancelExportBtnEl.hidden = !active;
    this.exportBtnEl.disabled = active || (this.capability !== null && !this.capability.supported);
    this.previewBtnEl.disabled = active;
    this.resolutionSelectEl.disabled = active;
    this.fpsSelectEl.disabled = active;
    this.qualitySelectEl.disabled = active;
    this.includeHudCheckboxEl.disabled = active;
    this.playPauseBtnEl.disabled = active;
    this.renderEditorArea();
  }

  private applyProgress(p: ReplayExportProgress): void {
    const pct = p.totalFrames > 0 ? Math.min(100, Math.round((p.doneFrames / p.totalFrames) * 100)) : 0;
    this.progressFillEl.style.width = `${pct}%`;
    if (p.stage === 'rendering') {
      const fpsText = p.encodeFps > 0.5 ? `${p.encodeFps.toFixed(1)} fps` : '--';
      this.statusTextEl.textContent = `${p.stageText} (${pct}%) · 速度 ${fpsText} · ${fmtEta(p.etaMs)}`;
    } else {
      this.statusTextEl.textContent = `${p.stageText} (${pct}%)`;
    }
  }

  private showExportResult(result: ReplayExportResult): void {
    this.clearExportResult();
    this.lastExportResult = result;
    this.lastExportObjectUrl = URL.createObjectURL(result.blob);
    this.resultVideoEl.src = this.lastExportObjectUrl;
    this.resultMetaEl.textContent = `${result.filename} · ${fmtSizeMB(result.fileSizeBytes)} · ${result.width}×${result.height} @ ${result.fps}fps · 耗时 ${(result.elapsedMs / 1000).toFixed(1)}s · ${result.encoderLabel}`;
    this.resultCardEl.hidden = false;
    void this.resultVideoEl.play().catch(() => {
      // 自动播放受限时等待用户点击播放
    });
  }

  private async startExport(): Promise<void> {
    if (this.exporting) return;
    const plan = this.ensurePlan();
    this.abortController = new AbortController();
    this.clearExportResult();

    this.progressWrapEl.hidden = false;
    this.progressFillEl.style.width = '0%';
    this.statusTextEl.style.color = 'var(--st-amber)';
    this.statusTextEl.textContent = '准备初始化 MP4 编码管线...';
    this.setExportingUi(true);

    try {
      const result = await exportReplayVideo({
        replay: this.replay,
        renderer: this.renderer,
        hud: this.hud,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        options: {
          plan,
          fps: this.fps,
          resolutionPreset: this.resolutionPreset,
          quality: this.quality,
          includeHud: this.includeHud,
          signal: this.abortController.signal,
          onProgress: (p) => this.applyProgress(p),
        },
      });

      triggerBlobDownload(result.blob, result.filename);
      this.showExportResult(result);
      this.progressFillEl.style.width = '100%';
      this.statusTextEl.style.color = 'var(--st-green)';
      this.statusTextEl.textContent = `MP4 导出完成：${result.filename}（${fmtSizeMB(result.fileSizeBytes)}，${result.totalFrames} 帧）`;
    } catch (err) {
      const isAbort = err instanceof DOMException && err.name === 'AbortError';
      const msg = err instanceof Error ? err.message : String(err);
      this.statusTextEl.style.color = isAbort ? 'var(--st-amber)' : 'var(--st-red)';
      this.statusTextEl.textContent = isAbort ? '已取消 MP4 导出' : `MP4 导出失败：${msg}`;
    } finally {
      this.abortController = null;
      this.setExportingUi(false);
    }
  }
}
