import { Matrix4, Quaternion, Vector3 } from 'three';
import type { CombatMoveDef, WeaponBlackboard } from './types.js';
import type { KinematicFrame } from '../render/swingRig.js';
import type { HitWindowSpec } from '../render/actionTypes.js';
import { connectBody, connectGrip, poseWeight, type AttackPoseTransition } from './attackPose.js';

import { THROW_RELEASE, THROW_PIN, RECALL_LAUNCH, RECALL_CATCH, RECALL_SETTLE } from '../weapons/vector_duals/timing.js';
import { BRAKE_END, DRIVE_END, PICKUP, pickupApproachYaw, catchRun, pierceReference, ramp } from './vectorDualsTargeting.js';
import { nozzles } from '../weapons/vector_duals/basicTracks.js';

type Board = Readonly<WeaponBlackboard>;
type Ground = { x: number; z: number };
type Actor = Ground & { yaw: number; attackTransition?: AttackPoseTransition };
type Hand = 'left' | 'right';
const tipLength = 0.865;
// The two previews evaluate complete multi-jet FX tracks along with each pose.
// Reuse read-only 240 Hz authored frames across actors, sweeps and planning forks.
const poseCache = new WeakMap<CombatMoveDef, Map<number, KinematicFrame>>();
function sample(move: CombatMoveDef, time: number): KinematicFrame {
  const index = Math.round(Math.min(move.kinematic.dur, Math.max(0, time)) * 240);
  let cache = poseCache.get(move);
  if (!cache) { cache = new Map(); poseCache.set(move, cache); }
  let frame = cache.get(index);
  if (!frame) {
    frame = move.kinematic.evalFrame(Math.min(move.kinematic.dur, index / 240));
    cache.set(index, frame);
  }
  return frame;
}
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const mixYaw = (a: number, b: number, t: number) =>
  a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * clamp01(t);
const read = (state: Board, key: string, fallback = 0) =>
  typeof state[key] === 'number' ? state[key] : fallback;

function rotate(x: number, z: number, yaw: number): Ground {
  return { x: x * Math.cos(yaw) + z * Math.sin(yaw), z: z * Math.cos(yaw) - x * Math.sin(yaw) };
}

export function isVectorAttack(move: CombatMoveDef): boolean {
  return move.kinematic.weaponKey === 'vector_duals';
}

export function passingThroughFighters(moveId: string | undefined, time: number): boolean {
  return (moveId === 'vd_catch' && time >= .09 && time <= BRAKE_END)
    || (moveId === 'vd_ultimate' && time >= .40 && time <= 1.04);
}

function pin(state: Board): Ground {
  return { x: read(state, 'vdAnchorX', read(state, 'offhandX')), z: read(state, 'vdAnchorZ', read(state, 'offhandZ')) };
}

// Local axes of the original grab pose and the peak of its authored cleave.
const catchPose = { x: 1.56, z: 1.32 };
const catchYaw = Math.atan2(catchPose.x, catchPose.z);
const catchFace = Math.atan2(-.34, 2.20 - 3.12);

function moveBasis(move: CombatMoveDef, state: Board, t: number, actorYaw: number, gripLag = 0): number {
  const startYaw = read(state, 'vdStartYaw', actorYaw);
  if (move.id === 'vd_ultimate') return mixYaw(startYaw, read(state, 'vdPierceYaw', startYaw), ramp(t, .40, .65));
  if (move.id !== 'vd_catch') return startYaw;
  const approach = pickupApproachYaw(state);
  if (t <= PICKUP) return mixYaw(startYaw, approach - catchYaw, t / .09);
  const drive = read(state, 'vdDriveYaw', approach);
  // If fixed braking travel will pass the mark, keep the shoulders spotting it
  // instead of turning into the dash and immediately unwinding a second half-turn.
  const stop = catchRun(state, BRAKE_END);
  const sightX = read(state, 'vdTargetX', stop.x) - stop.x, sightZ = read(state, 'vdTargetZ', stop.z) - stop.z;
  const facingAtPlant = Math.hypot(sightX, sightZ) > .02 ? Math.atan2(sightX, sightZ) : drive;
  const heading = mixYaw(approach, facingAtPlant, ramp(t, PICKUP + .025 + gripLag, BRAKE_END + .025 + gripLag));
  const yaw = sample(move, t).bodyYaw;
  const face = read(state, 'vdCutYaw', heading);
  const turn = mixYaw(heading, face, ramp(t, BRAKE_END, .60));
  // Keep the authored shoulders and blade follow-through as the feet plant.
  const follow = Math.atan2(Math.sin(yaw - catchFace), Math.cos(yaw - catchFace));
  return turn - yaw + ramp(t, .57, .60) * follow;
}

export function vectorRootPosition(move: CombatMoveDef, state: Board, t: number): Ground {
  const originX = read(state, 'vdStartX'), originZ = read(state, 'vdStartZ');
  const root = sample(move, t).rootPos;
  if (move.id === 'vd_catch') {
    const anchor = pin(state);
    if (t <= .33) {
      const fraction = clamp01((root.x * catchPose.x + root.z * catchPose.z) /
        (catchPose.x ** 2 + catchPose.z ** 2));
      return { x: lerp(originX, anchor.x, fraction), z: lerp(originZ, anchor.z, fraction) };
    }
    const stop = catchRun(state, t);
    const step = ramp(t, BRAKE_END, .65);
    return { x: stop.x + step * read(state, 'vdCutDX'), z: stop.z + step * read(state, 'vdCutDZ') };
  }
  const offset = rotate(root.x, root.z, moveBasis(move, state, t, read(state, 'vdStartYaw')));
  if (move.id === 'vd_ultimate' && t >= .40) {
    const ref = pierceReference(state);
    const drive = ramp(t, .40, .68), steer = ramp(t, .55, .68);
    offset.x += drive * (read(state, 'vdPierceX', ref.x) - ref.x) + steer * read(state, 'vdLeadX');
    offset.z += drive * (read(state, 'vdPierceZ', ref.z) - ref.z) + steer * read(state, 'vdLeadZ');
  }
  return { x: originX + offset.x, z: originZ + offset.z };
}

function directedBlade(position: Vector3, forward: Vector3, yaw: number): Matrix4 {
  const y = forward.clone().normalize();
  const edge = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
  if (Math.abs(edge.dot(y)) > .96) edge.set(0, 1, 0);
  const z = edge.cross(y).normalize();
  return new Matrix4().makeBasis(new Vector3().crossVectors(y, z), y, z).setPosition(position);
}

export function vectorPinnedMatrix(x: number, z: number, yaw: number): Matrix4 {
  // The persistent anchor is the buried TIP, not the sword origin (its hilt).
  const dir = new Vector3(Math.sin(yaw), -.20, Math.cos(yaw)).normalize();
  return directedBlade(new Vector3(x, -.05, z).addScaledVector(dir, -tipLength), dir, yaw);
}

function blendPose(a: Matrix4, b: Matrix4, t: number): Matrix4 {
  const qa = new Quaternion().setFromRotationMatrix(a);
  qa.slerp(new Quaternion().setFromRotationMatrix(b), clamp01(t));
  const position = new Vector3().setFromMatrixPosition(a).lerp(new Vector3().setFromMatrixPosition(b), clamp01(t));
  return new Matrix4().makeRotationFromQuaternion(qa).setPosition(position);
}

function bodyBlade(move: CombatMoveDef, state: Board, t: number, actor: Actor, hand: Hand, frame: KinematicFrame): Matrix4 {
  const basis = new Matrix4().makeRotationY(moveBasis(move, state, t, actor.yaw, hand === 'right' ? .018 : .032)).setPosition(actor.x, 0, actor.z);
  basis.multiply(new Matrix4().makeTranslation(-frame.rootPos.x, 0, -frame.rootPos.z));
  const matrix = hand === 'left' ? frame.sheathMatrix : frame.bladeMatrix;
  const transition = actor.attackTransition;
  return basis.multiply(transition ? connectGrip(matrix, hand === 'left' ? transition.sheath : transition.blade, poseWeight(t)) : matrix);
}

export function vectorBladePose(move: CombatMoveDef, state: Board, t: number, actor: Actor, hand: Hand): Matrix4 {
  const frame = sample(move, t);
  const authored = bodyBlade(move, state, t, actor, hand, frame);
  if (hand === 'right') return authored;
  const anchor = pin(state);
  const yaw = read(state, 'offhandYaw', actor.yaw);
  const pinned = () => vectorPinnedMatrix(anchor.x, anchor.z, yaw);
  if (move.id === 'vd_throw' && t >= THROW_RELEASE) {
    const landed = vectorPinnedMatrix(anchor.x, anchor.z, yaw);
    if (t >= THROW_PIN) return landed;
    const takeoff = vectorRootPosition(move, state, THROW_RELEASE);
    const now = vectorRootPosition(move, state, t);
    const release = bodyBlade(move, state, THROW_RELEASE, { x: actor.x + takeoff.x - now.x, z: actor.z + takeoff.z - now.z, yaw: actor.yaw },
      hand, sample(move, THROW_RELEASE));
    const u = clamp01((t - THROW_RELEASE) / (THROW_PIN - THROW_RELEASE));
    return blendPose(release, landed, u * (.72 + .28 * u));
  }
  if (move.id === 'vd_recall' && t < RECALL_SETTLE) {
    const now = vectorRootPosition(move, state, t);
    const catchRoot = vectorRootPosition(move, state, RECALL_CATCH);
    const caught = bodyBlade(move, state, RECALL_CATCH, { x: actor.x + catchRoot.x - now.x, z: actor.z + catchRoot.z - now.z, yaw: actor.yaw },
      hand, sample(move, RECALL_CATCH));
    const start = new Vector3(anchor.x, 1.0, anchor.z);
    const end = new Vector3().setFromMatrixPosition(caught);
    const launch = directedBlade(start, end.clone().sub(start), yaw);
    if (t < RECALL_LAUNCH) return blendPose(pinned(), launch, 1 - (1 - t / RECALL_LAUNCH) ** 2);
    if (t < RECALL_CATCH) {
      const u = clamp01((t - RECALL_LAUNCH) / (RECALL_CATCH - RECALL_LAUNCH));
      return launch.setPosition(start.lerp(end, u * u * (1.25 - .25 * u)));
    }
    return blendPose(launch.setPosition(end), authored, (t - RECALL_CATCH) / (RECALL_SETTLE - RECALL_CATCH));
  }
  if (move.id === 'vd_catch' && t < .33) {
    if (t <= .11) return pinned();
    const now = vectorRootPosition(move, state, t);
    const caught = bodyBlade(move, state, .33, { x: actor.x + anchor.x - now.x, z: actor.z + anchor.z - now.z, yaw: actor.yaw },
      hand, sample(move, .33));
    const raised = pinned().setPosition(anchor.x, .90, anchor.z);
    return t < .22 ? blendPose(pinned(), raised, (t - .11) / .11) : blendPose(raised, caught, (t - .22) / .11);
  }
  if (state.offhandDeployed && !['vd_throw', 'vd_recall', 'vd_catch', 'vd_ultimate'].includes(move.id)) {
    return vectorPinnedMatrix(read(state, 'offhandX'), read(state, 'offhandZ'), yaw);
  }
  if (move.id === 'vd_ultimate' && t >= .16 && t < 1.52) {
    // The off-hand has its own trajectory. While detached, collisions moving the owner
    // cannot drag the airborne or planted sword along with the actor's root.
    const root = vectorRootPosition(move, state, t);
    const free = bodyBlade(move, state, t, { ...root, yaw: actor.yaw }, hand, frame);
    if (t >= .86) {
      const ref = pierceReference(state);
      const px = read(state, 'vdPierceX', ref.x) + read(state, 'vdLeadX');
      const pz = read(state, 'vdPierceZ', ref.z) + read(state, 'vdLeadZ');
      const lift = ramp(t, .86, 1.22), slash = ramp(t, 1.16, 1.27);
      const dx = lift * read(state, 'vdLiftX') + slash * read(state, 'vdSweepX');
      const dz = lift * read(state, 'vdLiftZ') + slash * read(state, 'vdSweepZ');
      const transform = new Matrix4().makeTranslation(px + dx, 0, pz + dz)
        .multiply(new Matrix4().makeRotationY(lift * read(state, 'vdLiftTurn')))
        .multiply(new Matrix4().makeTranslation(-px, 0, -pz));
      free.premultiply(transform);
    }
    if (t < 1.40) return free;
    return blendPose(free, authored, (t - 1.40) / .12);
  }
  return authored;
}

export function vectorActorFrame(move: CombatMoveDef, state: Board, t: number, actor: Actor): KinematicFrame {
  const frame = sample(move, t);
  const inverse = new Matrix4().makeRotationY(actor.yaw).setPosition(actor.x, 0, actor.z).invert();
  const extraYaw = moveBasis(move, state, t, actor.yaw) - actor.yaw;
  const right = vectorBladePose(move, state, t, actor, 'right'), left = vectorBladePose(move, state, t, actor, 'left');
  let jets = frame.vectorJets;
  if (move.id === 'vd_catch' && t >= PICKUP && t < BRAKE_END) {
    const braking = t >= DRIVE_END;
    const yaw = read(state, 'vdDriveYaw') + (braking ? 0 : Math.PI);
    const exhaust = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const power = braking ? 1.1 * Math.sin(Math.PI * (t - DRIVE_END) / (BRAKE_END - DRIVE_END)) : .68;
    const fire = (blade: Matrix4): [string, number][] => {
      if (state.vdDriveYaw === undefined) return [];
      const local = exhaust.clone().transformDirection(blade.clone().invert());
      const directions: [string, number][] = ['tail', 'sideL', 'sideR', 'brake'].map(key => {
        const alignment = local.dot(new Vector3(...nozzles[key]!.dir));
        return [key, power * Math.max(0, alignment)];
      });
      return directions.filter(([, strength]) => strength > .08);
    };
    jets = {right: fire(right), left: fire(left)};
  }
  return connectBody({
    ...frame, rootPos: new Vector3(0, frame.rootPos.y, 0),
    bodyYaw: frame.bodyYaw + extraYaw, headYaw: (frame.headYaw ?? frame.bodyYaw) + extraYaw,
    bladeMatrix: inverse.clone().multiply(right), sheathMatrix: inverse.multiply(left), vectorJets: jets,
  }, actor.attackTransition, t);
}

export interface VectorContact {
  point: Vector3;
  hilt: Vector3;
  tangentYaw: number;
  isSweetSpot: boolean;
  efficiency: number;
}

// Sweep the authored blade, including detached flight and lateral root motion.
// Clip sampling to the active interval so a low frame rate cannot skip a fast pass.
export function vectorContact(move: CombatMoveDef, state: Board, hw: HitWindowSpec, from: number, to: number,
  actor: Actor, atTime: number, target: Ground, radius: number): VectorContact | undefined {
  const begin = Math.max(from, hw.tStart), end = Math.min(to, hw.tEnd);
  if (end < begin) return;
  const hand = hw.id.endsWith('_L') ? 'left' : 'right';
  const currentRoot = vectorRootPosition(move, state, atTime);
  const poseAt = (t: number) => {
    const root = vectorRootPosition(move, state, t);
    const position = { ...actor, x: actor.x + root.x - currentRoot.x, z: actor.z + root.z - currentRoot.z };
    return vectorBladePose(move, state, t, position, hand);
  };
  const first = poseAt(begin), last = poseAt(end);
  const hiltTravel = Math.hypot(first.elements[12] - last.elements[12], first.elements[14] - last.elements[14]);
  const samples = Math.max(1, Math.ceil((end - begin) * 120), Math.ceil(hiltTravel / Math.max(.15, radius)));
  for (let i = 0; i <= samples; i++) {
    const t = lerp(begin, end, i / samples);
    const pose = i === 0 ? first : i === samples ? last : poseAt(t);
    const hilt = new Vector3().setFromMatrixPosition(pose);
    const tip = new Vector3(0, tipLength, 0).applyMatrix4(pose);
    const dx = tip.x - hilt.x, dz = tip.z - hilt.z;
    const fraction = clamp01(((target.x - hilt.x) * dx + (target.z - hilt.z) * dz) / (dx * dx + dz * dz || 1));
    const point = hilt.clone().lerp(tip, fraction);
    if (point.y < -.03 || point.y > 1.85 || Math.hypot(target.x - point.x, target.z - point.z) > radius + .12) continue;
    const sweet = fraction >= .50;
    const prior = Math.max(0, t - .005);
    const priorPose = poseAt(prior);
    const previous = new Vector3(0, fraction * tipLength, 0).applyMatrix4(priorPose);
    const tangentYaw = Math.atan2(point.x - previous.x, point.z - previous.z);
    return { point, hilt, tangentYaw, isSweetSpot: sweet, efficiency: sweet ? hw.sweetSpot.sweetBonus : hw.sweetSpot.innerEfficiency };
  }
}
