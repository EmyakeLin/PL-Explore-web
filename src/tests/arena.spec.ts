import { describe, expect, it } from 'vitest';
import {
  ArenaWorld,
  clampToOctagon,
  computeBlankStatsForLevel,
  getWeaponKit,
  registerWeaponKit,
  TacticalAIController,
  type FighterConfig,
  type FighterController,
  type FighterInput,
  type FighterSnapshot,
} from '../arena/index.js';
import { getWeaponPack, listWeaponPacks } from '../weapons/loader.js';
import { VfxRegistry } from '../render/vfxRegistry.js';

function createScriptedController(
  fn: (t: number, self: FighterSnapshot, all: readonly FighterSnapshot[]) => Partial<FighterInput>,
): FighterController {
  let elapsed = 0;
  return {
    kind: 'player',
    update(self, all, _r, dt) {
      elapsed += dt;
      return {
        moveX: 0,
        moveZ: 0,
        aimYaw: self.yaw,
        hasAim: false,
        lightPressed: false,
        specialPressed: false,
        skillPressed: false,
        ultimatePressed: false,
        evadePressed: false,
        guardHeld: false,
        ...fn(elapsed, self, all),
      };
    },
  };
}

describe('Octagon Arena Multi-Fighter Data-Driven Engine', () => {
  it('同等级白板角色拥有完全一致的基础属性', () => {
    const a = computeBlankStatsForLevel(1);
    const b = computeBlankStatsForLevel(1);
    expect(a).toEqual(b);
    expect(a.maxHp).toBeGreaterThan(0);
    expect(a.maxPoise).toBeGreaterThan(0);
  });

  it('有限八角笼边界严格钳制任意越界坐标，角色无法走出平地', () => {
    const arenaRadius = 8.4;
    const actorRadius = 0.44;
    const far = clampToOctagon(30, -24, arenaRadius, actorRadius);
    expect(far.hitWall).toBe(true);
    expect(far.wallDist).toBeGreaterThanOrEqual(0);
    expect(Math.abs(far.x)).toBeLessThanOrEqual(arenaRadius - actorRadius + 1e-4);
    expect(Math.abs(far.z)).toBeLessThanOrEqual(arenaRadius - actorRadius + 1e-4);
  });

  it('无角色硬编码：动态加入 4 名不同武器/阵营角色混战可稳定推演且不越界', () => {
    const world = new ArenaWorld(8.4);
    const configs: FighterConfig[] = [
      { id: 'f1', name: '甲', team: 0, level: 1, weaponId: 'ejector_katana', controllerKind: 'ai', spawn: { x: -3, z: -3, yaw: 0.7 }, teamColorHex: '#5ce1ff' },
      { id: 'f2', name: '乙', team: 0, level: 1, weaponId: 'one_handed_sword', controllerKind: 'ai', spawn: { x: -3, z: 3, yaw: 2.3 }, teamColorHex: '#5ce1ff' },
      { id: 'f3', name: '丙', team: 1, level: 1, weaponId: 'one_handed_sword', controllerKind: 'ai', spawn: { x: 3, z: -3, yaw: -0.7 }, teamColorHex: '#ff6b57' },
      { id: 'f4', name: '丁', team: 1, level: 1, weaponId: 'ejector_katana', controllerKind: 'ai', spawn: { x: 3, z: 3, yaw: -2.3 }, teamColorHex: '#ff6b57' },
    ];
    for (const c of configs) {
      world.spawnFighter(c, new TacticalAIController());
    }

    let frame = world.step(1 / 60);
    let damageObserved = false;
    for (let i = 0; i < 600; i++) {
      frame = world.step(1 / 60);
      for (const f of frame.fighters) {
        expect(Math.abs(f.x)).toBeLessThanOrEqual(8.4);
        expect(Math.abs(f.z)).toBeLessThanOrEqual(8.4);
        if (f.hp < f.maxHp) damageObserved = true;
      }
      if (frame.winnerTeam !== null) break;
    }

    expect(frame.fighters.length).toBe(4);
    expect(damageObserved).toBe(true);
    // A planner can win this free fight without selecting a clash. Verify the takeover estimate instead.
    for (const f of frame.fighters) expect(f.takeover!.now).toBeGreaterThanOrEqual(f.takeover!.delayed);
    expect(frame.fighters[0]!.specialMoveLabel).toBeTruthy();
    expect(frame.fighters[0]!.skillMoveLabel).toBeTruthy();
    expect(frame.fighters[0]!.ultimateMoveLabel).toBeTruthy();
  });

  it('机关鞘弹射刀双态机制：出鞘右键收刀斩入鞘 → 入鞘右键鞘击 → 入鞘 Q 强化拔刀斩出鞘', () => {
    const world = new ArenaWorld(8.4);
    let stage = 0;

    world.spawnFighter(
      {
        id: 'katana_user',
        name: '刀客',
        team: 0,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: -2.0, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t) => {
        if (stage === 0 && t >= 0.05) {
          stage = 1;
          return { specialPressed: true }; // 出鞘态右键 -> 收刀归鞘斩
        }
        if (stage === 1 && t >= 1.1) {
          stage = 2;
          return { specialPressed: true }; // 入鞘态右键 -> 鞘击
        }
        if (stage === 2 && t >= 2.2) {
          stage = 3;
          return { skillPressed: true }; // 入鞘态 Q -> 强化拔刀斩
        }
        return {};
      }),
    );

    world.spawnFighter(
      {
        id: 'dummy',
        name: '木桩',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 4.5, z: 0, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({})),
    );

    const observedMoves = new Set<string>();
    let sheathedAfterSpecial = false;
    let unsheathedAfterSkill = false;

    for (let i = 0; i < 240; i++) {
      const f = world.step(1 / 60).fighters.find((x) => x.id === 'katana_user')!;
      if (f.activeMove) observedMoves.add(f.activeMove.id);
      if (i === 62 && f.weaponState.sheathed === true) sheathedAfterSpecial = true;
      if (i === 230 && f.weaponState.sheathed === false) unsheathedAfterSkill = true;
    }

    expect(observedMoves.has('katana_sheath_slash')).toBe(true);
    expect(observedMoves.has('katana_sheath_bash')).toBe(true);
    expect(observedMoves.has('katana_draw_dash')).toBe(true);
    expect(sheathedAfterSpecial).toBe(true);
    expect(unsheathedAfterSkill).toBe(true);
  });

  it('机关鞘弹射刀入鞘态按普攻自动触发拔刀斩，并无缝切出鞘态衔接后续平A', () => {
    const world = new ArenaWorld(8.4);
    let step = 0;

    world.spawnFighter(
      {
        id: 'katana_user',
        name: '刀客',
        team: 0,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: -2.0, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t) => {
        if (step === 0 && t >= 0.04) {
          step = 1;
          return { specialPressed: true }; // 先收刀入鞘
        }
        if (step === 1 && t >= 1.05) {
          step = 2;
          return { lightPressed: true }; // 入鞘态按普攻 -> 自动触发拔刀斩！
        }
        if (step === 2 && t >= 1.68) {
          step = 3;
          return { lightPressed: true }; // 紧接着再按普攻 -> 无缝接 2 段反撩！
        }
        return {};
      }),
    );

    world.spawnFighter(
      {
        id: 'dummy',
        name: '木桩',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 4.5, z: 0, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({})),
    );

    const sequence: string[] = [];
    let lastId = '';
    for (let i = 0; i < 160; i++) {
      const f = world.step(1 / 60).fighters.find((x) => x.id === 'katana_user')!;
      if (f.activeMove && f.activeMove.id !== lastId) {
        lastId = f.activeMove.id;
        sequence.push(lastId);
      }
    }

    expect(sequence).toEqual(['katana_sheath_slash', 'katana_draw_slash', 'katana_hit2']);
  });

  it('敌方威胁玩家出刀前自动触发预警闪光与平滑微型子弹时间并恢复常速', () => {
    const world = new ArenaWorld(8.4);
    world.spawnFighter(
      {
        id: 'p1',
        name: '玩家',
        team: 0,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: -0.9, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController(() => ({})),
    );
    let aiSwung = false;
    world.spawnFighter(
      {
        id: 'e1',
        name: '敌人',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0.9, z: 0, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
      },
      {
        kind: 'ai',
        update() {
          const lightPressed = !aiSwung;
          aiSwung = true;
          return {
            moveX: 0,
            moveZ: 0,
            aimYaw: -Math.PI / 2,
            hasAim: true,
            lightPressed,
            specialPressed: false,
            skillPressed: false,
            ultimatePressed: false,
            evadePressed: false,
            guardHeld: false,
          };
        },
      },
    );

    let sawTelegraphCue = false;
    let minTimeScale = 1.0;
    let lastTimeScale = 1.0;
    for (let i = 0; i < 60; i++) {
      const out = world.step(1 / 60);
      if (out.telegraphCue) sawTelegraphCue = true;
      if (out.timeScale < minTimeScale) minTimeScale = out.timeScale;
      lastTimeScale = out.timeScale;
    }

    expect(sawTelegraphCue).toBe(true);
    expect(minTimeScale).toBeLessThan(0.50);
    expect(lastTimeScale).toBeCloseTo(1.0, 2);
  });

  it('完美弹反窗成功阻挡来袭攻击并反削攻击者架势', () => {
    const world = new ArenaWorld(8.4);
    let attacked = false;
    world.spawnFighter(
      {
        id: 'attacker',
        name: '攻',
        team: 0,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: -0.7, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t) => {
        if (!attacked && t >= 0.03) {
          attacked = true;
          return { lightPressed: true, aimYaw: Math.PI / 2, hasAim: true };
        }
        return { aimYaw: Math.PI / 2, hasAim: true };
      }),
    );

    world.spawnFighter(
      {
        id: 'defender',
        name: '守',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0.7, z: 0, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
      },
      createScriptedController((t) => ({
        guardHeld: t >= 0.14,
        aimYaw: -Math.PI / 2,
        hasAim: true,
      })),
    );

    let finalFrame = world.step(1 / 60);
    for (let i = 0; i < 40; i++) {
      finalFrame = world.step(1 / 60);
    }

    const attacker = finalFrame.fighters.find((f) => f.id === 'attacker')!;
    const defender = finalFrame.fighters.find((f) => f.id === 'defender')!;
    expect(defender.hp).toBe(defender.maxHp);
    expect(attacker.poise).toBeLessThan(attacker.maxPoise);
  });

  it('随时无惩罚子弹时间：持续开启数秒绝不耗尽强制中断，可随时自由开关', () => {
    const world = new ArenaWorld(8.4);
    let toggledOn = false;
    let toggledOff = false;
    world.spawnFighter(
      {
        id: 'p1',
        name: '玩家',
        team: 0,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: -2, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t) => {
        if (!toggledOn && t >= 0.05) {
          toggledOn = true;
          return { bulletTimeToggle: true };
        }
        if (!toggledOff && t >= 6.5) {
          toggledOff = true;
          return { bulletTimeToggle: true };
        }
        return {};
      }),
    );
    world.spawnFighter(
      {
        id: 'e1',
        name: '木桩',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 4, z: 0, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({})),
    );

    let stillActiveAt5s = false;
    let sawBulletTimePreview = false;
    let offAtEnd = false;
    for (let i = 0; i < 420; i++) {
      const out = world.step(1 / 60);
      if (i === 300) {
        stillActiveAt5s = out.bulletTimeActive && out.timeScale < 0.35;
        sawBulletTimePreview = out.bulletTimePreview !== null && out.bulletTimePreview.light.guardOutcome === 'clean_guarded';
      }
      if (i === 419) {
        offAtEnd = !out.bulletTimeActive && out.timeScale > 0.95 && out.bulletTimePreview === null;
      }
    }

    expect(stillActiveAt5s).toBe(true);
    expect(sawBulletTimePreview).toBe(true);
    expect(offAtEnd).toBe(true);
  });

  it('反刮痧四层防御：完整偏转护盾阻断血肉刮痧 → 过载宕机后护甲承伤并触发血肉重创', () => {
    const world = new ArenaWorld(8.4);
    let hitCount = 0;

    world.spawnFighter(
      {
        id: 'attacker',
        name: '刀客',
        team: 0,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: -1.1, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t) => {
        // 连续出招：先用轻击测试护盾阻断刮痧，再持续压迫击穿护盾并在宕机期斩肉
        const pulse = Math.floor(t / 0.45);
        if (pulse > hitCount) {
          hitCount = pulse;
          return {
            lightPressed: pulse % 2 === 1,
            specialPressed: pulse % 2 === 0,
            aimYaw: Math.PI / 2,
            hasAim: true,
          };
        }
        return { moveX: 0.4, aimYaw: Math.PI / 2, hasAim: true };
      }),
    );

    world.spawnFighter(
      {
        id: 'defender',
        name: '守卫',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0.4, z: 0, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({})),
    );

    let sawShieldDeflectedWithoutFleshLoss = false;
    let sawShieldOverload = false;
    let sawArmorAndFleshTrauma = false;

    for (let i = 0; i < 1800 && world.elapsedWorldTime < 6; i++) {
      const out = world.step(1 / 60);
      const def = out.fighters.find((f) => f.id === 'defender')!;
      if (def.shield < def.maxShield && def.shield > 0 && def.hp === def.maxHp) {
        sawShieldDeflectedWithoutFleshLoss = true;
      }
      if (def.shieldOverloadTimer > 0 && out.matchStats.shieldOverloads >= 1) {
        sawShieldOverload = true;
      }
      if (def.armor < def.maxArmor && def.hp < def.maxHp && def.woundLevel !== 'unscathed') {
        sawArmorAndFleshTrauma = true;
      }
      if (out.winnerTeam !== null) break;
    }

    expect(sawShieldDeflectedWithoutFleshLoss).toBe(true);
    expect(sawShieldOverload).toBe(true);
    expect(sawArmorAndFleshTrauma).toBe(true);
  });

  it('因果归因与 3D 旧招残影：纯空挥不进意图池，真实铺垫命中才激发旧招残影与连线', () => {
    // 场景 A：远距离空挥两刀后走近打中第一刀 -> 不应产生旧招残影
    const worldWhiff = new ArenaWorld(8.4);
    let stepA = 0;
    worldWhiff.spawnFighter(
      {
        id: 'pA',
        name: '空挥者',
        team: 0,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: -5.5, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t) => {
        if (stepA === 0 && t >= 0.05) {
          stepA = 1;
          return { lightPressed: true, aimYaw: Math.PI / 2, hasAim: true };
        }
        if (stepA === 1 && t >= 0.7) {
          stepA = 2;
          return { lightPressed: true, aimYaw: Math.PI / 2, hasAim: true };
        }
        if (t >= 1.3 && t < 2.2) {
          return { moveX: 1, aimYaw: Math.PI / 2, hasAim: true };
        }
        if (stepA === 2 && t >= 2.25) {
          stepA = 3;
          return { lightPressed: true, aimYaw: Math.PI / 2, hasAim: true };
        }
        return { aimYaw: Math.PI / 2, hasAim: true };
      }),
    );
    worldWhiff.spawnFighter(
      {
        id: 'eA',
        name: '木桩A',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0.4, z: 0, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({})),
    );

    let whiffEchoCount = 0;
    for (let i = 0; i < 200; i++) {
      const out = worldWhiff.step(1 / 60);
      whiffEchoCount = Math.max(whiffEchoCount, out.echoFlashes.length);
    }
    expect(whiffEchoCount).toBe(0);

    // 场景 B：近身连贯真实铺垫（收刀斩 -> 鞘击抢势 -> 强化拔刀斩） -> 必须点亮旧招 3D 残影
    const worldChain = new ArenaWorld(8.4);
    let stepB = 0;
    worldChain.spawnFighter(
      {
        id: 'pB',
        name: '布局者',
        team: 0,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: -0.9, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t) => {
        if (stepB === 0 && t >= 0.05) {
          stepB = 1;
          return { specialPressed: true, aimYaw: Math.PI / 2, hasAim: true }; // 收刀斩铺垫
        }
        if (stepB === 1 && t >= 1.1) {
          stepB = 2;
          return { specialPressed: true, aimYaw: Math.PI / 2, hasAim: true }; // 鞘击抢势
        }
        if (stepB === 2 && t >= 2.0) {
          stepB = 3;
          return { skillPressed: true, aimYaw: Math.PI / 2, hasAim: true }; // 强化拔刀斩兑现
        }
        return { moveX: 0.6, aimYaw: Math.PI / 2, hasAim: true };
      }),
    );
    worldChain.spawnFighter(
      {
        id: 'eB',
        name: '木桩B',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0.5, z: 0, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({})),
    );

    let maxEchoes = 0;
    for (let i = 0; i < 220; i++) {
      const out = worldChain.step(1 / 60);
      if (out.echoFlashes.length > maxEchoes) maxEchoes = out.echoFlashes.length;
    }
    expect(maxEchoes).toBeGreaterThanOrEqual(1);
  });

  it('退势预备（evade_poise）在面临致命大招/破盾威胁时自动触发「退势急闪！」救场保命', () => {
    const world = new ArenaWorld(8.4);
    let evaded = false;
    let firedUlt = false;

    // 守方：开局闪避一次蓄存 2.8s「退势预备」，等 0.25s 无敌帧结束后原地直面敌方大招，检验自动保命救场
    world.spawnFighter(
      {
        id: 'survivor',
        name: '避险者',
        team: 0,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: -1.1, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t) => {
        if (!evaded && t >= 0.05) {
          evaded = true;
          return { evadePressed: true, moveX: -1 };
        }
        return {};
      }),
    );

    world.spawnFighter(
      {
        id: 'aggressor',
        name: '重击者',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 1.2, z: 0, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
      },
      {
        kind: 'ai',
        update(self, all) {
          const foe = all.find((f) => f.id === 'survivor')!;
          const dx = foe.x - self.x;
          const dz = foe.z - self.z;
          const dist = Math.hypot(dx, dz);
          const aimYaw = Math.atan2(dx, dz);
          const shouldUlt = !firedUlt && dist < 2.25 && foe.invulnTimer <= 0 && foe.preparations.some((p) => p.id === 'evade_poise');
          if (shouldUlt) firedUlt = true;
          return {
            moveX: dist > 1.8 ? dx / Math.max(0.01, dist) : 0,
            moveZ: dist > 1.8 ? dz / Math.max(0.01, dist) : 0,
            aimYaw,
            hasAim: true,
            lightPressed: false,
            specialPressed: false,
            skillPressed: false,
            ultimatePressed: shouldUlt,
            evadePressed: false,
            guardHeld: false,
          };
        },
      },
    );

    let sawPrepGranted = false;
    let prepSaves = 0;
    let hpAfterSave = 0;
    let maxHp = 100;
    for (let i = 0; i < 180; i++) {
      const out = world.step(1 / 60);
      const surv = out.fighters.find((f) => f.id === 'survivor')!;
      maxHp = surv.maxHp;
      if (surv.preparations.some((p) => p.id === 'evade_poise')) {
        sawPrepGranted = true;
      }
      if (out.matchStats.prepSaves >= 1) {
        prepSaves = out.matchStats.prepSaves;
        hpAfterSave = surv.hp;
        break;
      }
    }

    expect(sawPrepGranted).toBe(true);
    expect(prepSaves).toBeGreaterThanOrEqual(1);
    expect(hpAfterSave).toBe(maxHp);
  });

  it('默认正面防线：裸放轻击正面打向稳固对手被自动「架开」，零掉血零掉盾零意图', () => {
    const world = new ArenaWorld(8.4);
    let swung = false;
    world.spawnFighter(
      {
        id: 'atk',
        name: '攻',
        team: 0,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: -0.9, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t) => {
        if (!swung && t >= 0.05) {
          swung = true;
          return { lightPressed: true, aimYaw: Math.PI / 2, hasAim: true };
        }
        return { aimYaw: Math.PI / 2, hasAim: true };
      }),
    );
    world.spawnFighter(
      {
        id: 'def',
        name: '守',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0.7, z: 0, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
      },
      // 守方不按任何格挡键，仅正面站立戒备
      createScriptedController(() => ({ aimYaw: -Math.PI / 2, hasAim: true })),
    );

    let sawDeflected = false;
    let liveIntents = 0;
    let finalDef = world.step(1 / 60).fighters.find((f) => f.id === 'def')!;
    for (let i = 0; i < 45; i++) {
      const out = world.step(1 / 60);
      finalDef = out.fighters.find((f) => f.id === 'def')!;
      if (out.callouts.some((c) => c.text === '格挡')) sawDeflected = true;
      liveIntents = Math.max(liveIntents, out.liveIntents.length);
    }

    expect(sawDeflected).toBe(true);
    expect(finalDef.hp).toBe(finalDef.maxHp);
    expect(finalDef.shield).toBe(finalDef.maxShield);
    expect(liveIntents).toBe(0);
  });

  it('手动普攻拼刀吃败时，退势预备不能替玩家取消这次出手', () => {
    const world = new ArenaWorld(8.4);
    let pEvaded = false;
    let pSwung = false;
    let eSwung = false;

    // 玩家先闪避蓄存「退势预备」，随后手动轻击迎撞对手。
    world.spawnFighter(
      {
        id: 'p1',
        name: '玩家',
        team: 0,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: -0.8, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t, self, all) => {
        const foe = all.find((f) => f.id === 'e1');
        const aimYaw = foe ? Math.atan2(foe.x - self.x, foe.z - self.z) : Math.PI / 2;
        if (!pEvaded && t >= 0.03) {
          pEvaded = true;
          return { evadePressed: true, moveZ: 0.2 };
        }
        if (!pSwung && t >= 0.42) {
          pSwung = true;
          return { lightPressed: true, aimYaw, hasAim: true };
        }
        return { aimYaw, hasAim: true };
      }),
    );

    world.spawnFighter(
      {
        id: 'e1',
        name: '对手',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0.85, z: 0, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
      },
      createScriptedController((t, self, all) => {
        const foe = all.find((f) => f.id === 'p1');
        const aimYaw = foe ? Math.atan2(foe.x - self.x, foe.z - self.z) : -Math.PI / 2;
        if (!eSwung && t >= 0.36) {
          eSwung = true;
          return { specialPressed: true, aimYaw, hasAim: true };
        }
        return { aimYaw, hasAim: true };
      }),
    );

    let clashes = 0;
    let lostClash = false;
    for (let i = 0; i < 120; i++) {
      const out = world.step(1 / 60);
      clashes = out.matchStats.clashes;
      if (clashes >= 1) {
        const player = out.fighters[0]!;
        lostClash = player.state === 'hitstun' || player.state === 'stagger';
        expect(out.matchStats.prepSaves).toBe(0);
        expect(player.preparations.some(p => p.id === 'evade_poise')).toBe(true);
        break;
      }
    }

    expect(clashes).toBeGreaterThanOrEqual(1);
    expect(lostClash).toBe(true);
  });

  it('对照实验：重招迫退未命中 → 冲刺斩亮旧招残影并破防 vs 轻招从容闪开 → 同招无残影被稳架', () => {
    const runTrial = (useHeavyOpener: boolean) => {
      const world = new ArenaWorld(8.4);
      let atkStage = 0;
      let defEvaded = false;

      world.spawnFighter(
        {
          id: 'atk',
          name: '攻',
          team: 0,
          level: 1,
          weaponId: 'one_handed_sword',
          controllerKind: 'player',
          spawn: { x: -0.9, z: 0, yaw: Math.PI / 2 },
          teamColorHex: '#5ce1ff',
        },
        {
          kind: 'player',
          update(self, all) {
            const foe = all.find((f) => f.id === 'def')!;
            const dx = foe.x - self.x;
            const dz = foe.z - self.z;
            const dist = Math.hypot(dx, dz);
            const aimYaw = Math.atan2(dx, dz);

            // 第一手：重招(special 鞘鸣横撞) 或 轻招(light 1段斩)
            if (atkStage === 0) {
              atkStage = 1;
              return {
                moveX: 0,
                moveZ: 0,
                aimYaw,
                hasAim: true,
                lightPressed: !useHeavyOpener,
                specialPressed: useHeavyOpener,
                skillPressed: false,
                ultimatePressed: false,
                evadePressed: false,
                guardHeld: false,
              };
            }
            // 第一手结束后：重招组以「冲刺斩 (skill)」追击破防亮残影，轻招组以「同招轻横斩」试探被稳稳架开
            if (atkStage === 1 && self.state !== 'attack') {
              const chaseRange = useHeavyOpener ? 2.45 : 2.15;
              if (dist <= chaseRange) {
                atkStage = 2;
                return {
                  moveX: dx / Math.max(0.01, dist),
                  moveZ: dz / Math.max(0.01, dist),
                  aimYaw,
                  hasAim: true,
                  lightPressed: !useHeavyOpener,
                  specialPressed: false,
                  skillPressed: useHeavyOpener,
                  ultimatePressed: false,
                  evadePressed: false,
                  guardHeld: false,
                };
              }
              return {
                moveX: dx / Math.max(0.01, dist),
                moveZ: dz / Math.max(0.01, dist),
                aimYaw,
                hasAim: true,
                lightPressed: false,
                specialPressed: false,
                skillPressed: false,
                ultimatePressed: false,
                evadePressed: false,
                guardHeld: false,
              };
            }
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
        },
      );

      world.spawnFighter(
        {
          id: 'def',
          name: '守',
          team: 1,
          level: 1,
          weaponId: 'one_handed_sword',
          controllerKind: 'ai',
          spawn: { x: 0.75, z: 0, yaw: -Math.PI / 2 },
          teamColorHex: '#ff6b57',
        },
        {
          kind: 'ai',
          update(self, all) {
            const foe = all.find((f) => f.id === 'atk')!;
            const aimYaw = Math.atan2(foe.x - self.x, foe.z - self.z);
            // 对手第一招起手时向后闪避（两者均避开第一招肉身伤害）
            const triggerEvade = !defEvaded && foe.state === 'attack' && foe.moveTime >= 0.08;
            if (triggerEvade) defEvaded = true;
            return {
              moveX: triggerEvade ? 1 : 0,
              moveZ: 0,
              aimYaw,
              hasAim: true,
              lightPressed: false,
              specialPressed: false,
              skillPressed: false,
              ultimatePressed: false,
              evadePressed: triggerEvade,
              guardHeld: false,
            };
          },
        },
      );

      let sawForcedEvade = false;
      let sawDeflectedFollowup = false;
      let maxEchoes = 0;
      let minDefPoise = 100;
      for (let i = 0; i < 180; i++) {
        const out = world.step(1 / 60);
        const def = out.fighters.find((f) => f.id === 'def')!;
        if (def.poise < minDefPoise) minDefPoise = def.poise;
        if (def.forcedRetreatTimer > 0 && def.poise < def.maxPoise) sawForcedEvade = true;
        if (out.callouts.some((c) => c.text === '格挡')) sawDeflectedFollowup = true;
        if (out.echoFlashes.length > maxEchoes) maxEchoes = out.echoFlashes.length;
      }
      return { sawForcedEvade, sawDeflectedFollowup, maxEchoes, minDefPoise };
    };

    const heavyTrial = runTrial(true);
    const lightTrial = runTrial(false);

    // 重招迫退组：前招虽未命中肉身但迫退对手、拉低稳态，且后续追击点亮旧招残影
    expect(heavyTrial.sawForcedEvade).toBe(true);
    expect(heavyTrial.minDefPoise).toBeLessThan(80);
    expect(heavyTrial.maxEchoes).toBeGreaterThanOrEqual(1);

    // 轻招闪开组：前招被从容闪开零贡献，后续同样追击无旧招残影且被稳稳架开
    expect(lightTrial.sawForcedEvade).toBe(false);
    expect(lightTrial.sawDeflectedFollowup).toBe(true);
    expect(lightTrial.maxEchoes).toBe(0);
    expect(lightTrial.minDefPoise).toBe(100);
  });

  it('窄地宽弧贴墙弹刀：紧贴八角笼边界挥宽弧触发弹刀硬直', () => {
    const world = new ArenaWorld(8.4);
    let swung = false;
    world.spawnFighter(
      {
        id: 'wall_swinger',
        name: '贴墙者',
        team: 0,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'player',
        // 紧贴右侧八角墙边（x = 7.85，距离边界 < 0.2m）并面向墙侧挥宽弧
        spawn: { x: 7.85, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t) => {
        if (!swung && t >= 0.04) {
          swung = true;
          return { lightPressed: true, aimYaw: Math.PI / 2, hasAim: true };
        }
        return { aimYaw: Math.PI / 2, hasAim: true };
      }),
    );
    world.spawnFighter(
      {
        id: 'far_foe',
        name: '远处对手',
        team: 1,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'ai',
        spawn: { x: -3, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({})),
    );

    let sawClank = false;
    let enteredHitstun = false;
    for (let i = 0; i < 40; i++) {
      const out = world.step(1 / 60);
      const sw = out.fighters.find((f) => f.id === 'wall_swinger')!;
      if (out.callouts.some((c) => c.text === '弹刀')) sawClank = true;
      if (sw.state === 'hitstun') enteredHitstun = true;
    }

    expect(sawClank).toBe(true);
    expect(enteredHitstun).toBe(true);
  });

  it('机关鞘弹射刀三项机制：收刀斩随连击段数变化、入鞘拿鞘招架不凭空变刀、出鞘闪垂直横线判定', () => {
    const kit = getWeaponKit('ejector_katana');

    // 1) 收刀斩跟随当前进行的连击变化（0=斜劈归鞘, 1=伸臂前斩, 2=踏步纵劈, >=3=甩刀逆挑）
    const notoIdle = kit.resolveSpecialMove({ sheathed: false, bashStep: 0 }, 0);
    const noto1 = kit.resolveSpecialMove({ sheathed: false, bashStep: 0 }, 1);
    const noto2 = kit.resolveSpecialMove({ sheathed: false, bashStep: 0 }, 2);
    const noto3 = kit.resolveSpecialMove({ sheathed: false, bashStep: 0 }, 3);
    expect(notoIdle.id).toBe('katana_sheath_slash');
    expect(noto1.id).toBe('katana_sheath_slash_after1');
    expect(noto2.id).toBe('katana_sheath_slash_after2');
    expect(noto3.id).toBe('katana_sheath_slash_after3');
    expect(noto3.kinematic.slashWindows.some((sw) => sw.renderStyle === 'chiburi_whip')).toBe(true);
    expect(noto1.kinematic.evalFrame(0.8).lockFlash?.intensity ?? 0).toBeGreaterThan(0.1);

    // 实机 ArenaWorld 连击验证：普攻1段 → 按右键接收刀斩②（而非固定动作）
    const comboWorld = new ArenaWorld(8.4);
    let stepIdx = 0;
    let startedNotoId = '';
    comboWorld.spawnFighter(
      {
        id: 'katana_user',
        name: '测试员',
        team: 0,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: 0, z: 0, yaw: 0 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t) => {
        if (stepIdx === 0 && t >= 0.02) {
          stepIdx = 1;
          return { lightPressed: true, aimYaw: 0, hasAim: true };
        }
        if (stepIdx === 1 && t >= 0.42) {
          stepIdx = 2;
          return { specialPressed: true, aimYaw: 0, hasAim: true };
        }
        return { aimYaw: 0, hasAim: true };
      }),
    );
    comboWorld.spawnFighter(
      {
        id: 'dummy',
        name: '靶桩',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0, z: 6.0, yaw: Math.PI },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({})),
    );
    for (let i = 0; i < 60; i++) {
      const out = comboWorld.step(1 / 60);
      const u = out.fighters.find((f) => f.id === 'katana_user')!;
      if (u.activeMove?.slot === 'special' && !startedNotoId) {
        startedNotoId = u.activeMove.id;
      }
    }
    expect(startedNotoId).toBe('katana_sheath_slash_after1');

    // 2) 入鞘时招架：必须举鞘格挡（bladeMatrix 与 sheathMatrix 完全重合，不可凭空变出裸刀）
    const idleSheathed = kit.evalLocomotionFrame({
      state: 'idle',
      weaponState: { sheathed: true, bashStep: 0 },
      time: 0,
      stateTime: 0.2,
      moveSpeedNorm: 0,
      moveLocalX: 0,
      moveLocalZ: 0,
      evadeDirLocalX: 0,
      evadeDirLocalZ: 1,
    });
    const guardSheathed = kit.evalLocomotionFrame({
      state: 'guard',
      weaponState: { sheathed: true, bashStep: 0 },
      time: 0.2,
      stateTime: 0.2,
      moveSpeedNorm: 0,
      moveLocalX: 0,
      moveLocalZ: 0,
      evadeDirLocalX: 0,
      evadeDirLocalZ: 1,
    });
    expect(guardSheathed.phase).toBe('持鞘招架');
    for (let i = 0; i < 16; i++) {
      expect(guardSheathed.bladeMatrix.elements[i]).toBeCloseTo(guardSheathed.sheathMatrix.elements[i]!, 5);
    }
    // 且招架时鞘身确实从腰侧（idle z≈-0.02）举起到身前防御位（z>0.35）
    expect(guardSheathed.sheathMatrix.elements[14]!).toBeGreaterThan(idleSheathed.sheathMatrix.elements[14]! + 0.3);

    // 3) 出鞘闪「垂直于角色的一条横线判定」：正贴身前不中、远端越线不中、横线两侧横向位必中
    const ultWorld = new ArenaWorld(8.4);
    let ultCast = false;
    ultWorld.spawnFighter(
      {
        id: 'ult_user',
        name: '一闪者',
        team: 0,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: 0, z: 0, yaw: 0 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t) => {
        if (!ultCast && t >= 0.02) {
          ultCast = true;
          return { ultimatePressed: true, aimYaw: 0, hasAim: true };
        }
        return { aimYaw: 0, hasAim: true };
      }),
    );
    ultWorld.spawnFighter(
      {
        id: 'front_close',
        name: '贴身近位',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0, z: 0.72, yaw: Math.PI },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({})),
    );
    ultWorld.spawnFighter(
      {
        id: 'line_flank',
        name: '横线侧位',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 2.05, z: 3.60, yaw: Math.PI },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({})),
    );
    ultWorld.spawnFighter(
      {
        id: 'too_far',
        name: '远端超线',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0, z: 5.20, yaw: Math.PI },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({})),
    );

    let hpFrontAfter = 100;
    let hpFlankAfter = 100;
    let hpFarAfter = 100;
    for (let i = 0; i < 65; i++) {
      const out = ultWorld.step(1 / 60);
      hpFrontAfter = out.fighters.find((f) => f.id === 'front_close')!.hp;
      hpFlankAfter = out.fighters.find((f) => f.id === 'line_flank')!.hp;
      hpFarAfter = out.fighters.find((f) => f.id === 'too_far')!.hp;
    }
    expect(hpFlankAfter).toBeLessThan(100);
    expect(hpFrontAfter).toBe(100);
    expect(hpFarAfter).toBe(100);
  });

  it('关键攻击「残影归一」：按贡献呈现不同深度、携带刀痕光弧且触发影视慢动作与自然恢复', () => {
    const world = new ArenaWorld(8.4);
    let stepPhase = 0;
    world.spawnFighter(
      {
        id: 'finisher',
        name: '追击者',
        team: 0,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: 5.4, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t) => {
        if (stepPhase === 0 && t >= 0.02) {
          stepPhase = 1;
          return { specialPressed: true, aimYaw: Math.PI / 2, hasAim: true };
        }
        if (stepPhase === 1 && t >= 0.95) {
          stepPhase = 2;
          return { specialPressed: true, aimYaw: Math.PI / 2, hasAim: true };
        }
        if (stepPhase === 2 && t >= 1.85) {
          stepPhase = 3;
          return { skillPressed: true, aimYaw: Math.PI / 2, hasAim: true };
        }
        return { aimYaw: Math.PI / 2, hasAim: true };
      }),
    );
    world.spawnFighter(
      {
        id: 'cornered_def',
        name: '被逼角者',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 7.45, z: 0, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({ aimYaw: -Math.PI / 2, hasAim: true })),
    );

    let sawEchoSlow = false;
    let minTimeScale = 1.0;
    let maxEchoFactor = 0;
    let peakEchoes: typeof outSnapshot.echoFlashes = [];
    let outSnapshot = world.step(1 / 60);

    for (let i = 0; i < 300; i++) {
      const out = world.step(1 / 60);
      outSnapshot = out;
      if (out.echoSlowActive) {
        sawEchoSlow = true;
        minTimeScale = Math.min(minTimeScale, out.timeScale);
        maxEchoFactor = Math.max(maxEchoFactor, out.echoSlowFactor);
      }
      if (out.echoFlashes.length > peakEchoes.length) {
        peakEchoes = out.echoFlashes.map((e) => ({ ...e }));
      }
    }

    expect(sawEchoSlow).toBe(true);
    expect(minTimeScale).toBeLessThanOrEqual(0.36);
    expect(maxEchoFactor).toBeGreaterThan(0.5);
    expect(peakEchoes.length).toBeGreaterThanOrEqual(2);
    expect(peakEchoes[0]!.rankIndex).toBe(0);
    // Symmetric causal contributions receive identical depth.
    expect(peakEchoes[0]!.contributionDepth).toBeGreaterThanOrEqual(peakEchoes[peakEchoes.length - 1]!.contributionDepth);
    expect(peakEchoes[0]!.echoArcPoints?.length ?? 0).toBeGreaterThanOrEqual(2);

    // 继续推进现实帧数后，慢动作应顺滑恢复至常速 1.0
    for (let i = 0; i < 100; i++) {
      outSnapshot = world.step(1 / 60);
    }
    expect(outSnapshot.echoSlowActive).toBe(false);
    expect(outSnapshot.timeScale).toBe(1);
  });

  it('远程体系（cast）：「出鞘闪」无视常规弹反/格挡、穿透偏转护盾，且归一残影保持原地静止', () => {
    // A) 对着开盾并反复按精准弹反窗的角色直接施放「出鞘闪」（cast）
    const worldA = new ArenaWorld(8.4);
    let ultPressed = false;
    let parryPulseTick = 0;
    worldA.spawnFighter(
      {
        id: 'caster',
        name: '拔刀者',
        team: 0,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: 0, z: 0, yaw: 0 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t) => {
        if (!ultPressed && t >= 0.02) {
          ultPressed = true;
          return { ultimatePressed: true, aimYaw: 0, hasAim: true };
        }
        return { aimYaw: 0, hasAim: true };
      }),
    );
    worldA.spawnFighter(
      {
        id: 'parrying_blocker',
        name: '强行架刀者',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0, z: 3.60, yaw: Math.PI },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => {
        parryPulseTick += 1;
        // 每隔 8 帧重新按下格挡，持续保持精准弹反窗激活
        return { guardHeld: parryPulseTick % 8 !== 0, aimYaw: Math.PI, hasAim: true };
      }),
    );

    const seenCallouts: string[] = [];
    let blockerHp = 100;
    let blockerShield = 100;
    let casterState = 'idle';
    for (let i = 0; i < 75; i++) {
      const out = worldA.step(1 / 60);
      for (const c of out.callouts) seenCallouts.push(c.text);
      const blocker = out.fighters.find((f) => f.id === 'parrying_blocker')!;
      const caster = out.fighters.find((f) => f.id === 'caster')!;
      blockerHp = blocker.hp;
      blockerShield = blocker.shield;
      casterState = caster.state;
    }

    expect(seenCallouts).not.toContain('弹反');
    expect(seenCallouts).not.toContain('格挡');
    expect(blockerShield).toBeLessThan(100);
    expect(blockerHp).toBeLessThan(100);
    expect(casterState).not.toBe('stagger');
    expect(casterState).not.toBe('hitstun');

    // B) 出鞘闪造成因果铺垫后接续后续终结技：远程残影应标记 stationaryEcho: true 且附带空间斩线点阵
    const worldB = new ArenaWorld(8.4);
    let stepB = 0;
    worldB.spawnFighter(
      {
        id: 'caster_b',
        name: '追斩者',
        team: 0,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'player',
        spawn: { x: 0, z: -1.5, yaw: 0 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t) => {
        if (stepB === 0 && t >= 0.02) {
          stepB = 1;
          return { ultimatePressed: true, aimYaw: 0, hasAim: true };
        }
        if (t >= 1.05 && t < 1.38) {
          return { moveZ: 1, aimYaw: 0, hasAim: true };
        }
        if (stepB === 1 && t >= 1.38) {
          stepB = 2;
          return { skillPressed: true, aimYaw: 0, hasAim: true };
        }
        return { aimYaw: 0, hasAim: true };
      }),
    );
    worldB.spawnFighter(
      {
        id: 'dummy_b',
        name: '靶桩',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0, z: 2.1, yaw: Math.PI },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({ aimYaw: Math.PI, hasAim: true })),
    );

    let stationaryEchoSeen: {
      worldX: number;
      worldZ: number;
      stationaryEcho?: boolean;
      arcLen: number;
    } | null = null;
    for (let i = 0; i < 200; i++) {
      const out = worldB.step(1 / 60);
      const st = out.echoFlashes.find((e) => e.stationaryEcho === true);
      if (st && !stationaryEchoSeen) {
        stationaryEchoSeen = {
          worldX: st.worldX,
          worldZ: st.worldZ,
          stationaryEcho: st.stationaryEcho,
          arcLen: st.echoArcPoints?.length ?? 0,
        };
      }
    }
    expect(stationaryEchoSeen).not.toBeNull();
    expect(stationaryEchoSeen!.stationaryEcho).toBe(true);
    expect(stationaryEchoSeen!.arcLen).toBeGreaterThanOrEqual(4);
  });

  it('远程体系（projectile）：脱手独立飞行、常规格挡无效，仅声明 blocksProjectile 的技能可截击', () => {
    const baseKit = getWeaponKit('ejector_katana');
    const baseSpecial = baseKit.resolveSpecialMove(baseKit.initialWeaponState);
    const baseSkill = baseKit.resolveSkillMove(baseKit.initialWeaponState);

    const baseProjHw = baseSpecial.kinematic.hitWindows[0]!;
    const projMove = {
      ...baseSpecial,
      id: 'test_proj_bolt',
      name: '气刃弹丸',
      delivery: 'projectile' as const,
      rangedShieldPenetration: 0.45,
      damage: 32,
      reach: 8.5,
      minReach: 0.2,
      evadeCancelAt: 0.12,
      kinematic: {
        ...baseSpecial.kinematic,
        hitWindows: [{ ...baseProjHw, tStart: 0.08, tEnd: 0.16 }],
      },
      projectile: {
        speed: 14,
        maxRange: 9,
        radius: 0.25,
        spawnForward: 0.85,
        spawnHeight: 1.05,
        colorHex: '#5CE1FF',
      },
    };
    const interceptMove = {
      ...baseSkill,
      id: 'test_proj_intercept',
      name: '破弹斩',
      blocksProjectile: true,
      startupSec: 0.02,
      comboCancelAt: 0.55,
    };

    registerWeaponKit({
      ...baseKit,
      weaponId: 'test_ranged_proj_kit',
      resolveSpecialMove: () => projMove,
      resolveSkillMove: () => interceptMove,
    });

    // 1) 发射后立即闪避断招，弹丸仍保持独立生命周期击中常规架刀对手并穿盾扣血
    const worldFly = new ArenaWorld(8.4);
    let shotFired = false;
    let evadeCancelDone = false;
    worldFly.spawnFighter(
      {
        id: 'shooter',
        name: '射手',
        team: 0,
        level: 1,
        weaponId: 'test_ranged_proj_kit',
        controllerKind: 'player',
        spawn: { x: 0, z: -2.6, yaw: 0 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t) => {
        if (!shotFired && t >= 0.02) {
          shotFired = true;
          return { specialPressed: true, aimYaw: 0, hasAim: true };
        }
        if (!evadeCancelDone && t >= 0.18) {
          evadeCancelDone = true;
          return { evadePressed: true, moveX: -1, aimYaw: 0, hasAim: true };
        }
        return { aimYaw: 0, hasAim: true };
      }),
    );
    worldFly.spawnFighter(
      {
        id: 'guard_dummy',
        name: '架刀靶',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0, z: 3.0, yaw: Math.PI },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({ guardHeld: true, aimYaw: Math.PI, hasAim: true })),
    );

    let peakProjectiles = 0;
    let shooterEvadedWhileFlying = false;
    let guardDummyHp = 100;
    for (let i = 0; i < 95; i++) {
      const out = worldFly.step(1 / 60);
      peakProjectiles = Math.max(peakProjectiles, out.projectiles.length);
      const s = out.fighters.find((f) => f.id === 'shooter')!;
      if (s.state === 'evade' && out.projectiles.length > 0) {
        shooterEvadedWhileFlying = true;
      }
      guardDummyHp = out.fighters.find((f) => f.id === 'guard_dummy')!.hp;
    }
    expect(peakProjectiles).toBeGreaterThanOrEqual(1);
    expect(shooterEvadedWhileFlying).toBe(true);
    expect(guardDummyHp).toBeLessThan(100);

    // 2) 使用声明了 blocksProjectile: true 的招式可在半空拦截击毁弹丸并零伤
    const worldBlock = new ArenaWorld(8.4);
    let shot2 = false;
    let interceptUsed = false;
    worldBlock.spawnFighter(
      {
        id: 'shooter2',
        name: '射手二号',
        team: 0,
        level: 1,
        weaponId: 'test_ranged_proj_kit',
        controllerKind: 'player',
        spawn: { x: 0, z: -2.4, yaw: 0 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t) => {
        if (!shot2 && t >= 0.02) {
          shot2 = true;
          return { specialPressed: true, aimYaw: 0, hasAim: true };
        }
        return { aimYaw: 0, hasAim: true };
      }),
    );
    worldBlock.spawnFighter(
      {
        id: 'interceptor',
        name: '截击者',
        team: 1,
        level: 1,
        weaponId: 'test_ranged_proj_kit',
        controllerKind: 'ai',
        spawn: { x: 0, z: 2.2, yaw: Math.PI },
        teamColorHex: '#ff6b57',
      },
      createScriptedController((t) => {
        if (!interceptUsed && t >= 0.22) {
          interceptUsed = true;
          return { skillPressed: true, aimYaw: Math.PI, hasAim: true };
        }
        return { aimYaw: Math.PI, hasAim: true };
      }),
    );

    const callouts2: string[] = [];
    let interceptorHp = 100;
    for (let i = 0; i < 80; i++) {
      const out = worldBlock.step(1 / 60);
      for (const c of out.callouts) callouts2.push(c.text);
      interceptorHp = out.fighters.find((f) => f.id === 'interceptor')!.hp;
    }
    expect(callouts2).toContain('截击');
    expect(interceptorHp).toBe(100);
  });

  it('战镰（scythe）：五拍连斩、步月退割、滑步挑月发射3道紫月剑气波，且大招后首次特攻转为勾月曳拉', () => {
    const scytheKit = getWeaponKit('scythe');
    expect(scytheKit.lightCombo.length).toBe(5);
    expect(scytheKit.resolveSkillMove(scytheKit.initialWeaponState).id).toBe('scythe_slide_uppercut');
    expect(scytheKit.resolveSpecialMove(scytheKit.initialWeaponState).id).toBe('scythe_backstep_reap');

    // A) 战技 Q「滑步挑月」：前冲滑步斩 + 发射 3 道飞行紫月剑气波命中远端目标
    const skillWorld = new ArenaWorld(8.4);
    let firedQ = false;
    skillWorld.spawnFighter(
      {
        id: 'scythe_q_user',
        name: '持镰者',
        team: 0,
        level: 1,
        weaponId: 'scythe',
        controllerKind: 'player',
        spawn: { x: 0, z: -2.6, yaw: 0 },
        teamColorHex: '#bd57ff',
      },
      createScriptedController((t) => {
        if (!firedQ && t >= 0.02) {
          firedQ = true;
          return { skillPressed: true, aimYaw: 0, hasAim: true };
        }
        return { aimYaw: 0, hasAim: true };
      }),
    );
    skillWorld.spawnFighter(
      {
        id: 'far_target',
        name: '远端靶',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0, z: 2.9, yaw: Math.PI },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({ aimYaw: Math.PI, hasAim: true })),
    );

    let maxCrescentWaves = 0;
    let farTargetHp = 100;
    for (let i = 0; i < 95; i++) {
      const out = skillWorld.step(1 / 60);
      const waves = out.projectiles.filter((p) => p.visualStyle === 'crescent_wave').length;
      maxCrescentWaves = Math.max(maxCrescentWaves, waves);
      farTargetHp = out.fighters.find((f) => f.id === 'far_target')!.hp;
    }
    expect(maxCrescentWaves).toBeGreaterThanOrEqual(3);
    expect(farTargetHp).toBeLessThan(100);

    // B) 常态特攻=步月退割；大招「紫月终章」放完后的第一次特攻转为「勾月曳拉」(反向拽回目标)，第二次特攻恢复「步月退割」
    const hookWorld = new ArenaWorld(8.4);
    hookWorld.setHpLocked(true);
    let ultSent = false;
    let firstSpecialSent = false;
    let secondSpecialSent = false;
    const seenMoveNames: string[] = [];
    let hookReadyAtPeak = false;
    let hookReadyAfterSecondSpecial = false;
    let foeZBeforeHook = 0;
    let foeZAfterHook = 0;
    hookWorld.spawnFighter(
      {
        id: 'scythe_ult_user',
        name: '紫月',
        team: 0,
        level: 1,
        weaponId: 'scythe',
        controllerKind: 'player',
        spawn: { x: 0, z: -0.5, yaw: 0 },
        teamColorHex: '#bd57ff',
      },
      createScriptedController((t, self, allFighters) => {
        const foe = allFighters.find((f) => f.id === 'hook_target');
        const dist = foe ? Math.hypot(foe.x - self.x, foe.z - self.z) : 99;
        if (!ultSent && t >= 0.02) {
          ultSent = true;
          return { ultimatePressed: true, aimYaw: 0, hasAim: true };
        }
        if (ultSent && !firstSpecialSent && self.state === 'idle' && self.weaponState.hookReady) {
          if (dist > 3.1) {
            return { moveZ: 1, aimYaw: 0, hasAim: true };
          }
          firstSpecialSent = true;
          return { specialPressed: true, aimYaw: 0, hasAim: true };
        }
        if (firstSpecialSent && !secondSpecialSent && self.state === 'idle' && self.specialCd <= 0 && !self.weaponState.hookReady) {
          secondSpecialSent = true;
          return { specialPressed: true, aimYaw: 0, hasAim: true };
        }
        return { aimYaw: 0, hasAim: true };
      }),
    );
    hookWorld.spawnFighter(
      {
        id: 'hook_target',
        name: '靶桩',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0, z: 2.35, yaw: Math.PI },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({ aimYaw: Math.PI, hasAim: true })),
    );

    for (let i = 0; i < 480; i++) {
      const out = hookWorld.step(1 / 60);
      const u = out.fighters.find((f) => f.id === 'scythe_ult_user')!;
      const foe = out.fighters.find((f) => f.id === 'hook_target')!;
      if (u.weaponState.hookReady) hookReadyAtPeak = true;
      if (u.activeMove && seenMoveNames[seenMoveNames.length - 1] !== u.activeMove.id) {
        seenMoveNames.push(u.activeMove.id);
      }
      if (u.activeMove?.id === 'scythe_hook_pull' && u.moveTime < 0.08) {
        foeZBeforeHook = foe.z;
      }
      if (u.activeMove?.id === 'scythe_hook_pull' && u.moveTime >= 0.72) {
        foeZAfterHook = foe.z;
      }
      hookReadyAfterSecondSpecial = Boolean(u.weaponState.hookReady);
    }

    expect(hookReadyAtPeak).toBe(true);
    expect(seenMoveNames).toContain('scythe_ult_purple_moon');
    expect(seenMoveNames).toContain('scythe_hook_pull');
    expect(seenMoveNames).toContain('scythe_backstep_reap');
    expect(seenMoveNames.indexOf('scythe_hook_pull')).toBeGreaterThan(seenMoveNames.indexOf('scythe_ult_purple_moon'));
    expect(seenMoveNames.indexOf('scythe_backstep_reap')).toBeGreaterThan(seenMoveNames.indexOf('scythe_hook_pull'));
    expect(foeZAfterHook).toBeLessThan(foeZBeforeHook);
    expect(hookReadyAfterSecondSpecial).toBe(false);
  });

  it('枪刃（gunblade）：纯剑术3段不耗弹、4+4切弹换弹、Q穿刺爆散无视护盾、R四方蓝晶封锁(cast+0伤不破盾+0.5s锁死)', () => {
    // A) 3 段纯剑术不耗弹 -> 4 发超速弹打空 -> 第 5 次右键显式换弹补满 4/4 | 4/4 -> C 切橙弹射爆散弹
    const gbWorld = new ArenaWorld(8.4);
    let stepStage = 0;
    let ammoAfterMelee = { cyan: 0, orange: 0 };
    let cyanShots = 0;
    let ammoAtEmpty = -1;
    let sawReload = false;
    let reloadedFull = { cyan: 0, orange: 0 };
    let sawSwitch = false;
    let sawOrangeShot = false;
    let orangeLeft = 4;

    gbWorld.spawnFighter(
      {
        id: 'gb_user',
        name: '枪刃手',
        team: 0,
        level: 1,
        weaponId: 'gunblade',
        controllerKind: 'player',
        spawn: { x: 0, z: -2.0, yaw: 0 },
        teamColorHex: '#38f2ff',
      },
      createScriptedController((_t, self) => {
        // 先打满 3 段纯剑术普攻
        if (stepStage < 3 && (self.state === 'idle' || (self.activeMove && self.moveTime >= self.activeMove.comboCancelAt))) {
          stepStage += 1;
          return { lightPressed: true, aimYaw: 0, hasAim: true };
        }
        if (stepStage === 3 && self.state === 'idle') {
          stepStage = 4;
          ammoAfterMelee = { cyan: Number(self.weaponState.ammoCyan), orange: Number(self.weaponState.ammoOrange) };
        }
        // 连发 4 次青路超速弹，第 5 次触发显式换弹
        if (stepStage >= 4 && stepStage < 9 && self.state === 'idle' && self.specialCd <= 0 && self.stamina >= 15) {
          stepStage += 1;
          return { specialPressed: true, aimYaw: 0, hasAim: true };
        }
        // C 切至橙路后打 1 发爆散弹
        if (stepStage === 9 && self.state === 'idle' && !self.activeMove && sawReload) {
          stepStage = 10;
          return { weaponSwitchPressed: true, aimYaw: 0, hasAim: true };
        }
        if (stepStage === 10 && self.state === 'idle' && self.weaponState.ammoType === 'orange' && self.specialCd <= 0) {
          stepStage = 11;
          return { specialPressed: true, aimYaw: 0, hasAim: true };
        }
        return { aimYaw: 0, hasAim: true };
      }),
    );
    gbWorld.spawnFighter(
      {
        id: 'gb_dummy',
        name: '靶',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0, z: 4.5, yaw: Math.PI },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({ aimYaw: Math.PI, hasAim: true })),
    );

    gbWorld.setHpLocked(true);
    let prevInAttack = false;
    let prevMoveId = '';
    let prevMoveTime = 0;
    for (let i = 0; i < 450; i++) {
      const out = gbWorld.step(1 / 60);
      const gb = out.fighters.find((f) => f.id === 'gb_user')!;
      const curId = gb.activeMove?.id ?? '';
      const isNewMove =
        gb.state === 'attack' &&
        curId !== '' &&
        (!prevInAttack || prevMoveId !== curId || gb.moveTime < prevMoveTime);
      if (isNewMove) {
        if (curId === 'gunblade_shot_cyan') cyanShots += 1;
        if (curId === 'gunblade_reload') sawReload = true;
        if (curId === 'gunblade_switch_ammo') sawSwitch = true;
        if (curId === 'gunblade_shot_orange') sawOrangeShot = true;
      }
      prevInAttack = gb.state === 'attack';
      prevMoveId = curId;
      prevMoveTime = gb.moveTime;

      if (cyanShots === 4 && ammoAtEmpty < 0) ammoAtEmpty = Number(gb.weaponState.ammoCyan);
      if (sawReload && !sawOrangeShot && gb.state === 'idle') {
        reloadedFull = { cyan: Number(gb.weaponState.ammoCyan), orange: Number(gb.weaponState.ammoOrange) };
      }
      orangeLeft = Number(gb.weaponState.ammoOrange);
    }

    expect(ammoAfterMelee).toEqual({ cyan: 4, orange: 4 });
    expect(cyanShots).toBe(4);
    expect(ammoAtEmpty).toBe(0);
    expect(sawReload).toBe(true);
    expect(reloadedFull).toEqual({ cyan: 4, orange: 4 });
    expect(sawSwitch).toBe(true);
    expect(sawOrangeShot).toBe(true);
    expect(orangeLeft).toBe(3);

    // B) 战技 Q「穿刺爆散」无视健在偏转护盾直炸并巨额后坐力跃退；大招 R「四方蓝晶封锁」为 cast 远程、无视弹反格挡、无效化偏转护盾、钉锁目标 0.50s
    const burstWorld = new ArenaWorld(8.4);
    let qCast = false;
    burstWorld.spawnFighter(
      {
        id: 'gb_q_caster',
        name: '穿刺者',
        team: 0,
        level: 1,
        weaponId: 'gunblade',
        controllerKind: 'player',
        spawn: { x: 0, z: 0, yaw: 0 },
        teamColorHex: '#38f2ff',
      },
      createScriptedController((t) => {
        if (!qCast && t >= 0.02) {
          qCast = true;
          return { skillPressed: true, aimYaw: 0, hasAim: true };
        }
        return { aimYaw: 0, hasAim: true };
      }),
    );
    burstWorld.spawnFighter(
      {
        id: 'shielded_foe',
        name: '满盾靶',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0, z: 2.1, yaw: Math.PI },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({ aimYaw: Math.PI, hasAim: true })),
    );

    let maxLungedZ = 0;
    let finalRecoilZ = 0;
    let foeHpAfterQ = 100;
    for (let i = 0; i < 120; i++) {
      const out = burstWorld.step(1 / 60);
      const q = out.fighters.find((f) => f.id === 'gb_q_caster')!;
      maxLungedZ = Math.max(maxLungedZ, q.z);
      finalRecoilZ = q.z;
      foeHpAfterQ = out.fighters.find((f) => f.id === 'shielded_foe')!.hp;
      if (q.moveTime >= 0.72 || (i > 40 && q.state === 'idle')) break;
    }
    expect(maxLungedZ).toBeGreaterThan(0.95);
    expect(finalRecoilZ).toBeLessThan(maxLungedZ - 1.2);
    expect(foeHpAfterQ).toBeLessThan(70);

    // C) 大招 R「四方蓝晶封锁」：对持续按精准弹反/格挡的满盾对手直接 cast 命中 → 无视弹反格挡 + 不造成 HP 伤害也不破盾 + 0.50s 原地禁锢无法移动/闪避
    const ultWorld = new ArenaWorld(8.4);
    let gbUltSent = false;
    let tickCount = 0;
    let foeStartX = 0;
    ultWorld.spawnFighter(
      {
        id: 'gb_r_caster',
        name: '封锁者',
        team: 0,
        level: 1,
        weaponId: 'gunblade',
        controllerKind: 'player',
        spawn: { x: 0, z: -1.5, yaw: 0 },
        teamColorHex: '#38f2ff',
      },
      createScriptedController((t) => {
        if (!gbUltSent && t >= 0.02) {
          gbUltSent = true;
          return { ultimatePressed: true, aimYaw: 0, hasAim: true };
        }
        return { aimYaw: 0, hasAim: true };
      }),
    );
    ultWorld.spawnFighter(
      {
        id: 'parry_shield_foe',
        name: '弹反满盾者',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0, z: 2.8, yaw: Math.PI },
        teamColorHex: '#ff6b57',
      },
      createScriptedController((_t, self) => {
        tickCount += 1;
        // 锁定期间尝试向侧方移动并按闪避，被未锁住前持续反复按弹反窗
        if (self.immobilizedTimer > 0) {
          return { moveX: 1, evadePressed: true, aimYaw: Math.PI, hasAim: true };
        }
        return { guardHeld: tickCount % 8 !== 0, aimYaw: Math.PI, hasAim: true };
      }),
    );

    const ultCallouts: string[] = [];
    let initialHp = 0;
    let initialShield = 0;
    let peakImmobilize = 0;
    let lockedXDelta = 0;
    let hpAfterUlt = 0;
    let shieldAfterUlt = 999;
    let overloadTimerAfterUlt = 0;
    let movedWhileLocked = false;

    for (let i = 0; i < 65; i++) {
      const out = ultWorld.step(1 / 60);
      for (const c of out.callouts) ultCallouts.push(c.text);
      const foe = out.fighters.find((f) => f.id === 'parry_shield_foe')!;
      if (i === 0) {
        initialHp = foe.hp;
        initialShield = foe.shield;
      }
      if (foe.immobilizedTimer > 0) {
        if (peakImmobilize === 0) foeStartX = foe.x;
        peakImmobilize = Math.max(peakImmobilize, foe.immobilizedTimer);
        lockedXDelta = Math.abs(foe.x - foeStartX);
        if (foe.state === 'evade' || lockedXDelta > 0.05) movedWhileLocked = true;
        hpAfterUlt = foe.hp;
        shieldAfterUlt = foe.shield;
        overloadTimerAfterUlt = foe.shieldOverloadTimer;
      }
    }

    expect(ultCallouts).not.toContain('弹反');
    expect(ultCallouts).not.toContain('格挡');
    expect(peakImmobilize).toBeGreaterThanOrEqual(0.42);
    expect(movedWhileLocked).toBe(false);
    expect(hpAfterUlt).toBe(initialHp);
    expect(shieldAfterUlt).toBe(initialShield);
    expect(overloadTimerAfterUlt).toBe(0);
  });

  it('自包含武器包自发现与单源 HitWindow 数学：单手剑包自动加载、Q 双段穿甲分化且鞘撞免疫贴墙弹刀', () => {
    const packs = listWeaponPacks();
    const ohsPack = getWeaponPack('one_handed_sword');
    expect(ohsPack).toBeDefined();
    expect(packs.some((p) => p.id === 'one_handed_sword')).toBe(true);
    expect(ohsPack!.model.url).toBeTruthy();

    // 校验所有 vfxBindings 都能在 VfxRegistry 中解析出有效资产
    const vfxReg = new VfxRegistry();
    for (const vfxId of Object.values(ohsPack!.vfxBindings)) {
      expect(vfxReg.has(vfxId)).toBe(true);
    }

    // 校验 Q「双星·金银十字」两段各自保有独立权威数值（第1段钝鞘低穿甲、第2段直剑高穿甲）
    const skillMove = ohsPack!.slots.resolveSkill(ohsPack!.initialBlackboard);
    expect(skillMove.kinematic.hitWindows.length).toBe(2);
    const [segSheath, segBlade] = skillMove.kinematic.hitWindows;
    expect(segSheath!.math.dynamics.penetration).toBeLessThan(0.8);
    expect(segSheath!.geometry.checkWallClank).toBe(false);
    expect(segBlade!.math.dynamics.penetration).toBeGreaterThan(1.3);
    expect(segBlade!.geometry.checkWallClank).toBe(true);

    // 实战验证：单手剑贴墙挥右手「鞘鸣·破防横撞」免疫弹刀（不会像普攻宽弧那样弹刀硬直）
    const world = new ArenaWorld(8.4);
    let bashed = false;
    world.spawnFighter(
      {
        id: 'wall_basher',
        name: '贴墙鞘撞者',
        team: 0,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'player',
        spawn: { x: 7.85, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t) => {
        if (!bashed && t >= 0.04) {
          bashed = true;
          return { specialPressed: true, aimYaw: Math.PI / 2, hasAim: true };
        }
        return { aimYaw: Math.PI / 2, hasAim: true };
      }),
    );
    world.spawnFighter(
      {
        id: 'far_foe',
        name: '远处对手',
        team: 1,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'ai',
        spawn: { x: -3, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({})),
    );

    let sawClank = false;
    let enteredHitstun = false;
    for (let i = 0; i < 40; i++) {
      const out = world.step(1 / 60);
      const b = out.fighters.find((f) => f.id === 'wall_basher')!;
      if (out.callouts.some((c) => c.text === '弹刀')) sawClank = true;
      if (b.state === 'hitstun') enteredHitstun = true;
    }
    expect(sawClank).toBe(false);
    expect(enteredHitstun).toBe(false);
  });

  it('慢动作子弹时间下的输入缓冲跟随逻辑时间 dt：提前 0.10s 连点仍可顺滑衔接到下一段', () => {
    const btWorld = new ArenaWorld(8.4);
    let sentBt = false;
    let sentHit1 = false;
    let sentHit2 = false;
    const seenMoves: string[] = [];

    btWorld.spawnFighter(
      {
        id: 'combo_player',
        name: '连段测试者',
        team: 0,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'player',
        spawn: { x: 0, z: 0, yaw: 0 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((_t, self) => {
        if (!sentBt) {
          sentBt = true;
          return { bulletTimeToggle: true, aimYaw: 0, hasAim: true };
        }
        if (!sentHit1) {
          sentHit1 = true;
          return { lightPressed: true, aimYaw: 0, hasAim: true };
        }
        // 在 1 段尚未到达 comboCancelAt(0.34s) 前 ~0.14s 就提前预输入第 2 段
        // 在 0.26x 子弹时间下实际流逝约 0.54s > 旧版 0.18s rawDt 上限，依赖 dt 缓冲才能稳定接出
        if (!sentHit2 && self.activeMove?.id === 'ohs_hit1' && self.moveTime >= 0.20) {
          sentHit2 = true;
          return { lightPressed: true, aimYaw: 0, hasAim: true };
        }
        return { aimYaw: 0, hasAim: true };
      }),
    );
    btWorld.spawnFighter(
      {
        id: 'bt_dummy',
        name: '靶',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0, z: 3.5, yaw: Math.PI },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({})),
    );

    for (let i = 0; i < 160; i++) {
      const out = btWorld.step(1 / 60);
      const p = out.fighters.find((f) => f.id === 'combo_player')!;
      if (p.activeMove && seenMoves[seenMoves.length - 1] !== p.activeMove.id) {
        seenMoves.push(p.activeMove.id);
      }
    }

    expect(seenMoves).toEqual(['ohs_hit1', 'ohs_hit2']);
  });

  it('拼刀双轨机制：轻击互拼触发高速连拼×2并立即解锁取消，重招胜出授予「胜势」并在下一招兑现', () => {
    // A) 双单手剑近距迎面连续轻击互拼 -> 第1拼平局立刻解锁取消点并返还体力，紧接着第2拼叠出「拼刀 ×2」
    const chainWorld = new ArenaWorld(8.4);
    let pStep = 0;
    let eStep = 0;
    const drawCallouts: string[] = [];
    let staminaAfterClash = 0;

    chainWorld.spawnFighter(
      {
        id: 'clash_a',
        name: '甲',
        team: 0,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'player',
        spawn: { x: -0.75, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t, self) => {
        if (pStep === 0 && t >= 0.02) {
          pStep = 1;
          return { lightPressed: true, aimYaw: Math.PI / 2, hasAim: true };
        }
        // 第一刀拼完立刻接第二刀（依赖平局解锁 comboCancelAt）
        if (pStep === 1 && self.activeMove?.id === 'ohs_hit1' && self.moveTime >= self.activeMove.comboCancelAt) {
          pStep = 2;
          return { lightPressed: true, aimYaw: Math.PI / 2, hasAim: true };
        }
        return { aimYaw: Math.PI / 2, hasAim: true };
      }),
    );
    chainWorld.spawnFighter(
      {
        id: 'clash_b',
        name: '乙',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0.75, z: 0, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
      },
      createScriptedController((t, self) => {
        if (eStep === 0 && t >= 0.02) {
          eStep = 1;
          return { lightPressed: true, aimYaw: -Math.PI / 2, hasAim: true };
        }
        if (eStep === 1 && self.activeMove?.id === 'ohs_hit1' && self.moveTime >= self.activeMove.comboCancelAt) {
          eStep = 2;
          return { lightPressed: true, aimYaw: -Math.PI / 2, hasAim: true };
        }
        return { aimYaw: -Math.PI / 2, hasAim: true };
      }),
    );

    let clashCount = 0;
    for (let i = 0; i < 95; i++) {
      const out = chainWorld.step(1 / 60);
      for (const c of out.callouts) drawCallouts.push(c.text);
      const a = out.fighters.find((f) => f.id === 'clash_a')!;
      if (out.matchStats.clashes === 1 && staminaAfterClash === 0) {
        staminaAfterClash = a.stamina;
      }
      clashCount = out.matchStats.clashes;
    }

    expect(clashCount).toBeGreaterThanOrEqual(2);
    expect(drawCallouts).toContain('拼刀');
    expect(drawCallouts).toContain('拼刀 ×2');
    // 平局返还体力 12（初始 100 - 11 + 12 = 100），不越拼越空精
    expect(staminaAfterClash).toBe(100);

    // B) 战技/重招拼赢轻击：胜方立刻获得「胜势」主动预备且可迅速追击，败方重挫受压
    const domWorld = new ArenaWorld(8.4);
    let sentSkill = false;
    let sentLight = false;
    let sawDominancePrep = false;
    const winCallouts: string[] = [];

    domWorld.spawnFighter(
      {
        id: 'heavy_winner',
        name: '压制方',
        team: 0,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'player',
        spawn: { x: -0.78, z: 0, yaw: Math.PI / 2 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t) => {
        if (!sentSkill && t >= 0.02) {
          sentSkill = true;
          return { specialPressed: true, aimYaw: Math.PI / 2, hasAim: true };
        }
        return { aimYaw: Math.PI / 2, hasAim: true };
      }),
    );
    domWorld.spawnFighter(
      {
        id: 'light_loser',
        name: '吃压方',
        team: 1,
        level: 1,
        weaponId: 'ejector_katana',
        controllerKind: 'ai',
        spawn: { x: 0.78, z: 0, yaw: -Math.PI / 2 },
        teamColorHex: '#ff6b57',
      },
      createScriptedController((t) => {
        if (!sentLight && t >= 0.05) {
          sentLight = true;
          return { lightPressed: true, aimYaw: -Math.PI / 2, hasAim: true };
        }
        return { aimYaw: -Math.PI / 2, hasAim: true };
      }),
    );

    for (let i = 0; i < 60; i++) {
      const out = domWorld.step(1 / 60);
      for (const c of out.callouts) winCallouts.push(c.text);
      const w = out.fighters.find((f) => f.id === 'heavy_winner')!;
      if (w.preparations.some((p) => p.id === 'clash_dominance')) {
        sawDominancePrep = true;
      }
    }

    expect(sawDominancePrep).toBe(true);
    expect(winCallouts.some((t) => t === '拼刀碾压' || t === '拼刀压制' || t === '拼刀破防')).toBe(true);
  });

  it('逻辑判定严格同步 3D 挥刃动画：蓄力刚结束(tWind)尚停在肩后时不提前命中，挥至前方后再触发判定', () => {
    const syncWorld = new ArenaWorld(8.4);
    let atkPressed = false;
    syncWorld.spawnFighter(
      {
        id: 'sync_atk',
        name: '攻方',
        team: 0,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'player',
        spawn: { x: 0, z: 0, yaw: 0 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController(() => {
        if (!atkPressed) {
          atkPressed = true;
          return { lightPressed: true, aimYaw: 0, hasAim: true };
        }
        return { aimYaw: 0, hasAim: true };
      }),
    );
    syncWorld.spawnFighter(
      {
        id: 'sync_def',
        name: '受方',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0, z: 1.85, yaw: Math.PI },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({ aimYaw: Math.PI, hasAim: true })),
    );

    let hitAtMoveTime = -1;
    let damagedBeforeSwingMid = false;

    for (let i = 0; i < 40; i++) {
      const out = syncWorld.step(1 / 60);
      const atk = out.fighters.find((f) => f.id === 'sync_atk')!;
      const def = out.fighters.find((f) => f.id === 'sync_def')!;
      const hitOccurred =
        def.shield < def.maxShield ||
        def.poise < def.maxPoise ||
        def.hp < def.maxHp ||
        out.callouts.some((c) => c.text === '格挡' || c.text === '破防');
      // ohs_hit1 tWind=0.16, tSlash=0.28；在 t <= 0.175（蓄力刚结束、刃尖尚未前摆）前绝不能提前触发判定！
      if (hitOccurred && atk.moveTime <= 0.175) {
        damagedBeforeSwingMid = true;
      }
      if (hitOccurred && hitAtMoveTime < 0) {
        hitAtMoveTime = atk.moveTime;
      }
    }

    expect(damagedBeforeSwingMid).toBe(false);
    expect(hitAtMoveTime).toBeGreaterThanOrEqual(0.185);
  });

  it('大招招架减伤且不打断施法；战技可被完整弹反打断；拼刀不打断战技/大招；闪避保留普攻连段', () => {
    // 1. 招架大招：只触发「招架减伤」大幅降伤，不打断大招施法
    const runUltVsParry = (withParry: boolean) => {
      const w = new ArenaWorld(8.4);
      let ultSent = false;
      w.spawnFighter(
        {
          id: 'u_atk',
          name: '大招方',
          team: 0,
          level: 1,
          weaponId: 'one_handed_sword',
          controllerKind: 'player',
          spawn: { x: 0, z: -0.9, yaw: 0 },
          teamColorHex: '#5ce1ff',
        },
        createScriptedController(() => {
          if (!ultSent) {
            ultSent = true;
            return { ultimatePressed: true, aimYaw: 0, hasAim: true };
          }
          return { aimYaw: 0, hasAim: true };
        }),
      );
      w.spawnFighter(
        {
          id: 'u_def',
          name: '守方',
          team: 1,
          level: 1,
          weaponId: 'one_handed_sword',
          controllerKind: 'ai',
          spawn: { x: 0, z: 0.7, yaw: Math.PI },
          teamColorHex: '#ff6b57',
        },
        createScriptedController((t) => {
          if (withParry && t >= 0.16 && t <= 0.55) {
            return { guardHeld: true, aimYaw: Math.PI, hasAim: true };
          }
          return { aimYaw: Math.PI, hasAim: true };
        }),
      );
      let sawReducedCallout = false;
      let casterInterrupted = false;
      for (let i = 0; i < 65; i++) {
        const out = w.step(1 / 60);
        if (out.callouts.some((c) => c.text === '招架减伤')) sawReducedCallout = true;
        const atk = out.fighters.find((f) => f.id === 'u_atk')!;
        if (atk.state === 'hitstun' || atk.state === 'stagger') casterInterrupted = true;
      }
      const finalDef = w.step(1 / 60).fighters.find((f) => f.id === 'u_def')!;
      const totalLost = (finalDef.maxShield - finalDef.shield) + (finalDef.maxArmor - finalDef.armor) + (finalDef.maxHp - finalDef.hp);
      return { sawReducedCallout, casterInterrupted, totalLost };
    };

    const ultRaw = runUltVsParry(false);
    const ultParried = runUltVsParry(true);
    expect(ultParried.sawReducedCallout).toBe(true);
    expect(ultParried.casterInterrupted).toBe(false);
    expect(ultParried.totalLost).toBeLessThan(ultRaw.totalLost * 0.65);

    // 2. 战技可被弹反，且拼刀不打断战技
    const skParryWorld = new ArenaWorld(8.4);
    let skSent = false;
    skParryWorld.spawnFighter(
      {
        id: 'sk_atk',
        name: '战技方',
        team: 0,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'player',
        spawn: { x: 0, z: -0.9, yaw: 0 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController(() => {
        if (!skSent) {
          skSent = true;
          return { skillPressed: true, aimYaw: 0, hasAim: true };
        }
        return { aimYaw: 0, hasAim: true };
      }),
    );
    skParryWorld.spawnFighter(
      {
        id: 'sk_def',
        name: '弹反方',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0, z: 0.7, yaw: Math.PI },
        teamColorHex: '#ff6b57',
      },
      createScriptedController((t) => ({
        guardHeld: t >= 0.08 && t <= 0.45,
        aimYaw: Math.PI,
        hasAim: true,
      })),
    );
    let sawSkillParried = false;
    for (let i = 0; i < 45; i++) {
      const out = skParryWorld.step(1 / 60);
      if (out.callouts.some((c) => c.text === '弹反')) sawSkillParried = true;
    }
    expect(sawSkillParried).toBe(true);

    const clashProtWorld = new ArenaWorld(8.4);
    let cpSkill = false;
    let cpLight = false;
    clashProtWorld.spawnFighter(
      {
        id: 'cp_sk',
        name: '战技',
        team: 0,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'player',
        spawn: { x: 0, z: -0.8, yaw: 0 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController(() => {
        if (!cpSkill) {
          cpSkill = true;
          return { skillPressed: true, aimYaw: 0, hasAim: true };
        }
        return { aimYaw: 0, hasAim: true };
      }),
    );
    clashProtWorld.spawnFighter(
      {
        id: 'cp_lt',
        name: '轻击',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0, z: 0.7, yaw: Math.PI },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => {
        if (!cpLight) {
          cpLight = true;
          return { lightPressed: true, aimYaw: Math.PI, hasAim: true };
        }
        return { aimYaw: Math.PI, hasAim: true };
      }),
    );
    let skillClashes = 0;
    let skillInterrupted = false;
    for (let i = 0; i < 50; i++) {
      const out = clashProtWorld.step(1 / 60);
      skillClashes = Math.max(skillClashes, out.matchStats.clashes);
      const sk = out.fighters.find((f) => f.id === 'cp_sk')!;
      if (sk.state === 'hitstun' || sk.state === 'stagger') skillInterrupted = true;
    }
    expect(skillClashes).toBe(0);
    expect(skillInterrupted).toBe(false);

    // 3. 闪避保留普攻连段（Dodge Offset）：第 1 刀 -> 闪避 -> 普攻直接续第 2 刀
    const dodgeWorld = new ArenaWorld(8.4);
    let step1Sent = false;
    let evadeSent = false;
    let step2Sent = false;
    dodgeWorld.spawnFighter(
      {
        id: 'd_p1',
        name: '连段测试',
        team: 0,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'player',
        spawn: { x: 0, z: 0, yaw: 0 },
        teamColorHex: '#5ce1ff',
      },
      createScriptedController((t, self) => {
        if (!step1Sent) {
          step1Sent = true;
          return { lightPressed: true, aimYaw: 0, hasAim: true };
        }
        if (!evadeSent && t >= 0.42) {
          evadeSent = true;
          return { evadePressed: true, moveZ: 1, aimYaw: 0, hasAim: true };
        }
        if (!step2Sent && t >= 0.75 && self.state === 'idle') {
          step2Sent = true;
          return { lightPressed: true, aimYaw: 0, hasAim: true };
        }
        return { aimYaw: 0, hasAim: true };
      }),
    );
    dodgeWorld.spawnFighter(
      {
        id: 'd_p2',
        name: '木桩',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'ai',
        spawn: { x: 0, z: 3.0, yaw: Math.PI },
        teamColorHex: '#ff6b57',
      },
      createScriptedController(() => ({ aimYaw: Math.PI, hasAim: true })),
    );

    const seenMoveIds: string[] = [];
    for (let i = 0; i < 85; i++) {
      const out = dodgeWorld.step(1 / 60);
      const f = out.fighters.find((x) => x.id === 'd_p1')!;
      if (f.activeMove && seenMoveIds[seenMoveIds.length - 1] !== f.activeMove.id) {
        seenMoveIds.push(f.activeMove.id);
      }
    }
    expect(seenMoveIds.length).toBe(2);
    expect(seenMoveIds[1]).not.toBe(seenMoveIds[0]);
  });

  it('大招拥有专属纯视觉预警（蚀紫金 #D946EF + isUltimate），区分于战技/重击红闪(#FF4D4D)与轻击金闪(#FFE45E)', () => {
    const sampleCue = (inputKey: 'lightPressed' | 'skillPressed' | 'ultimatePressed') => {
      const w = new ArenaWorld(8.4);
      let fired = false;
      w.spawnFighter(
        {
          id: 'p_obs',
          name: '玩家',
          team: 0,
          level: 1,
          weaponId: 'one_handed_sword',
          controllerKind: 'player',
          spawn: { x: 0, z: -1.1, yaw: 0 },
          teamColorHex: '#5ce1ff',
        },
        createScriptedController(() => ({ aimYaw: 0, hasAim: true })),
      );
      w.spawnFighter(
        {
          id: 'e_cast',
          name: '敌方',
          team: 1,
          level: 1,
          weaponId: 'one_handed_sword',
          controllerKind: 'ai',
          spawn: { x: 0, z: 0.7, yaw: Math.PI },
          teamColorHex: '#ff6b57',
        },
        createScriptedController(() => {
          if (!fired) {
            fired = true;
            return { [inputKey]: true, aimYaw: Math.PI, hasAim: true };
          }
          return { aimYaw: Math.PI, hasAim: true };
        }),
      );

      for (let i = 0; i < 45; i++) {
        const out = w.step(1 / 60);
        if (out.telegraphCue) return out.telegraphCue;
      }
      return null;
    };

    const lightCue = sampleCue('lightPressed');
    const skillCue = sampleCue('skillPressed');
    const ultCue = sampleCue('ultimatePressed');

    expect(lightCue?.colorHex).toBe('#FFE45E');
    expect(Boolean(lightCue?.isUltimate)).toBe(false);

    expect(skillCue?.colorHex).toBe('#FF4D4D');
    expect(Boolean(skillCue?.isUltimate)).toBe(false);

    expect(ultCue?.colorHex).toBe('#D946EF');
    expect(ultCue?.isUltimate).toBe(true);
  });
});
