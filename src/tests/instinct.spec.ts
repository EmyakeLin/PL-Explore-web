import { describe, expect, it } from 'vitest';
import { ArenaWorld, TacticalAIController, buildArchetypeForLevel, marginalCredits, rest,
  type FighterConfig, type FighterInput, type FighterSnapshot } from '../arena/index.js';
import { DEFAULT_MATCH_PRESET, clonePresetWithPlayerWeapon } from '../game/matchPresets.js';

function fighter(id: string, team: number, z: number): FighterConfig {
  return { id, name: id, team, level: 1, weaponId: 'gunblade', teamColorHex: '#abcdef',
    controllerKind: team === 0 ? 'player' : 'ai', spawn: { x: 0, z, yaw: team ? Math.PI : 0 } };
}

function manualArena(command: (self: FighterSnapshot, t: number) => Partial<FighterInput>) {
  const world = new ArenaWorld();
  world.spawnFighter(fighter('hero', 0, -5), {
    kind: 'player', useInstinct: true,
    update: self => ({ ...rest(self.yaw), ...command(self, world.elapsedWorldTime) }),
  });
  world.spawnFighter(fighter('dummy', 1, 5), { kind: 'ai', update: self => rest(self.yaw) });
  return world;
}

describe('武者本能与接管', () => {
  it('同属性同装备面对两米巨剑，受训者能找到横移并在实战保留闪避', () => {
    function faceGreatsword(level: number) {
      const world = new ArenaWorld(10);
      try {
        world.spawnFighter({ ...fighter('reader', 0, 0), level, gearTier: 1, weaponId: 'one_handed_sword' }, {
          kind: 'player', useInstinct: true, update: self => ({
            ...rest(self.yaw), holdInstinct: world.elapsedWorldTime < .85,
          }),
        });
        world.spawnFighter({ ...fighter('source', 1, 2), gearTier: 1, weaponId: 'greatsword' }, {
          kind: 'ai', update: () => ({ ...rest(Math.PI), hasAim: true,
            skillPressed: world.elapsedWorldTime >= .6 && world.elapsedWorldTime < .63 }),
        });
        let review: NonNullable<ReturnType<ArenaWorld['getDecisionForecast']>>['lastThreatReview'];
        while (world.elapsedWorldTime < 1.4) {
          world.step(1/60);
          review ??= world.getDecisionForecast('reader')?.lastThreatReview;
        }
        return { review: review!, actor: world.getSnapshots()[0]! };
      } finally { world.dispose(); }
    }
    const novice = faceGreatsword(1), veteran = faceGreatsword(25);
    expect(novice.actor.attributes).toEqual(veteran.actor.attributes);
    expect(novice.review.time).toBe(veteran.review.time);
    expect(novice.review.viable).toEqual(['evadeBack']);
    expect(veteran.review.viable).toEqual(expect.arrayContaining(['evadeBack', 'left', 'right']));
    expect(novice.review.selected).toBe('evadeBack');
    expect(['left','right']).toContain(veteran.review.selected);
    for (const { actor } of [novice, veteran]) {
      expect(actor.hp).toBe(100);
      expect(actor.shield).toBe(72);
    }
    expect(novice.actor.evadeCd).toBeGreaterThan(0);
    expect(veteran.actor.evadeCd).toBe(0);
  });
  it('标准 25 级切磋双方在开场二十秒内多次出手、接触并保持作战能力', () => {
    const preset = clonePresetWithPlayerWeapon(DEFAULT_MATCH_PRESET, 'ejector_katana', {
      playerBuild: buildArchetypeForLevel('balanced_agent', 25), syncOpponentLevel: true,
    });
    const world = new ArenaWorld(preset.arenaRadius);
    try {
      for (const f of preset.fighters) {
        world.spawnFighter(f, f.controllerKind === 'player'
          ? { kind: 'player', useInstinct: true, update: self => rest(self.yaw) }
          : new TacticalAIController());
      }
      const starts = [0, 0];
      const previous: (string | undefined)[] = [];
      let frame = world.step(1 / 60);
      for (let i = 1; i < 1200 && frame.winnerTeam === null; i++) {
        frame = world.step(1 / 60);
        frame.fighters.forEach((fighter, index) => {
          const move = fighter.activeMove?.id;
          if (move && move !== previous[index]) starts[index]!++;
          previous[index] = move;
        });
      }
      expect(frame.winnerTeam).toBeNull();
      expect(frame.hpLocked).toBe(false);
      expect(Math.min(...starts)).toBeGreaterThanOrEqual(2);
      expect(frame.matchStats.hitsLanded + frame.matchStats.hitsTaken).toBeGreaterThan(0);
      expect(frame.matchStats.perfectParries + frame.matchStats.perfectEvades + frame.matchStats.clashes).toBeGreaterThan(0);
    } finally { world.dispose(); }
  }, 30000);
  it('二十五级本能从十米外先接近，第一记单手剑普攻能碰到站定的一级对手', () => {
    const world = new ArenaWorld();
    try {
      world.spawnFighter({ ...fighter('hero', 0, -5), level: 25, weaponId: 'one_handed_sword' },
        { kind: 'player', useInstinct: true, update: self => rest(self.yaw) });
      world.spawnFighter({ ...fighter('target', 1, 5), spawn: { x: 0, z: 5, yaw: 0 } },
        { kind: 'ai', update: self => rest(self.yaw) });
      let firstMove: string | undefined, contact = false;
      for (let i = 0; i < 600 && !contact; i++) {
        const frame = world.step(1 / 60), [hero, target] = frame.fighters;
        if (hero!.activeMove && !firstMove) {
          firstMove = hero!.activeMove.id;
          expect(hero!.instinctTargetId).toBe(target!.id);
          expect(Math.hypot(hero!.x - target!.x, hero!.z - target!.z)).toBeLessThan(4);
        }
        contact = frame.matchStats.hitsLanded > 0;
        if (firstMove && !contact) expect(hero!.activeMove?.id).toBe(firstMove);
      }
      expect(contact).toBe(true);
    } finally { world.dispose(); }
  });

  it('按动作判定选择起手距离，弹射刀横线终结技太近会后撤，远程射击可以在八米外起手', () => {
    for (const [weaponId, distance, slot, fire] of [
      ['ejector_katana', 8, 'lightPressed', false], ['ejector_katana', 1.5, 'ultimatePressed', false],
      ['ejector_katana', 3.6, 'ultimatePressed', true], ['longbow', 8, 'lightPressed', true],
    ] as const) {
      const world = new ArenaWorld(12);
      try {
        world.spawnFighter({ ...fighter('npc', 1, 0), weaponId }, { kind: 'ai', update: f => rest(f.yaw) });
        world.spawnFighter(fighter('target', 0, distance), { kind: 'player', update: f => rest(f.yaw) });
        const order = world.aimNpcAttack('npc', 'target', slot);
        expect(order[slot]).toBe(fire);
        if (!fire) expect(Math.sign(order.moveZ)).toBe(distance < 2 ? -1 : 1);
      } finally { world.dispose(); }
    }
  });
  it('自动终结技在连段里排队后目标走远，起手复核会保留能量', () => {
    const world = new ArenaWorld(14);
    let opened = false, ordered = false, escaped = false;
    try {
      world.spawnFighter(fighter('hero', 0, 1.5), { kind: 'player', update: f => rest(f.yaw) });
      world.spawnFighter({ ...fighter('npc', 1, 0), weaponId: 'greatsword' }, {
        kind: 'ai', update: npc => {
          if (!opened) { opened = true; return world.aimNpcAttack('npc', 'hero', 'lightPressed'); }
          if (!ordered && npc.activeMove?.slot === 'light') {
            const input = world.aimNpcAttack('npc', 'hero', 'ultimatePressed');
            ordered = input.ultimatePressed;
            return input;
          }
          return rest(npc.yaw);
        },
      });
      for (let i = 0; i < 150; i++) {
        const npc = world.step(1 / 60).fighters[1]!;
        if (!escaped && npc.pendingCommand === 'ultimate') {
          world.warpTraveller(0, 11);
          escaped = true;
        }
        expect(npc.ultimateEnergy).toBe(100);
      }
      expect(ordered && escaped).toBe(true);
      expect(world.getSnapshots()[1]!.pendingCommand).toBeUndefined();
    } finally { world.dispose(); }
  });
  it.each(['skill', 'ultimate'] as const)('手动 %s 在背后来弹时承伤，直到收招都不接受自动急闪', (slot) => {
    const world = new ArenaWorld();
    let fired = false, shot = false, hitDuringCast = false;
    let duration = 0, latestMoveTime = 0;
    try {
      world.spawnFighter(fighter('hero', 0, 0), {
        kind: 'player', useInstinct: true,
        update: self => {
          const input = rest(self.yaw);
          if (!fired && world.elapsedWorldTime >= 0.8) {
            fired = true;
            input[slot === 'skill' ? 'skillPressed' : 'ultimatePressed'] = true;
          } else if (self.activeMove?.slot === slot) {
            // Exercise an automatic cancel on every frame, including the first legal cancel frame.
            input.instinct = true;
            input.evadePressed = true;
          } else input.holdInstinct = !fired;
          return input;
        },
      });
      world.spawnFighter({ ...fighter('moth', 1, -1.1), weaponId: 'lantern_moth', spawn: { x: 0, z: -1.1, yaw: 0 } }, {
        kind: 'ai', update: self => {
          const input = { ...rest(self.yaw), lightPressed: !shot };
          shot = true;
          return input;
        },
      });
      for (let i = 0; i < 250; i++) {
        const frame = world.step(1 / 60), hero = frame.fighters[0]!;
        if (hero.activeMove?.slot === slot) {
          duration = hero.activeMove.kinematic.dur;
          latestMoveTime = hero.moveTime;
          if (hero.shield < hero.maxShield && frame.matchStats.hitsTaken > 0) hitDuringCast = true;
        } else if (duration) {
          expect(hero.state).toBe('idle');
          break;
        }
      }
      expect(hitDuringCast).toBe(true);
      expect(latestMoveTime).toBeGreaterThanOrEqual(duration - 0.02);
    } finally {
      world.dispose();
    }
  });
  it('玩家本能只规划普攻与基础移动防御，终结技保留到玩家下令', () => {
    let finish = false;
    const world = manualArena(() => ({ ultimatePressed: finish }));
    const allowed = new Set(['approach','retreat','wait','left','right','guardHeld','lightPressed','evadePressed','evadeRight','evadeBack']);
    for (let i = 0; i < 240; i++) {
      const hero = world.step(1 / 60).fighters[0]!;
      expect(hero.ultimateEnergy).toBe(100);
      if (hero.activeMove) expect(hero.activeMove.slot).toBe('light');
    }
    const forecast = world.getDecisionForecast('hero')!;
    expect(forecast.actions.length).toBeGreaterThan(0);
    expect(forecast.actions.every(a => allowed.has(a.choice))).toBe(true);
    finish = true;
    world.step(1 / 60);
    finish = false;
    let fired = false;
    for (let i = 0; i < 150 && !fired; i++) fired = world.step(1 / 60).fighters[0]!.activeMove?.slot === 'ultimate';
    expect(fired).toBe(true);
  });
  it('两招合力、可替代的两招以及无关第三招得到各自的边际贡献', () => {
    for (const value of [(m: number) => Number((m & 3) === 3), (m: number) => Number((m & 3) !== 0)]) {
      const shares = marginalCredits(3, value);
      expect(shares[0]).toBeCloseTo(0.5);
      expect(shares[1]).toBeCloseTo(0.5);
      expect(shares[2]).toBe(0);
    }
  });

  it('明确指令在承诺段排队；限定机会的同一输入到期撤销', () => {
    for (const expires of [false, true]) {
      let sent = false, queued = false, changed = false, observedLock = false;
      const world = manualArena((self, t) => {
        if (!sent) { sent = true; return { ultimatePressed: true }; }
        if (!queued && self.activeMove?.slot === 'ultimate') {
          queued = true;
          return { weaponSwitchPressed: true, validUntil: expires ? t + 0.03 : undefined };
        }
        // Continuous explicit movement keeps the test independent of subsequent AI choices.
        return { moveX: 0.1 };
      });
      for (let frame = 0; frame < 110; frame++) {
        const self = world.step(1 / 60).fighters[0]!;
        if (queued && self.activeMove?.slot === 'ultimate' && self.moveTime < 0.2) observedLock = true;
        if (self.weaponState.ammoType === 'orange') changed = true;
      }
      expect(queued && observedLock).toBe(true);
      expect(changed).toBe(!expires);
    }
  });

  it('同一实战快照提供多首招预测、接管价值和各自的可响应时间', () => {
    const world = new ArenaWorld();
    for (const [id, team, z] of [['a', 0, -2], ['b', 1, 2]] as const) {
      world.spawnFighter(fighter(id, team, z), new TacticalAIController());
    }
    for (let frame = 0; frame < 80; frame++) world.step(1 / 60);
    const forecast = world.getDecisionForecast('a')!;
    expect(forecast.actions.length).toBeGreaterThan(4);
    expect(forecast.actions.some(a => a.firstEffectSec !== null)).toBe(true);
    for (const a of forecast.actions) {
      expect(a.values).toHaveLength(2);
      expect(a.values.every(Number.isFinite)).toBe(true);
      expect(a.responseRate).toBeGreaterThanOrEqual(0);
      expect(a.responseRate).toBeLessThanOrEqual(1);
    }
    expect(forecast.takeover.now).toBeGreaterThanOrEqual(forecast.takeover.delayed);
  });

  it('同一终结输入：甲的旧招使乙能够击倒目标，删除甲的出手则目标存活', () => {
    function play(opener: boolean) {
      const world = new ArenaWorld();
      let tick = 0;
      for (const [id, team, x, z, beat] of [['a', 0, -0.7, -1.3, 3], ['b', 0, 0.7, -1.3, 64],
        ['c', 1, 0, 0, -1]] as const) {
        world.spawnFighter({ ...fighter(id, team, z), controllerKind: 'player', spawn: { x, z, yaw: 0 } }, {
          kind: 'player',
          update: (self, all) => ({ ...rest(self.yaw), hasAim: true,
            aimYaw: Math.atan2(all[2]!.x - self.x, all[2]!.z - self.z),
            skillPressed: tick === beat && (id !== 'a' || opener) }),
        });
      }
      const authors = new Set<string>();
      for (tick = 0; tick < 240; tick++) {
        for (const flash of world.step(1/60).echoFlashes) authors.add(flash.attackerId);
      }
      return { victory: world.getSnapshots()[2]!.state === 'dead', authors: [...authors] };
    }
    expect(play(true)).toEqual({ victory: true, authors: ['a'] });
    expect(play(false)).toEqual({ victory: false, authors: [] });
  });
});
