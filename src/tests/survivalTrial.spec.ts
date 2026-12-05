import { expect, it } from 'vitest';
import { ArenaWorld, rest, type FighterController } from '../arena/index.js';
import { getCreatureProfile } from '../arena/creatureKits.js';
import { creatureController } from '../game/creatureController.js';
import { SURVIVAL_TRIAL_PRESET } from '../game/matchPresets.js';
import { SurvivalTrial } from '../game/survivalTrial.js';
import { HEAL_RADIUS, healingPads, trialTerrain } from '../game/trialTerrain.js';

const [hero, enemy] = SURVIVAL_TRIAL_PRESET.fighters;
const idle: FighterController = { kind: 'player', update: f => rest(f.yaw) };
const dummy: FighterController = { kind: 'ai', update: f => rest(f.yaw) };

it('近处一敌等 15 秒、两敌等 30 秒，增援包括一级巡守和异兽', () => {
  const world = new ArenaWorld(50, trialTerrain);
  try {
    world.spawnFighter(hero!, idle);
    world.spawnFighter(enemy!, dummy);
    world.setHpLocked(true);
    const trial = new SurvivalTrial(world, { ...enemy!, level: 12 });
    let frame = trial.step(.05);
    for (let i = 1; i < 299; i++) frame = trial.step(.05);
    expect(frame.trial!.alive).toBe(1);
    expect(frame.trial!.nextSpawnSec).toBeCloseTo(.05);
    frame = trial.step(.05);
    expect(frame.trial).toEqual({ alive: 2, nextSpawnSec: 30 });
    expect(frame.fighters.at(-1)).toMatchObject({ id: 'trial-2', weaponId: 'one_handed_sword', level: 1 });
    for (let i = 0; i < 3000 && frame.trial!.alive === 2; i++) {
      frame = trial.step(.05);
      if (world.elapsedWorldTime < 45 - 1e-8) expect(frame.trial!.alive).toBe(2);
    }
    expect(frame.trial).toEqual({ alive: 3, nextSpawnSec: 45 });
    expect(world.elapsedWorldTime).toBeLessThan(45.05);
    expect(frame.fighters.at(-1)).toMatchObject({ id: 'trial-3', weaponId: 'lantern_moth' });
    const thirdArrival = world.elapsedWorldTime;
    for (let i = 0; i < 200; i++) trial.step(.05);
    world.sleepFighter('trial-2');
    world.sleepFighter('trial-3');
    frame = trial.step(.05);
    expect(frame.trial!.alive).toBe(1);
    expect(frame.trial!.nextSpawnSec).toBeCloseTo(15 - (world.elapsedWorldTime - thirdArrival));
    world.sleepFighter(enemy!.id);
    frame = trial.step(.05);
    expect(frame.winnerTeam).toBeNull();
    expect(frame.trial).toEqual({ alive: 1, nextSpawnSec: 15 });
    expect(frame.fighters.at(-1)!.id).toBe('trial-4');
  } finally { world.dispose(); }
});

it('以玩家为圆心，20 米边界计入；远敌和友军不计数，跑出战团后只补一名近敌', () => {
  const world = new ArenaWorld(50, trialTerrain);
  try {
    world.spawnFighter({ ...hero!, spawn: { x: 0, z: 0, yaw: 0 } }, idle);
    for (const [id, x, z, team] of [
      ['boundary', 0, -20, 1], ['outside', 20.01, 0, 1], ['inside', -19.99, 0, 1], ['ally', 4, 0, 0],
    ] as const) world.spawnFighter({ ...enemy!, id, team, spawn: { x, z, yaw: 0 } }, dummy);
    const trial = new SurvivalTrial(world, enemy!);
    expect(trial.step(.05).trial!.alive).toBe(2);
    world.warpTraveller(-.02, 0);
    expect(trial.step(.05).trial!.alive).toBe(1);
    world.warpTraveller(48, 48);
    const arrival = trial.step(.05);
    expect(arrival.trial).toEqual({ alive: 1, nextSpawnSec: 15 });
    expect(arrival.fighters).toHaveLength(6);
    const reinforcement = arrival.fighters.at(-1)!;
    const distance = Math.hypot(reinforcement.x - 48, reinforcement.z - 48);
    expect(distance).toBeGreaterThanOrEqual(10);
    expect(distance).toBeLessThanOrEqual(20);
    for (let i = 0; i < 20; i++) expect(trial.step(.05).fighters).toHaveLength(6);
    world.warpTraveller(0, 0);
    expect(trial.step(.05).trial!.alive).toBe(2);
  } finally { world.dispose(); }
});

it('回血区只在有效半径内按战斗时间恢复生命并封顶', () => {
  const world = new ArenaWorld(50, trialTerrain);
  try {
    world.spawnFighter(hero!, idle);
    const before = world.getSnapshots()[0]!;
    world.restoreTraveller({ ...before, hp: before.maxHp / 2, armor: 0 });
    const pad = healingPads[0]!;
    world.warpTraveller(pad.x, pad.z);
    for (let i = 0; i < 20; i++) world.step(.05);
    expect(world.getSnapshots()[0]!.hp).toBeCloseTo(before.maxHp * .55);
    world.warpTraveller(pad.x + HEAL_RADIUS + .01, pad.z);
    expect(world.step(.05).fighters[0]!.hp).toBeCloseTo(before.maxHp * .55);
    world.warpTraveller(pad.x, pad.z);
    for (let i = 0; i < 200; i++) world.step(.05);
    expect(world.getSnapshots()[0]).toMatchObject({ hp: before.maxHp, armor: 0 });
  } finally { world.dispose(); }
});

it('石墙挡住射线与角色，铜角奔兽能沿侧面绕到玩家跟前', () => {
  expect(trialTerrain.lineOpen(-14, 0, -3, 0)).toBe(false);
  expect(trialTerrain.lineOpen(-14, 7, -3, 7)).toBe(true);
  expect(trialTerrain.clamp(-10.1, 0, .45).x).toBeCloseTo(-10.45);
  expect(trialTerrain.clamp(49.9, 45, .45).x).toBeCloseTo(49.55);
  const world = new ArenaWorld(50, trialTerrain);
  try {
    world.spawnFighter({ ...hero!, spawn: { x: -3, z: 0, yaw: 0 } }, idle);
    world.spawnFighter({ ...enemy!, spawn: { x: -14, z: 0, yaw: 0 } },
      creatureController(getCreatureProfile('copper_ram')!, world, trialTerrain));
    let roundedEnd = false, approached = false;
    for (let i = 0; i < 400 && !approached; i++) {
      const beast = world.step(.05).fighters[1]!;
      roundedEnd ||= Math.abs(beast.z) > 6;
      approached = Math.hypot(beast.x + 3, beast.z) < 4;
    }
    expect({ roundedEnd, approached }).toEqual({ roundedEnd: true, approached: true });
  } finally { world.dispose(); }
});

it('同一发灯粉弹在开阔地命中，隔墙发射会在墙前消失', () => {
  function shoot(z: number) {
    const world = new ArenaWorld(50, trialTerrain);
    try {
      world.spawnFighter({ ...hero!, spawn: { x: -5.1, z, yaw: 0 } }, idle);
      world.spawnFighter({ ...enemy!, weaponId: 'lantern_moth', spawn: { x: -11.7, z, yaw: Math.PI / 2 } }, {
        kind: 'ai', update: f => ({ ...rest(f.yaw), lightPressed: world.elapsedWorldTime === 0 }),
      });
      let fired = false, stopped = false, hit = false;
      for (let i = 0; i < 220; i++) {
        const frame = world.step(1 / 60);
        fired ||= frame.projectiles.length > 0;
        stopped ||= frame.pulses.some(p => p.kind === 'guard_spark' && p.pos.x <= -10);
        hit ||= frame.matchStats.hitsTaken > 0;
      }
      return { fired, stopped, hit };
    } finally { world.dispose(); }
  }
  expect(shoot(8)).toEqual({ fired: true, stopped: false, hit: true });
  expect(shoot(0)).toEqual({ fired: true, stopped: true, hit: false });
});
