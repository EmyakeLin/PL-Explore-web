export const CHARACTER_HP = 100;
export const SCAR_LIMIT = 4;
export const TEAR_SECONDS = 6;
export const TEAR_BALANCE_FRACTION = 0.35;

export const constitutionReduction = (constitution: number) => constitution * 0.02;
export const scarThreshold = (resilience: number) => 4 + resilience * 0.5;
export const damageMultiplier = (reduction: number) => 1 / (1 + reduction);

export function injuryPace(scars: number, tearRemaining: number): number {
  return 1 / (1 + scars * 0.05 + (tearRemaining > 0 ? 0.30 : 0));
}

export function resolveBodyDamage(power: number, reduction: number, threshold: number, scars: number) {
  const damage = Math.max(0, power) * damageMultiplier(reduction);
  // A mathematically exact threshold can land one floating-point step below it.
  const belowThreshold = threshold - damage > Number.EPSILON * threshold;
  if (damage > 0 && belowThreshold) {
    if (scars >= SCAR_LIMIT) return { damage, injury: 'tear' as const };
    return { damage: 0, injury: 'scar' as const };
  }
  return { damage, injury: 'none' as const };
}
