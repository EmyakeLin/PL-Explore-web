import type { WeaponBlackboard } from './types.js';
import { VECTOR_THROW_RANGE } from '../weapons/vector_duals/timing.js';

type Ground = { x: number; z: number };
type Board = Readonly<WeaponBlackboard>;
export const PICKUP = .33;
export const DRIVE_END = .40;
export const BRAKE_END = .49;
const driveDistance = .63;
const brakeDistance = .405; // constant deceleration from the 9 m/s drive
const strikeGap = 1.05;
const cutStep = .42;
export const PICKUP_AIM_PHASES = [PICKUP, BRAKE_END] as const;
export const ULTIMATE_AIM_PHASES = [.40, .55, .86, 1.16] as const;
// Opponent centre in the authored clip, measured relative to the root at launch.
const pierceLocal = { x: -.30, z: 2.40 };

export function ramp(time: number, start: number, end: number): number {
  const u = Math.min(1, Math.max(0, (time - start) / (end - start)));
  return u * u * (3 - 2 * u);
}

function limited(from: Ground, to: Ground, limit: number): Ground {
  const dx = to.x - from.x, dz = to.z - from.z;
  const weight = Math.min(1, limit / (Math.hypot(dx, dz) || 1));
  return { x: from.x + dx * weight, z: from.z + dz * weight };
}

export function resetVectorAim(state: WeaponBlackboard): void {
  for (const key of ['vdDriveYaw','vdTargetX','vdTargetZ','vdCutDX','vdCutDZ','vdCutYaw','vdPierceYaw','vdPierceX','vdPierceZ','vdLeadX','vdLeadZ',
    'vdLiftX','vdLiftZ','vdSweepX','vdSweepZ','vdLiftTurn']) delete state[key];
  state.vdDashEvaded = false;
}

// Each decision writes its own knot. Re-sampling an earlier point in this move
// (for a blade sweep, a trail or replay) therefore keeps its original trajectory.
export function aimVectorPhase(moveId: string, state: WeaponBlackboard, phase: number,
  seen: Ground | undefined, feet?: Ground): void {
  if (moveId === 'vd_catch') {
    if (phase === PICKUP) {
      state.vdHasTarget = !!seen;
      if (seen) {
        const dx = seen.x - (feet?.x ?? Number(state.vdAnchorX));
        const dz = seen.z - (feet?.z ?? Number(state.vdAnchorZ));
        state.vdTargetX = seen.x; state.vdTargetZ = seen.z;
        if (Math.hypot(dx, dz) > .001) state.vdDriveYaw = Math.atan2(dx, dz);
      }
    } else if (phase === BRAKE_END && state.vdHasTarget && seen) {
      const stop = feet ?? catchRun(state, BRAKE_END);
      const dx = seen.x - stop.x, dz = seen.z - stop.z;
      const gap = Math.hypot(dx, dz);
      const step = Math.min(cutStep, Math.max(0, gap - strikeGap));
      state.vdCutDX = step * dx / (gap || 1);
      state.vdCutDZ = step * dz / (gap || 1);
      if (gap > .001) state.vdCutYaw = Math.atan2(dx, dz);
    }
    return;
  }
  if (!seen) return;
  const start = { x: Number(state.vdStartX), z: Number(state.vdStartZ) };
  const yaw = Number(state.vdStartYaw);
  if (phase === .40) {
    const aim = limited(start, seen, VECTOR_THROW_RANGE);
    const facing = Math.hypot(aim.x - start.x, aim.z - start.z) > .05
      ? Math.atan2(aim.x - start.x, aim.z - start.z) - Math.atan2(pierceLocal.x, pierceLocal.z) : yaw;
    state.vdPierceYaw = facing;
    state.vdPierceX = aim.x; state.vdPierceZ = aim.z;
  }
  const reference = pierceReference(state);
  const pierce = { x: Number(state.vdPierceX ?? reference.x), z: Number(state.vdPierceZ ?? reference.z) };
  if (phase === .55) {
    const aim = limited(pierce, limited(start, seen, VECTOR_THROW_RANGE), 1.6);
    state.vdLeadX = aim.x - pierce.x; state.vdLeadZ = aim.z - pierce.z;
  }
  if (phase === .86 || phase === 1.16) {
    const contact = { x: pierce.x + Number(state.vdLeadX ?? 0), z: pierce.z + Number(state.vdLeadZ ?? 0) };
    const lift = limited(contact, seen, VECTOR_THROW_RANGE);
    if (phase === .86) {
      state.vdLiftX = lift.x - contact.x; state.vdLiftZ = lift.z - contact.z;
      const pinX = Number(state.offhandX ?? contact.x), pinZ = Number(state.offhandZ ?? contact.z);
      if (Math.hypot(lift.x-contact.x, lift.z-contact.z) > .25) {
        const diff = Math.atan2(lift.x-pinX, lift.z-pinZ) - Math.atan2(contact.x-pinX, contact.z-pinZ);
        state.vdLiftTurn = Math.atan2(Math.sin(diff), Math.cos(diff));
      }
    } else {
      const old = { x: contact.x + Number(state.vdLiftX ?? 0), z: contact.z + Number(state.vdLiftZ ?? 0) };
      const aim = limited(old, lift, 1.6);
      state.vdSweepX = aim.x - old.x; state.vdSweepZ = aim.z - old.z;
    }
  }
}

export function pickupApproachYaw(s: Board): number {
  const dx = Number(s.vdAnchorX) - Number(s.vdStartX), dz = Number(s.vdAnchorZ) - Number(s.vdStartZ);
  return Math.hypot(dx, dz) > .001 ? Math.atan2(dx, dz) : Number(s.vdStartYaw ?? 0);
}

export function catchRun(s: Board, t: number): Ground {
  const forward = Math.max(0, Math.min(1, (t - PICKUP) / (DRIVE_END - PICKUP)));
  const brake = Math.max(0, Math.min(1, (t - DRIVE_END) / (BRAKE_END - DRIVE_END)));
  const distance = driveDistance * forward + brakeDistance * brake * (2 - brake);
  const yaw = s.vdDriveYaw;
  if (typeof yaw !== 'number') return {x: Number(s.vdAnchorX), z: Number(s.vdAnchorZ)};
  return {x: Number(s.vdAnchorX) + Math.sin(yaw) * distance, z: Number(s.vdAnchorZ) + Math.cos(yaw) * distance};
}

export function pierceReference(s: Board): Ground {
  const yaw = Number(s.vdPierceYaw ?? s.vdStartYaw ?? 0);
  return { x: Number(s.vdStartX ?? 0) + pierceLocal.x * Math.cos(yaw) + pierceLocal.z * Math.sin(yaw),
    z: Number(s.vdStartZ ?? 0) - pierceLocal.x * Math.sin(yaw) + pierceLocal.z * Math.cos(yaw) };
}
