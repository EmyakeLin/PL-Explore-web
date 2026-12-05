import { ArenaWorld, type ArenaFrameOutput, type FighterConfig, type FighterSnapshot } from '../arena/index.js';
import { getCreatureProfile } from '../arena/creatureKits.js';
import { creatureController } from './creatureController.js';
import { humanoidController } from './humanoidController.js';
import { onHealingPad, trialTerrain, TRIAL_ENEMY_RADIUS, TRIAL_SIZE } from './trialTerrain.js';

const reinforcements = ['one_handed_sword', 'lantern_moth', 'shale_crawler', 'ejector_katana', 'prism_newt', 'echo_cup', 'copper_ram'] as const;
const secondsPerEnemy = 15;

function nearbyEnemyCount(hero: FighterSnapshot, fighters: readonly FighterSnapshot[]): number {
  return fighters.filter(f => f.team !== hero.team && f.state !== 'dead' &&
    Math.hypot(f.x - hero.x, f.z - hero.z) <= TRIAL_ENEMY_RADIUS).length;
}

export class SurvivalTrial {
  private spawned = 1;
  private lastSpawnTime = 0;

  constructor(private readonly world: ArenaWorld, private readonly opponent: FighterConfig) {}

  private spawn(hero: FighterSnapshot, fighters: readonly FighterSnapshot[]): boolean {
    // Rotate the approach each time. Find the nearest clear tile to the preferred entry point.
    const angle = this.spawned * 2.4;
    const preferredX = hero.x + 14 * Math.sin(angle), preferredZ = hero.z + 14 * Math.cos(angle);
    const live = fighters.filter(f => f.state !== 'dead');
    let best = Infinity, spawnX = 0, spawnZ = 0;
    const firstCell = (trialTerrain.cellSize - TRIAL_SIZE) / 2;
    for (let x = firstCell; x < TRIAL_SIZE / 2; x += trialTerrain.cellSize) {
      for (let z = firstCell; z < TRIAL_SIZE / 2; z += trialTerrain.cellSize) {
        const score = (x - preferredX) ** 2 + (z - preferredZ) ** 2;
        const distance = Math.hypot(x - hero.x, z - hero.z);
        if (score >= best || !trialTerrain.openCell(x / trialTerrain.cellSize, z / trialTerrain.cellSize) ||
            distance < 10 || distance > TRIAL_ENEMY_RADIUS || onHealingPad(x, z) ||
            live.some(f => Math.hypot(x - f.x, z - f.z) < 2.5)) continue;
        best = score; spawnX = x; spawnZ = z;
      }
    }
    if (!Number.isFinite(best)) return false;
    const weaponId = reinforcements[(this.spawned - 1) % reinforcements.length]!;
    const profile = getCreatureProfile(weaponId);
    const base = profile ? this.opponent : {
      controllerKind: 'ai' as const, team: this.opponent.team, teamColorHex: this.opponent.teamColorHex,
      bodyTintHex: this.opponent.bodyTintHex, level: 1, gearTier: 1, encounterRole: 'patrol' as const,
    };
    this.spawned++;
    this.world.spawnFighter({
      ...base, id: 'trial-' + this.spawned, weaponId,
      name: profile?.name ?? (weaponId === 'one_handed_sword' ? '单手剑巡守' : '弹射刀巡守'),
      spawn: { x: spawnX, z: spawnZ, yaw: Math.atan2(hero.x - spawnX, hero.z - spawnZ) },
    }, profile ? creatureController(profile, this.world, trialTerrain) : humanoidController(this.world, trialTerrain));
    this.lastSpawnTime = this.world.elapsedWorldTime;
    return true;
  }

  step(dt: number): ArenaFrameOutput {
    const frame = this.world.step(dt);
    const hero = frame.fighters.find(f => f.controllerKind === 'player')!;
    let alive = nearbyEnemyCount(hero, frame.fighters);
    const elapsed = this.world.elapsedWorldTime - this.lastSpawnTime;
    if (frame.winnerTeam === null && elapsed + 1e-8 >= alive * secondsPerEnemy && this.spawn(hero, frame.fighters)) {
      frame.fighters = this.world.getSnapshots();
      alive = nearbyEnemyCount(hero, frame.fighters);
    }
    if (this.world.removeDefeatedOpponents()) frame.fighters = this.world.getSnapshots();
    frame.trial = { alive, nextSpawnSec: Math.max(0, alive * secondsPerEnemy - (this.world.elapsedWorldTime - this.lastSpawnTime)) };
    return frame;
  }
}
