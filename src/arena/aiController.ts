import type { FighterController, FighterInput, FighterSnapshot, CausalIntentNode } from './types.js';

export const ACTION_KEYS = ['lightPressed', 'specialPressed', 'skillPressed', 'ultimatePressed',
  'evadePressed', 'weaponReloadPressed', 'weaponSwitchPressed'] as const;
export type ActionKey = typeof ACTION_KEYS[number];
export type Choice = ActionKey | 'guardHeld' | 'approach' | 'retreat' | 'left' | 'right' | 'evadeRight' | 'evadeBack' | 'wait';

export function rest(yaw: number): FighterInput {
  return { moveX: 0, moveZ: 0, aimYaw: yaw, hasAim: false, guardHeld: false,
    lightPressed: false, specialPressed: false, skillPressed: false, ultimatePressed: false, evadePressed: false };
}

export function direct(input: FighterInput): boolean {
  return !!(input.holdInstinct || input.guardHeld || input.defensePressed || input.cycleWeaponPressed || input.moveX || input.moveZ) || ACTION_KEYS.some(key => input[key]);
}

export function intent(choice: Choice, dx: number, dz: number, first: boolean): FighterInput {
  const length = Math.hypot(dx, dz) || 1;
  const input = rest(Math.atan2(dx, dz));
  input.hasAim = true;
  if (choice === 'approach' || choice === 'retreat' || choice === 'evadeBack') {
    const sign = choice === 'approach' ? 1 : -1;
    input.moveX = sign * dx / length;
    input.moveZ = sign * dz / length;
    input.evadePressed = choice === 'evadeBack' && first;
  } else if (choice === 'left' || choice === 'right' || choice === 'evadePressed' || choice === 'evadeRight') {
    const side = choice === 'right' || choice === 'evadeRight' ? -1 : 1;
    input.moveX = side * dz / length;
    input.moveZ = -side * dx / length;
    input.evadePressed = first && (choice === 'evadePressed' || choice === 'evadeRight');
  } else if (choice === 'guardHeld') input.guardHeld = true;
  else if (choice !== 'wait') input[choice] = first;
  return input;
}

/** ArenaWorld owns the planner so it can branch the very same contact/animation kernel. */
export class TacticalAIController implements FighterController {
  readonly kind = 'ai' as const;
  readonly useInstinct = true;
  readonly tacticalCommands = ['specialPressed', 'skillPressed', 'ultimatePressed', 'weaponSwitchPressed', 'weaponReloadPressed'] as const;
  update(self: FighterSnapshot): FighterInput { return rest(self.yaw); }
}

/** Exact local Shapley values. Masks enable decisions in their original chronological order. */
export function marginalCredits(count: number, outcome: (mask: number) => number): number[] {
  if (count > 6 || count < 0 || !Number.isInteger(count)) throw new RangeError('invalid coalition size');
  if (count > 3) {
    // Deterministic antithetic permutations bound retrospective work for longer histories.
    const shares = Array<number>(count).fill(0);
    for (const reverse of [false, true]) {
      let mask = 0, previous = outcome(0);
      for (let i = 0; i < count; i++) {
        const bit = reverse ? count - 1 - i : i;
        mask |= 1 << bit;
        const next = outcome(mask);
        shares[bit]! += (next - previous) / 2;
        previous = next;
      }
    }
    return shares;
  }
  const size = 1 << count;
  const values = Array.from({ length: size }, (_, mask) => outcome(mask));
  const factorial = [1];
  for (let i = 1; i <= count; i++) factorial[i] = factorial[i - 1]! * i;
  return Array.from({ length: count }, (_, bit) => {
    let sum = 0;
    for (let mask = 0; mask < size; mask++) {
      if (mask & (1 << bit)) continue;
      let members = 0;
      for (let bits = mask; bits; bits &= bits - 1) members++;
      const weight = factorial[members]! * factorial[count - members - 1]! / factorial[count]!;
      sum += weight * (values[mask | (1 << bit)]! - values[mask]!);
    }
    return sum;
  });
}

export function eligibleIntents<T extends Pick<CausalIntentNode, 'startFrame' | 'time' | 'team'>>(
  history: readonly T[], team: number | ReadonlySet<number>, now: number, start: number, oldest: number, memory: number, cap: number,
): T[] {
  return history.filter(n => (typeof team === 'number' ? n.team === team : team.has(n.team)) && n.startFrame !== undefined && n.startFrame > oldest &&
    n.startFrame < start && now - n.time <= memory).slice(-cap);
}
