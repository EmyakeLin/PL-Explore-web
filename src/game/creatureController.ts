import { rest, type ArenaWorld, type FighterController } from '../arena/index.js';
import type { CombatTerrain } from '../arena/arenaWorld.js';
import type { CreatureProfile } from '../arena/creatureKits.js';

const wakeDelay = .65;

export function creatureController(profile: CreatureProfile, world: ArenaWorld, terrain?: CombatTerrain): FighterController {
  let nextAttack = world.elapsedWorldTime + wakeDelay;
  return {
    kind: 'ai',
    update(self, all) {
      const input = rest(self.yaw);
      const target = all.find(f => f.team !== self.team && f.state !== 'dead');
      if (!target || self.state === 'dead' || self.state === 'attack' || self.state === 'hitstun' || self.state === 'stagger') return input;
      const dx = target.x - self.x, dz = target.z - self.z;
      const distance = Math.hypot(dx, dz);
      if (distance > profile.attackRange || (terrain && !terrain.lineOpen(self.x, self.z, target.x, target.z))) {
        const step = terrain?.nextStep(self.x, self.z, target.x, target.z) ?? target;
        const length = Math.hypot(step.x - self.x, step.z - self.z);
        if (length > .01) {
          input.moveX = (step.x - self.x) / length;
          input.moveZ = (step.z - self.z) / length;
        }
        return input;
      }
      if (world.elapsedWorldTime >= nextAttack) {
        const aimed = world.aimNpcAttack(self.id, target.id, 'lightPressed');
        if (aimed.lightPressed) nextAttack = world.elapsedWorldTime + profile.interval;
        return aimed;
      }
      input.hasAim = true;
      input.aimYaw = Math.atan2(dx, dz);
      if (profile.keepDistance && distance > 0 && distance < profile.keepDistance) {
        input.moveX = -dx / distance;
        input.moveZ = -dz / distance;
      }
      return input;
    },
  };
}
