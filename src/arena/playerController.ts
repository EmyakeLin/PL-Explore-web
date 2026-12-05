/**
 * 玩家键鼠控制器（纯输入到抽象 FighterInput 映射，不绑定任何具体角色/武器）
 *
 * 瞄准策略：
 * - 常规实时模式：自动锁定上一个攻击过的存活敌人（若无则锁最近存活敌方），彻底省去频繁甩鼠标！
 * - 子弹时间模式：切换为鼠标地面射线自由精准瞄准，从容切角、预判或择向突进！
 *
 * 键位分配：
 * - 左键 / J：普攻连段
 * - 右键 / K：特殊攻击（special）
 * - Q / L：战技（skill）
 * - E：终结技；R：子弹时间；Tab：共鸣技能预留
 * - Shift：基础闪避；F：基础格挡；Space：武器守备
 * - 中键 / B：轮换装备；C：武器形态；X：装填
 * - 滚轮 / [ / ]：水平旋转视角
 * - Enter：开新局
 */

import type * as THREE from 'three';
import type { FighterController, FighterInput, FighterSnapshot } from './types.js';

const movementKeys = new Set(['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

export interface PlayerPointerState {
  screenX: number;
  screenY: number;
  hasPointer: boolean;
  groundX: number;
  groundZ: number;
}

export class PlayerController implements FighterController {
  readonly kind = 'player' as const;
  readonly useInstinct = true;

  private readonly keys = new Set<string>();
  private readonly screenToGround: (clientX: number, clientY: number) => THREE.Vector3 | null;
  private readonly getCameraBasisXZ: () => { fwdX: number; fwdZ: number; rightX: number; rightZ: number };
  private walkBasis?: ReturnType<PlayerController['getCameraBasisXZ']>;
  private wheelYaw = 0;
  private readonly cameraControlsEnabled: () => boolean;
  private readonly onRestartRequested?: () => void;

  private pendingLight = false;
  private pendingSpecial = false;
  private pendingSkill = false;
  private pendingUltimate = false;
  private pendingEvade = false;
  private pendingBulletTimeToggle = false;
  private pendingCycle = false;
  private pendingWeaponSwitch = false;
  private pendingWeaponReload = false;
  private pendingDefense = false;
  private pendingResonance = false;

  readonly pointer: PlayerPointerState = {
    screenX: 0,
    screenY: 0,
    hasPointer: false,
    groundX: 0,
    groundZ: 0,
  };

  private readonly targetEl: HTMLElement;

  constructor(opts: {
    targetEl: HTMLElement;
    screenToGround: (clientX: number, clientY: number) => THREE.Vector3 | null;
    getCameraBasisXZ: () => { fwdX: number; fwdZ: number; rightX: number; rightZ: number };
    onRestartRequested?: () => void;
    cameraControlsEnabled?: () => boolean;
  }) {
    this.targetEl = opts.targetEl;
    this.screenToGround = opts.screenToGround;
    this.getCameraBasisXZ = opts.getCameraBasisXZ;
    this.onRestartRequested = opts.onRestartRequested;
    this.cameraControlsEnabled = opts.cameraControlsEnabled ?? (() => true);

    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.resetInput);
    this.targetEl.addEventListener('pointermove', this.handlePointerMove);
    this.targetEl.addEventListener('pointerdown', this.handlePointerDown);
    this.targetEl.addEventListener('contextmenu', this.handleContextMenu);
    this.targetEl.addEventListener('wheel', this.handleWheel, { passive: false });
  }

  private handleWheel = (e: WheelEvent): void => {
    if (!this.cameraControlsEnabled() || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || !e.deltaY) return;
    e.preventDefault();
    const pixels = e.deltaY * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 100 : 1);
    this.wheelYaw -= Math.max(-0.24, Math.min(0.24, pixels * 0.002));
    this.wheelYaw = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, this.wheelYaw));
  };

  takeCameraTurn(dt: number): number {
    const axis = Number(this.keys.has('BracketLeft')) - Number(this.keys.has('BracketRight'));
    if (axis) {
      this.wheelYaw = 0;
      return axis * dt * 1.2;
    }
    const wheelStep = Math.sign(this.wheelYaw) * Math.min(Math.abs(this.wheelYaw), dt * 1.2);
    this.wheelYaw -= wheelStep;
    return wheelStep;
  }

  private handleContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  resetInput = (): void => {
    this.keys.clear();
    this.walkBasis = undefined;
    this.wheelYaw = 0;
    this.pendingLight = this.pendingSpecial = this.pendingSkill = this.pendingUltimate = false;
    this.pendingDefense = this.pendingResonance = this.pendingEvade = false;
    this.pendingWeaponSwitch = this.pendingWeaponReload = this.pendingCycle = this.pendingBulletTimeToggle = false;
  };

  private handleKeyDown = (e: KeyboardEvent): void => {
    const code = e.code;
    if (code === 'BracketLeft' || code === 'BracketRight') {
      if (!this.cameraControlsEnabled() || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
    }
    if (
      code === 'Space' ||
      code === 'Tab' ||
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight'
    ) {
      e.preventDefault();
    }

    const wasDown = this.keys.has(code);
    this.keys.add(code);
    if (wasDown || e.repeat) return;
    if (movementKeys.has(code)) this.walkBasis = undefined;

    if (code === 'KeyJ') this.pendingLight = true;
    else if (code === 'KeyK') this.pendingSpecial = true;
    else if (code === 'KeyQ' || code === 'KeyL') this.pendingSkill = true;
    else if (code === 'KeyE') this.pendingUltimate = true;
    else if (code === 'KeyC') this.pendingWeaponSwitch = true;
    else if (code === 'KeyX') this.pendingWeaponReload = true;
    else if (code === 'KeyB') this.pendingCycle = true;
    else if (code === 'Space') this.pendingDefense = true;
    else if (code === 'Tab') this.pendingResonance = true;
    else if (code === 'ShiftLeft' || code === 'ShiftRight') this.pendingEvade = true;
    else if (code === 'KeyR') this.pendingBulletTimeToggle = true;
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
    if (movementKeys.has(e.code)) this.walkBasis = undefined;
  };

  private handlePointerMove = (e: PointerEvent): void => {
    this.pointer.screenX = e.clientX;
    this.pointer.screenY = e.clientY;
    this.pointer.hasPointer = true;
  };

  private handlePointerDown = (e: PointerEvent): void => {
    this.pointer.screenX = e.clientX;
    this.pointer.screenY = e.clientY;
    this.pointer.hasPointer = true;
    if (e.button === 0) {
      this.pendingLight = true;
    } else if (e.button === 2) {
      this.pendingSpecial = true;
    } else if (e.button === 1) {
      e.preventDefault();
      this.pendingCycle = true;
    }
  };


  update(self: FighterSnapshot, allFighters: readonly FighterSnapshot[]): FighterInput {
    let inRight = 0;
    let inFwd = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) inFwd += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) inFwd -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) inRight += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) inRight -= 1;

    // 自由探索中镜头会转到身后。持续按住同一方向时沿原路线走，换向时再读取屏幕方向。
    const walking = !self.lockedTargetId && (inRight !== 0 || inFwd !== 0);
    const basis = (walking && this.walkBasis) || this.getCameraBasisXZ();
    this.walkBasis = walking ? basis : undefined;
    let moveX = basis.rightX * inRight + basis.fwdX * inFwd;
    let moveZ = basis.rightZ * inRight + basis.fwdZ * inFwd;
    const mag = Math.hypot(moveX, moveZ);
    if (mag > 1e-4) {
      moveX /= mag;
      moveZ /= mag;
    }

    // 实时更新鼠标地面落点（供子弹时间瞄准及 HUD 绘制）
    if (this.pointer.hasPointer) {
      const ground = this.screenToGround(this.pointer.screenX, this.pointer.screenY);
      if (ground) {
        this.pointer.groundX = ground.x;
        this.pointer.groundZ = ground.z;
      }
    }

    let aimYaw = self.yaw;
    let hasAim = false;

    if (self.bulletTimeActive && this.pointer.hasPointer) {
      // 子弹时间：自由朝鼠标方向精准瞄准
      const dx = this.pointer.groundX - self.x;
      const dz = this.pointer.groundZ - self.z;
      if (dx * dx + dz * dz > 0.04) {
        aimYaw = Math.atan2(dx, dz);
        hasAim = true;
      }
    } else if (self.lockedTargetId) {
      const target = allFighters.find((f) => f.id === self.lockedTargetId && f.state !== 'dead');
      if (target) {
        const dx = target.x - self.x;
        const dz = target.z - self.z;
        if (dx * dx + dz * dz > 1e-4) {
          const lockYaw = Math.atan2(dx, dz);
          const anyActionInput =
            this.pendingLight ||
            this.pendingSpecial ||
            this.pendingSkill ||
            this.pendingUltimate ||
            this.keys.has('KeyF') ||
            this.pendingDefense;
          // 常规跑动拉开身位时允许顺着移动方向转身；进攻/架防/站定时干脆面向锁定目标
          const retreating =
            !anyActionInput &&
            mag > 0.25 &&
            (moveX * dx + moveZ * dz) / (mag * Math.hypot(dx, dz)) < -0.35;
          if (!retreating) {
            aimYaw = lockYaw;
            hasAim = true;
          }
        }
      }
    }

    const input: FighterInput = {
      groundAim: self.bulletTimeActive && this.pointer.hasPointer
        ? { x: this.pointer.groundX, z: this.pointer.groundZ } : undefined,
      moveX,
      moveZ,
      aimYaw,
      hasAim,
      holdInstinct: this.keys.has('KeyV'),
      lightPressed: this.pendingLight,
      specialPressed: this.pendingSpecial,
      skillPressed: this.pendingSkill,
      ultimatePressed: this.pendingUltimate,
      evadePressed: this.pendingEvade,
      guardHeld: this.keys.has('KeyF'),
      defensePressed: this.pendingDefense,
      cycleWeaponPressed: this.pendingCycle,
      resonancePressed: this.pendingResonance,
      bulletTimeToggle: this.pendingBulletTimeToggle,
      weaponSwitchPressed: this.pendingWeaponSwitch,
      weaponReloadPressed: this.pendingWeaponReload,
    };

    this.pendingLight = false;
    this.pendingSpecial = false;
    this.pendingSkill = false;
    this.pendingUltimate = false;
    this.pendingEvade = false;
    this.pendingBulletTimeToggle = false;
    this.pendingWeaponSwitch = false;
    this.pendingWeaponReload = false;
    this.pendingCycle = this.pendingResonance = this.pendingDefense = false;
    return input;
  }

  dispose(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.resetInput);
    this.targetEl.removeEventListener('pointermove', this.handlePointerMove);
    this.targetEl.removeEventListener('pointerdown', this.handlePointerDown);
    this.targetEl.removeEventListener('contextmenu', this.handleContextMenu);
    this.targetEl.removeEventListener('wheel', this.handleWheel);
  }
}
