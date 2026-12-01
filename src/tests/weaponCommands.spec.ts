import { describe, expect, it } from 'vitest';
import { Matrix4 } from 'three';
import { ArenaWorld, getWeaponKit, registerWeaponKit, type FighterInput } from '../arena/index.js';
import { rest } from '../arena/aiController.js';
import { GLOBAL_COUNTER_CLASH, getWeaponDefense } from '../arena/weaponSkills.js';

// The sparring partner always makes actual contact. Alter only its impulse to reach each clash outcome.
function sparringKit(impulse: number, chipDamage?: number) {
  const kit = getWeaponKit('ejector_katana');
  const move = { ...GLOBAL_COUNTER_CLASH, slot: 'light' as const, impulse, id: 'measured-strike',
    damage: chipDamage ?? 0, ignoreShield: chipDamage !== undefined,
    delivery: chipDamage !== undefined ? 'ray' as const : 'melee' as const,
    kinematic: { ...GLOBAL_COUNTER_CLASH.kinematic, hitWindows: GLOBAL_COUNTER_CLASH.kinematic.hitWindows.map(h => ({
      ...h, math: { ...h.math, dynamics: { ...h.math.dynamics, impulse } },
    })) } };
  const weaponId = `sparring-${impulse}-${chipDamage ?? 0}`;
  registerWeaponKit({ ...kit, weaponId, weight: 1, requiredStrength: 10, lightCombo: [move], resolveLightMove: undefined });
  return weaponId;
}

function bout(weaponId = 'ejector_katana', impulse = 0.4, chipDamage?: number) {
  const world = new ArenaWorld();
  const inputs = [rest(0), rest(Math.PI)];
  for (const [i, weapon] of [weaponId, sparringKit(impulse, chipDamage)].entries()) {
    world.spawnFighter({
      id: String(i), name: String(i), team: i, level: 1, weaponId: weapon, controllerKind: i === 0 ? 'player' : 'ai',
      spawn: { x: 0, z: i * 1.45, yaw: i * Math.PI }, teamColorHex: '#ffffff',
    }, { kind: i === 0 ? 'player' : 'ai', update: () => inputs[i]! });
  }
  function step(a: Partial<FighterInput> = {}, b: Partial<FighterInput> = {}) {
    inputs[0] = { ...rest(0), ...a };
    inputs[1] = { ...rest(Math.PI), ...b };
    return world.step(1 / 60).fighters[0]!;
  }
  const snap = () => world.getSnapshots()[0]!;
  function until(predicate: (s: ReturnType<typeof snap>) => boolean) {
    for (let i = 0; i < 500; i++) {
      const s = step();
      if (predicate(s)) return s;
    }
    throw new Error('state transition did not occur');
  }
  return { world, step, snap, until };
}

describe('weapon commands use world-time energy and actual action outcomes', () => {
  it.each(['vector_duals', 'greatsword', 'rapier', 'pistol', 'longbow', 'one_handed_sword', 'ejector_katana', 'scythe', 'gunblade'])(
    '%s holds an early skill, permits a recovery step and joins both weapons in the previous facing', weapon => {
      const game = bout(weapon), reference = bout(weapon);
      for (const x of [game, reference]) {
        x.world.warpTraveller(-4, -4);
        x.step({ lightPressed: true });
      }
      const light = reference.snap().activeMove!;
      expect(light.slot).toBe('light');
      for (let tick = 0; tick < 240; tick++) {
        const aim = { hasAim: tick === 0, aimYaw: 1.1 };
        const continuation = reference.step(aim);
        const actual = game.step({ ...aim, moveX: 1, skillPressed: tick === 0 });
        if (continuation.moveTime < light.comboCancelAt) {
          expect(actual.activeMove?.id).toBe(light.id);
          expect(actual.x).toBeCloseTo(continuation.x, 8);
          continue;
        }
        expect(actual.activeMove?.slot).toBe('skill');
        expect(actual.moveTime).toBe(0);
        expect(actual.x).toBeGreaterThan(continuation.x + .01);
        for (const grip of ['bladeMatrix', 'sheathMatrix'] as const) {
          const atGate = new Matrix4().makeRotationY(continuation.yaw).multiply(continuation.kinematicFrame[grip]);
          const start = new Matrix4().makeRotationY(actual.yaw).multiply(actual.kinematicFrame[grip]);
          start.elements.forEach((value, i) => expect(value).toBeCloseTo(atGate.elements[i]!, 5));
        }
        return;
      }
      throw new Error('The authored attack gate never opened');
    });

  it('four weak contacts scar the defender, then repeated contact tears and refreshes the impairment', () => {
    const { step, snap, world } = bout('rapier', 0.4, 2);
    const healthy = snap();
    for (let hit = 1; hit <= 6; hit++) {
      step({}, { lightPressed: true });
      for (let i = 0; i < 30; i++) step();
      const defender = snap();
      expect(defender.scars).toBe(Math.min(hit, 4));
      if (hit <= 4) {
        expect(defender.hp).toBe(100);
        expect(defender.tearRemaining).toBe(0);
      } else {
        expect(defender.hp).toBeLessThan(100);
        expect(defender.tearRemaining).toBeGreaterThan(5.4);
        expect(defender.poise).toBeCloseTo(healthy.maxPoise * (1 - (hit - 4) * 0.35));
      }
      expect(defender.moveSpeed).toBeCloseTo(healthy.moveSpeed / (1 + Math.min(hit, 4) * .05 + (hit > 4 ? .3 : 0)));
    }
    for (let i = 0; i < 370; i++) step();
    expect(snap()).toMatchObject({ scars: 4, tearRemaining: 0 });
    const before = snap();
    step({ moveX: 1 });
    expect(world.getSnapshots()[0]!.x - before.x).toBeCloseTo(healthy.moveSpeed / 1.2 / 60);
  });

  it('waiting allows walking and failed switches, then recovers only on its original event after a real switch', () => {
    const { world, step, snap } = bout('rapier');
    expect(step({ defensePressed: true }).defensePhase).toBe('waiting');
    expect(step({ cycleWeaponPressed: true }).defensePhase).toBe('waiting');
    expect(step({ moveX: 1, bulletTimeToggle: true }).defensePhase).toBe('waiting');
    expect(world.setWeaponOrder('0', ['rapier', 'gunblade'])).toBe(true);
    expect(step({ cycleWeaponPressed: true })).toMatchObject({ weaponId: 'gunblade', defenseEnergy: 0 });
    for (let i = 0; i < 20; i++) step();
    expect(snap().defenseEnergy).toBe(0);
    step({ guardHeld: true }, { lightPressed: true });
    let blocked = snap();
    for (let i = 0; i < 80 && !blocked.defenseEnergy; i++) blocked = step({ guardHeld: true });
    expect(blocked.defenseEnergy).toBe(25);
    const second = bout('gunblade').world;
    second.restoreTraveller(blocked);
    expect(second.getSnapshots()[0]).toMatchObject({ weaponId: 'gunblade', defenseEnergy: 25, weaponOrder: ['rapier', 'gunblade'] });
  });

  it('cycles in the equipped order and keeps ammunition, weapon modes and both resource bars', () => {
    const { world, step, until, snap } = bout('gunblade');
    expect(world.setWeaponOrder('0', ['gunblade', 'rapier', 'pistol'])).toBe(true);
    expect(world.setWeaponOrder('0', ['gunblade', 'unknown'])).toBe(false);
    expect(world.setWeaponOrder('0', ['rapier', 'pistol'])).toBe(false);
    world.warpTraveller(5, -4);
    step({ weaponSwitchPressed: true });
    until(s => s.state === 'idle' && s.specialCd <= 0);
    step({ specialPressed: true });
    until(s => s.state === 'idle');
    const ammo = snap().weaponState.ammoOrange;
    expect(ammo).toBe(3);
    for (const weaponId of ['rapier', 'pistol', 'gunblade']) {
      expect(step({ cycleWeaponPressed: true }).weaponId).toBe(weaponId);
    }
    expect(snap().weaponState).toMatchObject({ ammoType: 'orange', ammoOrange: ammo });
  });

  it('settles a missed counter on expiry and refunds only when the resulting action finishes', () => {
    const noAttack = bout();
    noAttack.step({ defensePressed: true });
    expect(noAttack.world.addEnergy('0', 'defense', 47)).toBe(0);
    expect(noAttack.until(s => s.defensePhase === 'recovering').defenseEnergy).toBe(0);
    expect(noAttack.world.addEnergy('0', 'defense', 80)).toBe(80);
    expect(noAttack.world.addEnergy('0', 'defense', 80)).toBe(20);
    expect(noAttack.world.addEnergy('0', 'defense', NaN)).toBe(0);
    expect(noAttack.step().defenseEnergy).toBeGreaterThan(0);
    for (const [impulse, refund] of [[0.4, 0], [1.05, 25], [2.3, 50]] as const) {
      const { step, until } = bout('ejector_katana', impulse);
      step({ defensePressed: true }, { lightPressed: true });
      const contact = until(s => s.defensePhase === 'active');
      expect(contact.defensePhase).toBe('active');
      expect(contact.defenseEnergy).toBe(0);
      const nextFloor = bout().world;
      nextFloor.restoreTraveller(contact);
      expect(nextFloor.getSnapshots()[0]!.defenseEnergy).toBe(refund);
      if (!refund) {
        expect(contact.activeMove?.id).toBe(GLOBAL_COUNTER_CLASH.id);
        expect(until(s => !!s.activeMove?.id.endsWith('_riposte')).defenseEnergy).toBe(0);
      }
      expect(until(s => s.defensePhase === 'recovering').defenseEnergy).toBe(refund);
    }
  });

  it('charges on game time after the finisher ends and on each basic attack start including a whiff', () => {
    const { world, step, snap, until } = bout('pistol');
    world.warpTraveller(5, -4);
    const starting = step({ ultimatePressed: true });
    expect(starting.ultimateEnergy).toBe(0);
    const nextFloor = bout('rapier');
    nextFloor.world.restoreTraveller(starting);
    expect(nextFloor.step().ultimateEnergy).toBeCloseTo(100 / starting.ultimateMaxCd / 60);
    expect(step().ultimateEnergy).toBe(0);
    expect(until(s => s.state === 'idle').ultimateEnergy).toBe(0);
    const natural = step().ultimateEnergy;
    expect(natural).toBeCloseTo(100 / snap().ultimateMaxCd / 60);
    expect(step({ lightPressed: true }).ultimateEnergy).toBeCloseTo(2 + 2 * natural);
    expect(step().ultimateEnergy).toBeCloseTo(2 + 3 * natural);
    until(s => s.state === 'idle');
    step({ defensePressed: true });
    expect(until(s => s.defensePhase === 'recovering').defenseEnergy).toBe(0);
    expect(step({ lightPressed: true }).defenseEnergy).toBe(getWeaponDefense('pistol').recoveryOn!.amount);
  });

  it('credits only authored skill and special hit effects, including ranged contact after the cast ends', () => {
    for (const [command, gain] of [['skillPressed', 7], ['specialPressed', 5], ['specialPressed', 0]] as const) {
      const kit = getWeaponKit('gunblade');
      const base = kit.resolveSpecialMove(kit.initialWeaponState);
      const move = { ...base, slot: command === 'skillPressed' ? 'skill' as const : 'special' as const,
        ultimateGainOnHit: gain || undefined };
      const id = 'energy-shot-' + command + gain;
      registerWeaponKit({ ...kit, weaponId: id, resolveSpecialMove: () => move, resolveSkillMove: () => move });
      const { world, snap, step } = bout(id);
      world.restoreTraveller({ ...snap(), ultimateEnergy: 0 });
      world.warpTraveller(0, -3.5);
      step({ [command]: true, hasAim: true });
      expect(snap().ultimateEnergy).toBeCloseTo(world.elapsedWorldTime * 100 / snap().ultimateMaxCd);
      for (let i = 0; i < 48; i++) step();
      expect(snap().ultimateEnergy - world.elapsedWorldTime * 100 / snap().ultimateMaxCd).toBeCloseTo(gain);
    }
  });

  it('awards manual Shift and F only on success, and distinguishes instinct and weapon defense', () => {
    for (const defense of ['guardHeld', 'evadePressed', 'defensePressed'] as const) {
      for (const instinct of [true, false]) {
        const { world, step, snap } = bout('greatsword');
        world.restoreTraveller({ ...snap(), ultimateEnergy: 0 });
        step({ [defense]: true, instinct }, { lightPressed: true });
        let result = snap();
        for (let i = 0; i < 10; i++) result = step({ guardHeld: defense === 'guardHeld', instinct });
        expect(result.ultimateEnergy - world.elapsedWorldTime * 100 / result.ultimateMaxCd)
          .toBeCloseTo(!instinct && defense !== 'defensePressed' ? 3 : 0);
      }
    }
  });
});
