import { Matrix4, Quaternion, Vector3 } from 'three';
import type { KinematicFrame } from '../render/swingRig.js';
import type { CombatMoveDef } from './types.js';

/** Actor-local difference between an interrupted pose and the next authored opening.
 * Immutable after capture, so live play, forecasts and replay can share it. */
export interface AttackPoseTransition {
  blade: GripOffset;
  sheath: GripOffset;
  root: Vector3;
  yaw: number;
  head: number;
  pitch: number;
  roll: number;
  squash: number;
}
interface GripOffset {
  translation: Vector3;
  rotation: Quaternion;
  scale: Vector3;
}

const transitionSec = .08;
export function attackHeadYaw(frame: KinematicFrame): number {
  return frame.headYaw ?? (Math.abs(frame.bodyYaw) > 1.8 ? frame.bodyYaw : frame.bodyYaw * .36);
}

export function poseWeight(time: number): number {
  const u = Math.max(0, Math.min(1, time / transitionSec));
  return 1 - u * u * (3 - 2 * u);
}

export function captureAttackTransition(from: KinematicFrame, to: KinematicFrame, yawDelta: number): AttackPoseTransition {
  const facing = new Matrix4().makeRotationY(yawDelta);
  const grip = (a: Matrix4, b: Matrix4): GripOffset => {
    const p = new Vector3(), q = new Quaternion(), s = new Vector3();
    const targetP = new Vector3(), targetQ = new Quaternion(), targetS = new Vector3();
    facing.clone().multiply(a).decompose(p, q, s);
    b.decompose(targetP, targetQ, targetS);
    return { translation: p.sub(targetP), rotation: q.multiply(targetQ.invert()), scale: s.sub(targetS) };
  };
  const difference = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
  return {
    blade: grip(from.bladeMatrix, to.bladeMatrix), sheath: grip(from.sheathMatrix, to.sheathMatrix),
    root: from.rootPos.clone().applyMatrix4(facing).sub(to.rootPos),
    yaw: difference(from.bodyYaw + yawDelta, to.bodyYaw),
    head: difference(attackHeadYaw(from) + yawDelta, attackHeadYaw(to)),
    pitch: difference(from.bodyPitch, to.bodyPitch), roll: difference(from.bodyRoll, to.bodyRoll),
    squash: from.squash - to.squash,
  };
}

export function connectGrip(matrix: Matrix4, offset: GripOffset, weight: number): Matrix4 {
  if (!weight) return matrix;
  const p = new Vector3(), q = new Quaternion(), s = new Vector3();
  matrix.decompose(p, q, s);
  return new Matrix4().compose(p.addScaledVector(offset.translation, weight),
    q.premultiply(new Quaternion().slerp(offset.rotation, weight)), s.addScaledVector(offset.scale, weight));
}

export function connectBody(frame: KinematicFrame, transition: AttackPoseTransition | undefined, time: number): KinematicFrame {
  const weight = poseWeight(time);
  if (!transition || !weight) return frame;
  return { ...frame, rootPos: frame.rootPos.clone().addScaledVector(transition.root, weight),
    bodyYaw: frame.bodyYaw + weight * transition.yaw, headYaw: attackHeadYaw(frame) + weight * transition.head,
    bodyPitch: frame.bodyPitch + weight * transition.pitch, bodyRoll: frame.bodyRoll + weight * transition.roll,
    squash: frame.squash + weight * transition.squash };
}

/** Root-forward travel is already integrated by the arena. */
export function actorAttackPose(move: CombatMoveDef, time: number, transition?: AttackPoseTransition): KinematicFrame {
  const raw = move.kinematic.evalFrame(time);
  const offset = new Vector3(0, 0, -raw.rootPos.z);
  const strip = new Matrix4().makeTranslation(offset.x, offset.y, offset.z);
  const weight = poseWeight(time);
  const blade = strip.clone().multiply(raw.bladeMatrix), sheath = strip.multiply(raw.sheathMatrix);
  return connectBody({ ...raw, rootPos: raw.rootPos.clone().add(offset),
    bladeMatrix: transition ? connectGrip(blade, transition.blade, weight) : blade,
    sheathMatrix: transition ? connectGrip(sheath, transition.sheath, weight) : sheath,
    chargeGlint: raw.chargeGlint && { ...raw.chargeGlint, pos: raw.chargeGlint.pos.clone().add(offset) },
    impactShock: raw.impactShock && { ...raw.impactShock, pos: raw.impactShock.pos.clone().add(offset) },
    thrustLance: raw.thrustLance && { ...raw.thrustLance, origin: raw.thrustLance.origin.clone().add(offset) },
  }, transition, time);
}
