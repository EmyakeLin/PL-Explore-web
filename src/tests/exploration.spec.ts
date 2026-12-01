import { describe, it, expect } from 'vitest';
import { CELL, PORT, ExplorationFloor, metres, type ExplorationMode } from '../game/exploration.js';
import { ExpeditionRun } from '../game/expeditionRun.js';
import { DEFAULT_MATCH_PRESET } from '../game/matchPresets.js';
import { ArenaWorld, rest } from '../arena/index.js';
import { getCreatureProfile } from '../arena/creatureKits.js';
import { creatureController } from '../game/creatureController.js';

describe('连续探索楼层', () => {
  it('空洞在路口才生成；回头、远望和重复经过已用接口均不重抽', () => {
    const f = new ExplorationFloor('hollow', 1, 12),
      p = f.frontiers[0]!;
    expect(f.pieces).toHaveLength(1);
    expect(f.residents).toHaveLength(0);
    f.arrive(0, 0);
    f.arrive(0, (p.z + 0.51) * CELL);
    expect(f.pieces).toHaveLength(1);
    f.arrive((p.x + 1.2) * CELL, p.z * CELL);
    expect(f.pieces).toHaveLength(2);
    const count = f.residents.length;
    f.arrive(0, 0);
    f.arrive(0, p.z * CELL);
    expect(f.pieces).toHaveLength(2);
    expect(f.residents).toHaveLength(count);
    for (let u = -2; u <= 2; u++) expect(f.openCell(p.x + u, p.z - 1)).toBe(Math.abs(u) <= PORT / 2);
  });
  it('五层、两种访问顺序与变长拼块均连通，所有事件、敌人和出口都在可走区域', () => {
    for (const mode of ['world', 'hollow'] as ExplorationMode[])
      for (let floor = 1; floor <= 5; floor++)
        for (let seed = 0; seed < 12; seed++) {
          const f = new ExplorationFloor(mode, floor, seed);
          for (let steps = 0; f.frontiers.length && steps < 100; steps++) {
            const p = f.frontiers[seed % 2 ? 0 : f.frontiers.length - 1]!;
            f.arrive(p.x * CELL, p.z * CELL);
          }
          while (f.crossings.length) {
            const p = f.crossings[0]!.a;
            f.arrive(p.x * CELL, p.z * CELL);
          }
          expect(f.frontiers.length).toBe(0);
          expect(f.pieces.length).toBeGreaterThan(10);
          expect(f.pieces.filter((p) => p.kind === 'fork').length).toBeGreaterThan(0);
          expect(new Set(f.pieces.map((p) => p.width + 'x' + p.length)).size).toBeGreaterThan(3);
          const queue = [[0, 0]],
            visited = new Set(['0,0']);
          for (let i = 0; i < queue.length; i++) {
            const [x, z] = queue[i]!;
            for (const [dx, dz] of [
              [0, 1],
              [0, -1],
              [1, 0],
              [-1, 0],
            ] as const) {
              const nx = x! + dx,
                nz = z! + dz,
                id = nx + ',' + nz;
              if (f.openCell(nx, nz) && !visited.has(id)) {
                visited.add(id);
                queue.push([nx, nz]);
              }
            }
          }
          expect(visited.size).toBe(f.cells.size);
          expect(f.markers.filter((m) => m.kind === 'exit')).toHaveLength(1);
          expect(f.markers.filter((m) => m.kind === 'event')).toHaveLength(1);
          expect(f.residents.every((r) => f.at(r.x, r.z))).toBe(true);
          const humanoids = new Map<number, number>();
          for (const r of f.residents.filter(r => r.humanoid)) {
            const tile = f.at(r.x, r.z)!.order;
            humanoids.set(tile, (humanoids.get(tile) ?? 0) + 1);
          }
          expect(Math.max(0, ...humanoids.values())).toBeLessThanOrEqual(2);
        }
  });
  it('普通遭遇混合生物和巡守，相邻地块同时唤醒时也最多出现两名人形', () => {
    const run = new ExpeditionRun('world', 42, DEFAULT_MATCH_PRESET.fighters[0]!, () => ({
      kind: 'player', update: f => rest(f.yaw),
    }));
    try {
      const residents = run.floor.residents;
      const kinds = new Set(residents.map(r => r.humanoid ? 'patrol' : r.weapon));
      const species = ['shale_crawler', 'lantern_moth', 'copper_ram', 'echo_cup', 'prism_newt'];
      expect(kinds).toEqual(new Set(['patrol', ...species]));
      for (const r of residents) { r.x = 1; r.z = 3; }
      run.step(1 / 60);
      const foes = run.world.getSnapshots().slice(1);
      expect(foes.filter(f => !getCreatureProfile(f.weaponId))).toHaveLength(2);
      for (const id of species) {
        const profile = getCreatureProfile(id)!;
        expect(foes.find(f => f.weaponId === id)).toMatchObject({ maxHp: profile.hp, maxShield: 0, maxArmor: profile.armor });
      }
      expect(foes.find(f => f.name === '巡守')).toMatchObject({ maxHp: 100, level: 1 });
      expect(run.world.setWeaponOrder(run.world.getSnapshots()[0]!.id, ['ejector_katana', 'shale_crawler'])).toBe(false);
    } finally {
      run.dispose();
    }
  });
  it('近距离激活浮灯蛾时，它先向外飞，再停下来发射灯粉弹', () => {
    const run = new ExpeditionRun('world', 42, DEFAULT_MATCH_PRESET.fighters[0]!, () => ({
      kind: 'player', update: f => rest(f.yaw),
    }));
    try {
      const moth = run.floor.residents.find(r => r.weapon === 'lantern_moth')!;
      for (const other of run.floor.residents) if (other !== moth) run.floor.defeat(other.id);
      moth.x = 0;
      moth.z = 2;
      let fired = false, distanceAtWindup = 0;
      for (let i = 0; i < 240 && !fired; i++) {
        const frame = run.step(1 / 60);
        const actor = frame.fighters.find(f => f.id === moth.id);
        if (!distanceAtWindup && actor?.activeMove) distanceAtWindup = Math.hypot(actor.x, actor.z);
        fired = frame.projectiles.length > 0;
      }
      expect(distanceAtWindup).toBeGreaterThan(2.3);
      expect(fired).toBe(true);
    } finally {
      run.dispose();
    }
  });
  it.each([
    { species: 'copper_ram', distance: 3.6, moveX: 1, moveZ: 0 },
    { species: 'echo_cup', distance: 2.6, moveX: 0, moveZ: -1 },
    { species: 'prism_newt', distance: 5.6, moveX: 1, moveZ: 0 },
  ])('$species 的第一招命中原地目标，读到前摇后可以走出判定', ({ species, distance, moveX, moveZ }) => {
    for (const respond of [false, true]) {
      const world = new ArenaWorld();
      const [hero, foe] = DEFAULT_MATCH_PRESET.fighters;
      const profile = getCreatureProfile(species)!;
      let started = false, finished = false, fanDirections: number[] = [];
      try {
        world.spawnFighter({ ...hero!, spawn: { x: 0, z: distance, yaw: 0 } }, {
          kind: 'player', update: (self, all) => {
            const cmd = rest(self.yaw);
            if (respond && all[1]?.activeMove) {
              // Stop inside the hollow / in the first gap of the fan, or just outside the charge lane.
              if (self.x < 1) cmd.moveX = moveX;
              if (self.z > 1.05) cmd.moveZ = moveZ;
            }
            return cmd;
          },
        });
        world.spawnFighter({ ...foe!, weaponId: species, spawn: { x: 0, z: 0, yaw: 0 } },
          creatureController(profile, world));
        for (let i = 0; i < 300 && !finished; i++) {
          const frame = world.step(1 / 60);
          const attack = frame.fighters[1]!.activeMove;
          started ||= !!attack;
          if (frame.projectiles.length && !fanDirections.length) {
            fanDirections = frame.projectiles.map(p => Math.atan2(p.vx, p.vz)).sort((a, b) => a - b);
          }
          finished = started && !attack && !frame.projectiles.length;
          if (finished) expect(frame.matchStats.hitsTaken).toBe(respond ? 0 : 1);
        }
        expect(finished).toBe(true);
        if (species === 'prism_newt') {
          expect(fanDirections).toHaveLength(3);
          expect(fanDirections[0]).toBeLessThan(fanDirections[1]!);
          expect(fanDirections[1]).toBeLessThan(fanDirections[2]!);
        }
      } finally {
        world.dispose();
      }
    }
  });
  it('普通巡守即使收到终结技或共鸣技能指令也无法施放', () => {
    const world = new ArenaWorld();
    let attemptFold = false;
    try {
      const [hero, enemy] = DEFAULT_MATCH_PRESET.fighters;
      world.spawnFighter(hero!, { kind: 'player', update: f => rest(f.yaw) });
      world.spawnFighter({ ...enemy!, encounterRole: 'patrol', resonanceSkill: 'res_space_fold_step' }, {
        kind: 'ai', update: f => ({ ...rest(f.yaw), resonancePressed: attemptFold, ultimatePressed: !attemptFold }),
      });
      for (let i = 0; i < 40; i++) {
        attemptFold = i >= 20;
        const frame = world.step(0.05);
        const patrol = frame.fighters[1]!;
        expect(patrol.activeMove).toBeNull();
        expect(patrol.ultimateEnergy).toBe(100);
        expect(patrol.resonanceCharges).toBe(0);
        expect(frame.callouts.some(c => c.text.includes('空间折跃'))).toBe(false);
      }
    } finally {
      world.dispose();
    }
  });
  it.each(['shale_crawler', 'lantern_moth', 'patrol'])('一级弹射刀的两次普通出手无法击倒满状态 %s', id => {
    const world = new ArenaWorld();
    const [hero, enemy] = DEFAULT_MATCH_PRESET.fighters;
    let swings = 0, contacts = 0;
    try {
      world.spawnFighter({ ...hero!, spawn: { x: 0, z: 5, yaw: 0 } }, {
        kind: 'player', update: (self, all) => {
          const dz = all[1]!.z - self.z;
          const input = rest(self.yaw);
          input.hasAim = true;
          input.aimYaw = dz >= 0 ? 0 : Math.PI;
          input.moveZ = Math.abs(dz) > 1.4 ? Math.sign(dz) : 0;
          input.lightPressed = swings < 2 && Math.abs(dz) < 1.65 && self.state !== 'attack';
          if (input.lightPressed) swings++;
          return input;
        },
      });
      world.spawnFighter({ ...enemy!, weaponId: id === 'patrol' ? 'one_handed_sword' : id,
        encounterRole: id === 'patrol' ? 'patrol' : undefined, spawn: { x: 0, z: 6.6, yaw: 0 } }, {
        kind: 'ai', update: self => rest(self.yaw),
      });
      for (let i = 0; i < 240; i++) contacts = world.step(1 / 60).matchStats.hitsLanded;
      const target = world.getSnapshots()[1]!;
      expect(contacts).toBeGreaterThanOrEqual(2);
      expect(target.hp).toBeGreaterThan(0);
      expect(target.hp).toBeLessThan(target.maxHp);
    } finally {
      world.dispose();
    }
  });
  it('第五层鸣钟后，守擂者在实际交战中施放共鸣技和武器终结技', () => {
    const run = new ExpeditionRun('world', 42, DEFAULT_MATCH_PRESET.fighters[0]!, () => ({
      kind: 'player', update: f => rest(f.yaw),
    }));
    try {
      for (let floor = 1; floor < 5; floor++) {
        const exit = metres(run.floor.markers.find(marker => marker.kind === 'exit')!);
        run.world.warpTraveller(exit.x, exit.z);
        run.interact();
        expect(run.floor.floor).toBe(floor + 1);
      }
      const bell = metres(run.floor.markers.find(marker => marker.kind === 'event')!);
      for (const resident of run.floor.residents) {
        if (!resident.champion) run.floor.defeat(resident.id);
      }
      run.world.setHpLocked(true);
      run.world.warpTraveller(bell.x, bell.z);
      run.step(0.05);
      expect(run.world.getSnapshots()).toHaveLength(1);
      run.interact();
      let sawFold = false, sawFinisher = false;
      for (let i = 0; i < 600 && !(sawFold && sawFinisher); i++) {
        const frame = run.step(0.05);
        sawFold ||= frame.callouts.some(c => c.text.includes('空间折跃')) &&
          frame.fighters.some(f => f.name === '守擂者' && f.resonanceCharges === 0);
        sawFinisher ||= frame.fighters.some(f => f.name === '守擂者' && f.activeMove?.slot === 'ultimate');
      }
      expect({ sawFold, sawFinisher }).toEqual({ sawFold: true, sawFinisher: true });
    } finally {
      run.dispose();
    }
  });
  it('各层事件实际改变补给、可走格、交付、位置与第五层的撤离条件', () => {
    const floors = [1, 2, 3, 4, 5].map((n) => new ExplorationFloor('world', n, 3));
    const event = (f: ExplorationFloor) => f.markers.find((m) => m.kind === 'event')!;
    const exit = (f: ExplorationFloor) => f.markers.find((m) => m.kind === 'exit')!;
    const [one, two, three, four, five] = floors as [
      ExplorationFloor,
      ExplorationFloor,
      ExplorationFloor,
      ExplorationFloor,
      ExplorationFloor,
    ];
    expect(one.interact(event(one))).toBe('heal');
    expect(one.interact(event(one))).toBe('none');
    const before = two.cells.size;
    two.interact(event(two));
    expect(two.cells.size - before).toBe(3);
    three.interact(event(three));
    expect(three.interact(exit(three))).toBe('heal');
    expect(three.interact(exit(three))).toBe('descend');
    const other = four.markers.find((m) => m.kind === 'return')!;
    expect(four.interact(other)).toBe('none');
    expect(four.interact(event(four))).toBe('warp');
    expect(four.warpTo).toEqual(metres(other));
    expect(four.interact(other)).toBe('warp');
    expect(four.warpTo).toEqual(metres(event(four)));
    expect(five.interact(exit(five))).toBe('none');
    five.interact(event(five));
    const wardens = five.residents.filter((r) => r.champion);
    expect(wardens).toHaveLength(2);
    five.defeat(wardens[0]!.id);
    expect(five.interact(exit(five))).toBe('none');
    five.defeat(wardens[1]!.id);
    expect(five.interact(exit(five))).toBe('complete');
  });
  it('沿真实运动穿过空洞入口；空场持续推演，侧墙阻挡奔跑，无须清敌即可换层', () => {
    let dx = 0,
      dz = -1;
    const run = new ExpeditionRun('hollow', 42, DEFAULT_MATCH_PRESET.fighters[0]!, () => ({
      kind: 'player',
      update: (f) => ({ ...rest(f.yaw), moveX: dx, moveZ: dz }),
    }));
    try {
      dx = 1;
      dz = 0;
      for (let i = 0; i < 180; i++) run.step(1 / 60);
      expect(run.floor.pieces.length).toBe(1);
      expect(run.world.getSnapshots()[0]!.x).toBeGreaterThan(6);
      expect(run.world.getSnapshots()[0]!.x).toBeLessThan(2.5 * CELL);
      run.world.warpTraveller(0, 0);
      dx = 0;
      dz = -1;
      for (let i = 0; i < 140 && run.floor.pieces.length === 1; i++)
        expect(run.step(1 / 60).winnerTeam).toBeNull();
      expect(run.floor.pieces.length).toBe(2);
      while (run.floor.frontiers.some((p) => p.main)) {
        const p = run.floor.frontiers.find((p) => p.main)!;
        run.floor.arrive(p.x * CELL, p.z * CELL);
      }
      const end = metres(run.floor.markers.find((m) => m.kind === 'exit')!);
      const initial = run.world.getSnapshots()[0]!;
      run.world.restoreTraveller({ ...initial, hp: 37, armor: 2, scars: 4, tearRemaining: 3.5 });
      run.world.warpTraveller(end.x, end.z);
      run.interact();
      expect(run.floor.floor).toBe(2);
      expect(run.floor.pieces.length).toBe(1);
      expect(run.world.getSnapshots()[0]!.hp).toBe(37);
      expect(run.world.getSnapshots()[0]).toMatchObject({ armor: 2, scars: 4, tearRemaining: 3.5 });
    } finally {
      run.dispose();
    }
  });
});
