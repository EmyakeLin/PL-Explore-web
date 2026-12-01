/**
 * 持刃 + 独立腰鞘武器的通用非攻击身姿与移动解算器（待机/步法/格挡/闪避/受击/破防/倒地）
 */

import * as THREE from 'three';
import {
  basisToQuaternion,
  blendWeaponPolar,
  clamp01,
  lerp,
  type HandPose,
  type KinematicFrame,
} from '../../render/swingRig.js';
import type { WeaponLocomotionParams } from '../types.js';

const BLADE_GRIP_Y = 0.15;
const TWO_HAND_PIVOT_Y = 0.02;

function composeMatrix(quat: THREE.Quaternion, pos: THREE.Vector3, offsetY: number): THREE.Matrix4 {
  const m = new THREE.Matrix4().compose(pos, quat, new THREE.Vector3(1, 1, 1));
  if (offsetY !== 0) m.multiply(new THREE.Matrix4().makeTranslation(0, offsetY, 0));
  return m;
}

function matrixToHandPose(m: THREE.Matrix4, offsetY: number): HandPose {
  const pos = new THREE.Vector3(0, offsetY, 0).applyMatrix4(m);
  const quat = new THREE.Quaternion().setFromRotationMatrix(m);
  return { handPos: pos, quat };
}

function makeSheathedGuardPose(): HandPose {
  const handPos = new THREE.Vector3(-0.26, 0.72, 0.46);
  const tipDir = new THREE.Vector3(0.74, 0.56, 0.24).normalize();
  const rawEdge = new THREE.Vector3(0, 0.25, 1).normalize();
  const edgeDir = rawEdge.clone().addScaledVector(tipDir, -rawEdge.dot(tipDir)).normalize();
  const zAxis = new THREE.Vector3().crossVectors(edgeDir, tipDir).normalize();
  return { handPos, quat: basisToQuaternion(edgeDir, tipDir, zAxis) };
}

function makeGuardBladePose(sideSign: 1 | -1): HandPose {
  const handPos = new THREE.Vector3(-0.22 * sideSign, 0.72, 0.44);
  const tipDir = new THREE.Vector3(0.68 * sideSign, 0.66, 0.30).normalize();
  const rawEdge = new THREE.Vector3(0, 0.25, 1).normalize();
  const edgeDir = rawEdge.clone().addScaledVector(tipDir, -rawEdge.dot(tipDir)).normalize();
  const zAxis = new THREE.Vector3().crossVectors(edgeDir, tipDir).normalize();
  return { handPos, quat: basisToQuaternion(edgeDir, tipDir, zAxis) };
}

function makeRunBladePose(runSwing: number): HandPose {
  const handPos = new THREE.Vector3(-0.40, 0.56 + Math.abs(runSwing) * 0.03, 0.10 - runSwing * 0.08);
  const tipDir = new THREE.Vector3(-0.22, 0.16, -0.96).normalize();
  const rawEdge = new THREE.Vector3(0.45, -0.82, 0.20).normalize();
  const edgeDir = rawEdge.clone().addScaledVector(tipDir, -rawEdge.dot(tipDir)).normalize();
  const zAxis = new THREE.Vector3().crossVectors(edgeDir, tipDir).normalize();
  return { handPos, quat: basisToQuaternion(edgeDir, tipDir, zAxis) };
}

function makeStaggerBladePose(wobble: number): HandPose {
  const handPos = new THREE.Vector3(-0.46 + wobble * 0.06, 0.48, 0.18);
  const tipDir = new THREE.Vector3(-0.62, -0.45, 0.64).normalize();
  const rawEdge = new THREE.Vector3(0.4, 0.8, 0.3).normalize();
  const edgeDir = rawEdge.clone().addScaledVector(tipDir, -rawEdge.dot(tipDir)).normalize();
  const zAxis = new THREE.Vector3().crossVectors(edgeDir, tipDir).normalize();
  return { handPos, quat: basisToQuaternion(edgeDir, tipDir, zAxis) };
}

export function createSheathedSwordLocomotion(opts: {
  evalReadyBlade: (breath: number) => HandPose;
  /** Signed local-Y distance from the hand to the blade model origin. */
  bladeOriginFromHandY?: number;
  evalHipSheathMatrix: (rootPos: THREE.Vector3, bodyYaw: number, bodyPitch: number, bodyRoll: number) => THREE.Matrix4;
  idleYaw: number;
}): (params: WeaponLocomotionParams) => KinematicFrame {
  const { evalReadyBlade, evalHipSheathMatrix, idleYaw, bladeOriginFromHandY = BLADE_GRIP_Y } = opts;

  return ({
    state,
    weaponState,
    time,
    stateTime,
    moveSpeedNorm,
    moveLocalX,
    moveLocalZ,
    evadeDirLocalX,
    evadeDirLocalZ,
  }) => {
    const isSheathed = Boolean(weaponState.sheathed);
    const breath = Math.sin(time * 3.1);
    const ready = evalReadyBlade(breath);
    const rootPos = new THREE.Vector3(0, 0, 0);
    let bodyYaw = (isSheathed ? 0.18 : idleYaw) + breath * 0.02;
    let bodyPitch = 0.04 + breath * 0.01;
    let bodyRoll = 0;
    let squash = 1.0 + breath * 0.012;
    let bladePose = ready;
    let phase = isSheathed ? '入鞘戒备' : '中段戒备';

    if (state === 'move') {
      const cycle = time * 10.5;
      const bob = Math.abs(Math.sin(cycle));
      const swing = Math.sin(cycle);
      rootPos.y = bob * 0.055 * moveSpeedNorm;
      bodyPitch = 0.05 + moveLocalZ * 0.18 * moveSpeedNorm;
      bodyRoll = -moveLocalX * 0.14 * moveSpeedNorm;
      bodyYaw = (isSheathed ? 0.14 : idleYaw) * (1 - moveSpeedNorm * 0.5) + swing * 0.07 * moveSpeedNorm;
      squash = 1.0 + (bob - 0.45) * 0.06 * moveSpeedNorm;
      bladePose = blendWeaponPolar(ready, makeRunBladePose(swing), clamp01(moveSpeedNorm * 0.72), 0.36);
      phase = isSheathed ? '入鞘游走' : '步法游走';
    } else if (state === 'guard') {
      const brace = Math.min(1, stateTime / 0.09);
      bladePose = blendWeaponPolar(ready, makeGuardBladePose(1), brace, 0.32);
      bodyYaw = lerp(isSheathed ? 0.18 : idleYaw, 0.26, brace);
      bodyPitch = lerp(0.04, 0.10, brace);
      squash = lerp(1.0, 0.92, brace);
      phase = isSheathed ? '持鞘招架' : '横械防御';
    } else if (state === 'evade') {
      const u = clamp01(stateTime / 0.28);
      const arch = Math.sin(u * Math.PI);
      rootPos.y = arch * 0.09;
      bodyPitch = evadeDirLocalZ * 0.32 * arch + 0.08;
      bodyRoll = -evadeDirLocalX * 0.34 * arch;
      bodyYaw = idleYaw - evadeDirLocalX * 0.45 * arch;
      squash = 1.0 - arch * 0.12;
      bladePose = blendWeaponPolar(ready, makeRunBladePose(1), arch * 0.9, 0.38);
      phase = '垫步闪避';
    } else if (state === 'hitstun') {
      const u = clamp01(stateTime / 0.26);
      const recoil = Math.sin(u * Math.PI);
      bodyPitch = -0.34 * recoil;
      bodyRoll = 0.18 * recoil;
      bodyYaw = -0.35 * recoil;
      squash = 1.0 - recoil * 0.14;
      bladePose = blendWeaponPolar(ready, makeStaggerBladePose(recoil), recoil, 0.35);
      phase = '受击硬直';
    } else if (state === 'stagger') {
      const wobble = Math.sin(stateTime * 10.5);
      bodyPitch = -0.40 + Math.sin(stateTime * 6.2) * 0.12;
      bodyRoll = wobble * 0.28;
      bodyYaw = wobble * 0.34;
      squash = 0.82 + Math.abs(wobble) * 0.04;
      bladePose = makeStaggerBladePose(wobble);
      phase = '架势崩防';
    } else if (state === 'dead') {
      const fall = clamp01(stateTime / 0.55);
      const e = 1 - Math.pow(1 - fall, 3);
      rootPos.y = lerp(0, -0.05, e);
      bodyPitch = lerp(0, -1.42, e);
      bodyRoll = lerp(0, 0.45, e);
      squash = lerp(1.0, 0.86, e);
      bladePose = makeStaggerBladePose(1);
      phase = '倒地败北';
    }

    const hipSheath = evalHipSheathMatrix(rootPos, bodyYaw, bodyPitch, bodyRoll);
    let sheathMatrix = hipSheath;
    let bladeMatrix: THREE.Matrix4;

    if (isSheathed && state === 'guard') {
      const guardBrace = Math.min(1, stateTime / 0.09);
      const hipPose = matrixToHandPose(hipSheath, TWO_HAND_PIVOT_Y);
      const targetSheathPose = makeSheathedGuardPose();
      targetSheathPose.handPos.add(rootPos);
      const sheathPose = blendWeaponPolar(hipPose, targetSheathPose, guardBrace, 0.44);
      sheathMatrix = composeMatrix(sheathPose.quat, sheathPose.handPos, -TWO_HAND_PIVOT_Y);
      bladeMatrix = sheathMatrix.clone();
    } else {
      bladeMatrix = isSheathed
        ? sheathMatrix.clone()
        : composeMatrix(bladePose.quat, bladePose.handPos.clone().add(rootPos), bladeOriginFromHandY);
    }

    return {
      rootPos,
      bodyYaw,
      bodyPitch,
      bodyRoll,
      squash,
      bladeMatrix,
      sheathMatrix,
      phase,
      phaseKey: 'rec',
      slashActive: false,
    };
  };
}
