import * as THREE from 'three';
import type { WeaponLocomotionParams, WeaponPack } from '../types.js';
import type { KinematicFrame } from '../../render/swingRig.js';
import { createSheathedSwordLocomotion } from '../shared/locomotion.js';
import { idle, nozzles } from './basicTracks.js';
import { VECTOR_CATCH_RANGE, VECTOR_MOVES, VECTOR_VIEWER_MOVES } from './moveset.js';

const mainIdle = new THREE.Matrix4().fromArray(idle.rM);
const offIdle = new THREE.Matrix4().fromArray(idle.lM);
const mainQuat = new THREE.Quaternion().setFromRotationMatrix(mainIdle);
const mainGrip = new THREE.Vector3().setFromMatrixPosition(mainIdle);
const locomotion = createSheathedSwordLocomotion({
  idleYaw: 0,
  bladeOriginFromHandY: 0,
  evalReadyBlade: () => ({ quat: mainQuat.clone(), handPos: mainGrip.clone() }),
  evalHipSheathMatrix: (root, yaw, pitch, roll) => new THREE.Matrix4().compose(root,
    new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, roll, 'YXZ')), new THREE.Vector3(1, 1, 1)).multiply(offIdle),
});

const reflectX = new THREE.Matrix4().makeScale(-1, 1, 1);
const reflectBladeThickness = new THREE.Matrix4().makeScale(1, 1, -1);
function evadeFrame(input: WeaponLocomotionParams): KinematicFrame {
  const frame = VECTOR_MOVES.evade.kinematic.evalFrame(input.stateTime);
  const strip = new THREE.Matrix4().makeTranslation(-frame.rootPos.x, 0, -frame.rootPos.z);
  frame.bladeMatrix.premultiply(strip);
  frame.sheathMatrix.premultiply(strip);
  frame.rootPos.x = frame.rootPos.z = 0;
  if (input.evadeDirLocalX > 0) {
    const mirrorBlade = (m: THREE.Matrix4) => reflectX.clone().multiply(m).multiply(reflectBladeThickness);
    const right = frame.bladeMatrix;
    frame.bladeMatrix = mirrorBlade(frame.sheathMatrix);
    frame.sheathMatrix = mirrorBlade(right);
    frame.bodyRoll *= -1;
    frame.bodyYaw *= -1;
    if (frame.headYaw !== undefined) frame.headYaw *= -1;
    const flipNozzles = (jets: ReadonlyArray<readonly [string, number]>) =>
      jets.map(([key, power]) => [key === 'sideL' ? 'sideR' : key === 'sideR' ? 'sideL' : key, power] as const);
    if (frame.vectorJets) frame.vectorJets = { right: flipNozzles(frame.vectorJets.left), left: flipNozzles(frame.vectorJets.right) };
  }
  if (input.weaponState.offhandDeployed && frame.vectorJets) frame.vectorJets = { right: frame.vectorJets.right, left: [] };
  return frame;
}

const dual = [VECTOR_MOVES.dual1, VECTOR_MOVES.dual2, VECTOR_MOVES.dual3, VECTOR_MOVES.dual4];
const single = [VECTOR_MOVES.single1, VECTOR_MOVES.single2, VECTOR_MOVES.single3];
const trailId = 'vfx_vector_duals_jade';
const pack: WeaponPack = {
  id: 'vector_duals', displayName: '苍风矢量双刃', shortTag: '矢量双刃', accentColorHex: '#65FFD0',
  model: { url: new URL('./model.glb', import.meta.url).href, align: 'y_to_z', hasSheathNode: true,
    sockets: (['weapon_main', 'sheath'] as const).flatMap((parent, i) => {
      const prefix = i ? 'offhand' : 'blade';
      return [
        { name: prefix + '_base', parent, localOffset: [0, .09, 0] as [number, number, number] },
        { name: prefix + '_tip', parent, localOffset: [.006, .865, 0] as [number, number, number] },
        ...Object.entries(nozzles).map(([key, nozzle]) => ({ name: prefix + '_' + key, parent, localOffset: nozzle.pos })),
      ];
    }) },
  physics: { requiredStrength: 9, weight: .94, baseGuardArcHalfRad: 1.03 },
  initialBlackboard: { offhandDeployed: false, offhandPhase: 'held', offhandDistance: 0 },
  vfxBindings: { slash_primary: trailId, slash_offhand: trailId, slash_heavy: trailId, thrust_pierce: trailId },
  moves: VECTOR_VIEWER_MOVES,
  slots: {
    lightCombo: dual,
    resolveLight(index, state) {
      const chain = state.offhandDeployed ? single : dual;
      const i = index % chain.length;
      if (!state.offhandDeployed && index === dual.length) return { move: VECTOR_MOVES.loop1, nextComboIndex: 1, comboStep: 1 };
      return { move: chain[i]!, nextComboIndex: state.offhandDeployed ? (i + 1) % single.length : i + 1, comboStep: i + 1 };
    },
    resolveSpecial(state, step) {
      if (state.offhandDeployed) return VECTOR_MOVES.recall;
      return step === 4 ? VECTOR_MOVES.cross : VECTOR_MOVES.throw;
    },
    resolveSkill(state) {
      if (!state.offhandDeployed) return VECTOR_MOVES.flank;
      return Number(state.offhandDistance ?? Infinity) <= VECTOR_CATCH_RANGE ? VECTOR_MOVES.catch : VECTOR_MOVES.overload;
    },
    resolveUltimate: () => VECTOR_MOVES.ultimate,
  },
  getStateBadge: state => ({ label: state.offhandDeployed ? '单持 · 副剑离手' : '双持', colorHex: '#65FFD0' }),
  evalLocomotionFrame: input => input.state === 'evade' && input.weaponDefense ? evadeFrame(input) : locomotion(input),
};
export default pack;
