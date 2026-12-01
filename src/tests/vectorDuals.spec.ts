import { describe, expect, it } from 'vitest';
import { ArenaWorld, listWeaponKits, rest, type FighterInput } from '../arena/index.js';
import { idle } from '../weapons/vector_duals/basicTracks.js';
import { Matrix4 } from 'three';

function setup(energy = 100, useInstinct = false) {
  const world = new ArenaWorld(15);
  let input = rest(0);
  world.spawnFighter({ id: 'owner', team: 0, name: '持剑者', level: 1, weaponId: 'vector_duals',
    controllerKind: 'player', spawn: { x: 0, z: 0, yaw: 0 }, teamColorHex: '#fff' },
    { kind: 'player', useInstinct, update: () => input });
  world.spawnFighter({ id: 'observer', team: 1, name: '陪练', level: 1, weaponId: 'rapier',
    controllerKind: 'ai', spawn: { x: 9, z: 0, yaw: 0 }, teamColorHex: '#aaa' },
    { kind: 'ai', update: () => rest(0) });
  const snap = () => world.getSnapshots()[0]!;
  world.restoreTraveller({ ...snap(), ultimateEnergy: energy });
  function step(command: Partial<FighterInput> = {}) {
    input = { ...rest(0), holdInstinct: useInstinct, ...command };
    return world.step(1 / 60).fighters[0]!;
  }
  function until(condition: (s: ReturnType<typeof snap>) => boolean) {
    for (let i = 0; i < 500; i++) {
      const s = step();
      if (condition(s)) return s;
    }
    throw Error('missing transition: ' + JSON.stringify([snap().state, snap().activeMove?.id, snap().weaponState]));
  }
  function pin() {
    expect(step({ specialPressed: true }).activeMove?.id).toBe('vd_throw');
    return until(s => s.state === 'idle' && s.specialCd === 0 && s.weaponState.offhandPhase === 'pinned');
  }
  return { world, snap, step, until, pin };
}

describe('苍风矢量双刃实战输入', () => {
  it('每隔 0.42 秒点一次普攻可打完四段；第四段起手即可预输入十字斩', () => {
    const { step } = setup();
    const ids: string[] = [];
    let last = '';
    for (let frame = 0; frame < 110; frame++) {
      const id = step({ lightPressed: [0, 25, 50, 75].includes(frame), specialPressed: frame === 89 }).activeMove?.id;
      if (id && id !== last) ids.push(id);
      last = id ?? '';
    }
    expect(ids).toEqual(['vd_dual1', 'vd_dual2', 'vd_dual3', 'vd_dual4', 'vd_cross']);
  });

  it('响应延迟期间连续点按不会一直推迟出手，窗口末尾下达的连段指令也能兑现', () => {
    const { snap, step } = setup(100, true);
    for (let frame = 0; frame < 12; frame++) step({ lightPressed: true });
    expect(snap().activeMove?.id).toBe('vd_dual1');
    const late = setup(100, true);
    late.step({ lightPressed: true });
    late.until(f => f.activeMove?.id === 'vd_dual1' && f.moveTime >= .65);
    late.step({ lightPressed: true });
    expect(late.until(f => f.activeMove?.id === 'vd_dual2').activeMove?.id).toBe('vd_dual2');
  });

  it('后摇可以横移，晚接并改变瞄准时，两把剑从当前的实际姿态继续', () => {
    const a = setup(), b = setup();
    for (const bout of [a, b]) {
      bout.step({ lightPressed: true });
      bout.until(f => f.moveTime >= .25);
      for (let i = 0; i < 10; i++) bout.step({ moveX: 1 });
      expect(bout.snap().x).toBeGreaterThan(.25);
    }
    const next = a.step({ lightPressed: true, hasAim: true, aimYaw: .7 });
    const outgoing = b.step();
    expect(next.activeMove?.id).toBe('vd_dual2');
    for (const blade of ['bladeMatrix', 'sheathMatrix'] as const) {
      const before = outgoing.kinematicFrame[blade].elements;
      const after = new Matrix4().makeRotationY(next.yaw).multiply(next.kinematicFrame[blade]).elements;
      for (let i = 0; i < 16; i++) expect(after[i]).toBeCloseTo(before[i]!, 5);
    }
  });
  it('双持、单持与接剑后的静止主剑都对齐原稿握柄和刃向', () => {
    const { snap, step, until, pin } = setup();
    const expectMainStance = (fighter: ReturnType<typeof snap>) => {
      const actual = fighter.kinematicFrame.bladeMatrix.elements;
      for (const [i, expected] of idle.rM.entries()) expect(actual[i]).toBeCloseTo(expected, 5);
    };
    expectMainStance(snap());
    step({ lightPressed: true });
    expectMainStance(until(f => f.state === 'idle'));
    expectMainStance(pin());
    step({ ultimatePressed: true });
    expectMainStance(until(f => f.state === 'idle' && f.weaponState.offhandPhase === 'held'));
  });

  it('能作为首发武器，并保留四段连击的窗口内特攻派生', () => {
    expect(listWeaponKits().filter(k => k.weaponId === 'vector_duals')).toHaveLength(1);
    const { step, until } = setup();
    for (let beat = 1; beat <= 4; beat++) {
      expect(step({ lightPressed: true }).activeMove?.id).toBe('vd_dual' + beat);
      until(s => !!s.activeMove && s.moveTime >= s.activeMove.comboCancelAt);
    }
    expect(step({ specialPressed: true }).activeMove?.id).toBe('vd_cross');
  });

  it.each([0, 50, 100])('单持 E 和右键产生完全相同的指令轨迹，初始能量 %i', energy => {
    const e = setup(energy), rmb = setup(energy);
    for (const bout of [e, rmb]) {
      const pinned = bout.pin();
      bout.world.restoreTraveller({ ...pinned, ultimateEnergy: energy });
      expect(bout.snap().ultimateEnergy).toBe(energy);
    }
    const byE = e.step({ ultimatePressed: true });
    const byRmb = rmb.step({ specialPressed: true });
    expect(byE.activeMove?.id).toBe('vd_recall');
    expect(byE.ultimateEnergy).toBe(byRmb.ultimateEnergy);
    for (let i = 0; i < 150; i++) {
      const a = e.step(), b = rmb.step();
      expect([a.activeMove?.id, a.weaponState.offhandPhase, a.ultimateEnergy, a.specialCd])
        .toEqual([b.activeMove?.id, b.weaponState.offhandPhase, b.ultimateEnergy, b.specialCd]);
      expect(a.activeMove?.id).not.toBe('vd_ultimate');
    }
    expect(e.snap().weaponState.offhandDeployed).toBe(false);
    if (energy === 100) {
      expect(e.snap().ultimateEnergy).toBe(100);
      expect(e.step({ ultimatePressed: true })).toMatchObject({ activeMove: { id: 'vd_ultimate' }, ultimateEnergy: 0 });
    }
  });

  it('接柄前再次按 E，只能排队召回；恢复双持时消去已失效的召回', () => {
    const { step, until, pin, snap } = setup();
    pin();
    step({ ultimatePressed: true });
    until(s => s.activeMove?.id === 'vd_recall' && s.moveTime >= .30);
    step({ ultimatePressed: true });
    for (let i = 0; i < 120; i++) {
      const s = step();
      expect(s.ultimateEnergy).toBe(100);
      expect(s.activeMove?.id).not.toBe('vd_ultimate');
      expect(s.activeMove?.id).not.toBe('vd_throw');
    }
    expect(snap().weaponState.offhandPhase).toBe('held');
  });

  it('切走再切回保留原地锚点，换层后从新地图的双持状态开始', () => {
    const { step, pin, snap, world } = setup();
    const p = pin().weaponState;
    expect(world.setWeaponOrder('owner', ['vector_duals', 'rapier'])).toBe(true);
    const stowed = step({ cycleWeaponPressed: true });
    expect(stowed.weaponId).toBe('rapier');
    expect(stowed.stowedWeaponStates?.vector_duals).toMatchObject({ offhandX: p.offhandX, offhandZ: p.offhandZ });
    expect(step({ cycleWeaponPressed: true }).weaponState.offhandPhase).toBe('pinned');
    world.restoreTraveller(snap(), true);
    expect(snap().weaponState).toMatchObject({ offhandDeployed: false, offhandPhase: 'held' });
  });

  it.each([[6.98, 7.02, 'vd_catch'], [7.02, 6.98, 'vd_overload']] as const)(
    '在 %.2f 米提前按 Q，跨到 %.2f 米仍执行 %s', (from, to, expected) => {
      const {world, pin, step, until} = setup();
      const {offhandX, offhandZ} = pin().weaponState;
      const place = (range: number) => world.warpTraveller(Number(offhandX), Number(offhandZ) - range);
      place(from);
      step({lightPressed: true});
      expect(step({skillPressed: true}).pendingCommand).toBe('skill');
      place(to);
      expect(until(f => f.activeMove?.slot === 'skill').activeMove?.id).toBe(expected);
    });

  it('接柄到开放衔接期间连点 E 保留能量，开放后新按一次立即出终结技', () => {
    const {pin, step, until} = setup();
    pin();
    step({ultimatePressed: true});
    until(f => f.activeMove?.id === 'vd_recall' && !f.weaponState.offhandDeployed);
    const repeated = step({ultimatePressed: true});
    expect(repeated.pendingCommand).toBeUndefined();
    const ready = until(f => f.moveTime >= .48);
    expect(ready.ultimateEnergy).toBe(100);
    expect(step({ultimatePressed: true}).activeMove?.id).toBe('vd_ultimate');
  });

  it('用人物到静止副剑的实际距离决定 Q 分支', () => {
    for (const [range, id] of [[6.8, 'vd_catch'], [7, 'vd_catch'], [7.01, 'vd_overload']] as const) {
      const { world, step, until, pin } = setup();
      const p = pin().weaponState;
      const ax = Number(p.offhandX), az = Number(p.offhandZ);
      world.warpTraveller(ax, az - range);
      expect(step({ skillPressed: true }).activeMove?.id).toBe(id);
      const end = until(s => s.state === 'idle');
      expect(end.weaponState.offhandDeployed).toBe(id === 'vd_overload');
      if (id === 'vd_overload') expect(end.weaponState.offhandZ).toBe(az);
    }
  });

  it('侧喷守备移出原位并从制动结束后开始回能', () => {
    const { step, until } = setup();
    const opening = step({ defensePressed: true });
    expect(opening).toMatchObject({ state: 'evade', defenseEnergy: 0, invulnTimer: 0 });
    const sliding = until(s => s.stateTime > .32);
    expect(sliding.invulnTimer).toBeGreaterThan(0);
    expect(sliding.x).toBeLessThan(-.5);
    const braking = until(s => s.stateTime > .70);
    expect(braking).toMatchObject({ defenseEnergy: 0, invulnTimer: 0 });
    const end = until(s => s.state === 'idle');
    expect(end.x).toBeLessThan(-1.5);
    expect(step().defenseEnergy).toBeGreaterThan(0);
  });
});
