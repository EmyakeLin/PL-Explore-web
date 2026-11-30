import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PlayerController } from '../arena/playerController.js';
import type { FighterSnapshot } from '../arena/types.js';

const hero = { yaw: 0, x: 0, z: 0 } as FighterSnapshot;
let keys: EventTarget;
let canvas: EventTarget;
let controller: PlayerController;

beforeEach(() => {
  keys = new EventTarget();
  canvas = new EventTarget();
  vi.stubGlobal('window', keys);
  controller = new PlayerController({
    targetEl: canvas as HTMLElement,
    screenToGround: () => null,
    getCameraBasisXZ: () => ({ fwdX: 0, fwdZ: -1, rightX: 1, rightZ: 0 }),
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
