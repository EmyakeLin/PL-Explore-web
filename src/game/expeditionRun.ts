import {
  ArenaWorld,
  TacticalAIController,
  type ArenaFrameOutput,
  type FighterConfig,
  type FighterController,
  type FighterSnapshot,
} from '../arena/index.js';
import { ExplorationFloor, type ExplorationMode } from './exploration.js';

export class ExpeditionRun {
  floor!: ExplorationFloor;
  world!: ArenaWorld;
  state: 'playing' | 'defeated' | 'complete' = 'playing';
  messageUntil = 0;
  private awake = new Set<string>();
  constructor(
    readonly mode: ExplorationMode,
    readonly seed: number,
    private readonly hero: FighterConfig,
    private readonly playerController: () => FighterController,
  ) {
    this.enter(1);
  }
  private enter(n: number, traveller?: FighterSnapshot) {
    this.world?.dispose();
    this.floor = new ExplorationFloor(this.mode, n, this.seed);
    this.world = new ArenaWorld(1024, this.floor);
    this.world.spawnFighter({ ...this.hero, spawn: { x: 0, z: 0, yaw: Math.PI } }, this.playerController());
    if (traveller) this.world.restoreTraveller(traveller);
    this.awake.clear();
  }
  private syncResidents(player: FighterSnapshot, frame: ArenaFrameOutput) {
    const floor = this.floor;
    for (const f of frame.fighters) {
      if (f.controllerKind === 'player') continue;
      if (f.state === 'dead' && !floor.defeated.has(f.id)) {
        floor.defeat(f.id);
        if (floor.eventState === 'done') this.messageUntil = this.world.elapsedWorldTime + 3;
      }
      if (Math.hypot(f.x - player.x, f.z - player.z) > 17 || (f.state === 'dead' && f.stateTime > 1.5)) {
        const resident = floor.residents.find((r) => r.id === f.id)!;
        resident.x = f.x;
        resident.z = f.z;
        this.world.sleepFighter(f.id);
        this.awake.delete(f.id);
      }
    }
    for (const r of floor.residents) {
      if (this.awake.has(r.id) || floor.defeated.has(r.id) || (r.champion && floor.eventState === 'waiting'))
        continue;
      if (Math.hypot(r.x - player.x, r.z - player.z) > 10 || !floor.lineOpen(player.x, player.z, r.x, r.z))
        continue;
      if (!this.world.wakeFighter(r.id))
        this.world.spawnFighter(
          {
            id: r.id,
            name: r.champion ? '守擂者' : '巡守',
            team: 1,
            level: this.hero.level + (r.champion ? 2 : 0),
            weaponId: r.weapon,
            controllerKind: 'ai',
            spawn: { x: r.x, z: r.z, yaw: Math.atan2(player.x - r.x, player.z - r.z) },
            teamColorHex: r.champion ? '#f4c36e' : '#ee8a78',
            bodyTintHex: '#746267',
          },
          new TacticalAIController(),
        );
      this.awake.add(r.id);
    }
  }
  step(dt: number): ArenaFrameOutput {
    const frame = this.world.step(dt);
    const player = frame.fighters[0]!;
    if (player.state === 'dead') this.state = 'defeated';
    if (this.state === 'playing') {
      const revision = this.floor.revision;
      this.floor.arrive(player.x, player.z);
      if (this.floor.revision !== revision) this.world.invalidateBranches();
      this.syncResidents(player, frame);
    }
    return frame;
  }
  interact() {
    if (this.state !== 'playing') return;
    const player = this.world.getSnapshots()[0]!;
    const marker = this.floor.near(player.x, player.z);
    if (!marker || player.state === 'dead') return;
    const before = this.floor.revision;
    const outcome = this.floor.interact(marker);
    if (this.floor.revision !== before) this.world.invalidateBranches();
    if (outcome === 'heal') this.world.supplyTraveller();
    if (outcome === 'warp' && this.floor.warpTo)
      this.world.warpTraveller(this.floor.warpTo.x, this.floor.warpTo.z);
    if (outcome === 'complete') this.state = 'complete';
    if (outcome === 'descend') {
      this.enter(this.floor.floor + 1, player);
      this.messageUntil = 0;
    } else this.messageUntil = this.world.elapsedWorldTime + 4;
  }
  dispose() {
    this.world.dispose();
  }
}
