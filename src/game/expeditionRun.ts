import {
  ArenaWorld,
  rest,
  type ArenaFrameOutput,
  type FighterConfig,
  type FighterController,
  type FighterSnapshot,
} from '../arena/index.js';
import { getCreatureProfile } from '../arena/creatureKits.js';
import { ExplorationFloor, MAX_ENCOUNTER_HUMANOIDS, type ExplorationMode, type Resident } from './exploration.js';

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
  private residentController(r: Resident): FighterController {
    const profile = getCreatureProfile(r.weapon);
    const reach = profile?.attackRange ?? 1.65;
    const interval = profile?.interval ?? (r.champion ? 1.65 : 2.5);
    let nextAttack = this.world.elapsedWorldTime + 0.65;
    let attacks = 0;
    return {
      kind: 'ai',
      update: (self, all) => {
        const input = rest(self.yaw);
        const target = all.find(actor => actor.controllerKind === 'player' && actor.state !== 'dead');
        if (!target || self.state === 'dead' || self.state === 'attack' ||
            self.state === 'hitstun' || self.state === 'stagger') return input;
        const distance = Math.hypot(target.x - self.x, target.z - self.z);
        const now = this.world.elapsedWorldTime;
        const next = attacks + 1;
        const fold = r.champion && next % 4 === 2 && self.resonanceCharges;
        const weaponReady = r.humanoid && !fold && now >= nextAttack;
        if ((!weaponReady && distance > reach) || !this.floor.lineOpen(self.x, self.z, target.x, target.z)) {
          const p = this.floor.nextStep(self.x, self.z, target.x, target.z);
          const dx = p.x - self.x, dz = p.z - self.z, length = Math.hypot(dx, dz);
          if (length > 0.01) {
            input.moveX = dx / length;
            input.moveZ = dz / length;
          }
          return input;
        }
        input.hasAim = true;
        input.aimYaw = Math.atan2(target.x - self.x, target.z - self.z);
        if (now >= nextAttack) {
          if (fold) input.resonancePressed = true;
          else {
            const choice = r.champion && next % 4 === 0 && self.ultimateEnergy >= 100 ? 'ultimatePressed'
              : r.champion && next % 3 === 0 && self.skillCd <= 0 ? 'skillPressed' : 'lightPressed';
            const aimed = this.world.aimNpcAttack(self.id, target.id, choice);
            if (!aimed[choice]) return aimed;
            Object.assign(input, aimed);
          }
          attacks = next;
          nextAttack = now + interval;
        } else if (profile?.keepDistance && distance > 0 && distance < profile.keepDistance) {
          input.moveX = (self.x - target.x) / distance;
          input.moveZ = (self.z - target.z) / distance;
        } else if (r.humanoid && attacks > 0 && now > nextAttack - 0.45) {
          input.guardHeld = true;
        }
        return input;
      },
    };
  }
  private syncResidents(player: FighterSnapshot, frame: ArenaFrameOutput) {
    const floor = this.floor;
    let activeHumanoids = 0;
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
      } else if (f.state !== 'dead' && !getCreatureProfile(f.weaponId)) {
        activeHumanoids++;
      }
    }
    for (const r of floor.residents) {
      if (this.awake.has(r.id) || floor.defeated.has(r.id) || (r.champion && floor.eventState === 'waiting'))
        continue;
      if (Math.hypot(r.x - player.x, r.z - player.z) > 10 || !floor.lineOpen(player.x, player.z, r.x, r.z))
        continue;
      if (r.humanoid && activeHumanoids >= MAX_ENCOUNTER_HUMANOIDS) continue;
      if (!this.world.wakeFighter(r.id))
        this.world.spawnFighter(
          {
            id: r.id,
            name: getCreatureProfile(r.weapon)?.name ?? (r.champion ? '守擂者' : '巡守'),
            team: 1,
            level: r.champion ? 3 : 1,
            encounterRole: r.humanoid ? (r.champion ? 'warden' : 'patrol') : undefined,
            resonanceSkill: r.champion ? 'res_space_fold_step' : undefined,
            weaponId: r.weapon,
            controllerKind: 'ai',
            spawn: { x: r.x, z: r.z, yaw: Math.atan2(player.x - r.x, player.z - r.z) },
            teamColorHex: r.champion ? '#f4c36e' : '#ee8a78',
            bodyTintHex: '#746267',
          },
          this.residentController(r),
        );
      this.awake.add(r.id);
      if (r.humanoid) activeHumanoids++;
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
