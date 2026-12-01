// Artist-authored gameplay animation curves from vector_duals_model_and_basic.html. No DOM or preview renderer.
import { V3, m4Mul, m4Trans, m4Scale, m4RotX, m4RotY, m4RotZ, xformPt, xformDir, basisToQuat, quatToM4, clamp01, lerp, easeOut, easeInOut, easeWindup, evalHermite, evalSwingPlane, blendPolar, blendLinear, makeSwordM } from './poseMath.js';

const NOZZLES = {
  tail:      { pos: [ 0.000, -0.155,  0.000], dir: [ 0.00, -1.00,  0.00], scale: 1.30 },
  brake:     { pos: [-0.036,  0.605,  0.000], dir: [-0.18,  0.98,  0.00], scale: 0.96 },
  spine1:    { pos: [-0.050,  0.260,  0.000], dir: [-1.00, -0.05,  0.00], scale: 1.05 },
  spine2:    { pos: [-0.046,  0.465,  0.000], dir: [-1.00, -0.05,  0.00], scale: 0.96 },
  sideL:     { pos: [-0.014,  0.165,  0.046], dir: [ 0.00, -0.12,  0.99], scale: 0.95 },
  sideR:     { pos: [-0.014,  0.165, -0.046], dir: [ 0.00, -0.12, -0.99], scale: 0.95 },
  guardDown: { pos: [ 0.044,  0.095,  0.000], dir: [ 0.42, -0.91,  0.00], scale: 0.92 },
};
function makeBodyPose(rootPos, yaw, pitch = 0, roll = 0, squash = 1, headYawOff = 0) {
  const rootM = m4Mul(m4Trans(rootPos[0], rootPos[1], rootPos[2]), m4RotY(yaw));
  const tilt = m4Mul(m4RotX(pitch), m4RotZ(roll));
  const bodyRenderM = m4Mul(m4Mul(rootM, tilt), m4Scale(1/Math.sqrt(squash), squash, 1/Math.sqrt(squash)));
  const neckTop = xformPt(bodyRenderM, [0, 1.04, 0]);
  const headPos = [neckTop[0], neckTop[1] + 0.28, neckTop[2]];
  const headM = m4Mul(m4Mul(m4Trans(headPos[0], headPos[1], headPos[2]), m4RotY(yaw * 0.28 + headYawOff)), m4RotX(pitch * 0.45));
  return { rootM, bodyRenderM, headM };
}

const DUAL_IDLE = {
  rM: makeSwordM([-0.46, 0.80, 0.28], [-0.14, 0.44, 0.88], [ 0.80, 0.50, -0.22]),
  lM: makeSwordM([ 0.46, 0.76, 0.22], [ 0.18, 0.36, 0.92], [-0.80, 0.50, -0.12]),
};
function pinnedWorldM(wx, wz) { return makeSwordM([wx, 0.68, wz], [0.06, -0.96, 0.28], [1, 0, 0]); }

// ===== Exact Helpers for User-Specified Vector Duals 4-Hit Physics =====
// Vertical / diagonal-upward cutter (used for Beat 4)
// center+r moves along (uSweep*sin(phi) + uFwd*cos(phi)); dirSign=+1 for phi increasing, -1 for phi decreasing.
function evalVerticalCut(center, r, phi, lead, rollZ, xLean, dirSign) {
  const cr = Math.cos(rollZ), sr = Math.sin(rollZ);
  // rollZ tilts the vertical Y-axis sideways: for Right blade upward-RIGHT rip, rollZ > 0 tilts +Y toward -X (Right)!
  const uUp = [-sr, cr, 0];
  const uFwd = [0, 0, 1];
  const uSide = [cr, sr, 0];
  const pos = V3.add(center, V3.add(V3.scale(uUp, Math.sin(phi) * r), V3.scale(uFwd, Math.cos(phi) * r)));
  const ba = phi + lead;
  const tipDir = V3.norm(V3.add(V3.add(V3.scale(uUp, Math.sin(ba)), V3.scale(uFwd, Math.cos(ba))), V3.scale(uSide, xLean)));
  let cutDir = V3.add(V3.scale(uUp, Math.cos(ba) * dirSign), V3.scale(uFwd, -Math.sin(ba) * dirSign));
  cutDir = V3.norm(V3.sub(cutDir, V3.scale(tipDir, V3.dot(cutDir, tipDir))));
  return quatToM4(basisToQuat(cutDir, tipDir, V3.norm(V3.cross(cutDir, tipDir))), pos);
}

// Beat 1: World-space Front (+Z) Top-Right -> Bottom-Left diagonal slash!
// Character starts side-left (yaw=+0.55); slash drives CCW body turn (+0.55 -> +1.65 -> +2.75), carrying Left blade into world BACK-RIGHT [-X, -Z]!
const P_V1_W = { center: [0.0, 0.96, 0.16], handR: 0.58, roll: -0.72, pitch: 0.04, yaw: 0, edgeSign: +1 };
const V1_START_W = evalSwingPlane(P_V1_W, -0.92, -0.18, +0.06);
const V1_END_W   = evalSwingPlane(P_V1_W, +0.92, +0.18, -0.04);
// After Beat 1 slash, Right blade tucks into world BACK-LEFT (+X, -Z) and shuts off thrusters to bleed momentum!
// In local space at yaw=+2.75 (facing back-left), local [-0.46, 0.80, +0.30] maps to world [+0.54, 0.80, -0.10]!
const V1_TUCK_R_LOC = makeSwordM([-0.46, 0.80, 0.34], [-0.40, 0.24, 0.88], [0.88, 0.20, 0.42]);
// Left hand pre-heat pose: in local space at yaw=+2.75, local [+0.48, 0.74, +0.26] maps to world [-0.34, 0.74, -0.42] (BACK-RIGHT!)
const V1_HOLD_L_LOC = makeSwordM([ 0.48, 0.74, 0.26], [ 0.36, -0.12, 0.92], [0.84, 0.44, -0.32]);

// Beat 2: World-space Front (+Z) Bottom-Right -> Top-Left diagonal slash!
// Body enters facing RIGHT (yaw=+4.55 == -1.73), Left blade thrusts and drives CCW turn (+4.55 -> +5.55, leaving 42° for Beat 3 to complete the 360° turn!)
const P_V2_W = { center: [0.0, 0.96, 0.18], handR: 0.58, roll: +0.72, pitch: -0.04, yaw: 0, edgeSign: +1 };
const V2_START_W = evalSwingPlane(P_V2_W, -0.92, -0.18, -0.04);
const V2_END_W   = evalSwingPlane(P_V2_W, +0.92, +0.18, +0.06);
// Beat 2 right-hand hold: ALREADY rotates wrist during Beat 2 so cutting edge (+X) faces up-right & spine nozzles (-X) face DOWN-LEFT!
const V2_HOLD_R_LOC = makeSwordM([-0.48, 0.78, 0.14], [-0.36, 0.18, 0.91], [-0.46, 0.88, -0.06]);

// Beat 4 geometric centers (defined first so Beat 3 thrust endpoint === Beat 4 upward-right rip EXACT start!)
const V4_R_CENTER = [-0.22, 0.88, 0.24];
const V4_L_CENTER = [ 0.34, 0.94, 0.22];
// Beat 3 thrust endpoint: phi=0.0 -> blade aims straight +Z, cutting edge (+X) up-right [-0.46,+0.89,0], spine nozzles (-X) DOWN-LEFT [+0.46,-0.89,0]!
// Beat 4 rips DIRECTLY upward-right from THIS EXACT POSE (ZERO dip/drop before ripping!)
const V3_THRUST_R   = evalVerticalCut(V4_R_CENTER, 0.44, 0.00, 0.00, +0.48, 0.00, +1);
// Beat 3 back-side prep (at yaw=5.66 == -0.62 rad): spine nozzles (-X) ALREADY facing DOWN-LEFT, aimed straight at enemy (+Z)!
const V3_AIM_R_LOC  = makeSwordM([-0.52, 0.84, -0.24], [ 0.58,  0.00,  0.81], [-0.37, 0.89,  0.26]);
const V3_BACK_L     = makeSwordM([ 0.54, 0.74, -0.22], [ 0.44, -0.32, -0.84], [-0.86, -0.34, -0.37]);
const V2_CARRY_L_LOC = makeSwordM([ 0.58, 1.16, -0.20], [ 0.50,  0.54, -0.68], [-0.80,  0.46, -0.38]);

// Beat 4: Left blade moves to RIGHT side during Beat 3 -> horizontal RIGHT-to-LEFT slash (P_V4_L, y=1.04 above Right blade y=0.88!)
//         Waits clearly until Left blade has swept well past Right blade, then Right blade rips UP-RIGHT from V3_THRUST_R!
//         Both blades carry HUGE inertial follow-through far behind the front plane (Left -> back-left +1.96 rad, Right -> back-up-right +1.84 rad)
//         while BOTH spine nozzles (-X local) remain aimed forward (+Z > 0.86) to jointly thrust-retreat!
const P_V4_L = { center: [0.02, 1.04, 0.24], handR: 0.54, roll: -0.06, pitch: 0.02, yaw: 0, edgeSign: +1 };
const V4_PREP_MID_L = makeSwordM([ 0.12, 1.08, 0.58], [ 0.22, 0.14, 0.96], [ 0.96, -0.04, -0.22]);
const V4_PREP_L = evalSwingPlane(P_V4_L, -1.16, -0.14, +0.04);
const V4_END_L  = evalSwingPlane(P_V4_L, +1.96, +0.12, -0.02);
const V4_END_R  = evalVerticalCut(V4_R_CENTER, 0.44, +1.84, +0.10, +0.48, -0.08, +1);

const P_SGL1 = { center: [0, 0.90, 0.30], handR: 0.56, roll: -0.20, pitch: 0.04, yaw: 0, edgeSign: +1 };
const P_SGL2 = { center: [0, 0.94, 0.32], handR: 0.56, roll: -0.24, pitch: -0.04, yaw: 0, edgeSign: -1 };
const SGL1_END = evalSwingPlane(P_SGL1, +1.28, +0.20, -0.02);
const SGL2_END = evalSwingPlane(P_SGL2, -1.24, -0.20, +0.04);
const SGL3_PREP = makeSwordM([-0.38, 0.86, 0.12], [0.04, 0.02, 1.0], [1, 0, 0]);
const SGL3_END  = makeSwordM([-0.26, 0.88, 0.76], [0.02, 0.00, 1.0], [1, 0, 0]);

// Exact Throw Release World Anchor for ZERO-teleport & dead-straight slightly-downward (-11.4°) long-range rocket dart flight!
const THROW_PIN_TIP  = [0.22, -0.05, 6.80];
const THROW_REL_ROOT = m4Mul(m4Trans(0, 0, 0.26), m4RotY(-0.44));
const THROW_REL_WPOS = xformPt(THROW_REL_ROOT, [0.24, 1.12, 0.68]);
const THROW_DIR      = V3.norm(V3.sub(THROW_PIN_TIP, THROW_REL_WPOS));
const THROW_PIN_HILT = V3.sub(THROW_PIN_TIP, V3.scale(THROW_DIR, 0.865));
const THROW_REL_LOC  = makeSwordM([0.24, 1.12, 0.68], xformDir(m4RotY(+0.44), THROW_DIR), xformDir(m4RotY(+0.44), [1, 0, 0]));

// ===== Special Move (#6): 4段衔接冲刺十字斩 Constants & C1 Hermite Tracks =====
const P_SP_XR = { center: [-0.08, 1.04, 0.30], handR: 0.62, roll: -0.62, pitch: -0.04, yaw: 0, edgeSign: +1 };
const P_SP_XL = { center: [+0.08, 1.04, 0.34], handR: 0.62, roll: +0.62, pitch: -0.04, yaw: 0, edgeSign: -1 };
const SP_DASH_R = makeSwordM([-0.54, 0.76, -0.14], [-0.14, 0.14, 0.98], [ 0.78, -0.62, 0.10]);
const SP_DASH_L = makeSwordM([+0.54, 0.76, -0.14], [+0.14, 0.14, 0.98], [-0.78, -0.62, 0.10]);
const SP_XR_START = evalSwingPlane(P_SP_XR, -1.04, -0.14, +0.04);
const SP_XL_START = evalSwingPlane(P_SP_XL, +1.04, +0.14, +0.04);
const SP_XR_EXIT  = evalSwingPlane(P_SP_XR, +1.36, +0.16, +0.06);
const SP_XL_EXIT  = evalSwingPlane(P_SP_XL, -1.36, -0.16, +0.06);

// ===== Polished C1 Hermite Tracks for Single-Hand (#7), Throw (#8), Recall (#9) =====
const SGL_YAW_KEYS = [
  { t: 0.00, v:  0.00, m: -3.5 },
  { t: 0.06, v: -0.32, m:  2.2 },
  { t: 0.14, v:  0.18, m:  6.8 },
  { t: 0.22, v:  0.54, m:  1.4 },
  { t: 0.32, v:  0.48, m: -3.4 },
  { t: 0.41, v: -0.16, m: -7.6 },
  { t: 0.50, v: -0.56, m: -1.2 },
  { t: 0.64, v: -0.28, m:  1.4 },
  { t: 0.78, v: -0.14, m:  0.6 },
  { t: 0.86, v: -0.12, m:  0.2 },
  { t: 1.14, v:  0.00, m:  0.0 },
];
const SGL_ROOTZ_KEYS = [
  { t: 0.00, v: 0.00, m:  0.4 },
  { t: 0.06, v: 0.02, m:  1.4 },
  { t: 0.14, v: 0.20, m:  2.6 },
  { t: 0.22, v: 0.33, m:  0.6 },
  { t: 0.32, v: 0.32, m:  1.2 },
  { t: 0.42, v: 0.52, m:  2.4 },
  { t: 0.50, v: 0.63, m:  0.3 },
  { t: 0.64, v: 0.56, m:  0.8 },
  { t: 0.76, v: 1.14, m:  3.8 },
  { t: 0.84, v: 1.24, m: -0.6 },
  { t: 1.00, v: 0.52, m: -4.8 },
  { t: 1.14, v: 0.00, m: -1.0 },
];
const SGL_PITCH_KEYS = [
  { t: 0.00, v:  0.00, m:  0.8 },
  { t: 0.06, v:  0.08, m:  0.8 },
  { t: 0.16, v:  0.14, m:  0.0 },
  { t: 0.26, v:  0.04, m:  0.0 },
  { t: 0.32, v:  0.08, m:  0.6 },
  { t: 0.44, v:  0.14, m:  0.0 },
  { t: 0.56, v:  0.12, m:  0.3 },
  { t: 0.64, v:  0.18, m:  0.6 },
  { t: 0.78, v:  0.26, m: -0.4 },
  { t: 0.90, v: -0.06, m: -0.4 },
  { t: 1.14, v:  0.00, m:  0.0 },
];
const SGL_SQUASH_KEYS = [
  { t: 0.00, v: 1.00, m: -0.8 },
  { t: 0.06, v: 0.92, m:  0.2 },
  { t: 0.16, v: 0.98, m: -0.2 },
  { t: 0.27, v: 0.87, m:  0.0 },
  { t: 0.42, v: 1.01, m:  0.0 },
  { t: 0.56, v: 0.89, m:  0.0 },
  { t: 0.76, v: 1.04, m:  0.0 },
  { t: 0.90, v: 0.89, m:  0.2 },
  { t: 1.14, v: 1.00, m:  0.0 },
];
const SGL_R1_ANG_KEYS = [
  { t: 0.06, v: -1.06, m:  9.5 },
  { t: 0.13, v: +0.16, m: 21.5 },
  { t: 0.20, v: +1.28, m:  8.0 },
  { t: 0.22, v: +1.38, m:  2.2 },
];
const SGL_R2_ANG_KEYS = [
  { t: 0.32, v: +1.28, m: -10.5 },
  { t: 0.40, v: -0.08, m: -20.5 },
  { t: 0.48, v: -1.24, m:  -7.5 },
  { t: 0.50, v: -1.34, m:  -2.2 },
];

const THROW_YAW_KEYS = [
  { t: 0.00, v:  0.00, m:   4.2 },
  { t: 0.11, v:  0.74, m:   0.0 },
  { t: 0.20, v: -0.44, m: -15.5 }, // PEAK whip angular velocity right at release (ZERO pre-release decel!)
  { t: 0.28, v: -0.60, m:   0.0 }, // Natural inertial follow-through after release
  { t: 0.50, v: -0.10, m:   1.2 },
  { t: 0.82, v:  0.00, m:   0.0 },
];
const THROW_ROOTX_KEYS = [
  { t: 0.00, v:  0.00, m: -0.9 },
  { t: 0.11, v: -0.14, m:  0.0 },
  { t: 0.20, v:  0.00, m:  1.8 },
  { t: 0.29, v:  0.05, m:  0.0 },
  { t: 0.50, v:  0.00, m:  0.0 },
  { t: 0.82, v:  0.00, m:  0.0 },
];
const THROW_ROOTZ_KEYS = [
  { t: 0.00, v:  0.00, m: -0.9 },
  { t: 0.11, v: -0.14, m:  0.0 },
  { t: 0.20, v:  0.26, m:  5.2 }, // PEAK forward drive right at release!
  { t: 0.29, v:  0.38, m:  0.0 },
  { t: 0.50, v:  0.08, m: -0.8 },
  { t: 0.82, v:  0.00, m:  0.0 },
];
const THROW_PITCH_KEYS = [
  { t: 0.00, v:  0.00, m: -0.6 },
  { t: 0.11, v: -0.12, m:  0.0 },
  { t: 0.20, v:  0.20, m:  3.2 },
  { t: 0.29, v:  0.26, m: -0.4 },
  { t: 0.50, v:  0.04, m: -0.3 },
  { t: 0.82, v:  0.00, m:  0.0 },
];
const THROW_SQUASH_KEYS = [
  { t: 0.00, v: 1.00, m: -0.5 },
  { t: 0.11, v: 0.88, m:  0.0 },
  { t: 0.20, v: 1.05, m:  0.6 },
  { t: 0.32, v: 0.94, m:  0.0 },
  { t: 0.52, v: 1.00, m:  0.0 },
  { t: 0.82, v: 1.00, m:  0.0 },
];

const RECALL_YAW_KEYS = [
  { t: 0.00, v: 0.00, m:  0.6 },
  { t: 0.28, v: 0.24, m:  0.3 },
  { t: 0.72, v: 0.24, m:  1.8 },
  { t: 0.94, v: 0.56, m:  0.4 },
  { t: 1.04, v: 0.54, m: -0.8 },
  { t: 1.42, v: 0.00, m:  0.0 },
];
const RECALL_ROOTX_KEYS = [
  { t: 0.00, v: 0.00, m:  0.0 },
  { t: 0.72, v: 0.00, m:  0.6 },
  { t: 0.96, v: 0.15, m:  0.1 },
  { t: 1.08, v: 0.13, m: -0.3 },
  { t: 1.42, v: 0.00, m:  0.0 },
];
const RECALL_ROOTZ_KEYS = [
  { t: 0.00, v:  0.00, m:  0.0 },
  { t: 0.72, v:  0.00, m: -1.4 },
  { t: 0.94, v: -0.22, m: -0.2 },
  { t: 1.06, v: -0.19, m:  0.5 },
  { t: 1.42, v:  0.00, m:  0.0 },
];
const RECALL_PITCH_KEYS = [
  { t: 0.00, v:  0.00, m:  0.2 },
  { t: 0.28, v:  0.06, m:  0.1 },
  { t: 0.72, v:  0.08, m: -0.9 },
  { t: 0.94, v: -0.10, m:  0.0 },
  { t: 1.12, v: -0.05, m:  0.2 },
  { t: 1.42, v:  0.00, m:  0.0 },
];
const RECALL_SQUASH_KEYS = [
  { t: 0.00, v: 1.00, m:  0.0 },
  { t: 0.28, v: 0.97, m: -0.1 },
  { t: 0.72, v: 0.95, m: -0.7 },
  { t: 0.94, v: 0.84, m:  0.0 },
  { t: 1.12, v: 0.91, m:  0.4 },
  { t: 1.42, v: 1.00, m:  0.0 },
];

// ===== C1 Smooth Inertial Keyframe Curves (Overshoot + Natural Deceleration + ZERO Abrupt Wall-Stops!) =====
const C_YAW_KEYS = [
  { t: 0.00, v: 0.55,               m: 12.0 },
  { t: 0.08, v: 1.92,               m: 20.0 },
  { t: 0.13, v: 3.12,               m: 22.0 },
  { t: 0.17, v: 4.02,               m: 16.0 },
  { t: 0.24, v: 4.92,               m: 15.0 },
  { t: 0.31, v: 5.64,               m:  8.2 },
  { t: 0.39, v: 6.00,               m:  1.4 },
  { t: 0.47, v: 5.74,               m: -1.6 },
  { t: 0.54, v: 5.68,               m:  1.2 },
  { t: 0.70, v: Math.PI * 2,        m:  0.8 },
  { t: 0.83, v: Math.PI * 2,        m:  0.0 },
  { t: 1.18, v: Math.PI * 2,        m:  0.0 },
  { t: 1.38, v: Math.PI * 2 + 0.55, m:  6.0 },
];
const C_HEAD_KEYS = [
  { t: 0.00,  v: 0.00,        m:  0.0 },
  { t: 0.08,  v: 0.00,        m:  0.0 },
  { t: 0.13,  v: 3.12,        m: 54.0 },
  { t: 0.168, v: Math.PI * 2, m:  0.0 },
  { t: 1.38,  v: Math.PI * 2, m:  0.0 },
];
const C_ROOTZ_KEYS = [
  { t: 0.00, v: 0.00, m:  2.0 },
  { t: 0.08, v: 0.20, m:  2.4 },
  { t: 0.17, v: 0.34, m:  1.4 },
  { t: 0.31, v: 0.48, m:  0.6 },
  { t: 0.43, v: 0.44, m: -0.5 },
  { t: 0.54, v: 0.40, m:  1.4 },
  { t: 0.73, v: 1.30, m:  2.6 },
  { t: 0.83, v: 1.40, m:  0.0 },
  { t: 0.96, v: 1.36, m: -1.4 },
  { t: 1.07, v: 1.06, m: -4.4 },
  { t: 1.20, v: 0.50, m: -4.2 },
  { t: 1.38, v: 0.00, m: -1.0 },
];
const C_PITCH_KEYS = [
  { t: 0.00, v:  0.08, m:  0.4 },
  { t: 0.08, v:  0.18, m:  0.2 },
  { t: 0.17, v:  0.14, m: -0.3 },
  { t: 0.31, v:  0.08, m: -0.2 },
  { t: 0.44, v:  0.16, m:  0.2 },
  { t: 0.54, v:  0.18, m:  0.4 },
  { t: 0.73, v:  0.28, m:  0.0 },
  { t: 0.83, v:  0.04, m:  0.0 },
  { t: 1.02, v:  0.14, m: -0.6 },
  { t: 1.18, v: -0.14, m:  0.0 },
  { t: 1.38, v:  0.08, m:  0.4 },
];
const C_SQUASH_KEYS = [
  { t: 0.00, v: 0.92, m:  0.0 },
  { t: 0.08, v: 0.96, m:  0.0 },
  { t: 0.17, v: 0.94, m:  0.0 },
  { t: 0.31, v: 1.02, m: -0.2 },
  { t: 0.45, v: 0.85, m:  0.0 },
  { t: 0.54, v: 0.86, m:  0.5 },
  { t: 0.73, v: 1.05, m:  0.0 },
  { t: 0.83, v: 0.91, m:  0.0 },
  { t: 1.04, v: 1.05, m:  0.0 },
  { t: 1.22, v: 0.91, m:  0.0 },
  { t: 1.38, v: 0.92, m:  0.0 },
];
const C_R1_ANG_KEYS = [
  { t: 0.00,  v: -0.92, m: 12.0 },
  { t: 0.04,  v:  0.05, m: 28.0 },
  { t: 0.08,  v: +0.92, m: 16.0 },
  { t: 0.105, v: +1.28, m:  8.5 },
];
const C_L2_ANG_KEYS = [
  { t: 0.10, v: -1.48, m:  5.0 },
  { t: 0.17, v: -0.92, m: 11.5 },
  { t: 0.24, v: +0.16, m: 21.0 },
  { t: 0.31, v: +1.18, m: 12.0 },
  { t: 0.40, v: +1.82, m:  4.2 },
];
// Beat 4: Left blade sweeps RIGHT -> LEFT at t=0.83s with huge inertial follow-through far behind left side (+2.12 -> +1.96 rad)!
//         Right blade waits 85ms until t=0.915s (Left blade already well into left side +0.78 rad) before ripping UP-RIGHT far past overhead (+1.96 -> +1.84 rad)!
const C_V4_L_ANG_KEYS = [
  { t: 0.830, v: -1.16, m: 12.0 },
  { t: 0.895, v: +0.26, m: 28.5 },
  { t: 0.965, v: +1.74, m: 12.0 },
  { t: 1.020, v: +2.12, m:  1.6 },
  { t: 1.110, v: +1.96, m:  0.0 },
];
const C_V4_R_PHI_KEYS = [
  { t: 0.830, v:  0.00, m:  0.0 },
  { t: 0.915, v:  0.00, mIn: 0.0, mOut: 12.0 },
  { t: 0.985, v: +0.96, m: 15.5 },
  { t: 1.055, v: +1.76, m:  7.0 },
  { t: 1.110, v: +1.96, m:  1.2 },
  { t: 1.190, v: +1.84, m:  0.0 },
];

// Exact C1 handoff values from Beat 4 at tCore = 1.19 (t = 0.36s, after full follow-through + retreat) for Special Move #6
const SP_T0_CORE = 1.19;
const _dHerm = (keys, tt) => (evalHermite(keys, tt + 1e-4) - evalHermite(keys, tt - 1e-4)) / 2e-4;
const SP_YAW_KEYS = [
  { t: 0.30, v: Math.PI * 2,        m:  0.0 },
  { t: 0.44, v: Math.PI * 2,        m:  0.0 },
  { t: 0.59, v: Math.PI * 2 + 0.24, m:  0.6 },
  { t: 0.65, v: Math.PI * 2 - 0.18, m: -5.2 },
  { t: 0.73, v: Math.PI * 2 + 0.16, m:  2.2 },
  { t: 0.84, v: Math.PI * 2 + 0.06, m: -1.1 },
  { t: 0.92, v: Math.PI * 2,        m:  0.0 },
  { t: 1.38, v: Math.PI * 2,        m:  0.0 },
];
const SP_ROOTZ_KEYS = [
  { t: 0.30, v: evalHermite(C_ROOTZ_KEYS, SP_T0_CORE), m: _dHerm(C_ROOTZ_KEYS, SP_T0_CORE) },
  { t: 0.38, v: 0.36, m:  0.0 },
  { t: 0.44, v: 0.56, m:  6.2 },
  { t: 0.59, v: 1.54, m:  7.4 },
  { t: 0.67, v: 1.92, m:  3.4 },
  { t: 0.77, v: 2.10, m:  1.4 },
  { t: 0.90, v: 2.18, m:  0.0 },
  { t: 1.06, v: 1.22, m: -7.2 },
  { t: 1.24, v: 0.18, m: -3.0 },
  { t: 1.38, v: 0.00, m:  0.0 },
];
const SP_BOBY_KEYS = [
  { t: 0.30, v: 0.032 * Math.sin((0.36 / 0.50) * Math.PI), m: -0.12 },
  { t: 0.38, v: 0.000, m:  0.00 },
  { t: 0.52, v: 0.026, m:  0.00 },
  { t: 0.68, v: 0.000, m:  0.00 },
  { t: 0.92, v: 0.000, m:  0.00 },
  { t: 1.08, v: 0.024, m:  0.00 },
  { t: 1.24, v: 0.000, m:  0.00 },
  { t: 1.38, v: 0.000, m:  0.00 },
];
const SP_PITCH_KEYS = [
  { t: 0.30, v: evalHermite(C_PITCH_KEYS, SP_T0_CORE), m: _dHerm(C_PITCH_KEYS, SP_T0_CORE) },
  { t: 0.38, v: +0.34, m:  1.6 },
  { t: 0.52, v: +0.38, m: -0.4 },
  { t: 0.66, v: +0.26, m: -1.4 },
  { t: 0.77, v: +0.16, m: -1.4 },
  { t: 0.90, v: -0.14, m: -0.4 },
  { t: 1.12, v: -0.10, m:  0.4 },
  { t: 1.38, v:  0.00, m:  0.0 },
];
const SP_SQUASH_KEYS = [
  { t: 0.30, v: evalHermite(C_SQUASH_KEYS, SP_T0_CORE), m: _dHerm(C_SQUASH_KEYS, SP_T0_CORE) },
  { t: 0.38, v: 0.80, m:  0.0 },
  { t: 0.52, v: 0.86, m:  0.7 },
  { t: 0.66, v: 1.04, m:  0.0 },
  { t: 0.88, v: 0.86, m:  0.0 },
  { t: 1.12, v: 0.94, m:  0.4 },
  { t: 1.38, v: 1.00, m:  0.0 },
];
const SP_R_ANG_KEYS = [
  { t: 0.59,  v: -1.04, m:  9.5 },
  { t: 0.645, v: +0.04, m: 24.5 },
  { t: 0.70,  v: +1.06, m: 11.5 },
  { t: 0.75,  v: +1.36, m:  2.2 },
];
const SP_L_ANG_KEYS = [
  { t: 0.615, v: +1.04, m: -10.0 },
  { t: 0.670, v: -0.04, m: -25.0 },
  { t: 0.725, v: -1.06, m: -11.5 },
  { t: 0.775, v: -1.36, m:  -2.2 },
];

// Shared core evaluator for Beats 1..4 so combo-chain & per-hit sheathe endings share 100% identical attack kinematics!
function evalDualComboCore(t, opts = {}) {
  const chainAfter3 = opts.chainAfter3 !== false;
  const chainAfter4 = opts.chainAfter4 !== false;
  const yaw     = evalHermite(C_YAW_KEYS, Math.min(t, 1.38));
  const headYaw = evalHermite(C_HEAD_KEYS, Math.min(t, 1.38));
  const rootZ   = evalHermite(C_ROOTZ_KEYS, Math.min(t, 1.38));
  const pitch   = evalHermite(C_PITCH_KEYS, Math.min(t, 1.38));
  const squash  = evalHermite(C_SQUASH_KEYS, Math.min(t, 1.38));
  let roll = 0, bobY = 0, phase = '', rM, lM, jetsR = [], jetsL = [], energyR = 0.25, energyL = 0.25;
  const rings=[], glints=[], spikes=[], streams=[], lances=[];
  let dummyPos = [0, 0, 2.25];
  const worldOf = (m, rp) => m4Mul(m4Trans(rp[0], rp[1], rp[2]), m);

  if (t < 0.08) roll = -0.12 * Math.sin((t / 0.08) * Math.PI);
  else if (t >= 0.17 && t < 0.34) roll = 0.12 * Math.sin(((t - 0.17) / 0.17) * Math.PI);
  if (t >= 0.83 && t < 1.33) bobY = 0.032 * Math.sin(((t - 0.83) / 0.50) * Math.PI);

  const rootPos = [0, bobY, rootZ];
  const { rootM, bodyRenderM, headM } = makeBodyPose(rootPos, yaw, pitch, roll, squash, headYaw - yaw * 0.28);

  if (t < 0.17) {
    if (t < 0.105) {
      const ang = evalHermite(C_R1_ANG_KEYS, t);
      const k = clamp01(t / 0.105);
      rM = worldOf(evalSwingPlane(P_V1_W, ang, lerp(-0.18, +0.20, k), lerp(+0.06, -0.05, k)), rootPos);
      const lHoldW = m4Mul(rootM, V1_HOLD_L_LOC);
      if (t < 0.10) {
        lM = lHoldW;
        jetsL = [['spine1', 0.45]];
      } else {
        const kh = (t - 0.10) / 0.07;
        const lTargetW = worldOf(evalSwingPlane(P_V2_W, evalHermite(C_L2_ANG_KEYS, t), -0.18, -0.04), rootPos);
        lM = blendLinear(lHoldW, lTargetW, easeInOut(kh));
        jetsL = [['spine1', 0.95], ['spine2', 0.85]];
      }
      if (t < 0.08) {
        const j = 2.15 * (1 - (t / 0.08) * 0.15);
        jetsR = [['spine1', j], ['spine2', j * 0.95]];
        energyR = 1.0;
      } else {
        jetsR = []; energyR = 0.4 * (1 - (t - 0.08) / 0.025);
      }
      energyL = 0.65;
      phase = t < 0.08 ? '1段【极速 0.17s】 · 留头盯敌 · 主剑右上→左下瞬劈！' : '1段顺势甩离攻击区 · 主剑关喷口卸力';
    } else if (t < 0.135) {
      const ks = (t - 0.105) / 0.03;
      const rExitW = worldOf(evalSwingPlane(P_V1_W, 1.28, +0.20, -0.05), rootPos);
      rM = blendPolar(rExitW, m4Mul(rootM, V1_TUCK_R_LOC), ks, 0.08);
      const kh = (t - 0.10) / 0.07;
      const lTargetW = worldOf(evalSwingPlane(P_V2_W, evalHermite(C_L2_ANG_KEYS, t), -0.18, -0.04), rootPos);
      lM = blendLinear(m4Mul(rootM, V1_HOLD_L_LOC), lTargetW, easeInOut(kh));
      jetsR = [];
      jetsL = [['spine1', 1.45 + ks * 0.60], ['spine2', 1.35 + ks * 0.60]];
      energyR = 0.2; energyL = 0.85 + ks * 0.15;
      phase = '1段收刀转头 · 左后收主剑 · 右后方副剑激活喷口！';
    } else {
      const ks = (t - 0.135) / 0.035;
      const kh = (t - 0.10) / 0.07;
      rM = m4Mul(rootM, blendLinear(V1_TUCK_R_LOC, V2_HOLD_R_LOC, ks));
      const lTargetW = worldOf(evalSwingPlane(P_V2_W, evalHermite(C_L2_ANG_KEYS, t), -0.18, -0.04), rootPos);
      lM = blendLinear(m4Mul(rootM, V1_HOLD_L_LOC), lTargetW, easeInOut(kh));
      jetsR = []; jetsL = [['spine1', 2.05], ['spine2', 1.95]];
      energyR = 0.15; energyL = 1.0;
      phase = '2段挥刀前甩头盯敌 · 副剑乘惯性高速切入 · 主剑调握！';
    }
  } else if (t < 0.31) {
    const k = (t - 0.17) / 0.14;
    const lAng = evalHermite(C_L2_ANG_KEYS, t);
    rM = m4Mul(rootM, V2_HOLD_R_LOC);
    lM = worldOf(evalSwingPlane(P_V2_W, lAng, lerp(-0.18, +0.18, k), lerp(-0.04, +0.06, k)), rootPos);
    const j = 2.20 * (1 - k * 0.18);
    jetsL = [['spine1', j], ['spine2', j * 0.95]]; energyL = 1.0; energyR = 0.30;
    phase = '2段【极速 0.14s】 · 侧身副剑右下→左上持续加速喷斩！';
  } else if (t < 0.83) {
    // ===== 三段（惯性过冲卸力+侧后蓄势 0.23s → 贯穿突刺 0.19s → 返喷稳步到位 0.10s，三段额外延展更有力度！） =====
    const u = t - 0.31;
    if (u < 0.23) {
      const kMoveR = easeInOut(clamp01(u / 0.17));
      const kCharge = u / 0.23;
      rM = m4Mul(rootM, blendPolar(V2_HOLD_R_LOC, V3_AIM_R_LOC, kMoveR, 0.10));
      if (u < 0.09) {
        const lAng = evalHermite(C_L2_ANG_KEYS, t);
        lM = worldOf(evalSwingPlane(P_V2_W, lAng, +0.18, +0.06), rootPos);
      } else if (u < 0.16) {
        const kc = (u - 0.09) / 0.07;
        const lPeakW = worldOf(evalSwingPlane(P_V2_W, 1.82, +0.18, +0.06), rootPos);
        lM = blendLinear(lPeakW, m4Mul(rootM, V2_CARRY_L_LOC), easeInOut(kc));
      } else {
        const kd = easeInOut((u - 0.16) / 0.07);
        lM = m4Mul(rootM, blendLinear(V2_CARRY_L_LOC, V3_BACK_L, kd));
      }
      jetsL = [];
      jetsR = [['tail', 0.50 + kCharge * 1.65]];
      energyL = Math.max(0.15, 0.65 * (1 - clamp01(u / 0.15))); energyR = 0.50 + kCharge * 0.50;
      if (u > 0.07) {
        const gp = (u - 0.07) / 0.16;
        glints.push({ pos: [rM[12], rM[13], rM[14]], size: Math.sin(gp * Math.PI) * 0.82, rot: gp * 1.4 });
        rings.push({ center: [rM[12], rM[13], rM[14]], progress: gp, maxR: 0.72, vertical: true, inward: true });
      }
      phase = u < 0.12
        ? '2→3顺势惯性过冲卸力 · 副剑抡弧落左后配重！'
        : '3段前摇【沉胯蓄势】 · 主剑(喷口朝下)身体侧后方瞄敌！';
    } else if (u < 0.42) {
      // 0.19s 贯穿爆发突刺：连击时左手顺势经胸前上方把副剑拿到身体右侧（y=1.04 高于主剑 y=0.88，零穿模！）
      const k = easeOut((u - 0.23) / 0.19);
      rM = m4Mul(rootM, blendLinear(V3_AIM_R_LOC, V3_THRUST_R, k));
      if (chainAfter3) {
        const kPrep = easeInOut(clamp01((u - 0.26) / 0.26));
        lM = kPrep < 0.50
          ? m4Mul(rootM, blendPolar(V3_BACK_L, V4_PREP_MID_L, kPrep / 0.50, 0.10))
          : m4Mul(rootM, blendLinear(V4_PREP_MID_L, V4_PREP_L, (kPrep - 0.50) / 0.50));
        jetsL = kPrep > 0.82 ? [['spine1', ((kPrep - 0.82) / 0.18) * 0.45]] : [];
        energyL = 0.25 + kPrep * 0.60;
      } else {
        lM = m4Mul(rootM, V3_BACK_L);
        jetsL = []; energyL = 0.18;
      }
      jetsR = [['tail', 2.45 * (1 - k * 0.25)]];
      energyR = 1.0;
      if (k > 0.22) dummyPos = [0, 0, lerp(2.25, 2.50, (k - 0.22) / 0.78)];
      phase = chainAfter3
        ? '3段爆发突刺(延展贯穿) · 主剑喷口朝下刺入 · 副剑同步移至右侧！'
        : '3段爆发突刺(延展贯穿) · 主剑喷口朝下贯刺（无连击，副剑稳重心）！';
    } else {
      // 0.10s 凌厉返喷制动稳步！副剑在 t=0.83s 刚好拉满身体右侧横砍架势！
      const k = (u - 0.42) / 0.10;
      dummyPos = [0, 0, 2.50];
      rM = m4Mul(rootM, V3_THRUST_R);
      if (chainAfter3) {
        const kPrep = easeInOut(clamp01((u - 0.26) / 0.26));
        lM = m4Mul(rootM, blendLinear(V4_PREP_MID_L, V4_PREP_L, clamp01((kPrep - 0.50) / 0.50)));
        jetsL = [['spine1', 0.45 + k * 0.30]];
        energyL = 0.85 + k * 0.15;
        glints.push({ pos: [-0.47, 1.07, rootPos[2] + 0.45], size: (0.4 + k * 0.5) * 0.62, rot: -k * 1.2 });
        phase = '3段返喷稳步 · 副剑右侧拉满就位！';
      } else {
        lM = m4Mul(rootM, V3_BACK_L);
        jetsL = []; energyL = 0.18;
        phase = '3段返喷制动 · 刹稳冲势准备收刀';
      }
      jetsR = [['brake', 2.25 * (1 - k * 0.45)]];
      energyR = 0.88;
    }
  } else {
    // ===== 四段：t=0.83s 副剑右侧爆发右→左横砍(大惯性甩至左后 +1.96 rad) → 等 85ms 至 t=0.915s 主剑原位向右上挑(大惯性甩至右后上方 +1.84 rad) → 双喷口朝敌共同推进后撤！ =====
    const u = t - 0.83;
    dummyPos = [0, 0, 2.50];
    if (u < 0.37 || !chainAfter4) {
      // Left blade: 0.83..0.975 horizontal RIGHT->LEFT slash -> huge inertial overshoot to +2.12 rad -> settle at back-left +1.96 rad
      const kL = clamp01(u / 0.19);
      const lAng = evalHermite(C_V4_L_ANG_KEYS, Math.min(t, 1.110));
      lM = m4Mul(rootM, evalSwingPlane(P_V4_L, lAng, lerp(-0.14, +0.12, kL), lerp(+0.04, -0.02, kL)));
      const pushJetL = u < 0.19 ? 2.20 : 2.08 * (1 - clamp01((u - 0.19) / 0.18) * 0.18);
      jetsL = [['spine1', pushJetL], ['spine2', pushJetL * 0.95]];
      energyL = u < 0.22 ? 1.0 : 0.95;

      // Right blade: clearly waits 85ms until t=0.915s (Left blade already swept well left past Right blade!), then rips UP-RIGHT far past overhead!
      if (t < 0.915) {
        rM = m4Mul(rootM, V3_THRUST_R);
        const pre = clamp01(u / 0.085);
        jetsR = pre > 0.65 ? [['spine1', (pre - 0.65) / 0.35 * 0.45]] : [];
        energyR = 0.82 + pre * 0.18;
      } else {
        const kR = clamp01((t - 0.915) / 0.195);
        const rPhi = evalHermite(C_V4_R_PHI_KEYS, Math.min(t, 1.190));
        rM = m4Mul(rootM, evalVerticalCut(V4_R_CENTER, 0.44, rPhi, lerp(0.00, +0.10, kR), +0.48, lerp(0.00, -0.08, kR), +1));
        const pushJetR = t < 1.11 ? 2.20 : 2.08 * (1 - clamp01((t - 1.11) / 0.12) * 0.18);
        jetsR = [['spine1', pushJetR], ['spine2', pushJetR * 0.95]];
        energyR = t < 1.12 ? 1.0 : 0.95;
      }
      if (u > 0.05) dummyPos = [0, 0, lerp(2.50, 2.74, clamp01((u - 0.05) / 0.16))];
      if (u >= 0.16) streams.push({ fromZ: rootPos[2] + 0.35, toZ: rootPos[2] + 1.85, y: 0.96, progress: clamp01((u - 0.16) / 0.22) });
      phase = t < 0.915
        ? '4段Ⅰ · 副剑右侧爆发→从右向左横砍（拉开错拍、避让主剑）！'
        : (t < 1.06 ? '4段Ⅱ · 副剑甩向左后瞬间，主剑原位向右上爆发挑起！' : '4段大惯性甩展 · 双剑甩至体后，刃背喷口齐朝敌共同推退！');
    } else {
      // 连击模式 [1.20, 1.38]：后撤滑步末段并行完成右手高举逆时针转剑 + 副剑自左后收归预热 + 侧身向左，落地即接 1 段！
      const k = easeInOut(clamp01((u - 0.37) / 0.18));
      dummyPos = [0, 0, lerp(2.74, 2.25, k)];
      const rEndW = m4Mul(rootM, V4_END_R);
      const v4MidW = m4Mul(rEndW, m4RotY(1.45));
      const v1NextW = worldOf(V1_START_W, rootPos);
      rM = k < 0.5
        ? blendLinear(rEndW, v4MidW, k * 2)
        : blendLinear(v4MidW, v1NextW, (k - 0.5) * 2);
      lM = m4Mul(rootM, blendPolar(V4_END_L, V1_HOLD_L_LOC, k, 0.08));
      jetsR = [['spine1', 1.65], ['spine2', 1.55]];
      jetsL = [['spine1', lerp(1.35, 0.42, k)]];
      energyR = 0.95; energyL = lerp(0.85, 0.55, k);
      streams.push({ fromZ: rootPos[2] + 0.30, toZ: rootPos[2] + 1.65, y: 0.96, progress: 0.55 + k * 0.45 });
      phase = '4→1后撤并行转剑 · 右手逆时针转剑侧身，落地续一段！';
    }
  }

  // Only the thrust plume is tied to this timeline. Opponent impacts come from combat contacts.
  if (t >= 0.55 && t < 0.98) {
    const p = (t - 0.55) / 0.43;
    lances.push({ origin: [-0.22, 0.88, lerp(0.85, 1.90, clamp01(p * 2.4))], dir: [0, 0, 1], len: 1.84, progress: clamp01(p * 3.0), decay: clamp01((p - 0.26) / 0.74) });
  }

  return {
    rootPos, rootM, bodyRenderM, headM, yaw, headYaw, pitch, squash,
    rM, lM, energyR, energyL, jetsR, jetsL, dummyPos, phase, rings, glints, spikes, streams, lances, tether: null,
    trails: [
      { which: 'R', t0: 0.000, t1: 0.104, span: 0.11, fade: 0.22, power: 1.05, thread: false },
      { which: 'L', t0: 0.170, t1: 0.365, span: 0.20, fade: 0.24, power: 1.12, thread: false },
      { which: 'L', t0: 0.830, t1: 0.975, span: 0.15, fade: 0.26, power: 1.25, thread: true },
      { which: 'R', t0: 0.915, t1: 1.065, span: 0.16, fade: 0.26, power: 1.28, thread: true },
    ]
  };
}

// ===== Move Definitions =====
const MOVES = [
  {
    name: '多向推进单元 · 6向喷口检视',
    dur: 6.0,
    camPreset: 'front',
    phases: [
      { len: 1.0, label: '柄尾主推', cls: 'bg-emerald-300/90' },
      { len: 1.0, label: '刃背双增压', cls: 'bg-emerald-500/90' },
      { len: 1.0, label: '左右侧翼折返', cls: 'bg-teal-400/90' },
      { len: 1.0, label: '前段逆推制动', cls: 'bg-emerald-600/90' },
      { len: 1.0, label: '护手斜下助推', cls: 'bg-teal-500/90' },
      { len: 1.0, label: '全向同步点火', cls: 'bg-emerald-400' },
    ],
    eval(t) {
      const { bodyRenderM, headM } = makeBodyPose([0, 0, -0.34], 0, 0, 0, 1);
      const pivot = m4Mul(m4Trans(0, 0.94, 0.82), m4RotY(t * 0.95));
      const rM = m4Mul(pivot, m4Mul(m4Trans(-0.30, -0.22, 0), m4RotZ( 0.12)));
      const lM = m4Mul(pivot, m4Mul(m4Trans( 0.30, -0.22, 0), m4Mul(m4RotY(Math.PI), m4RotZ(0.12))));
      const pulse = 0.88 + 0.24 * Math.sin(t * 32);
      let jetsR=[], jetsL=[], phase='', energyR=0.35, energyL=0.35;
      if (t < 1.0)      { jetsR=[['tail', pulse]]; jetsL=[['tail', pulse]]; phase='喷口测试① · 柄尾主推进喷口（直刺/掷剑加速）'; }
      else if (t < 2.0) { jetsR=[['spine1', pulse],['spine2', pulse]]; jetsL=[['spine1', pulse],['spine2', pulse]]; phase='喷口测试② · 刃背双联增压喷口（挥斩动量增压）'; }
      else if (t < 3.0) { jetsR=[['sideL', pulse],['sideR', pulse]]; jetsL=[['sideL', pulse],['sideR', pulse]]; phase='喷口测试③ · 左右侧翼姿态喷口（90°急停折返/侧滑）'; }
      else if (t < 4.0) { jetsR=[['brake', pulse]]; jetsL=[['brake', pulse]]; phase='喷口测试④ · 刃脊前段逆推制动喷口（零后摇急刹）'; }
      else if (t < 5.0) { jetsR=[['guardDown', pulse]]; jetsL=[['guardDown', pulse]]; phase='喷口测试⑤ · 护手斜下助推喷口（轻跃助推/悬停）'; }
      else { const all = Object.keys(NOZZLES).map(k => [k, pulse]); jetsR=all; jetsL=all; energyR=energyL=0.95; phase='喷口测试⑥ · 全向多矢量单元同步过载！'; }
      return { rootPos: [0,0,-0.34], bodyRenderM, headM, rM, lM, energyR, energyL, jetsR, jetsL, phase, trails: [], rings: [], glints: [], spikes: [], streams: [], lances: [], tether: null };
    }
  },

  {
    name: '双持普攻 · 完整四连（连击闭环）',
    dur: 1.38,
    phases: [
      { len: 0.17, label: '1段极速(0.17s)', cls: 'bg-emerald-300/90' },
      { len: 0.14, label: '2段极速+调握(0.14s)', cls: 'bg-emerald-500/90' },
      { len: 0.52, label: '3段·蓄势→延展突刺→副剑移至右侧', cls: 'bg-teal-500/90' },
      { len: 0.55, label: '4段·副剑横砍大甩→错拍上挑大甩→共同喷退', cls: 'bg-emerald-700/90' },
    ],
    eval(t) {
      return evalDualComboCore(t, { chainAfter3: true, chainAfter4: true });
    }
  },

  {
    name: '1段收刀 · 逆时针转圈归位',
    dur: 1.16,
    phases: [
      { len: 0.18, label: '侧身举剑点火', cls: 'bg-emerald-200/90' },
      { len: 0.11, label: '1段极速劈+转身', cls: 'bg-emerald-500/90' },
      { len: 0.21, label: '左后收剑转头卸力', cls: 'bg-teal-500/90' },
      { len: 0.66, label: '不连击：逆时针转完一圈归位', cls: 'bg-emerald-700/90' },
    ],
    eval(t) {
      let rootPos=[0,0,0], yaw=0, headYaw=0, pitch=0, roll=0, squash=1, phase='', rM, lM, jetsR=[], jetsL=[], energyR=0.15, energyL=0.15;
      const rings=[], glints=[], spikes=[], streams=[], lances=[];
      const worldOf = (m, rp) => m4Mul(m4Trans(rp[0], rp[1], rp[2]), m);
      if (t < 0.18) {
        const k = easeWindup(t / 0.18);
        yaw = lerp(0, 0.55, k); headYaw = 0; pitch = lerp(0, 0.08, k); squash = lerp(1, 0.92, k);
        const { rootM } = makeBodyPose(rootPos, yaw, pitch, 0, squash);
        rM = blendPolar(DUAL_IDLE.rM, V1_START_W, k, 0.14);
        lM = m4Mul(rootM, blendPolar(DUAL_IDLE.lM, V1_HOLD_L_LOC, k, 0.10));
        jetsR = [['spine1', 0.55 + k * 0.95], ['spine2', 0.45 + k * 0.85]];
        jetsL = [['spine1', k * 0.34]];
        energyR = 0.4 + k * 0.6; energyL = 0.2 + k * 0.45;
        phase = '1段起手 · 侧身向左盯敌举剑喷火 · 副剑预热';
      } else if (t < 0.285) {
        const u = t - 0.18;
        const k = clamp01(u / 0.105);
        const ang = evalHermite(C_R1_ANG_KEYS, u);
        yaw = evalHermite(C_YAW_KEYS, u); headYaw = 0; pitch = lerp(0.08, 0.18, k); roll = -0.12 * Math.sin(k * Math.PI);
        rootPos = [0, 0.03 * Math.sin(k * Math.PI), lerp(0, 0.24, k)];
        const { rootM } = makeBodyPose(rootPos, yaw, pitch, roll, squash);
        rM = worldOf(evalSwingPlane(P_V1_W, ang, lerp(-0.18, +0.20, k), lerp(+0.06, -0.05, k)), rootPos);
        lM = m4Mul(rootM, V1_HOLD_L_LOC);
        if (u < 0.08) {
          const j = 2.15 * (1 - (u / 0.08) * 0.15);
          jetsR = [['spine1', j], ['spine2', j * 0.95]]; energyR = 1.0;
        } else {
          jetsR = []; energyR = 0.4 * (1 - (u - 0.08) / 0.025);
        }
        jetsL = [['spine1', 0.42]]; energyL = 0.55;
        phase = '1段极速劈砍 · 留头盯敌 · 扭矩带动逆时针转身！';
      } else if (t < 0.50) {
        const k = easeOut((t - 0.285) / 0.215);
        const yawStart = evalHermite(C_YAW_KEYS, 0.105);
        yaw = lerp(yawStart, 3.05, k);
        headYaw = lerp(0, yaw, easeInOut(k));
        pitch = lerp(0.18, 0.08, k); rootPos = [0, 0, lerp(0.24, 0.30, k)];
        const { rootM } = makeBodyPose(rootPos, yaw, pitch, 0, squash);
        const rExitW = worldOf(evalSwingPlane(P_V1_W, 1.28, +0.20, -0.05), rootPos);
        rM = blendPolar(rExitW, m4Mul(rootM, V1_TUCK_R_LOC), k, 0.10);
        lM = m4Mul(rootM, V1_HOLD_L_LOC);
        jetsR = []; jetsL = []; energyR = 0.25 * (1 - k); energyL = 0.30 * (1 - k);
        phase = '1段卸力 · 左后收主剑关喷口 · 转头回身体正面';
      } else {
        const k = easeInOut((t - 0.50) / 0.66);
        yaw = lerp(3.05, Math.PI * 2, k);
        headYaw = k < 0.32 ? yaw : lerp(yaw, Math.PI * 2, easeOut((k - 0.32) / 0.44));
        pitch = lerp(0.08, 0, k); rootPos = [0, 0, lerp(0.30, 0, k)];
        const { rootM } = makeBodyPose(rootPos, yaw, pitch, 0, squash);
        rM = m4Mul(rootM, blendPolar(V1_TUCK_R_LOC, DUAL_IDLE.rM, k, 0.10));
        lM = m4Mul(rootM, blendPolar(V1_HOLD_L_LOC, DUAL_IDLE.lM, k, 0.10));
        jetsR = []; jetsL = []; energyR = 0.1; energyL = 0.1;
        phase = '1段收刀归位 · 沿逆时针转完一整圈 · 甩头回望双持戒备！';
      }
      const { bodyRenderM, headM } = makeBodyPose(rootPos, yaw, pitch, roll, squash, headYaw - yaw * 0.28);
      return {
        rootPos, bodyRenderM, headM, rM, lM, energyR, energyL, jetsR, jetsL, dummyPos: [0, 0, 2.25], phase, rings, glints, spikes, streams, lances, tether: null,
        trails: [{ which: 'R', t0: 0.18, t1: 0.284, span: 0.11, fade: 0.22, power: 1.05, thread: false }]
      };
    }
  },

  {
    name: '2段收刀 · 过冲顺转归位',
    dur: 0.98,
    phases: [
      { len: 0.17, label: '1段极速', cls: 'bg-emerald-300/90' },
      { len: 0.14, label: '2段极速', cls: 'bg-emerald-500/90' },
      { len: 0.12, label: '副剑过冲卸力', cls: 'bg-teal-500/90' },
      { len: 0.55, label: '不连击：顺势转正收刀归位', cls: 'bg-emerald-700/90' },
    ],
    eval(t) {
      const worldOf = (m, rp) => m4Mul(m4Trans(rp[0], rp[1], rp[2]), m);
      const trails = [
        { which: 'R', t0: 0.00, t1: 0.104, span: 0.11, fade: 0.22, power: 1.05, thread: false },
        { which: 'L', t0: 0.17, t1: 0.365, span: 0.20, fade: 0.24, power: 1.12, thread: false },
      ];
      if (t < 0.40) {
        const p = evalDualComboCore(t, { chainAfter3: false, chainAfter4: false });
        if (t >= 0.31) {
          const k = (t - 0.31) / 0.09;
          p.jetsR = []; p.energyR = 0.20 * (1 - k); p.glints = []; p.rings = p.rings.filter(rg => !rg.inward);
          p.rM = m4Mul(p.rootM, blendLinear(V2_HOLD_R_LOC, DUAL_IDLE.rM, k * 0.25));
          p.phase = '2段过冲卸力 · 关喷口，副剑顺冲量抡过左肩外侧！';
        }
        p.trails = trails;
        return p;
      }
      // t in [0.40, 0.98]: 无连击——顺逆时针余势自然转正完成整圈 (6.00 -> 2π)，双剑柔和收归 DUAL_IDLE！
      const u = t - 0.40;
      const k = easeInOut(clamp01(u / 0.58));
      const yaw = lerp(6.00, Math.PI * 2, easeOut(clamp01(u / 0.36)));
      const rootPos = [0, 0, lerp(0.45, 0.0, k)];
      const pitch = lerp(0.14, 0, k);
      const squash = lerp(0.89, 1.0, k);
      const { rootM, bodyRenderM, headM } = makeBodyPose(rootPos, yaw, pitch, 0, squash, Math.PI * 2 - yaw * 0.28);
      const rStart = blendLinear(V2_HOLD_R_LOC, DUAL_IDLE.rM, 0.25);
      const rM = m4Mul(rootM, blendPolar(rStart, DUAL_IDLE.rM, k, 0.08));
      let lM;
      if (u < 0.14) {
        const kc = easeInOut(u / 0.14);
        const lPeakW = worldOf(evalSwingPlane(P_V2_W, 1.82, +0.18, +0.06), rootPos);
        lM = blendLinear(lPeakW, m4Mul(rootM, V2_CARRY_L_LOC), kc);
      } else {
        const kd = easeInOut((u - 0.14) / 0.44);
        lM = m4Mul(rootM, blendPolar(V2_CARRY_L_LOC, DUAL_IDLE.lM, kd, 0.10));
      }
      const rings = [], spikes = [];
      return {
        rootPos, bodyRenderM, headM, rM, lM, energyR: 0.12*(1-k), energyL: 0.20*(1-k),
        jetsR: [], jetsL: [], dummyPos: [0, 0, 2.25],
        phase: u < 0.18 ? '2段收刀 · 躯干顺逆时针余势自然转正' : '2段收刀归位 · 双剑轻落身侧回归戒备！',
        rings, glints: [], spikes, streams: [], lances: [], tether: null, trails
      };
    }
  },

  {
    name: '3段收刀 · 返喷退步归位',
    dur: 1.35,
    phases: [
      { len: 0.31, label: '1→2段极速', cls: 'bg-emerald-300/90' },
      { len: 0.42, label: '蓄势→3段延展突刺', cls: 'bg-emerald-500/90' },
      { len: 0.18, label: '前段逆推急刹', cls: 'bg-teal-500/90' },
      { len: 0.44, label: '不连击：退步收剑归位', cls: 'bg-emerald-700/90' },
    ],
    eval(t) {
      const trails = [
        { which: 'R', t0: 0.00, t1: 0.104, span: 0.11, fade: 0.22, power: 1.05, thread: false },
        { which: 'L', t0: 0.17, t1: 0.365, span: 0.20, fade: 0.24, power: 1.12, thread: false },
      ];
      if (t < 0.83) {
        const p = evalDualComboCore(t, { chainAfter3: false, chainAfter4: false });
        p.trails = trails;
        return p;
      }
      // t in [0.83, 1.35]: 3段不连击——副剑从未举高，直接返喷刹稳后退步舒展归 DUAL_IDLE！
      const u = t - 0.83;
      const rings = [], spikes = [], lances = [];
      if (t < 0.98) {
        const p = (t - 0.55) / 0.43;
        lances.push({ origin: [-0.22, 0.88, lerp(0.85, 1.90, clamp01(p * 2.4))], dir: [0, 0, 1], len: 1.84, progress: clamp01(p * 3.0), decay: clamp01((p - 0.26) / 0.74) });
      }
      let rootZ, pitch, squash, rM, lM, jetsR = [], energyR = 0.15, phase = '';
      if (u < 0.10) {
        const kb = easeOut(u / 0.10);
        rootZ = lerp(1.40, 1.44, kb); pitch = lerp(0.04, -0.04, kb); squash = lerp(0.91, 0.88, kb);
        const { rootM, bodyRenderM, headM } = makeBodyPose([0, 0, rootZ], Math.PI * 2, pitch, 0, squash, Math.PI * 2 - Math.PI * 2 * 0.28);
        rM = m4Mul(rootM, V3_THRUST_R);
        lM = m4Mul(rootM, V3_BACK_L);
        jetsR = [['brake', 1.45 * (1 - kb)]]; energyR = 0.55 * (1 - kb);
        return { rootPos: [0,0,rootZ], bodyRenderM, headM, rM, lM, energyR, energyL: 0.15, jetsR, jetsL: [], dummyPos: [0,0,2.50], phase: '3段返喷稳步 · 副剑保持左后配重不移出', rings, glints: [], spikes, streams: [], lances, tether: null, trails };
      }
      const kr = easeInOut(clamp01((u - 0.10) / 0.42));
      rootZ = lerp(1.44, 0.0, kr);
      pitch = lerp(-0.04, 0, kr);
      squash = lerp(0.88, 1.0, kr);
      const { rootM, bodyRenderM, headM } = makeBodyPose([0, 0, rootZ], Math.PI * 2, pitch, 0, squash, Math.PI * 2 - Math.PI * 2 * 0.28);
      rM = m4Mul(rootM, blendPolar(V3_THRUST_R, DUAL_IDLE.rM, kr, 0.10));
      lM = m4Mul(rootM, blendPolar(V3_BACK_L, DUAL_IDLE.lM, kr, 0.10));
      jetsR = kr < 0.35 ? [['brake', (1 - kr / 0.35) * 0.65]] : [];
      return {
        rootPos: [0,0,rootZ], bodyRenderM, headM, rM, lM, energyR: 0.15*(1-kr), energyL: 0.12, jetsR, jetsL: [],
        dummyPos: [0, 0, lerp(2.50, 2.25, kr)],
        phase: '3段收刀归位 · 主剑抽回、副剑前收，退步回归双持戒备！',
        rings, glints: [], spikes, streams: [], lances, tether: null, trails
      };
    }
  },

  {
    name: '4段收刀 · 喷射后撤落地归位',
    dur: 1.58,
    phases: [
      { len: 0.31, label: '1→2段极速', cls: 'bg-emerald-300/90' },
      { len: 0.52, label: '3段延展突刺+副剑移右侧', cls: 'bg-emerald-500/90' },
      { len: 0.37, label: '4段横砍大甩→上挑大甩→喷退', cls: 'bg-teal-500/90' },
      { len: 0.38, label: '不连击：刹稳收剑归位', cls: 'bg-emerald-700/90' },
    ],
    eval(t) {
      const trails = [
        { which: 'R', t0: 0.000, t1: 0.104, span: 0.11, fade: 0.22, power: 1.05, thread: false },
        { which: 'L', t0: 0.170, t1: 0.365, span: 0.20, fade: 0.24, power: 1.12, thread: false },
        { which: 'L', t0: 0.830, t1: 0.975, span: 0.15, fade: 0.26, power: 1.25, thread: true },
        { which: 'R', t0: 0.915, t1: 1.065, span: 0.16, fade: 0.26, power: 1.28, thread: true },
      ];
      if (t < 1.20) {
        const p = evalDualComboCore(t, { chainAfter3: true, chainAfter4: false });
        p.trails = trails;
        return p;
      }
      // t in [1.20, 1.58]: 4段不连击——吃满大惯性甩展后不转剑不侧身，滑步刹稳回原点，双剑收归 DUAL_IDLE！
      const u = t - 1.20;
      const k = easeInOut(clamp01(u / 0.38));
      const rootZ = lerp(0.50, 0.0, easeOut(clamp01(u / 0.26)));
      const bobY = lerp(0.032 * Math.sin((0.37 / 0.50) * Math.PI), 0, easeOut(clamp01(u / 0.14)));
      const pitch = lerp(-0.14, 0, k);
      const squash = lerp(0.91, 1.0, k);
      const { rootM, bodyRenderM, headM } = makeBodyPose([0, bobY, rootZ], Math.PI * 2, pitch, 0, squash, Math.PI * 2 - Math.PI * 2 * 0.28);
      const rM = m4Mul(rootM, blendPolar(V4_END_R, DUAL_IDLE.rM, k, 0.12));
      const lM = m4Mul(rootM, blendPolar(V4_END_L, DUAL_IDLE.lM, k, 0.12));
      const brakePow = clamp01(1 - u / 0.14);
      const jetsR = brakePow > 0.05 ? [['spine1', brakePow * 0.65]] : [];
      const jetsL = brakePow > 0.05 ? [['spine1', brakePow * 0.65]] : [];
      const rings = [], spikes = [];
      return {
        rootPos: [0,bobY,rootZ], bodyRenderM, headM, rM, lM, energyR: 0.40*(1-k), energyL: 0.40*(1-k),
        jetsR, jetsL, dummyPos: [0, 0, lerp(2.74, 2.25, k)],
        phase: u < 0.16 ? '4段后撤刹稳 · 关喷口稳下盘（不转剑）' : '4段收刀归位 · 双剑自大甩后展位收回双持戒备！',
        rings, glints: [], spikes, streams: [], lances: [], tether: null, trails
      };
    }
  },

  {
    name: '双持特攻 · 4段衔接冲刺十字斩',
    dur: 1.44,
    phases: [
      { len: 0.36, label: '4段横砍大甩→上挑大甩→喷退截断', cls: 'bg-emerald-200/90' },
      { len: 0.14, label: '沉身蓄冲·柄尾点火', cls: 'bg-emerald-300/90' },
      { len: 0.15, label: '双主喷贴地高速前冲', cls: 'bg-emerald-500/90' },
      { len: 0.18, label: '错拍爆裂十字斩', cls: 'bg-teal-500/90' },
      { len: 0.19, label: '过冲滑步·逆推刹稳', cls: 'bg-emerald-700/90' },
      { len: 0.42, label: '逆推后滑·外弧收刀归位', cls: 'bg-teal-800/90' },
    ],
    eval(tRaw) {
      const worldOf = (m, rp) => m4Mul(m4Trans(rp[0], rp[1], rp[2]), m);
      const trails = [
        { which: 'L', t0: 0.000, t1: 0.145, span: 0.15, fade: 0.25, power: 1.25, thread: true },
        { which: 'R', t0: 0.085, t1: 0.235, span: 0.16, fade: 0.26, power: 1.28, thread: true },
        { which: 'R', t0: 0.650, t1: 0.805, span: 0.16, fade: 0.28, power: 1.36, thread: true },
        { which: 'L', t0: 0.675, t1: 0.830, span: 0.16, fade: 0.28, power: 1.36, thread: true },
      ];
      // Phase 1 [0.00, 0.36]: Direct reuse of Beat 4 core (tCore = 0.83..1.19) — 副剑大甩横砍 → 等 85ms 主剑大甩上挑 → 喷退截断！
      if (tRaw < 0.36) {
        const p = evalDualComboCore(0.83 + tRaw, { chainAfter3: true, chainAfter4: false });
        p.trails = trails;
        if (tRaw >= 0.24) p.phase = '4段大甩喷退初段 · 截断后摇切入冲刺十字斩！';
        return p;
      }
      // Shift t by -0.06 so SP_* tracks starting at 0.30 align seamlessly with tRaw = 0.36!
      const t = tRaw - 0.06;

      // Phase 2..6 [0.30, 1.38] (tRaw [0.36, 1.44]): 100% C1 Hermite kinematics, head locked dead-ahead on enemy (2π)
      const yaw    = evalHermite(SP_YAW_KEYS, t);
      const rootZ  = evalHermite(SP_ROOTZ_KEYS, t);
      const bobY   = evalHermite(SP_BOBY_KEYS, t);
      const pitch  = evalHermite(SP_PITCH_KEYS, t);
      const squash = evalHermite(SP_SQUASH_KEYS, t);
      const headYaw = Math.PI * 2;
      let roll = 0;
      if (t >= 0.59 && t < 0.78) roll = -0.10 * Math.sin(((t - 0.59) / 0.19) * Math.PI * 2);
      const rootPos = [0, bobY, rootZ];
      const { rootM, bodyRenderM, headM } = makeBodyPose(rootPos, yaw, pitch, roll, squash, headYaw - yaw * 0.28);

      let rM, lM, jetsR = [], jetsL = [], energyR = 0.2, energyL = 0.2, phase = '';
      const rings = [], glints = [], spikes = [], streams = [], lances = [];
      let dummyPos = [0, 0, 2.74];
      if (t >= 0.63 && t < 0.84) {
        dummyPos = [0, 0, lerp(2.74, 3.24, easeOut((t - 0.63) / 0.21))];
      } else if (t >= 0.84 && t < 1.18) {
        dummyPos = [0, 0, 3.24];
      } else if (t >= 1.18) {
        dummyPos = [0, 0, lerp(3.24, 2.48, easeInOut((t - 1.18) / 0.20))];
      }


      // Right blade kinematics (independent stagger timing!)
      if (t < 0.44) {
        const k = easeInOut((t - 0.30) / 0.14);
        rM = m4Mul(rootM, blendPolar(V4_END_R, SP_DASH_R, k, 0.12));
        jetsR = [['tail', lerp(0.75, 2.15, k)]];
        energyR = 0.65 + k * 0.35;
      } else if (t < 0.52) {
        rM = m4Mul(rootM, SP_DASH_R);
        jetsR = [['tail', 2.55]];
        energyR = 1.0;
      } else if (t < 0.59) {
        const k = easeInOut((t - 0.52) / 0.07);
        const dashRel = m4Mul(m4RotY(yaw), SP_DASH_R);
        rM = worldOf(blendPolar(dashRel, SP_XR_START, k, 0.18), rootPos);
        jetsR = [['tail', 2.25 * (1 - k)], ['spine1', k * 1.85], ['spine2', k * 1.75]];
        energyR = 1.0;
      } else if (t < 0.75) {
        const k = clamp01((t - 0.59) / 0.16);
        const ang = evalHermite(SP_R_ANG_KEYS, t);
        rM = worldOf(evalSwingPlane(P_SP_XR, ang, lerp(-0.14, +0.16, k), lerp(+0.04, +0.06, k)), rootPos);
        if (t < 0.71) {
          const j = 2.35 * (1 - k * 0.15);
          jetsR = [['spine1', j], ['spine2', j * 0.95]];
          energyR = 1.0;
        } else {
          jetsR = [['brake', ((t - 0.71) / 0.04) * 1.25]];
          energyR = 0.75;
        }
      } else if (t < 0.92) {
        const kb = clamp01((t - 0.75) / 0.17);
        rM = worldOf(SP_XR_EXIT, rootPos);
        jetsR = [['brake', 2.10 * (1 - kb * 0.30)]];
        energyR = lerp(0.75, 0.42, kb);
      } else {
        const kr = easeInOut(clamp01((t - 0.92) / 0.42));
        rM = m4Mul(rootM, blendPolar(SP_XR_EXIT, DUAL_IDLE.rM, kr, 0.18));
        const bJet = t < 1.16 ? 1.55 * clamp01(1 - (t - 0.92) / 0.24) : 0;
        jetsR = bJet > 0.05 ? [['brake', bJet]] : [];
        energyR = 0.42 * (1 - kr);
      }

      // Left blade kinematics (+0.025s stagger for visceral twin-beat X-slash!)
      if (t < 0.44) {
        const k = easeInOut((t - 0.30) / 0.14);
        lM = m4Mul(rootM, blendPolar(V4_END_L, SP_DASH_L, k, 0.12));
        jetsL = [['tail', lerp(0.75, 2.15, k)]];
        energyL = 0.65 + k * 0.35;
      } else if (t < 0.52) {
        lM = m4Mul(rootM, SP_DASH_L);
        jetsL = [['tail', 2.55]];
        energyL = 1.0;
      } else if (t < 0.615) {
        const k = easeInOut((t - 0.52) / 0.095);
        const dashRel = m4Mul(m4RotY(yaw), SP_DASH_L);
        lM = worldOf(blendPolar(dashRel, SP_XL_START, k, 0.18), rootPos);
        jetsL = [['tail', 2.25 * (1 - k)], ['spine1', k * 1.85], ['spine2', k * 1.75]];
        energyL = 1.0;
      } else if (t < 0.775) {
        const k = clamp01((t - 0.615) / 0.16);
        const ang = evalHermite(SP_L_ANG_KEYS, t);
        lM = worldOf(evalSwingPlane(P_SP_XL, ang, lerp(+0.14, -0.16, k), lerp(+0.04, +0.06, k)), rootPos);
        if (t < 0.735) {
          const j = 2.35 * (1 - k * 0.15);
          jetsL = [['spine1', j], ['spine2', j * 0.95]];
          energyL = 1.0;
        } else {
          jetsL = [['brake', ((t - 0.735) / 0.04) * 1.25]];
          energyL = 0.75;
        }
      } else if (t < 0.92) {
        const kb = clamp01((t - 0.775) / 0.145);
        lM = worldOf(SP_XL_EXIT, rootPos);
        jetsL = [['brake', 2.10 * (1 - kb * 0.30)]];
        energyL = lerp(0.75, 0.42, kb);
      } else {
        const kr = easeInOut(clamp01((t - 0.92) / 0.42));
        lM = m4Mul(rootM, blendPolar(SP_XL_EXIT, DUAL_IDLE.lM, kr, 0.28));
        const bJet = t < 1.16 ? 1.55 * clamp01(1 - (t - 0.92) / 0.24) : 0;
        jetsL = bJet > 0.05 ? [['brake', bJet]] : [];
        energyL = 0.42 * (1 - kr);
      }

      // Phase label
      if (t < 0.44)      phase = '特攻取消后摇 · 沉身双剑翼伏，柄尾主喷反推急停转前冲！';
      else if (t < 0.59) phase = '双柄尾主喷全开 · 留头死盯敌桩贴地高速前冲！';
      else if (t < 0.77) phase = '贴身错拍十字斩 · 主剑右上→左下 × 副剑左上→右下高速贯斩！';
      else if (t < 0.96) phase = '顺冲量滑步过冲 · 双刃逆推制动喷口爆燃刹稳！';
      else               phase = '逆推滑退收刀 · 双剑外弧解交叉利落归位 DUAL_IDLE！';

      // Decoupled World-Anchored VFX
      if (t >= 0.30 && t < 0.44) {
        const gp = (t - 0.30) / 0.14;
        rings.push({ center: [0, 0.78, rootZ - 0.16], progress: gp, maxR: 0.88, vertical: true, inward: true });
        glints.push({ pos: [rM[12], rM[13], rM[14]], size: Math.sin(gp * Math.PI) * 0.62, rot: gp * 1.4 });
        glints.push({ pos: [lM[12], lM[13], lM[14]], size: Math.sin(gp * Math.PI) * 0.62, rot: -gp * 1.4 });
      }
      if (t >= 0.42 && t < 0.64) {
        const sp = (t - 0.42) / 0.22;
        streams.push({ fromZ: rootZ + 1.35, toZ: rootZ - 0.65, y: 0.88, progress: sp });
        if (t < 0.58) rings.push({ center: [0, 0.84, 0.62], progress: (t - 0.42) / 0.16, maxR: 1.26, vertical: true });
      }
      if (t >= 0.76 && t < 0.96) {
        const bp = (t - 0.76) / 0.20;
        rings.push({ center: [0, 0.78, rootZ + 0.56], progress: bp, maxR: 0.96, vertical: true });
      }

      return {
        rootPos, bodyRenderM, headM, rM, lM, energyR, energyL, jetsR, jetsL, dummyPos, phase,
        rings, glints, spikes, streams, lances, tether: null, trails
      };
    }
  },

  {
    name: '单持普攻 · 矢量变轨快三连（副剑钉锚）',
    dur: 1.14,
    phases: [
      { len: 0.32, label: '1段背喷斜切+逆推刹', cls: 'bg-emerald-300/90' },
      { len: 0.32, label: '2段侧喷180°暴力反撩', cls: 'bg-emerald-500/90' },
      { len: 0.50, label: '3段主喷穿刺+逆推急撤', cls: 'bg-teal-600/90' },
    ],
    eval(t) {
      const pinPos = [0.28, 0, 3.25], lWorld = pinnedWorldM(pinPos[0], pinPos[2]);
      const yaw    = evalHermite(SGL_YAW_KEYS, t);
      const rootZ  = evalHermite(SGL_ROOTZ_KEYS, t);
      const pitch  = evalHermite(SGL_PITCH_KEYS, t);
      const squash = evalHermite(SGL_SQUASH_KEYS, t);
      const headYaw = 0.04; // 留头盯紧敌桩，绝不随躯干甩偏
      let roll = 0, phase = '', rL, jetsR = [], energyR = 0.2;
      if (t >= 0.06 && t < 0.22) roll = -0.10 * Math.sin(((t - 0.06) / 0.16) * Math.PI);
      else if (t >= 0.32 && t < 0.50) roll = +0.11 * Math.sin(((t - 0.32) / 0.18) * Math.PI);
      const rootPos = [0, 0, rootZ];
      const jetsL = []; // Pinned blade in ground stays OFF — zero wasted fuel!
      const rings = [], glints = [], spikes = [], streams = [], lances = [];
      const sgl1Start = evalSwingPlane(P_SGL1, -1.06, -0.24, +0.04);
      const sgl1Over  = evalSwingPlane(P_SGL1, +1.38, +0.20, -0.02);
      const sgl2Start = evalSwingPlane(P_SGL2, +1.28, +0.22, -0.02);
      const sgl2Over  = evalSwingPlane(P_SGL2, -1.34, -0.20, +0.04);
      let dummyPos = [0.10, 0, 1.98];

      if (t < 0.32) {
        if (t < 0.06) {
          const k = easeWindup(t / 0.06);
          rL = blendPolar(DUAL_IDLE.rM, sgl1Start, k, 0.08);
          jetsR = [['spine1', 0.65 + k * 0.85]]; energyR = 0.45 + k * 0.45;
          phase = '单持1段 · 留头盯敌 · 背喷瞬发引刀';
        } else if (t < 0.22) {
          const k = clamp01((t - 0.06) / 0.16);
          const ang = evalHermite(SGL_R1_ANG_KEYS, t);
          rL = evalSwingPlane(P_SGL1, ang, lerp(-0.24, +0.20, k), lerp(+0.04, -0.02, k));
          if (t < 0.19) {
            const j = 1.85 * (1 - k * 0.15);
            jetsR = [['spine1', j], ['spine2', j * 0.94]]; energyR = 0.98;
          } else {
            jetsR = [['brake', ((t - 0.19) / 0.03) * 1.10]]; energyR = 0.85;
          }
          phase = '单持1段 · 背喷持续加速横切并自然过冲！';
        } else {
          const k = easeInOut((t - 0.22) / 0.10);
          rL = blendLinear(sgl1Over, sgl2Start, k);
          jetsR = [['sideL', 1.85 * (1 - k * 0.20)], ['brake', 1.50 * (1 - k * 0.35)]]; energyR = 1.0;
          rings.push({ center: [0.34, 0.90, rootZ + 0.42], progress: k, maxR: 0.78, vertical: true });
          glints.push({ pos: [0.34, 0.90, rootZ + 0.42], size: Math.sin(k * Math.PI) * 0.72, rot: k * 1.1 });
          phase = '1段末 · 侧喷+逆推刹稳并180°翻刃折向！';
        }
      } else if (t < 0.64) {
        if (t < 0.50) {
          const k = clamp01((t - 0.32) / 0.18);
          const ang = evalHermite(SGL_R2_ANG_KEYS, t);
          rL = evalSwingPlane(P_SGL2, ang, lerp(+0.22, -0.20, k), lerp(-0.02, +0.04, k));
          if (t < 0.47) {
            const j = 2.05 * (1 - k * 0.16);
            jetsR = [['sideR', j], ['spine1', j * 0.78]]; energyR = 1.0;
          } else {
            jetsR = []; energyR = 0.72;
          }
          phase = '单持2段 · 侧喷原位180°暴力反撩贯切！';
        } else {
          const k = easeInOut((t - 0.50) / 0.14);
          rL = blendLinear(sgl2Over, SGL3_PREP, k);
          jetsR = [['tail', 1.25 * k]]; energyR = 0.65 + 0.30 * k;
          phase = '2段过冲顺势定线 · 柄尾主喷预燃锁敌';
        }
      } else {
        const u = t - 0.64;
        if (u < 0.18) {
          const k = easeOut(u / 0.18);
          rL = blendLinear(SGL3_PREP, SGL3_END, k);
          jetsR = [['tail', 2.25 * (1 - k * 0.32)]]; energyR = 1.0;
          if (k > 0.25) dummyPos = [0.10, 0, lerp(1.98, 2.24, (k - 0.25) / 0.75)];
          phase = '单持3段 · 主喷六翼突刺穿透压迫！';
        } else {
          const k = easeInOut((u - 0.18) / 0.32);
          rL = blendPolar(SGL3_END, DUAL_IDLE.rM, k, 0.12);
          jetsR = u < 0.38 ? [['brake', (1 - (u - 0.18) / 0.20) * 1.95]] : [];
          energyR = (1 - k) * 0.45;
          dummyPos = [0.10, 0, lerp(2.24, 1.98, k)];
          phase = '逆推爆喷急撤 · 滑步卸力保持苍绿矢量锁线';
        }
      }

      // Thrust plume follows the weapon through its active phase.
      if (t >= 0.65 && t < 0.96) {
        const p = (t - 0.65) / 0.31;
        lances.push({ origin: [-0.26, 0.88, lerp(0.95, 1.72, clamp01(p * 2.4))], dir: [0, 0, 1], len: 1.65, progress: clamp01(p * 3.0), decay: clamp01((p - 0.28) / 0.72) });
      }

      const { rootM, bodyRenderM, headM } = makeBodyPose(rootPos, yaw, pitch, roll, squash, headYaw - yaw * 0.28);
      return {
        rootPos, bodyRenderM, headM, rM: m4Mul(rootM, rL), lM: lWorld, energyR, energyL: 0.45, jetsR, jetsL, phase, rings, glints, spikes, streams, lances,
        dummyPos,
        tether: { from: [rootPos[0], 0.06, rootPos[2]], to: [pinPos[0], 0.06, pinPos[2]], active: true },
        trails: [
          { which: 'R', t0: 0.06, t1: 0.218, span: 0.16, fade: 0.23, power: 1.08, thread: false },
          { which: 'R', t0: 0.32, t1: 0.496, span: 0.18, fade: 0.25, power: 1.24, thread: true },
        ]
      };
    }
  },

  {
    name: '右键(双持) · 掷剑推进钉锚',
    dur: 0.92,
    phases: [
      { len: 0.20, label: '快引臂鞭打加速掷剑', cls: 'bg-emerald-200/90' },
      { len: 0.21, label: '微斜向下超高速推进直射6.8m钉地', cls: 'bg-emerald-500/90' },
      { len: 0.51, label: '远距钉锚锁线·主剑转单持', cls: 'bg-teal-700/90' },
    ],
    eval(t) {
      const pinPos = [THROW_PIN_TIP[0], 0, THROW_PIN_TIP[2]], dummyPos = [0, 0, 2.25];
      const yaw    = evalHermite(THROW_YAW_KEYS, t);
      const rootX  = evalHermite(THROW_ROOTX_KEYS, t);
      const rootZ  = evalHermite(THROW_ROOTZ_KEYS, t);
      const pitch  = evalHermite(THROW_PITCH_KEYS, t);
      const squash = evalHermite(THROW_SQUASH_KEYS, t);
      const bobY   = t < 0.20 ? 0.04 * Math.sin((t / 0.20) * Math.PI) : 0;
      const rootPos = [rootX, bobY, rootZ];
      const headYaw = 0.04; // 留头锁死远距钉锚落点，引臂蓄力绝不偏头
      const { rootM, bodyRenderM, headM } = makeBodyPose(rootPos, yaw, pitch, 0, squash, headYaw - yaw * 0.28);

      const windL  = makeSwordM([0.54, 1.24, -0.14], [0.06, -0.16, 0.98], [1, 0, 0]);
      const rWind  = makeSwordM([-0.46, 0.76, 0.26], [-0.28, 0.35, 0.88], [0.8, 0.5, 0]);
      const rRel   = makeSwordM([-0.48, 0.78, 0.20], [-0.32, 0.35, 0.86], [0.8, 0.5, 0]);
      // Dead-straight slightly-downward (-11.4°) long-range rocket dart flight straight to z=6.80m (NO parabola!)
      const flightPos = (k) => V3.lerp(THROW_REL_WPOS, THROW_PIN_HILT, k);
      // Keep trail active past t=0.41 so fade: 0.24s completes cleanly after ground pin!
      const trails = [{ which: 'L', t0: 0.20, t1: 0.408, span: 0.16, fade: 0.24, power: 1.48, thread: true }];

      let rL, lM, jetsR = [], jetsL = [], tether = null, energyL = 0.8, phase = '';
      const rings = [], glints = [], spikes = [], streams = [], lances = [];

      if (t < 0.11) {
        const k = easeWindup(t / 0.11);
        rL = blendPolar(DUAL_IDLE.rM, rWind, k, 0.06);
        lM = m4Mul(rootM, blendPolar(DUAL_IDLE.lM, windL, k, 0.12));
        jetsL = [['tail', k * 0.95]]; energyL = k * 0.8;
        phase = '右键起手 · 快引臂沉胯瞄准远距落点';
      } else if (t < 0.20) {
        const u = (t - 0.11) / 0.09;
        // Strictly monotonic acceleration right up to release (ZERO pre-release deceleration!)
        const k = u * (0.20 + 0.80 * u);
        rL = blendLinear(rWind, rRel, k);
        lM = m4Mul(rootM, blendLinear(windL, THROW_REL_LOC, k));
        jetsL = [['tail', 1.25 + k * 1.15]]; energyL = 0.88 + k * 0.12;
        if (u > 0.55) {
          const rp = (u - 0.55) / 0.45;
          rings.push({ center: THROW_REL_WPOS, progress: rp, maxR: 0.92, normal: THROW_DIR });
        }
        phase = '加速鞭打掷出 · 峰值出手速度 + 柄尾主喷爆燃点火！';
      } else if (t < 0.41) {
        const u = (t - 0.20) / 0.21;
        // Continuous rocket acceleration from ~17.4 m/s -> 31.0 m/s over 5.08m dead-straight slightly downward!
        const k = clamp01(u * (0.72 + 0.28 * u));
        rL = blendPolar(rRel, DUAL_IDLE.rM, easeInOut(u), 0.12);
        const posW = flightPos(k);
        lM = makeSwordM(posW, THROW_DIR, [1, 0, 0]);
        jetsL = [['tail', 2.45]]; energyL = 1.0;
        rings.push({ center: flightPos(0.18), progress: clamp01(u * 1.15), maxR: 0.96, normal: THROW_DIR });
        if (u > 0.28) rings.push({ center: flightPos(0.56), progress: clamp01((u - 0.28) / 0.72), maxR: 0.92, normal: THROW_DIR });
        if (u > 0.55) rings.push({ center: flightPos(0.86), progress: clamp01((u - 0.55) / 0.45), maxR: 0.86, normal: THROW_DIR });
        lances.push({ origin: posW, dir: THROW_DIR, len: 1.55, progress: 1, decay: u * 0.20 });
        tether = { from: [rootPos[0], 0.06, rootPos[2]], to: [posW[0], 0.06, posW[2]], active: true };
        phase = '高速火箭飞剑 · 微斜向下（-11°）笔直贯射 6.8m 钉锚！';
      } else {
        const u = (t - 0.41) / 0.51;
        rL = DUAL_IDLE.rM;
        lM = makeSwordM(THROW_PIN_HILT, THROW_DIR, [1, 0, 0]);
        if (u < 0.65) {
          const ep = u / 0.65;
          rings.push({ center: [pinPos[0], 0.05, pinPos[2]], progress: ep, maxR: 1.65, grand: true });
          spikes.push({ center: [pinPos[0], 0.12, pinPos[2]], progress: ep, maxR: 1.35 });
        }
        jetsL = []; energyL = 0.28; // Pinned in ground -> thrusters OFF!
        tether = { from: [rootPos[0], 0.06, rootPos[2]], to: [pinPos[0], 0.06, pinPos[2]], active: true };
        phase = '远距钉锚锁定 · 切入单持态并建立苍绿矢量锁线';
      }

      return {
        rootPos, bodyRenderM, headM, rM: m4Mul(rootM, rL), lM, energyR: 0.1, energyL, dummyPos,
        jetsR, jetsL, phase, rings, glints, spikes, streams, lances, tether, trails
      };
    }
  },

  {
    name: '右键(单持) · 矢量召回背刺接剑',
    dur: 1.42,
    phases: [
      { len: 0.28, label: '逆推+侧喷拔锚调头', cls: 'bg-emerald-200/90' },
      { len: 0.44, label: '主喷全开·六翼背刺飞回', cls: 'bg-emerald-500/90' },
      { len: 0.70, label: '左手接剑+挽花归位', cls: 'bg-teal-700/90' },
    ],
    eval(t) {
      const pinPos = [0.16, 0, 3.68];
      const yaw    = evalHermite(RECALL_YAW_KEYS, t);
      const rootX  = evalHermite(RECALL_ROOTX_KEYS, t);
      const rootZ  = evalHermite(RECALL_ROOTZ_KEYS, t);
      const pitch  = evalHermite(RECALL_PITCH_KEYS, t);
      const squash = evalHermite(RECALL_SQUASH_KEYS, t);
      const rootPos = [rootX, 0, rootZ];
      const headYaw = 0.04; // 留头直视敌背与飞回副剑，接剑卸力不丢目标
      const { rootM, bodyRenderM, headM } = makeBodyPose(rootPos, yaw, pitch, 0, squash, headYaw - yaw * 0.28);

      // Exact world-to-local catch alignment for ZERO seam at t=0.28 and t=0.72!
      const catchRootM = m4RotY(0.24);
      const catchW     = xformPt(catchRootM, [0.56, 0.90, 0.44]);
      const launchW    = [pinPos[0], 1.00, pinPos[2]];
      const flyDir     = V3.norm(V3.sub(catchW, launchW));
      const aimedM     = makeSwordM(launchW, flyDir, [1, 0, 0]);
      const catchLocDir  = xformDir(m4RotY(-0.24), flyDir);
      const catchLocEdge = xformDir(m4RotY(-0.24), [1, 0, 0]);
      const catchStartL  = makeSwordM([0.56, 0.90, 0.44], catchLocDir, catchLocEdge);
      const caughtL      = makeSwordM([0.58, 0.84, 0.06], [0.34, 0.14, -0.93], [-1, 0, 0]);

      // Keep trail active across ALL branches so 0.26s decay zips cleanly into the catching hand!
      const trails = [{ which: 'L', t0: 0.28, t1: 0.718, span: 0.24, fade: 0.26, power: 1.65, thread: true }];

      let lM, jetsR = [], jetsL = [], tether = null, energyL = 0.9, dummyPos = [0.04, 0, 2.05], phase = '';
      const rings = [], glints = [], spikes = [], streams = [], lances = [];

      if (t < 0.28) {
        const k = easeOut(t / 0.28);
        lM = blendLinear(pinnedWorldM(pinPos[0], pinPos[2]), aimedM, k);
        jetsL = [['brake', 1.45 * (1 - k * 0.2)], ['sideL', 1.15], ['sideR', 1.15]];
        rings.push({ center: [pinPos[0], 0.05, pinPos[2]], progress: k, maxR: 1.08 });
        glints.push({ pos: launchW, size: Math.sin(k * Math.PI) * 0.82, rot: k * 1.2, streaks: { a: xformPt(lM, [0, 0.02, 0]), b: xformPt(lM, [0, 0.82, 0]), phase: t * 6 } });
        tether = { from: [0.54, 0.90, 0.44], to: launchW, active: true };
        phase = '矢量召回Ⅰ · 逆推+侧喷拔锚精准调头锁敌背';
      } else if (t < 0.72) {
        const u = (t - 0.28) / 0.44;
        const k = clamp01(u * u * (1.25 - 0.25 * u)); // Smooth rocket acceleration right into palm!
        const posW = V3.lerp(launchW, catchW, k);
        lM = makeSwordM(posW, flyDir, [1, 0, 0]);
        jetsL = [['tail', 2.30]]; energyL = 1.0;
        streams.push({ fromZ: 3.55, toZ: 0.65, y: 0.98, progress: k });
        lances.push({ origin: posW, dir: flyDir, len: 1.62, progress: 1, decay: 0.08 });
        phase = '矢量召回Ⅱ · 主喷全开六翼持续加速贯穿敌背！';
      } else {
        const u = (t - 0.72) / 0.70;
        dummyPos = [0.04, 0, 1.50];
        if (u < 0.36) {
          const k = easeOut(u / 0.36);
          lM = m4Mul(rootM, blendLinear(catchStartL, caughtL, k));
          const gp = xformPt(rootM, [0.56, 0.88, 0.24]);
          rings.push({ center: gp, progress: k, maxR: 1.04, vertical: true });
          glints.push({ pos: gp, size: (1 - k) * 0.82, rot: k });
          jetsL = [['brake', 1.85 * (1 - k)]]; energyL = 1 - k;
          phase = '侧步迎掌接剑 · 沉胯过冲卸力 + 逆推泄压！';
        } else {
          const k = easeInOut((u - 0.36) / 0.64);
          lM = m4Mul(rootM, blendPolar(caughtL, DUAL_IDLE.lM, k, 0.20));
          jetsL = []; energyL = 0.1;
          phase = '外弧翻握 · 利落回归双持戒备';
        }
      }

      return {
        rootPos, bodyRenderM, headM, rM: m4Mul(rootM, DUAL_IDLE.rM), lM, energyR: 0.1, energyL, dummyPos,
        jetsR, jetsL, phase, rings, glints, spikes, streams, lances, tether, trails
      };
    }
  },
];

export { MOVES as clips, DUAL_IDLE as idle, NOZZLES as nozzles };
