import { rest, type ArenaWorld, type CombatTerrain, type FighterController } from '../arena/index.js';

export function humanoidController(world: ArenaWorld, terrain: CombatTerrain, champion = false): FighterController {
  const reach = 1.65;
  const interval = champion ? 1.65 : 2.5;
  let nextAttack = world.elapsedWorldTime + 0.65;
  let attacks = 0;
  return {
    kind: 'ai',
    update: (self, all) => {
      const input = rest(self.yaw);
      const target = all.find(actor => actor.controllerKind === 'player' && actor.state !== 'dead');
      if (!target || self.state === 'dead' || self.state === 'attack' ||
          self.state === 'hitstun' || self.state === 'stagger') return input;
      const distance = Math.hypot(target.x - self.x, target.z - self.z);
      const now = world.elapsedWorldTime;
      const next = attacks + 1;
      const fold = champion && next % 4 === 2 && self.resonanceCharges;
      const weaponReady = !fold && now >= nextAttack;
      if ((!weaponReady && distance > reach) || !terrain.lineOpen(self.x, self.z, target.x, target.z)) {
        const p = terrain.nextStep(self.x, self.z, target.x, target.z);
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
          const choice = champion && next % 4 === 0 && self.ultimateEnergy >= 100 ? 'ultimatePressed'
            : champion && next % 3 === 0 && self.skillCd <= 0 ? 'skillPressed' : 'lightPressed';
          const aimed = world.aimNpcAttack(self.id, target.id, choice);
          if (!aimed[choice]) return aimed;
          Object.assign(input, aimed);
        }
        attacks = next;
        nextAttack = now + interval;
      } else if (attacks > 0 && now > nextAttack - 0.45) {
        input.guardHeld = true;
      }
      return input;
    },
  };
}
