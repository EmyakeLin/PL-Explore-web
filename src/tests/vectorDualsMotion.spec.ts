import { describe, expect, it } from 'vitest';
import { ArenaWorld, type FighterInput } from '../arena/index.js';
import type { CombatTerrain } from '../arena/arenaWorld.js';
import { rest } from '../arena/aiController.js';
import { VECTOR_MOVES } from '../weapons/vector_duals/moveset.js';

function sparring(partners: { x: number; z: number }[], terrain?: CombatTerrain) {
  const world = new ArenaWorld(24, terrain);
  let input = rest(0);
  for (const [i, spawn] of [{ x: 0, z: 0 }, ...partners].entries()) {
    const kind = i ? 'ai' : 'player', yaw = i ? Math.PI : 0;
    world.spawnFighter({
      id: String(i), name: String(i), team: i ? 1 : 0, weaponId: i ? 'ejector_katana' : 'vector_duals',
      level: 1, controllerKind: kind, spawn: { ...spawn, yaw }, teamColorHex: '#fff',
    }, { kind, update: () => i ? rest(yaw) : input });
  }
  world.setHpLocked(true);
  return {
    world,
    step(command: Partial<FighterInput> = {}) {
      input = { ...rest(0), ...command };
      return world.step(1 / 60);
    },
  };
}

describe('苍风矢量双刃的实际战场轨迹', () => {
  it('双持 Q 露出正面挥刀，观察分支能推出命中，实际转向前不结算这一刀', () => {
    const bout = sparring([{x: 0, z: 2.05}]);
    const opening = VECTOR_MOVES.flank.apparentOpening!;
    for (const t of [0, .095, opening.until - .005]) {
      const actual = VECTOR_MOVES.flank.kinematic.evalFrame(t), seen = opening.move.kinematic.evalFrame(t);
      expect(actual.bladeMatrix.elements).toEqual(seen.bladeMatrix.elements);
      expect(actual.rootPos).toEqual(seen.rootPos);
    }
    let frame = bout.step({skillPressed: true, hasAim: true, aimYaw: 0});
    while (frame.fighters[0]!.moveTime < .245) frame = bout.step();
    const prediction = bout.world['observedWorld'](1);
    expect(prediction.getSnapshots()[0]!.activeMove).toBe(opening.move);
    const initialShield = prediction.getSnapshots()[1]!.shield;
    for (let i = 0; i < 44; i++) prediction['advanceCombat']([rest(0), rest(Math.PI)], 1 / 120);
    expect([...prediction['fighters'][0]!.hitRegistry.values()].some(ids => ids.has('1'))).toBe(true);
    while (frame.fighters[0]!.moveTime < .55) frame = bout.step();
    expect(frame.matchStats.hitsLanded).toBe(0);
    expect(frame.fighters[1]!.shield).toBe(initialShield);
    expect(bout.world['observedWorld'](1).getSnapshots()[0]!.activeMove).toBe(VECTOR_MOVES.flank);
    const strikes = new Set<number>();
    for (let i = 0; i < 70; i++) {
      frame = bout.step();
      for (const pulse of frame.pulses) if (pulse.kind === 'vector_hit' || pulse.kind === 'guard_spark') strikes.add(pulse.id);
    }
    expect(strikes.size).toBeGreaterThan(0);
  });
  it('出招时间轴只产生动作本身的特效，命中窗口也不会在假人位置播放爆点', () => {
    const samples = [
      ['dual1', .13], ['loop1', .25], ['dual2', .07], ['dual3', .35], ['dual4', .18],
      ['single1', .16], ['single2', .10], ['cross', .39], ['recall', .265],
      ['flank', .83], ['catch', .64], ['overload', .90], ['ultimate', .70],
      ['ultimate', 1.32],
    ] as const;
    for (const [name, time] of samples) {
      const frame = VECTOR_MOVES[name].kinematic.evalFrame(time);
      expect(frame.smashSpikes, name).toBeUndefined();
      expect(frame.straightBladeScar, name).toBeUndefined();
      expect(frame.celStarGlints, name).toEqual([]);
      expect(frame.impactShock, name).toBeUndefined();
      if (name === 'ultimate' && time === .70) {
        // The diving blade still vents at its apex, above the opponent.
        expect(frame.celGroundRings).toHaveLength(1);
        expect(frame.celGroundRings![0]!.center.y).toBeGreaterThan(2);
      } else expect(frame.celGroundRings, name).toEqual([]);
    }
    expect(VECTOR_MOVES.dual1.kinematic.evalFrame(.13).vectorJets?.right.length).toBeGreaterThan(0);
    expect(VECTOR_MOVES.throw.kinematic.evalFrame(.29).smashSpikes).toBeDefined();
  });

  it('双刺同帧结算，副剑独立横斩命中才沿切线出特效，远处可整招落空', () => {
    for (const distance of [2.2, 20]) {
      const bout = sparring([{ x: 0, z: distance }]);
      let previous = 0;
      const changes: number[] = [], cuts = new Set<number>(), impacts = new Set<number>();
      for (let i = 0; i < 180; i++) {
        const frame = bout.step(i ? {} : { ultimatePressed: true, hasAim: true, aimYaw: 0 });
        const count = frame.matchStats.hitsLanded;
        if (count > previous) changes.push(count - previous);
        previous = count;
        for (const pulse of frame.pulses) if (pulse.kind === 'vector_hit') impacts.add(pulse.id);
        for (const pulse of frame.pulses) if (pulse.kind === 'vector_cleave') {
          cuts.add(pulse.id);
          expect(Number.isFinite(pulse.tangentYaw)).toBe(true);
        }
      }
      expect(changes).toEqual(distance < 3 ? [2, 1] : []);
      expect(impacts.size).toBe(previous);
      expect(cuts.size).toBe(distance < 3 ? 1 : 0);
    }
  });

  it('开场与第四段回接的第一刀，在有效刃窗内分别推进 1.0 和 1.6 米', () => {
    for (const [move, distance] of [[VECTOR_MOVES.dual1, 1], [VECTOR_MOVES.loop1, 1.6]] as const) {
      const strikeEnd = move.kinematic.hitWindows[0]!.tEnd;
      expect(move.kinematic.evalFrame(0).rootPos.z).toBeCloseTo(0);
      expect(move.kinematic.evalFrame(strikeEnd).rootPos.z).toBeCloseTo(distance, 5);
      expect(move.kinematic.evalFrame(move.kinematic.dur).rootPos.z).toBeCloseTo(distance, 5);
    }
    const bout = sparring([{x: 0, z: 2.05}]);
    let frame = bout.step({lightPressed: true, hasAim: true, aimYaw: 0});
    const contacts = new Set<number>();
    for (let i = 0; i < 65; i++) {
      frame = bout.step();
      for (const p of frame.pulses) if (p.kind === 'vector_hit' || p.kind === 'guard_spark') contacts.add(p.id);
    }
    expect(contacts.size).toBe(1);
  });

  it.each(['catch', 'ultimate'])('%s 根据目标分段移位后的真实位置命中', variant => {
    const world = new ArenaWorld(24);
    let input = rest(0);
    for (const [id, x, z] of [['target', 0, 4], ['caster', 0, 0]] as const) {
      world.spawnFighter({ id, name: id, team: id === 'caster' ? 0 : 1, level: 1,
        weaponId: id === 'caster' ? 'vector_duals' : 'rapier', controllerKind: 'player',
        spawn: {x, z, yaw: id === 'caster' ? 0 : Math.PI}, teamColorHex: '#fff' },
        {kind: 'player', update: () => id === 'caster' ? input : rest(Math.PI)});
    }
    world.setHpLocked(true);
    const tick = (cmd: Partial<FighterInput> = {}) => { input = {...rest(0), ...cmd}; return world.step(1/120); };
    if (variant === 'catch') {
      tick({specialPressed: true, groundAim: {x: 1.4, z: 2.2}});
      for (let i=0; i<120; i++) tick();
    }
    let frame = tick(variant === 'catch' ? {skillPressed: true} : {ultimatePressed: true});
    expect(frame.fighters[1]!.activeMove?.id).toBe('vd_' + variant);
    let repositioned = false, redirected = false;
    const contactX: number[] = [], seen = new Set<number>();
    for (let i=0; i<330; i++) {
      const t = frame.fighters[1]!.moveTime;
      if (!repositioned && t > .21) { world.warpTraveller(2.2, 3.8); repositioned = true; }
      if (!redirected && t > (variant === 'catch' ? .36 : .79)) {
        world.warpTraveller(variant === 'catch' ? 2.9 : -1.8, 3.5); redirected = true;
      }
      frame = tick();
      for (const p of frame.pulses) if (p.kind === 'vector_hit' && !seen.has(p.id)) {
        seen.add(p.id); contactX.push(p.pos.x);
      }
    }
    expect(repositioned && redirected).toBe(true);
    if (variant === 'catch') {
      expect(contactX).toHaveLength(2);
      expect(frame.fighters[1]!.weaponState.vdTargetX).toBeCloseTo(2.2, 1);
      const board = frame.fighters[1]!.weaponState;
      const dx = Number(board.vdTargetX) - 1.4, dz = Number(board.vdTargetZ) - 2.2;
      const heading = Math.atan2(dx, dz);
      expect(board.vdDriveYaw).toBeCloseTo(heading, 2);
      const stopX = 1.4 + 1.035 * Math.sin(heading), stopZ = 2.2 + 1.035 * Math.cos(heading);
      expect(frame.fighters[1]!.weaponState.vdCutYaw).toBeCloseTo(Math.atan2(2.9 - stopX, 3.5 - stopZ), 1);
      expect(contactX.every(x => Math.abs(x - 2.9) < .65)).toBe(true);
    }
    else {
      expect(contactX.filter(x => x > 1.6)).toHaveLength(2);
      expect(contactX.filter(x => x < -1.2)).toHaveLength(1);
    }
  });

  it('转身后召回仍从真实锚点贯穿返程路线上的两名目标', () => {
    const bout = sparring([{ x: 0, z: 1.8 }, { x: 0, z: 3.2 }, { x: 3, z: 1.8 }]);
    let frame = bout.step({ specialPressed: true, groundAim: { x: 0, z: 5.5 }, hasAim: true, aimYaw: 0 });
    for (let i = 0; i < 105; i++) frame = bout.step();
    const before = frame.fighters.map(f => f.shield);
    const landed = frame.matchStats.hitsLanded;
    frame = bout.step({ specialPressed: true, hasAim: true, aimYaw: Math.PI / 2 });
    expect(frame.fighters[0]!.activeMove?.id).toBe('vd_recall');
    for (let i = 0; i < 110; i++) frame = bout.step();
    expect(frame.matchStats.hitsLanded - landed).toBe(2);
    expect(frame.fighters[1]!.shield).toBeLessThan(before[1]!);
    expect(frame.fighters[2]!.shield).toBeLessThan(before[2]!);
    expect(frame.fighters[3]!.shield).toBe(before[3]);
    expect(frame.fighters[0]!.weaponState.offhandDeployed).toBe(false);
  });

  it('拾剑冲刺遇到两名射手时只闪第一击，第二击扣盾并继续冲刺', () => {
    const world = new ArenaWorld(20);
    let command: Partial<FighterInput> = {}, shoot = false;
    for (const [id,z] of [['owner',0], ['first',-2], ['second',-3.3]] as const) {
      const owner = id === 'owner', kind = owner ? 'player' : 'ai';
      world.spawnFighter({id, name:id, level:1, team:owner?0:1, weaponId:owner?'vector_duals':'pistol',
        spawn:{x:0,z,yaw:0}, controllerKind:kind, teamColorHex:'#fff'},
        {kind, update:()=>({...rest(0), ...(owner ? command : {lightPressed:shoot, hasAim:true, aimYaw:0})})});
    }
    command = {specialPressed:true, groundAim:{x:0,z:1.5}};
    world.step(1/120);
    command = {};
    for (let i=0;i<140;i++) world.step(1/120);
    let landedDuringDash = false;
    for (let i=0;i<160;i++) {
      command = i === 0 ? {skillPressed:true, targetId:'first'} : {};
      shoot = i === 0;
      const frame = world.step(1/120), caster = frame.fighters[0]!;
      if (frame.matchStats.hitsTaken && caster.moveTime < .33) {
        expect(caster.activeMove?.id).toBe('vd_catch');
        expect(caster.weaponState.vdDashEvaded).toBe(true);
        expect(caster.shield).toBeLessThan(caster.maxShield);
        expect(frame.matchStats.hitsTaken).toBe(1);
        landedDuringDash = true;
      }
    }
    expect(landedDuringDash).toBe(true);
  });

  it.each([0, 2])('剑在 x=%s 时，接剑后的第一步和刹车都沿剑到敌人的直线', x => {
    const bout = sparring([{ x: 0, z: 2.2 }]);
    const anchor = { x, z: x ? 1.4 : 4.8 };
    bout.step({ specialPressed: true, groundAim: anchor, hasAim: true, aimYaw: Math.atan2(anchor.x, anchor.z) });
    for (let i = 0; i < 75; i++) bout.step();
    let frame = bout.step({ skillPressed: true, targetId: '1', hasAim: true, aimYaw: 0 });
    expect(frame.fighters[0]!.activeMove?.id).toBe('vd_catch');
    let closest = Infinity;
    let driveFrames = 0;
    const contacts = new Set<number>();
    for (let i = 0; i < 150; i++) {
      frame = bout.step();
      const user = frame.fighters[0]!;
      closest = Math.min(closest, Math.hypot(user.x - anchor.x, user.z - anchor.z));
      if (user.activeMove && user.moveTime >= .33 && user.moveTime <= .49) {
        const dx = Number(user.weaponState.vdTargetX) - anchor.x, dz = Number(user.weaponState.vdTargetZ) - anchor.z;
        const dir = Math.atan2(dx, dz);
        const drive = Math.min(1, (user.moveTime - .33) / .07);
        const brake = Math.max(0, (user.moveTime - .40) / .09);
        const distance = .63 * drive + .405 * brake * (2 - brake);
        expect(user.x).toBeCloseTo(anchor.x + Math.sin(dir) * distance, 2);
        expect(user.z).toBeCloseTo(anchor.z + Math.cos(dir) * distance, 2);
        driveFrames++;
      }
      if (user.activeMove && user.moveTime >= .53) {
        for (const p of frame.pulses) if (p.kind === 'vector_hit' && p.age < .04) contacts.add(p.id);
      }
    }
    expect(closest).toBeLessThan(.25);
    const user = frame.fighters[0]!;
    expect(driveFrames).toBeGreaterThan(5);
    expect(contacts.size).toBeGreaterThan(0);
    if (!x) {
      expect(user.z).toBeGreaterThan(2.75);
      expect(Math.cos(user.yaw)).toBeLessThan(-.7);
    } else {
      expect(user.x).toBeLessThan(anchor.x);
    }
    expect(user.weaponState.offhandDeployed).toBe(false);
  });

  it('拾剑沿途轻刺不顿住进攻者，双刃的实际接触合为一次重音', () => {
    const bout = sparring([{x: 0, z: 2.2}]);
    bout.step({specialPressed: true, groundAim: {x: 0, z: 4.8}});
    for (let i = 0; i < 90; i++) bout.step();
    bout.step({skillPressed: true});
    const sounds: string[] = [];
    for (let i = 0; i < 160; i++) {
      const frame = bout.step();
      for (const p of frame.pulses) if (p.age === 0 && p.sound) {
        sounds.push(p.sound);
        if (p.sound === 'graze') expect(frame.fighters[0]!.hitstopTimer).toBe(0);
      }
    }
    expect(sounds).toEqual(['graze', 'twin_cut']);
  });

  it('近锚 Q 刹车后跨步有上限，远敌能脱离，墙会截断位移', () => {
    const wallZ = 3;
    const wall: CombatTerrain = {
      nextStep: (_ax, _az, x, z) => ({ x, z }),
      lineOpen: (_ax, az, _bx, bz) => (az <= wallZ) === (bz <= wallZ),
      clamp(x, z, radius) {
        const before = z <= wallZ;
        const actual = before ? Math.min(z, wallZ - radius) : Math.max(z, wallZ + radius);
        return { x, z: actual, wallDist: Math.abs(actual - wallZ) - radius, hitWall: actual !== z,
          wallNx: 0, wallNz: before ? -1 : 1 };
      },
    };
    for (const terrain of [undefined, wall]) {
      const bout = sparring([{ x: 0, z: 6 }], terrain);
      const anchor = { x: 1, z: 1.5 };
      bout.step({ specialPressed: true, groundAim: anchor, hasAim: true, aimYaw: Math.atan2(anchor.x, anchor.z) });
      for (let i = 0; i < 72; i++) bout.step();
      let frame = bout.step({ skillPressed: true, targetId: '1' });
      expect(frame.fighters[0]!.activeMove?.id).toBe('vd_catch');
      for (let i = 0; i < 135; i++) frame = bout.step();
      if (terrain) {
        expect(frame.fighters[0]!.x).toBeCloseTo(anchor.x);
        expect(frame.fighters[0]!.z).toBeCloseTo(anchor.z);
        expect(frame.matchStats.hitsLanded).toBe(0);
      } else {
        const targetYaw = Math.atan2(-1, 4.5);
        const stopX = 1 + 1.035 * Math.sin(targetYaw), stopZ = 1.5 + 1.035 * Math.cos(targetYaw);
        expect(Math.hypot(frame.fighters[0]!.x - stopX, frame.fighters[0]!.z - stopZ)).toBeCloseTo(.42);
        expect(frame.matchStats.hitsLanded).toBe(0);
      }
    }
  });
});
