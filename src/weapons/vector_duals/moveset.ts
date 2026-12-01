import * as THREE from 'three';
import type { CombatMoveDef, MoveSlot, WeaponBlackboard } from '../../arena/types.js';
import { vectorActorFrame, vectorRootPosition } from '../../arena/vectorDualsMotion.js';
import { PICKUP_AIM_PHASES, aimVectorPhase } from '../../arena/vectorDualsTargeting.js';
import type { HitWindowSpec } from '../../render/actionTypes.js';
import type { KinematicFrame, KinematicMoveSpec, SlashEffectWindow } from '../../render/swingRig.js';
import { buildPackMoveDef } from '../types.js';
import { clips as basic, idle } from './basicTracks.js';
import { clips as skills } from './skillTracks.js';
import type { AuthoredClip, TrackPose, XYZ } from './trackTypes.js';
import { THROW_PIN, THROW_RELEASE, THROW_SPEED, RECALL_LAUNCH, RECALL_CATCH, RECALL_SPEED, VECTOR_THROW_RANGE } from './timing.js';
export { VECTOR_CATCH_RANGE } from './timing.js';

const jade = '#65FFD0';
const vec = (v: XYZ) => new THREE.Vector3(...v);
const matrix = (v: Float32Array) => new THREE.Matrix4().fromArray(v);
const clipTime = (t: number, end: number) => THREE.MathUtils.clamp(t, 0, end);

interface Hit {
  name: string;
  from: number;
  to: number;
  damage: number;
  thrust?: boolean;
}
interface Attack {
  id: string;
  name: string;
  slot: MoveSlot;
  clip: AuthoredClip;
  start?: number;
  duration?: number;
  /** A released single-blade combo needs its own recovery, with the other blade still in the ground. */
  singleStopAt?: number;
  sample?: (t: number) => TrackPose;
  trailOffset?: number;
  forwardOnCut?: number;
  hits: Hit[];
  cancel: number;
  cooldown?: number;
  heavy?: boolean;
  gain?: number;
}

// Blade identifiers also identify the swept volume to the world-space offhand resolver.
const hit = (name: string, from: number, to: number, damage: number, thrust = false): Hit =>
  ({ name, from, to, damage, thrust });

// A released combo starts its unique recovery from the exact pose at the branching instant.
// The preview embeds separate demonstrations, so the waiting offhand can start a recovery
// on the opposite side of the torso. Blend it back over the beginning of that recovery.
function enterRecovery(from: TrackPose, to: TrackPose, t: number, duration: number): TrackPose {
  const k = THREE.MathUtils.smoothstep(t, 0, duration);
  if (k >= 1) return to;
  const blend = (a: Float32Array, b: Float32Array) => {
    const ma = matrix(a), mb = matrix(b);
    const pa = new THREE.Vector3(), pb = new THREE.Vector3(), qa = new THREE.Quaternion(), qb = new THREE.Quaternion();
    const sa = new THREE.Vector3(), sb = new THREE.Vector3();
    ma.decompose(pa, qa, sa); mb.decompose(pb, qb, sb);
    return new Float32Array(ma.compose(pa.lerp(pb, k), qa.slerp(qb, k), sa.lerp(sb, k)).elements);
  };
  return { ...to, rootPos: vec(from.rootPos).lerp(vec(to.rootPos), k).toArray(),
    rM: blend(from.rM, to.rM), lM: blend(from.lM, to.lM), bodyRenderM: blend(from.bodyRenderM, to.bodyRenderM),
    headM: blend(from.headM, to.headM) };
}
const firstExit = basic[1]!.eval(.17);
const thrustExit = basic[1]!.eval(.83);
function firstCut(t: number): TrackPose {
  if (t <= .17) return basic[1]!.eval(t);
  return enterRecovery(firstExit, basic[2]!.eval(t + .18), t - .17, .14);
}

const attacks = {
  dual1: { id: 'dual1', name: '主刃旋切', slot: 'light', clip: basic[1]!, duration: 1.04, trailOffset: .06, forwardOnCut: 1,
    sample: t => t < .06 ? basic[2]!.eval(t * 3) : firstCut(t - .06),
    hits: [hit('slash_R', .08, .164, 12)], cancel: .23 },
  loop1: { id: 'loop1', name: '后撤回刃旋切', slot: 'light', clip: basic[1]!, duration: 1.17, trailOffset: .19, forwardOnCut: 1.6,
    sample: t => t < .19 ? basic[1]!.eval(1.19 + t) : firstCut(t - .19),
    hits: [hit('slash_R', .21, .294, 12)], cancel: .36 },
  dual2: { id: 'dual2', name: '副刃反撩', slot: 'light', clip: basic[3]!, start: .17,
    hits: [hit('slash_L', .015, .14, 12)], cancel: .14 },
  dual3: { id: 'dual3', name: '返喷贯刺', slot: 'light', clip: basic[4]!, start: .31,
    sample: t => t <= .83 ? basic[1]!.eval(t) : enterRecovery(thrustExit, basic[4]!.eval(t), t - .83, .22),
    hits: [hit('pierce_R', .23, .42, 17, true)], cancel: .52 },
  dual4: { id: 'dual4', name: '错拍挑斩', slot: 'light', clip: basic[5]!, start: .83,
    hits: [hit('sweep_L', .012, .145, 10), hit('lift_R', .098, .235, 12)], cancel: .36 },
  single1: { id: 'single1', name: '矢量斜切', slot: 'light', clip: basic[7]!, duration: .52, singleStopAt: .32,
    hits: [hit('slash_R', .075, .214, 14)], cancel: .32 },
  single2: { id: 'single2', name: '矢量反撩', slot: 'light', clip: basic[7]!, start: .32, duration: .52, singleStopAt: .32,
    hits: [hit('slash_R', .014, .177, 14)], cancel: .32 },
  single3: { id: 'single3', name: '矢量贯刺', slot: 'light', clip: basic[7]!, start: .64,
    hits: [hit('pierce_R', .034, .179, 17, true)], cancel: .36 },
  cross: { id: 'cross', name: '冲刺十字斩', slot: 'special', clip: basic[6]!, start: .36,
    hits: [hit('cross_R', .302, .445, 18), hit('cross_L', .33, .47, 18)], cancel: .60, cooldown: 1.2, gain: 3 },
  throw: { id: 'throw', name: '掷剑推进钉锚', slot: 'special', clip: basic[8]!,
    duration: basic[8]!.dur / THROW_SPEED, sample: t => basic[8]!.eval(t * THROW_SPEED),
    hits: [hit('flight_L', THROW_RELEASE, THROW_PIN, 12, true)], cancel: .50 / THROW_SPEED, cooldown: .22 / THROW_SPEED, gain: 3 },
  recall: { id: 'recall', name: '矢量召回背刺接剑', slot: 'special', clip: basic[9]!,
    duration: basic[9]!.dur / RECALL_SPEED, sample: t => basic[9]!.eval(t * RECALL_SPEED),
    hits: [hit('return_L', RECALL_LAUNCH, RECALL_CATCH, 17, true)], cancel: .96 / RECALL_SPEED, cooldown: .28 / RECALL_SPEED, gain: 3 },
  flank: { id: 'flank', name: '侧翼推进破防切斩', slot: 'skill', clip: skills[0]!,
    sample: flankPose,
    hits: [hit('flank_R', .59, .77, 19), hit('flank_L', .74, .93, 21)], cancel: 1.04, cooldown: 3.2, gain: 4, heavy: true },
  catch: { id: 'catch', name: '突刺抢接 · 双刃刹步斩', slot: 'skill', clip: skills[1]!,
    hits: [hit('advance_R', .09, .33, 7, true), hit('cleave_R', .53, .69, 19), hit('cleave_L', .53, .69, 19)],
    cancel: 1.04, cooldown: 3.2, gain: 3 },
  overload: { id: 'overload', name: '过载破甲推进二连重斩', slot: 'skill', clip: skills[2]!,
    hits: [hit('crush1_R', .33, .56, 21), hit('crush2_R', .77, 1.03, 24)], cancel: 1.14, cooldown: 3.2, gain: 4, heavy: true },
  evade: { id: 'evade', name: '侧喷矢量闪避', slot: 'special', clip: skills[3]!, hits: [], cancel: 1.18 },
  ultimate: { id: 'ultimate', name: '苍穹矢量双向对穿', slot: 'ultimate', clip: skills[4]!,
    hits: [hit('pierce_R', .68, .736, 25, true), hit('pierce_L', .68, .736, 25, true),
      hit('crescent_L', 1.255, 1.40, 32)], cancel: 1.94, cooldown: 22, heavy: true },
} satisfies Record<string, Attack>;

type ActionKey = keyof typeof attacks;

// Start a front cut with the same feet and blade as a committed swing. Only the
// follow-through differs: the live skill breaks left before the front edge arrives.
const flankBreak = .21;
const firstCutOrigin = attacks.dual1.sample(0).rootPos;
function frontCutPose(t: number): TrackPose {
  const clock = Math.min(t, flankBreak) / 3 + Math.max(0, t - flankBreak);
  const move = attacks.dual1;
  return firstBeatFootwork(move.sample(clock), clock, move, firstCutOrigin, move.forwardOnCut);
}
const flankOpening = frontCutPose(flankBreak);
function flankPose(t: number): TrackPose {
  if (t < flankBreak) return frontCutPose(t);
  return enterRecovery(flankOpening, skills[0]!.eval(t), t - flankBreak, .14);
}

// Move the fighter and held blades together, then settle on the new footing.
function firstBeatFootwork(pose: TrackPose, t: number, attack: Attack, origin: XYZ, distance: number): TrackPose {
  const contact = attack.hits[0]!;
  const progress = THREE.MathUtils.smoothstep(t, Math.max(0, contact.from - .06), contact.to);
  const dz = origin[2] + distance * progress - pose.rootPos[2];
  const shift = (m: Float32Array) => {
    const result = m.slice();
    result[14] = result[14]! + dz;
    return result;
  };
  return { ...pose, rootPos: [pose.rootPos[0], pose.rootPos[1], pose.rootPos[2] + dz],
    rM: shift(pose.rM), lM: shift(pose.lM), bodyRenderM: shift(pose.bodyRenderM), headM: shift(pose.headM) };
}

function hitWindow(attack: Attack, h: Hit): HitWindowSpec {
  const airborne = attack.id === 'throw' || attack.id === 'recall';
  const heavy = attack.heavy ?? false;
  return {
    id: 'vd_' + attack.id + '_' + h.name, tStart: h.from, tEnd: h.to,
    geometry: { shape: h.thrust ? 'capsule_sweep' : 'annular_sector', frame: 'actor_facing', minReach: 0,
      maxReach: airborne ? VECTOR_THROW_RANGE : h.thrust ? 1.76 : 1.60, arcStartRad: -1.12, arcEndRad: 1.12,
      radius: h.thrust ? .20 : undefined, verticalPlane: 'all', checkWallClank: false },
    sweetSpot: { idealMin: .62, idealMax: 1.44, sweetBonus: 1.07, innerEfficiency: .88 },
    math: { domainLayer: 'momentum', damage: h.damage, poiseDamage: heavy ? 14 : 7, guardDamage: heavy ? 27 : 12,
      knockback: attack.id === 'ultimate' && h.name === 'crescent_L' ? 5.5 : heavy ? 1.45 : .75,
      dynamics: { impulse: heavy ? .94 : .49, penetration: h.thrust || attack.id === 'overload' ? 1.38 : .97,
        initiative: .76, guardBreakBias: heavy ? .52 : .12 },
      shaping: { balanceDelta: heavy ? .25 : .10, forceRetreat: heavy ? .35 : .12, pushAngleRad: 0 },
      sensitivity: { balanceDeficit: .5, freedomDeficit: .3, guardExposure: .6, recoveryWindow: .4, prepAbsence: .1, cognitiveDisrupt: .1 },
      shieldRules: { overloadMult: heavy ? 1.25 : .95, armorWearMult: attack.id === 'overload' ? 1.85 : 1 },
    },
  };
}

function frameFromPose(p: TrackPose, origin: XYZ, active: boolean, recovering: boolean): KinematicFrame {
  const shift = new THREE.Matrix4().makeTranslation(-origin[0], 0, -origin[2]);
  const local = (v: XYZ) => vec(v).applyMatrix4(shift);
  const body = matrix(p.bodyRenderM);
  const bodyAngles = new THREE.Euler().setFromRotationMatrix(new THREE.Matrix4().extractRotation(body), 'YXZ');
  const headYaw = Math.atan2(p.headM[8]!, p.headM[10]!);
  const rings = p.rings;
  const ring = rings.find(r => r.vertical || r.normal && Math.abs(r.normal[1]) < .5);
  const spike = p.spikes[0], lance = p.lances[0];
  return {
    rootPos: local(p.rootPos), bodyYaw: bodyAngles.y, bodyPitch: bodyAngles.x, bodyRoll: bodyAngles.z,
    headYaw, squash: Math.hypot(body.elements[4]!, body.elements[5]!, body.elements[6]!),
    bladeMatrix: matrix(p.rM).premultiply(shift), sheathMatrix: matrix(p.lM).premultiply(shift),
    phase: p.phase, phaseKey: active ? 'slash' : recovering ? 'rec' : 'wind', slashActive: active,
    bladeEnergy: p.energyR, sheathEnergy: p.energyL, energyColorHex: jade, vectorJets: { right: p.jetsR, left: p.jetsL },
    impactShock: ring && { pos: local(ring.center), progress: ring.progress, colorHex: jade, maxRadius: ring.maxR },
    celGroundRings: rings.filter(r => r !== ring).map(r => ({ center: local(r.center), progress: r.progress, maxRadius: r.maxR,
      inward: r.inward, grand: r.grand, colorHex: jade })),
    celStarGlints: p.glints.map(g => ({ pos: local(g.pos), size: g.size, rot: g.rot, colorHex: jade })),
    smashSpikes: spike && { pos: local(spike.center), progress: spike.progress, colorHex: jade, maxRadius: spike.maxR },
    thrustLance: lance && { origin: local(lance.origin), dir: vec(lance.dir), length: lance.len, progress: lance.progress, decay: lance.decay },
  };
}

function blendToStance(frame: KinematicFrame, k: number): void {
  const target = matrix(idle.rM);
  const pos = new THREE.Vector3().setFromMatrixPosition(frame.bladeMatrix);
  const rot = new THREE.Quaternion().setFromRotationMatrix(frame.bladeMatrix);
  const atRest = new THREE.Vector3().setFromMatrixPosition(target).add(frame.rootPos);
  frame.bladeMatrix.compose(pos.lerp(atRest, k), rot.slerp(new THREE.Quaternion().setFromRotationMatrix(target), k), new THREE.Vector3(1, 1, 1));
  frame.bodyYaw *= 1 - k;
  frame.bodyPitch *= 1 - k;
  frame.bodyRoll *= 1 - k;
  frame.squash = THREE.MathUtils.lerp(frame.squash, 1, k);
  frame.vectorJets = { right: [], left: [] };
}

function makeMove(attack: Attack): CombatMoveDef {
  const start = attack.start ?? 0;
  const duration = attack.duration ?? attack.clip.dur - start;
  const scan = attack.sample ?? ((t: number) => attack.clip.eval(t));
  const origin = scan(start).rootPos;
  const windows = attack.hits.map(h => hitWindow(attack, h));
  const last = windows.at(-1)?.tEnd ?? 0;
  // Camera trails sample both blades dozens of times per frame. Share the authored
  // evaluations with the combat predictor. Always start and end at the authored poses.
  const samplesPerSecond = 240;
  const poseCache = new Map<number, TrackPose>();
  const keys = [0, duration, attack.cancel, ...attack.hits.flatMap(h => [h.from, h.to])];
  function samplePose(localTime: number): TrackPose {
    const bounded = clipTime(localTime, duration);
    const exact = keys.find(key => Math.abs(key - bounded) < 1e-8);
    const t = exact ?? Math.min(duration, Math.round(bounded * samplesPerSecond) / samplesPerSecond);
    let pose = poseCache.get(t);
    if (!pose) {
      pose = scan(start + Math.min(t, attack.singleStopAt ?? duration));
      if (attack.forwardOnCut !== undefined) pose = firstBeatFootwork(pose, t, attack, origin, attack.forwardOnCut);
      poseCache.set(t, pose);
    }
    return pose;
  }
  function evaluate(time: number): KinematicFrame {
    const t = clipTime(time, duration);
    const pose = samplePose(t);
    const frame = frameFromPose(pose, origin, attack.hits.some(h => t >= h.from && t <= h.to), t >= last);
    if (attack.id === 'loop1') {
      // Load the planted step, then extend into the edge without delaying the input window.
      const load = THREE.MathUtils.smoothstep(t, .035, .145) * (1 - THREE.MathUtils.smoothstep(t, .15, .24));
      frame.squash *= 1 - .105 * load;
      frame.bodyPitch += .09 * load;
    }
    if (attack.singleStopAt !== undefined && t > attack.singleStopAt) {
      blendToStance(frame, THREE.MathUtils.smoothstep(t, attack.singleStopAt, duration));
    }
    return frame;
  }
  const offset = attack.trailOffset ?? 0;
  const trails = attack.clip.eval(start).trails.filter(tr => tr.t0 >= start - .0001 && tr.t0 + offset < start + last);
  const slashWindows: SlashEffectWindow[] = trails.map(tr => {
    const begin = Math.max(0, tr.t0 + offset - start);
    return {
      start: begin, tWind: 0, tSlash: tr.t1 - tr.t0, trailSpan: tr.fade, power: tr.power,
      arcInBase: .09, arcOutExt: .865, palette: 'vector_jade', source: tr.which === 'R' ? 'blade' : 'sheath',
      renderStyle: 'cel_scar',
      sampleMatrix: time => {
        const pose = samplePose(begin + time);
        const m = matrix(tr.which === 'R' ? pose.rM : pose.lM);
        m.elements[12] -= origin[0];
        m.elements[14] -= origin[2];
        return m;
      },
    };
  });
  const id = 'vd_' + attack.id;
  const kinematic: KinematicMoveSpec = {
    id, name: attack.name, weaponKey: 'vector_duals', dur: duration, subtitle: attack.clip.name,
    segments: [{ len: windows[0]?.tStart ?? duration, key: 'wind' },
      { len: Math.max(0, last - (windows[0]?.tStart ?? duration)), key: 'slash' },
      { len: windows.length ? duration - last : 0, key: 'rec' }].filter(s => s.len > 0) as KinematicMoveSpec['segments'],
    hitWindows: windows, slashWindows, echoAt: windows[0] ? (windows[0].tStart + windows[0].tEnd) / 2 : .16,
    echoColorHex: jade, evalFrame: evaluate,
  };
  return buildPackMoveDef(kinematic, {
    slot: attack.slot, damage: windows[0]?.math.damage ?? 0, poiseDamage: windows[0]?.math.poiseDamage ?? 0,
    guardDamage: windows[0]?.math.guardDamage ?? 0, knockback: windows[0]?.math.knockback ?? 0,
    ultimateGainOnHit: attack.gain, heavyBreak: attack.heavy, hitstop: attack.heavy ? .048 : .028,
    staminaCost: attack.slot === 'light' ? 5 : 12, cooldown: attack.cooldown ?? 0,
    comboCancelAt: attack.cancel, comboInputUntil: attack.slot === 'light' ? attack.cancel + .44 : undefined,
    evadeCancelAt: attack.cancel, lungeEndAt: duration, lungeScale: 1,
  });
}

export const VECTOR_MOVES = Object.fromEntries(Object.entries(attacks).map(([key, attack]) => [key, makeMove(attack)])) as Record<ActionKey, CombatMoveDef>;
VECTOR_MOVES.flank.apparentOpening = {
  until: flankBreak,
  move: makeMove({ id: 'front_cut', name: '主刃迎面旋切', slot: 'light', clip: basic[1]!,
    sample: frontCutPose, duration: 1.18, cancel: .37, hits: [hit('slash_R', .22, .304, 12)] }),
};

// The previews also have a nozzle bench and two uninterrupted combo demonstrations.
// Keep these in the action viewer, separate from the individually cancellable input slots.
function previewCombo(clip: AuthoredClip, id: string, sequence: Array<[Attack, number]>): KinematicMoveSpec {
  const hits = sequence.flatMap(([attack, start]) =>
    attack.hits.map(h => ({ ...h, name: attack.id + '_' + h.name, from: h.from + start, to: h.to + start })));
  return makeMove({ id, name: clip.name, slot: 'light', clip, hits, cancel: clip.dur }).kinematic;
}

// The viewer has a fixed dummy and no ArenaWorld to supply a pickup or brake event.
function previewCatch(move: CombatMoveDef): KinematicMoveSpec {
  const state: WeaponBlackboard = {vdStartX: 0, vdStartZ: 0, vdStartYaw: 0, vdAnchorX: 1.56, vdAnchorZ: 1.32,
    offhandYaw: Math.atan2(1.56, 1.32)};
  for (const phase of PICKUP_AIM_PHASES) aimVectorPhase(move.id, state, phase, {x: 0, z: 2.2});
  const evalFrame = (t: number) => {
    const root = vectorRootPosition(move, state, t);
    const frame = vectorActorFrame(move, state, t, {...root, yaw: 0});
    const shift = new THREE.Matrix4().makeTranslation(root.x, 0, root.z);
    frame.rootPos.x = root.x; frame.rootPos.z = root.z;
    frame.bladeMatrix.premultiply(shift); frame.sheathMatrix.premultiply(shift);
    return frame;
  };
  return {...move.kinematic, evalFrame, slashWindows: move.kinematic.slashWindows.map(w => ({
    ...w, sampleMatrix: (t: number) => evalFrame(w.start + t)[w.source === 'sheath' ? 'sheathMatrix' : 'bladeMatrix'],
  }))};
}
export const VECTOR_VIEWER_MOVES = [
  ...Object.values(VECTOR_MOVES).map(move => move === VECTOR_MOVES.catch ? previewCatch(move) : move.kinematic),
  previewCombo(basic[0]!, 'inspect', []),
  previewCombo(basic[1]!, 'combo', [[attacks.dual1, -.06], [attacks.dual2, .17], [attacks.dual3, .31], [attacks.dual4, .83]]),
  previewCombo(basic[7]!, 'single_combo', [[attacks.single1, 0], [attacks.single2, .32], [attacks.single3, .64]]),
];

