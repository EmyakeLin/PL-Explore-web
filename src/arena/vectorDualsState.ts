import { Vector3 } from 'three';
import type { CombatMoveDef, WeaponBlackboard } from './types.js';
import { vectorBladePose } from './vectorDualsMotion.js';
import { THROW_RELEASE, THROW_PIN, RECALL_LAUNCH, RECALL_CATCH } from '../weapons/vector_duals/timing.js';
export { VECTOR_THROW_RANGE } from '../weapons/vector_duals/timing.js';

export const VECTOR_DUALS = 'vector_duals';
type ActorPose = { x: number; z: number; yaw: number };

export function holdVectorBlades(state: WeaponBlackboard): void {
  state.offhandPhase = 'held';
  state.offhandDeployed = false;
  state.offhandDistance = 0;
}

export function updateAnchorDistance(state: WeaponBlackboard, actor: ActorPose): void {
  state.offhandDistance = state.offhandDeployed
    ? Math.hypot(Number(state.offhandX) - actor.x, Number(state.offhandZ) - actor.z) : 0;
}

/** Track the physical sword, including interruption between release and catch. */
export function advanceVectorBlade(move: CombatMoveDef, state: WeaponBlackboard, t: number, actor: ActorPose): void {
  let phase: 'outbound' | 'pinned' | 'returning';
  switch (move.id) {
    case 'vd_throw':
      if (t < THROW_RELEASE) return;
      phase = t < THROW_PIN ? 'outbound' : 'pinned';
      break;
    case 'vd_recall':
      if (t < RECALL_LAUNCH) return;
      if (t >= RECALL_CATCH) { holdVectorBlades(state); return; }
      phase = 'returning';
      break;
    case 'vd_catch':
      if (t < .11) return;
      if (t >= .33) { holdVectorBlades(state); return; }
      phase = 'returning';
      break;
    case 'vd_ultimate':
      if (t < .16) return;
      if (t >= 1.52) { holdVectorBlades(state); return; }
      phase = t < .86 ? 'outbound' : 'returning';
      break;
    default: return;
  }
  state.offhandPhase = phase;
  state.offhandDeployed = true;
  if (phase === 'pinned') {
    state.offhandX = state.vdAnchorX!;
    state.offhandZ = state.vdAnchorZ!;
  } else {
    const pose = vectorBladePose(move, state, t, actor, 'left');
    const tip = new Vector3(0, .865, 0).applyMatrix4(pose);
    state.offhandX = tip.x;
    state.offhandZ = tip.z;
  }
}
