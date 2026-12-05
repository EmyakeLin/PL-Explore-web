/**
 * 光点计划：八角笼 — 零 DOM 纯全屏可玩实战入口
 *
 * 彻底解耦装配流程：
 * MatchPreset (纯数据配置) -> ArenaWorld (通用多角色战斗引擎) -> ArenaRenderer (共享 3渲2 引擎 + VfxRegistry) -> GameHudCanvas (零 DOM 纯手绘 HUD)
 */

import {
  ArenaWorld,
  CHARACTER_ARCHETYPES,
  PlayerController,
  TacticalAIController,
  buildArchetypeForLevel,
  clampPlayerLevel,
  computeRemainingPoints,
  createBlankBuild,
  getAttributeMaxForLevel,
  getAttributeMin,
  getNextPointCost,
  getOriginBonusForAttribute,
  sanitizeCharacterBuild,
  type ArenaFrameOutput,
  type AttributeKey,
  type CharacterBuildConfig,
  type FighterConfig,
  type FighterController,
} from '../arena/index.js';
import { ExpeditionRun } from './expeditionRun.js';
import { SurvivalTrial } from './survivalTrial.js';
import { trialTerrain } from './trialTerrain.js';
import { creatureController } from './creatureController.js';
import { getCreatureProfile } from '../arena/creatureKits.js';
import { createVectorBladeAudio } from './vectorBladeAudio.js';
import { EquipmentHud } from './equipmentHud.js';
import { listWeaponKits } from '../arena/weaponRegistry.js';
import { ExpeditionHud } from './expeditionHud.js';
import type { ExplorationMode } from './exploration.js';
import { ArenaRenderer } from '../render/arenaRenderer.js';
import {
  GameHudCanvas,
  isPointInRect,
  type CharacterSheetHudState,
  type DebugStageHudState,
} from './hudCanvas.js';
import {
  clonePresetWithPlayerWeapon,
  DEBUG_STAGE_PRESETS,
  SURVIVAL_TRIAL_PRESET,
  type MatchPreset,
} from './matchPresets.js';
import { ReplayExportStudio } from './replayExportModal.js';
import { MatchReplayController } from './replayRecorder.js';

const glCanvas = document.getElementById('game-gl') as HTMLCanvasElement | null;
const hudCanvas = document.getElementById('game-hud') as HTMLCanvasElement | null;
if (!glCanvas || !hudCanvas) {
  throw new Error('缺少游戏全屏画布节点 #game-gl 或 #game-hud');
}

const renderer = new ArenaRenderer(glCanvas);
const playBladeSounds = createVectorBladeAudio();
const hud = new GameHudCanvas(hudCanvas);
const expeditionHud = new ExpeditionHud(hudCanvas);
const equipmentHud = new EquipmentHud(hudCanvas);
let expedition: ExpeditionRun | undefined;
let trial: SurvivalTrial | undefined;
const replay = new MatchReplayController();
const exportStudio = new ReplayExportStudio({
  replay,
  renderer,
  hud,
  onPreviewRequested: (plan) => {
    replay.setEditPlanPreview(plan);
    replay.restartAndPlay();
  },
});

let world: ArenaWorld | null = null;
let activePlayerController: PlayerController | null = null;
let hpLocked = false;
let stageSelectOpen = false;
let charSheetOpen = false;
let sheetWeaponId = '';
const entryStageId = new URLSearchParams(location.search).get('stage');
let currentStagePreset = DEBUG_STAGE_PRESETS.find(p => p.id === entryStageId) ?? DEBUG_STAGE_PRESETS[0]!;
let playerWeaponOverride: string | undefined;
let playerWeaponOrder: string[] | undefined;
let playerBuild: CharacterBuildConfig = buildArchetypeForLevel('balanced_agent', 1);
let opponentLevelOverride = 1;
let syncOpponentLevel = true;
let lastLiveFrame: ArenaFrameOutput | null = null;
let draggingScrubber = false;
let liveViewBeforeReplay: ReturnType<ArenaRenderer['captureVisualState']> | undefined;

function getEffectivePlayerWeaponId(): string {
  if (playerWeaponOverride) return playerWeaponOverride;
  return currentStagePreset.fighters.find((f) => f.controllerKind === 'player')?.weaponId ?? 'ejector_katana';
}

function canOpenEquipment(): boolean {
  return !stageSelectOpen && !charSheetOpen && !replay.isActive() && !exportStudio.isOpen()
    && !expeditionHud.menu && !expeditionHud.map && (!expedition || expedition.state === 'playing');
}

function openEquipment(): void {
  const hero = world?.getSnapshots().find(f => f.controllerKind === 'player');
  if (!hero) return;
  activePlayerController?.resetInput();
  equipmentHud.show(hero.weaponOrder, hero.weaponId, hero);
}

function applyEquipment(order?: string[]): void {
  if (!order?.length || !world) return;
  const hero = world.getSnapshots().find(f => f.controllerKind === 'player');
  if (!hero) return;
  if (!world.setWeaponOrder(hero.id, order)) return;
  playerWeaponOrder = order.slice();
  playerWeaponOverride = order[0];
}

function getStageHudState(): DebugStageHudState {
  return {
    open: stageSelectOpen,
    currentStageId: currentStagePreset.id,
    playerWeaponId: getEffectivePlayerWeaponId(),
    presets: DEBUG_STAGE_PRESETS,
  };
}

function getCharacterSheetHudState(): CharacterSheetHudState {
  return {
    open: charSheetOpen,
    build: playerBuild,
    weaponId: sheetWeaponId || getEffectivePlayerWeaponId(),
    opponentLevel: opponentLevelOverride,
    syncOpponentLevel,
  };
}

function cycleSheetWeapon(step: number): void {
  const kits = listWeaponKits();
  const index = kits.findIndex(kit => kit.weaponId === sheetWeaponId);
  sheetWeaponId = kits[(index + step + kits.length) % kits.length]!.weaponId;
}

function applyCharacterSheet(): void {
  charSheetOpen = false;
  if (sheetWeaponId !== getEffectivePlayerWeaponId()) {
    playerWeaponOverride = sheetWeaponId;
    playerWeaponOrder = [sheetWeaponId, ...(playerWeaponOrder ?? []).filter(id => id !== sheetWeaponId)];
  }
  startMatch(currentStagePreset, playerWeaponOverride);
}

function setPlayerArchetype(id: string, level: number, gearTier = playerBuild.gearTier): void {
  playerBuild = { ...buildArchetypeForLevel(id, level), gearTier };
}

function setPlayerLevel(nextLevel: number): void {
  const lv = clampPlayerLevel(nextLevel);
  if (playerBuild.archetypeId) {
    setPlayerArchetype(playerBuild.archetypeId, lv);
  } else {
    playerBuild = sanitizeCharacterBuild({ ...playerBuild, level: lv });
  }
  if (syncOpponentLevel) {
    opponentLevelOverride = lv;
  }
}

function setOriginBonus(key: AttributeKey, slot: 'major' | 'minor'): void {
  let nextMajor = playerBuild.originMajor;
  let nextMinor = playerBuild.originMinor;
  if (slot === 'major') {
    if (key === nextMajor) return;
    if (key === nextMinor) nextMinor = nextMajor;
    nextMajor = key;
  } else {
    if (key === nextMinor) return;
    if (key === nextMajor) nextMajor = nextMinor;
    nextMinor = key;
  }
  playerBuild = sanitizeCharacterBuild({
    ...playerBuild,
    archetypeId: undefined,
    originMajor: nextMajor,
    originMinor: nextMinor,
  });
}

function adjustAttribute(key: AttributeKey, delta: 1 | -1): void {
  const bonus = getOriginBonusForAttribute(key, playerBuild.originMajor, playerBuild.originMinor);
  const cur = playerBuild.attributes[key];
  if (delta > 0) {
    const maxForLv = getAttributeMaxForLevel(playerBuild.level, bonus);
    const stepCost = getNextPointCost(cur, bonus);
    if (cur >= maxForLv || computeRemainingPoints(playerBuild) < stepCost) return;
    playerBuild = {
      ...playerBuild,
      archetypeId: undefined,
      attributes: { ...playerBuild.attributes, [key]: cur + 1 },
    };
  } else {
    const minForAttr = getAttributeMin(bonus);
    if (cur <= minForAttr) return;
    playerBuild = {
      ...playerBuild,
      archetypeId: undefined,
      attributes: { ...playerBuild.attributes, [key]: cur - 1 },
    };
  }
}

function toggleHpLock(): void {
  hpLocked = !hpLocked;
  world?.setHpLocked(hpLocked);
}

function toggleReplay(): void {
  activePlayerController?.resetInput();
  if (exportStudio.isExporting()) return;
  if (exportStudio.isOpen()) {
    exportStudio.close();
  }
  if (stageSelectOpen) stageSelectOpen = false;
  if (charSheetOpen) charSheetOpen = false;
  if (replay.isActive()) {
    exitReplay();
    draggingScrubber = false;
    if (lastLiveFrame) {
      renderer.render(lastLiveFrame, 0);
    }
  } else {
    liveViewBeforeReplay = renderer.captureVisualState();
    replay.enterReplay(0);
  }
}

function exitReplay(): void {
  replay.exitReplay();
  if (liveViewBeforeReplay) renderer.restoreVisualState(liveViewBeforeReplay);
  liveViewBeforeReplay = undefined;
}

function toggleStageSelect(): void {
  activePlayerController?.resetInput();
  if (exportStudio.isExporting()) return;
  if (exportStudio.isOpen()) {
    exportStudio.close();
  }
  if (replay.isActive()) {
    exitReplay();
    draggingScrubber = false;
  }
  charSheetOpen = false;
  stageSelectOpen = !stageSelectOpen;
}

function toggleCharacterSheet(): void {
  activePlayerController?.resetInput();
  if (exportStudio.isExporting()) return;
  if (exportStudio.isOpen()) {
    exportStudio.close();
  }
  if (replay.isActive()) {
    exitReplay();
    draggingScrubber = false;
  }
  stageSelectOpen = false;
  charSheetOpen = !charSheetOpen;
  if (charSheetOpen) sheetWeaponId = getEffectivePlayerWeaponId();
}

function createDummyStandController(): FighterController {
  return {
    kind: 'ai',
    update(self, allFighters) {
      const player = allFighters.find((f) => f.team !== self.team && f.state !== 'dead');
      const aimYaw = player ? Math.atan2(player.x - self.x, player.z - self.z) : self.yaw;
      return {
        moveX: 0,
        moveZ: 0,
        aimYaw,
        hasAim: true,
        lightPressed: false,
        specialPressed: false,
        skillPressed: false,
        ultimatePressed: false,
        evadePressed: false,
        guardHeld: false,
      };
    },
  };
}

function createPlayerController(): PlayerController {
  const ctrl = new PlayerController({
    targetEl: glCanvas!,
    screenToGround: (cx, cy) => renderer.screenToGround(cx, cy),
    getCameraBasisXZ: () => renderer.getCameraBasisXZ(),
    cameraControlsEnabled: () => canOpenEquipment() && !equipmentHud.open && lastLiveFrame?.winnerTeam == null,
  });
  activePlayerController = ctrl;
  return ctrl;
}

function createControllerForFighter(cfg: FighterConfig, preset: MatchPreset, match: ArenaWorld): FighterController {
  if (cfg.controllerKind === 'player') return createPlayerController();
  if (preset.aiModes?.[cfg.id] === 'dummy_stand') {
    return createDummyStandController();
  }
  const creature = getCreatureProfile(cfg.weaponId);
  return creature ? creatureController(creature, match, preset.id === SURVIVAL_TRIAL_PRESET.id ? trialTerrain : undefined) : new TacticalAIController();
}

function startMatch(preset: MatchPreset, overrideWeapon?: string): void {
  expedition = undefined;
  expeditionHud.menu = expeditionHud.map = false;
  renderer.setExpedition();
  const effectivePreset = clonePresetWithPlayerWeapon(preset, overrideWeapon, {
    playerBuild,
    opponentLevel: syncOpponentLevel ? null : opponentLevelOverride,
    syncOpponentLevel,
  });
  currentStagePreset = preset;
  replay.clear();
  exportStudio.resetPlan();
  if (exportStudio.isOpen() && !exportStudio.isExporting()) {
    exportStudio.close();
  }
  draggingScrubber = false;
  lastLiveFrame = null;
  world?.dispose();
  activePlayerController = null;

  const survival = preset.id === SURVIVAL_TRIAL_PRESET.id;
  const nextWorld = new ArenaWorld(effectivePreset.arenaRadius, survival ? trialTerrain : undefined);
  trial = survival ? new SurvivalTrial(nextWorld, effectivePreset.fighters[1]!) : undefined;
  nextWorld.setHpLocked(hpLocked);
  for (const fighterCfg of effectivePreset.fighters) {
    if (fighterCfg.controllerKind === 'player' && playerWeaponOrder) fighterCfg.weaponOrder = playerWeaponOrder.slice();
    const controller = createControllerForFighter(fighterCfg, effectivePreset, nextWorld);
    nextWorld.spawnFighter(fighterCfg, controller);
  }
  world = nextWorld;
  renderer.snapForCut();
}

function expeditionAction(action: string) {
  if (action !== 'use') activePlayerController?.resetInput();
  if (action === 'menu' || action === 'close') {
    expeditionHud.menu = action === 'menu' && !expeditionHud.menu;
    expeditionHud.map = false;
    return;
  }
  if (action === 'map') { expeditionHud.map = !expeditionHud.map; return; }
  if (action === 'use' && expedition) {
    const prev = expedition.world;
    expedition.interact();
    world = expedition.world;
    if (prev !== world) lastLiveFrame = null;
    return;
  }
  if (action === 'arena') { startMatch(currentStagePreset, playerWeaponOverride); return; }
  if (action !== 'world' && action !== 'hollow') return;
  trial = undefined;
  stageSelectOpen = charSheetOpen = expeditionHud.menu = expeditionHud.map = false;
  replay.clear(); exportStudio.resetPlan();
  world?.dispose();
  const preset = clonePresetWithPlayerWeapon(currentStagePreset, getEffectivePlayerWeaponId(), {playerBuild});
  const hero = preset.fighters.find(f=>f.controllerKind==='player')!;
  if (playerWeaponOrder) hero.weaponOrder = playerWeaponOrder.slice();
  const seed = crypto.getRandomValues(new Uint32Array(1))[0]!;
  expedition = new ExpeditionRun(action as ExplorationMode, seed, hero, createPlayerController);
  world = expedition.world;
  lastLiveFrame = null;
  renderer.setExpedition(expedition.floor);
}

function selectStageByIndex(idx: number): void {
  const preset = DEBUG_STAGE_PRESETS[idx];
  if (!preset) return;
  const presetPlayer = preset.fighters.find((f) => f.controllerKind === 'player');
  if (presetPlayer) {
    const archId = presetPlayer.archetypeId ?? playerBuild.archetypeId ?? 'balanced_agent';
    setPlayerArchetype(archId, presetPlayer.level, presetPlayer.build?.gearTier ?? presetPlayer.gearTier ?? 1);
    opponentLevelOverride = presetPlayer.level;
  }
  playerWeaponOverride = playerWeaponOrder?.[0];
  stageSelectOpen = false;
  charSheetOpen = false;
  startMatch(preset, playerWeaponOverride);
}

function seekScrubberAt(clientX: number): void {
  const tRect = hud.getReplayHudHitTargets().timelineRect;
  const ratio = (clientX - tRect.x) / Math.max(1, tRect.w);
  replay.seekByRatio(ratio);
}

// 拦截调试按钮、选关抽屉与回放控制台点击（不误触发左键攻击；点击空白处绝不跳过结算）
glCanvas.addEventListener(
  'pointerdown',
  (e) => {
    if (exportStudio.isExporting()) {
      e.stopImmediatePropagation();
      e.preventDefault();
      return;
    }

    const x = e.clientX;
    const y = e.clientY;

    if (equipmentHud.open || (canOpenEquipment() && e.button === 0 && equipmentHud.buttonHit(x, y, !!expedition))) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!equipmentHud.open) openEquipment();
      else if (e.button === 0) applyEquipment(equipmentHud.pointer(x, y));
      return;
    }

    if (!stageSelectOpen && !charSheetOpen && !replay.isActive() && !exportStudio.isOpen()) {
      const hit = e.button === 0 ? expeditionHud.hit(x,y,expedition) : undefined;
      if (hit || expeditionHud.menu || expeditionHud.map || (expedition && expedition.state!=='playing')) {
        e.stopImmediatePropagation(); e.preventDefault();
        if (hit) expeditionAction(hit);
        return;
      }
      if (expedition) return;
    }
    if (e.button !== 0) {
      if (replay.isActive() || stageSelectOpen || charSheetOpen) {
        e.stopImmediatePropagation();
        e.preventDefault();
      }
      return;
    }

    // 0. 角色数值与购点弹窗激活时：拦截所有点击交由弹窗处理
    if (charSheetOpen) {
      e.stopImmediatePropagation();
      e.preventDefault();
      const targets = hud.getCharacterSheetHitTargets();
      if (
        isPointInRect(x, y, hud.getCharacterSheetButtonRect()) ||
        isPointInRect(x, y, targets.closeRect) ||
        !isPointInRect(x, y, targets.panelRect)
      ) {
        charSheetOpen = false;
        return;
      }
      if (isPointInRect(x, y, targets.applyRect)) {
        applyCharacterSheet();
        return;
      }
      if (isPointInRect(x, y, targets.previousWeapon) || isPointInRect(x, y, targets.nextWeapon)) {
        cycleSheetWeapon(isPointInRect(x, y, targets.nextWeapon) ? 1 : -1);
        return;
      }
      if (isPointInRect(x, y, targets.resetRect)) {
        playerBuild = { ...createBlankBuild(playerBuild.level, playerBuild.originMajor, playerBuild.originMinor),
          gearTier: playerBuild.gearTier };
        return;
      }
      for (const lb of targets.levelStepButtons) {
        if (isPointInRect(x, y, lb.rect)) {
          setPlayerLevel(playerBuild.level + lb.delta);
          return;
        }
      }
      for (const pb of targets.levelPresetButtons) {
        if (isPointInRect(x, y, pb.rect)) {
          setPlayerLevel(pb.level);
          return;
        }
      }
      if (isPointInRect(x, y, targets.enemySyncRect)) {
        syncOpponentLevel = !syncOpponentLevel;
        if (syncOpponentLevel) opponentLevelOverride = playerBuild.level;
        return;
      }
      for (const eb of targets.enemyLevelStepButtons) {
        if (isPointInRect(x, y, eb.rect)) {
          syncOpponentLevel = false;
          opponentLevelOverride = clampPlayerLevel(opponentLevelOverride + eb.delta);
          return;
        }
      }
      for (const ab of targets.archetypeButtons) {
        if (isPointInRect(x, y, ab.rect)) {
          setPlayerArchetype(ab.archetypeId, playerBuild.level);
          return;
        }
      }
      for (const row of targets.attrRows) {
        if (isPointInRect(x, y, row.originMajorRect)) {
          setOriginBonus(row.key, 'major');
          return;
        }
        if (isPointInRect(x, y, row.originMinorRect)) {
          setOriginBonus(row.key, 'minor');
          return;
        }
        if (isPointInRect(x, y, row.minusRect)) {
          adjustAttribute(row.key, -1);
          return;
        }
        if (isPointInRect(x, y, row.plusRect)) {
          adjustAttribute(row.key, 1);
          return;
        }
      }
      return;
    }

    // 1. 调试选关弹窗激活时：拦截所有点击交由弹窗处理
    if (stageSelectOpen) {
      e.stopImmediatePropagation();
      e.preventDefault();
      const targets = hud.getStageSelectHitTargets(DEBUG_STAGE_PRESETS);
      if (
        isPointInRect(x, y, hud.getStageSelectButtonRect()) ||
        isPointInRect(x, y, targets.closeRect) ||
        !isPointInRect(x, y, targets.panelRect)
      ) {
        stageSelectOpen = false;
        return;
      }
      for (const wb of targets.weaponButtons) {
        if (isPointInRect(x, y, wb.rect)) {
          playerWeaponOverride = wb.weaponId;
          playerWeaponOrder = [wb.weaponId, ...(playerWeaponOrder ?? []).filter(id => id !== wb.weaponId)];
          stageSelectOpen = false;
          startMatch(currentStagePreset, playerWeaponOverride);
          return;
        }
      }
      for (const card of targets.stageCards) {
        if (isPointInRect(x, y, card.rect)) {
          selectStageByIndex(card.index);
          return;
        }
      }
      return;
    }

    if (isPointInRect(x, y, hud.getReplayToggleButtonRect())) {
      e.stopImmediatePropagation();
      e.preventDefault();
      toggleReplay();
      return;
    }

    if (!replay.isActive()) {
      if (isPointInRect(x, y, hud.getHpLockButtonRect())) {
        e.stopImmediatePropagation();
        e.preventDefault();
        toggleHpLock();
        return;
      }
      if (isPointInRect(x, y, hud.getStageSelectButtonRect())) {
        e.stopImmediatePropagation();
        e.preventDefault();
        toggleStageSelect();
        return;
      }
      if (isPointInRect(x, y, hud.getCharacterSheetButtonRect())) {
        e.stopImmediatePropagation();
        e.preventDefault();
        toggleCharacterSheet();
      }
      return;
    }

    // 回放模式中屏蔽战斗按键输入，只响应时间轴拖拽与回放按钮
    e.stopImmediatePropagation();
    e.preventDefault();
    const targets = hud.getReplayHudHitTargets();
    const expandedTrack = {
      x: targets.timelineRect.x - 4,
      y: targets.timelineRect.y - 4,
      w: targets.timelineRect.w + 8,
      h: targets.timelineRect.h + 8,
    };
    if (isPointInRect(x, y, expandedTrack)) {
      draggingScrubber = true;
      replay.setPaused(true);
      seekScrubberAt(x);
      return;
    }
    if (isPointInRect(x, y, targets.playPauseRect)) {
      replay.togglePaused();
    } else if (isPointInRect(x, y, targets.prevFrameRect)) {
      replay.stepFrame(-1);
    } else if (isPointInRect(x, y, targets.nextFrameRect)) {
      replay.stepFrame(1);
    } else if (isPointInRect(x, y, targets.restartRect)) {
      replay.restartAndPlay();
    } else if (isPointInRect(x, y, targets.exportRect)) {
      activePlayerController?.resetInput();
      exportStudio.open();
    } else if (isPointInRect(x, y, targets.exitRect)) {
      toggleReplay();
    } else {
      for (const sb of targets.speedButtons) {
        if (isPointInRect(x, y, sb.rect)) {
          replay.setSpeed(sb.speed);
          break;
        }
      }
    }
  },
  { capture: true },
);

window.addEventListener('pointermove', (e) => {
  if (draggingScrubber && replay.isActive()) {
    seekScrubberAt(e.clientX);
  }
});

window.addEventListener('pointerup', () => {
  draggingScrubber = false;
});

// 捕获阶段处理全局功能键：Enter 开新局，F2 锁血，F3 回放，F4 调试选关
window.addEventListener(
  'keydown',
  (e) => {
    if (exportStudio.isOpen()) {
      if (e.code === 'Escape' && !e.repeat) {
        e.preventDefault();
        e.stopImmediatePropagation();
        exportStudio.close();
        return;
      }
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
        return;
      }
    }

    if (equipmentHud.open || (canOpenEquipment() && (e.code === 'KeyI' || e.code === 'F7'))) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat) {
        if (equipmentHud.open) applyEquipment(equipmentHud.key(e.code));
        else openEquipment();
      }
      return;
    }

    if (!exportStudio.isOpen() && !replay.isActive() && !charSheetOpen && !stageSelectOpen) {
      let action: string | undefined;
      if (e.code === 'F6') action='menu';
      else if (expeditionHud.menu) action=({Digit1:'world',Digit2:'hollow',Digit3:'arena',Escape:'close'} as Record<string,string>)[e.code];
      else if (expeditionHud.map && (e.code==='Escape' || e.code==='KeyM')) action='map';
      else if (expedition && !expeditionHud.map) {
        if (e.code==='Escape') action='menu';
        else if (expedition.state!=='playing' && e.code==='Enter') action=expedition.mode;
        else if (expedition.state==='playing' && e.code==='KeyM') action='map';
        else if (expedition.state==='playing' && e.code==='KeyG') action='use';
      }
      if (action || expeditionHud.menu || expeditionHud.map || (expedition &&
          (expedition.state!=='playing' || ['F2','F3','F4','F5','Enter'].includes(e.code)))) {
        e.preventDefault(); e.stopImmediatePropagation();
        if (action && !e.repeat) expeditionAction(action);
        return;
      }
    }
    if (e.code === 'F4' && !e.repeat) {
      e.preventDefault();
      e.stopImmediatePropagation();
      toggleStageSelect();
      return;
    }

    if (e.code === 'F5' && !e.repeat) {
      e.preventDefault();
      e.stopImmediatePropagation();
      toggleCharacterSheet();
      return;
    }

    if (charSheetOpen) {
      e.stopImmediatePropagation();
      if (e.repeat) return;
      if (e.code === 'Escape') {
        e.preventDefault();
        charSheetOpen = false;
      } else if (e.code === 'Enter') {
        e.preventDefault();
        applyCharacterSheet();
      } else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
        e.preventDefault();
        cycleSheetWeapon(e.code === 'ArrowRight' ? 1 : -1);
      } else if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
        e.preventDefault();
        const i = CHARACTER_ARCHETYPES.findIndex(a => a.id === playerBuild.archetypeId);
        const next = (i + (e.code === 'ArrowDown' ? 1 : -1) + CHARACTER_ARCHETYPES.length) % CHARACTER_ARCHETYPES.length;
        setPlayerArchetype(CHARACTER_ARCHETYPES[next]!.id, playerBuild.level);
      }
      return;
    }

    if (stageSelectOpen) {
      e.stopImmediatePropagation();
      if (e.repeat) return;
      if (e.code === 'Escape') {
        e.preventDefault();
        stageSelectOpen = false;
      } else if (e.code === 'Enter') {
        e.preventDefault();
        stageSelectOpen = false;
        startMatch(currentStagePreset, playerWeaponOverride);
      } else if (e.code === 'KeyT') {
        e.preventDefault();
        selectStageByIndex(DEBUG_STAGE_PRESETS.indexOf(SURVIVAL_TRIAL_PRESET));
      } else if (e.code.startsWith('Digit')) {
        const digit = Number(e.code.slice(5));
        const idx = (digit === 0 ? 10 : digit) - 1;
        if (idx >= 0 && idx < DEBUG_STAGE_PRESETS.length) {
          e.preventDefault();
          selectStageByIndex(idx);
        }
      }
      return;
    }

    if (e.code === 'F3' && !e.repeat) {
      e.preventDefault();
      e.stopImmediatePropagation();
      toggleReplay();
      return;
    }
    if (e.code === 'Enter' && !e.repeat) {
      e.preventDefault();
      e.stopImmediatePropagation();
      startMatch(currentStagePreset, playerWeaponOverride);
      return;
    }
    if (!replay.isActive()) {
      if (e.code === 'F2' && !e.repeat) {
        e.preventDefault();
        toggleHpLock();
      }
      return;
    }

    // 回放模式下拦截战斗键输入并映射回放操纵
    if (e.code === 'ArrowLeft') {
      e.preventDefault();
      e.stopImmediatePropagation();
      replay.stepFrame(-1);
      return;
    }
    if (e.code === 'ArrowRight') {
      e.preventDefault();
      e.stopImmediatePropagation();
      replay.stepFrame(1);
      return;
    }
    if (e.repeat) {
      e.stopImmediatePropagation();
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      e.stopImmediatePropagation();
      replay.togglePaused();
    } else if (e.code === 'Digit1') {
      e.stopImmediatePropagation();
      replay.setSpeed(0.25);
    } else if (e.code === 'Digit2') {
      e.stopImmediatePropagation();
      replay.setSpeed(0.5);
    } else if (e.code === 'Digit3') {
      e.stopImmediatePropagation();
      replay.setSpeed(1);
    } else if (e.code === 'Digit4') {
      e.stopImmediatePropagation();
      replay.setSpeed(2);
    } else if (e.code === 'KeyR' || e.code === 'Home') {
      e.stopImmediatePropagation();
      replay.restartAndPlay();
    } else if (e.code === 'KeyO' && !e.repeat) {
      e.preventDefault();
      e.stopImmediatePropagation();
      exportStudio.open();
    } else if (e.code === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      toggleReplay();
    } else {
      e.stopImmediatePropagation();
    }
  },
  { capture: true },
);

window.addEventListener('resize', () => {
  if (exportStudio.isExporting()) return;
  renderer.resize(window.innerWidth, window.innerHeight);
  hud.resize(window.innerWidth, window.innerHeight);
  exportStudio.onViewportResized();
});

startMatch(currentStagePreset, playerWeaponOverride);

let prevTs = performance.now();
function loop(now: number): void {
  const rawDt = Math.min(0.05, Math.max(0.001, (now - prevTs) / 1000));
  prevTs = now;

  if (world) {
    const ptr = activePlayerController?.pointer ?? {
      screenX: 0,
      screenY: 0,
      hasPointer: false,
      groundX: 0,
      groundZ: 0,
    };

    if (expedition || expeditionHud.menu) {
      const paused = equipmentHud.open || expeditionHud.menu || expeditionHud.map || expedition?.state === 'complete' || expedition?.state === 'defeated';
      const frame = paused && lastLiveFrame ? lastLiveFrame : expedition ? expedition.step(rawDt) : trial?.step(.001) ?? world.step(.001);
      lastLiveFrame = frame;
      renderer.setExpedition(expedition?.floor);
      const fxDt = paused ? 0 : rawDt * frame.timeScale;
      renderer.render(frame, rawDt, fxDt, paused ? 0 : activePlayerController?.takeCameraTurn(rawDt));
      if (!paused) playBladeSounds(frame.pulses);
      hud.render(frame,ptr,(x,y,z)=>renderer.worldToScreen(x,y,z),rawDt,undefined,0,fxDt,undefined,{exportCleanHud:true});
      expeditionHud.draw(expedition,frame.fighters[0]);
    } else if (equipmentHud.open || stageSelectOpen || charSheetOpen) {
      const frozen = lastLiveFrame ?? trial?.step(0.001) ?? world.step(0.001);
      lastLiveFrame = frozen;
      renderer.render(frozen, rawDt, 0);
      hud.render(
        frozen,
        ptr,
        (x, y, z) => renderer.worldToScreen(x, y, z),
        rawDt,
        replay.getViewState(),
        replay.getRecordedDurationSec(),
        0,
        getStageHudState(),
        undefined,
        getCharacterSheetHudState(),
      );
    } else if (replay.isActive()) {
      if (!exportStudio.isExporting()) {
        const rep = replay.advance(rawDt);
        if (rep) {
          if (exportStudio.isOpen()) {
            exportStudio.syncPlayhead();
          }
          const repFxDt = rep.frame.bulletTimeActive ? rep.renderDt * rep.frame.timeScale : rep.renderDt;
          if (rep.snapCamera) renderer.snapForCut();
          renderer.render(rep.frame, rep.renderDt, repFxDt);
          hud.render(
            rep.frame,
            ptr,
            (x, y, z) => renderer.worldToScreen(x, y, z),
            rawDt,
            replay.getViewState(),
            replay.getRecordedDurationSec(),
            repFxDt,
            getStageHudState(),
            undefined,
            getCharacterSheetHudState(),
          );
        }
      }
    } else {
      const frameOut = trial?.step(rawDt) ?? world.step(rawDt);
      lastLiveFrame = frameOut;
      const globalFxDt = frameOut.bulletTimeActive ? rawDt * frameOut.timeScale : rawDt;
      replay.record(frameOut, globalFxDt);
      renderer.render(frameOut, rawDt, globalFxDt, frameOut.winnerTeam === null ? activePlayerController?.takeCameraTurn(rawDt) : 0);
      playBladeSounds(frameOut.pulses);
      hud.render(
        frameOut,
        ptr,
        (x, y, z) => renderer.worldToScreen(x, y, z),
        rawDt,
        replay.getViewState(),
        replay.getRecordedDurationSec(),
        globalFxDt,
        getStageHudState(),
        undefined,
        getCharacterSheetHudState(),
      );
      expeditionHud.draw();
    }
    if (equipmentHud.open) equipmentHud.draw();
    else if (canOpenEquipment()) equipmentHud.drawButton(!!expedition);
    const cursor = equipmentHud.open || expeditionHud.map || expeditionHud.menu ||
      (expedition && expedition.state !== 'playing') ? 'menu' : expedition ? 'explore' : 'arena';
    if (glCanvas!.dataset.cursor !== cursor) glCanvas!.dataset.cursor = cursor;
  }

  requestAnimationFrame(loop);
}

requestAnimationFrame(loop);
