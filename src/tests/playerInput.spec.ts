import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PlayerController } from '../arena/playerController.js';
import type { FighterSnapshot } from '../arena/types.js';

const hero = { yaw: 0, x: 0, z: 0 } as FighterSnapshot;
let keys: EventTarget;
let canvas: EventTarget;
let controller: PlayerController;
let cameraYaw: number;

beforeEach(() => {
  keys = new EventTarget();
  canvas = new EventTarget();
  vi.stubGlobal('window', keys);
  cameraYaw = 0;
  controller = new PlayerController({
    targetEl: canvas as HTMLElement,
    screenToGround: () => null,
    getCameraBasisXZ: () => ({
      fwdX: Math.sin(cameraYaw), fwdZ: -Math.cos(cameraYaw),
      rightX: Math.cos(cameraYaw), rightZ: Math.sin(cameraYaw),
    }),
  });
});

afterEach(() => {
  controller.dispose();
  vi.unstubAllGlobals();
});

function press(code: string) {
  keys.dispatchEvent(Object.assign(new Event('keydown'), { code }));
}

function readInput() {
  return controller.update(hero, [hero]);
}

it('keeps a held exploration direction through camera turns and resamples on a fresh press', () => {
  press('KeyD');
  expect(readInput().moveX).toBe(1);
  cameraYaw = Math.PI / 2;
  expect(readInput()).toMatchObject({ moveX: 1, moveZ: 0 });
  keys.dispatchEvent(Object.assign(new Event('keyup'), { code: 'KeyD' }));
  press('KeyD');
  expect(readInput().moveZ).toBe(1);

  cameraYaw = Math.PI;
  const enemy = { ...hero, id: 'enemy', x: 3 };
  const combatInput = controller.update({ ...hero, lockedTargetId: enemy.id }, [hero, enemy]);
  expect(combatInput.moveX).toBe(-1);
});

it('keeps reserved resonance, time control, finisher and defense on independent input edges', () => {
  for (const [code, field] of Object.entries({
    KeyE: 'ultimatePressed', KeyR: 'bulletTimeToggle', Tab: 'resonancePressed',
    ShiftLeft: 'evadePressed', Space: 'defensePressed', KeyQ: 'skillPressed',
  })) {
    const idle = readInput();
    press(code);
    expect(readInput()).toEqual({ ...idle, [field]: true });
    expect(readInput()).toEqual(idle);
    keys.dispatchEvent(Object.assign(new Event('keyup'), { code }));
  }
});

it('separates cycling equipment from F guard and the weapon’s own mode switch', () => {
  canvas.dispatchEvent(Object.assign(new Event('pointerdown'), { button: 1, clientX: 30, clientY: 30 }));
  expect(readInput()).toMatchObject({ cycleWeaponPressed: true, guardHeld: false, weaponSwitchPressed: false });
  press('KeyC');
  press('KeyF');
  expect(readInput()).toMatchObject({ cycleWeaponPressed: false, guardHeld: true, weaponSwitchPressed: true });
  press('Space');
  controller.resetInput();
  expect(readInput()).toMatchObject({ defensePressed: false, guardHeld: false });
});

it('uses the wheel and brackets for camera rotation independently of combat and middle-click', () => {
  const idle = readInput();
  const wheel = (ctrlKey = false) => canvas.dispatchEvent(Object.assign(new Event('wheel', { cancelable: true }),
    { deltaMode: 0, deltaY: 100, ctrlKey }));
  expect(wheel(true)).toBe(true);
  expect(controller.takeCameraTurn(.05)).toBe(0);
  expect(wheel()).toBe(false);
  expect(controller.takeCameraTurn(.05)).toBeLessThan(0);
  expect(readInput()).toEqual(idle);
  press('BracketLeft');
  press('KeyJ');
  expect(controller.takeCameraTurn(.05)).toBeGreaterThan(0);
  expect(readInput()).toEqual({ ...idle, lightPressed: true });
  controller.resetInput();
  press('BracketRight');
  expect(controller.takeCameraTurn(.05)).toBeLessThan(0);
  canvas.dispatchEvent(Object.assign(new Event('pointerdown'), { button: 1, clientX: 30, clientY: 30 }));
  expect(readInput()).toEqual({ ...idle, cycleWeaponPressed: true });
  controller.resetInput();
  expect(controller.takeCameraTurn(.05)).toBe(0);
});
