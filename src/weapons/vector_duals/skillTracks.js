import { VECTOR_CATCH_RANGE } from './timing.js';
// Artist-authored gameplay animation curves from vector_duals_skills.html. No DOM or preview renderer.
import { V3, m4Mul, m4Trans, m4Scale, m4RotX, m4RotY, m4RotZ, xformPt, xformDir, basisToQuat, m4ToQuat, quatSlerp, quatToM4, clamp01, lerp, easeOut, easeInOut, evalHermite, evalSwingPlane, blendPolar, blendLinear, evalHermiteDeriv, makeSwordM } from './poseMath.js';

function makeBodyPose(rootPos, yaw, pitch = 0, roll = 0, squash = 1, headYaw = null) {
  const rootM = m4Mul(m4Trans(rootPos[0], rootPos[1], rootPos[2]), m4RotY(yaw));
  const tilt = m4Mul(m4RotX(pitch), m4RotZ(roll));
  const bodyRenderM = m4Mul(m4Mul(rootM, tilt), m4Scale(1/Math.sqrt(squash), squash, 1/Math.sqrt(squash)));
  const neckTop = xformPt(bodyRenderM, [0, 1.04, 0]);
  const headPos = [neckTop[0], neckTop[1] + 0.28, neckTop[2]];
  const hy = headYaw !== null ? headYaw : yaw;
  const headM = m4Mul(m4Mul(m4Trans(headPos[0], headPos[1], headPos[2]), m4RotY(hy)), m4RotX(pitch * 0.35));
  return { rootM, bodyRenderM, headM, headPos };
}
// Combat ready stance: main right blade poised forward-right, off-hand left blade balanced side-rear counterweight
const DUAL_IDLE = {
  rM: makeSwordM([-0.48, 0.78, 0.30], [-0.14, 0.42, 0.89], [ 0.78, 0.56, -0.24]),
  lM: makeSwordM([ 0.52, 0.72, -0.02], [ 0.62, 0.24, 0.74], [-0.58, 0.78,  0.22]),
};
// Vertical-edge lateral thruster stances: local +X (edge) near +Y so sideL (+Z) sprays +X (propelling -X) and sideR (-Z) sprays -X!
const JET_STANCE_R = makeSwordM([-0.54, 0.76, 0.28], [-0.18, 0.14, 0.97], [ 0.14, 0.98, -0.12]);
const JET_STANCE_L = makeSwordM([ 0.56, 0.72, 0.14], [ 0.24, 0.12, 0.96], [-0.10, 0.99, -0.10]);
function pinnedWorldM(wx, wz) { return makeSwordM([wx, 0.86, wz], [0.06, -0.96, 0.28], [1, 0, 0]); }

// Swing plane presets
const P_FLANK_R  = { center: [-0.04, 0.92, 0.36], handR: 0.58, roll: -0.34, pitch:  0.06, yaw: 0, edgeSign: +1 };
const P_FLANK_L  = { center: [ 0.04, 0.86, 0.36], handR: 0.58, roll: -0.30, pitch: -0.04, yaw: 0, edgeSign: -1 };
const P_DRIVE_R  = { center: [-0.04, 0.90, 0.36], handR: 0.58, roll: -0.28, pitch:  0.04, yaw: 0, edgeSign: +1 };
// Single-Q (in-range) post-pickup right-turn parallel twin slash planes (parallel with clean height & forward offset, edgeSign=-1 for L->R CW sweep!)
const P_PAR_L    = { center: [ 0.04, 1.08, 0.24], handR: 0.56, roll: +0.20, pitch:  0.02, yaw: 0, edgeSign: -1 };
const P_PAR_R    = { center: [-0.04, 0.84, 0.34], handR: 0.58, roll: +0.20, pitch:  0.02, yaw: 0, edgeSign: -1 };
const P_HVY1     = { center: [-0.04, 0.94, 0.32], handR: 0.60, roll: -0.34, pitch:  0.06, yaw: 0, edgeSign: +1 };
const P_HVY2     = { center: [ 0.02, 0.90, 0.34], handR: 0.60, roll: -0.36, pitch: -0.05, yaw: 0, edgeSign: -1 };
const P_ULT_R    = { center: [-0.04, 0.92, 0.36], handR: 0.58, roll: -0.30, pitch:  0.05, yaw: 0, edgeSign: +1 };

const MOVES = [
  // ==================== #0: Q战技(双持) · 侧翼推进破防切斩 ====================
  {
    name: 'Q战技(双持) · 侧翼推进破防切斩',
    dur: 1.72,
    phases: [
      { len: 0.24, label: '压步逼防蓄喷', cls: 'bg-emerald-200/90' },
      { len: 0.32, label: '侧喷单折切入盲区', cls: 'bg-emerald-500/90' },
      { len: 0.62, label: '贴侧错拍双刃破防斩！', cls: 'bg-teal-500/90' },
      { len: 0.54, label: '反冲逆推滑步归架', cls: 'bg-teal-700/90' },
    ],
    eval(t) {
      const kRootX = [
        { t: 0.00, v:  0.00, m:  0.0 },
        { t: 0.24, v: -0.08, m: -1.4 },
        { t: 0.42, v: -0.96, m: -5.4 },
        { t: 0.56, v: -1.36, m: -0.6 },
        { t: 0.72, v: -1.04, m:  2.4 },
        { t: 0.90, v: -0.74, m:  0.8 },
        { t: 1.18, v: -0.84, m:  0.2 },
        { t: 1.48, v: -0.26, m:  2.2 },
        { t: 1.72, v:  0.00, m:  0.0 },
      ];
      const kRootZ = [
        { t: 0.00, v: 0.00, m:  0.0 },
        { t: 0.24, v: 0.52, m:  3.6 },
        { t: 0.44, v: 1.62, m:  5.2 },
        { t: 0.56, v: 2.02, m:  1.4 },
        { t: 0.80, v: 2.16, m:  0.2 },
        { t: 1.18, v: 2.06, m: -1.0 },
        { t: 1.48, v: 0.62, m: -4.4 },
        { t: 1.72, v: 0.00, m:  0.0 },
      ];
      const kRootY = [
        { t: 0.00, v: 0.00, m:  0.0 },
        { t: 0.24, v: 0.00, m:  0.3 },
        { t: 0.40, v: 0.08, m:  0.0 },
        { t: 0.56, v: 0.00, m: -0.2 },
        { t: 1.72, v: 0.00, m:  0.0 },
      ];
      const kYaw = [
        { t: 0.00, v: 0.00, m:  0.0 },
        { t: 0.24, v: 0.04, m:  0.8 },
        { t: 0.44, v: 0.56, m:  3.4 },
        { t: 0.56, v: 1.00, m:  2.6 },
        { t: 0.68, v: 1.56, m:  4.2 },
        { t: 0.78, v: 1.76, m: -1.2 },
        { t: 0.90, v: 1.04, m: -4.8 },
        { t: 1.04, v: 0.78, m: -0.4 },
        { t: 1.18, v: 0.84, m: -0.5 },
        { t: 1.72, v: 0.00, m:  0.0 },
      ];
      // Spotting: head stays locked straight on dummy [0, 0, 2.25] throughout flank & twin cuts
      const kHeadYaw = [
        { t: 0.00, v: 0.00, m:  0.0 },
        { t: 0.24, v: 0.05, m:  1.2 },
        { t: 0.42, v: 0.74, m:  4.6 },
        { t: 0.56, v: 1.38, m:  1.2 },
        { t: 0.78, v: 1.46, m: -0.2 },
        { t: 1.02, v: 1.36, m: -0.5 },
        { t: 1.24, v: 1.08, m: -2.2 },
        { t: 1.52, v: 0.28, m: -2.0 },
        { t: 1.72, v: 0.00, m:  0.0 },
      ];
      const kPitch = [
        { t: 0.00, v: 0.00, m:  0.0 },
        { t: 0.24, v: 0.22, m:  0.8 },
        { t: 0.44, v: 0.28, m:  0.0 },
        { t: 0.68, v: 0.16, m: -0.8 },
        { t: 0.90, v: 0.06, m: -0.2 },
        { t: 1.18, v: 0.12, m: -0.2 },
        { t: 1.72, v: 0.00, m:  0.0 },
      ];
      const kRoll = [
        { t: 0.00, v:  0.00, m:  0.0 },
        { t: 0.24, v: -0.14, m: -1.4 },
        { t: 0.40, v: -0.34, m:  0.0 },
        { t: 0.56, v: -0.10, m:  1.4 },
        { t: 0.72, v:  0.10, m:  0.4 },
        { t: 0.92, v: -0.12, m: -0.4 },
        { t: 1.18, v:  0.04, m:  0.2 },
        { t: 1.72, v:  0.00, m:  0.0 },
      ];
      const kSquash = [
        { t: 0.00, v: 1.00, m:  0.0 },
        { t: 0.24, v: 0.85, m: -0.4 },
        { t: 0.48, v: 0.84, m:  0.2 },
        { t: 0.68, v: 1.03, m:  0.3 },
        { t: 0.86, v: 1.05, m: -0.4 },
        { t: 1.18, v: 0.90, m:  0.2 },
        { t: 1.72, v: 1.00, m:  0.0 },
      ];
      // Slash 1 (Right blade): peak angular speed at impact t=0.67 (ang=0), clean apex at t=0.77, gentle overshoot to 0.90
      const kAngR = [
        { t: 0.56, v: -1.62, m:  0.0 },
        { t: 0.67, v:  0.00, m: 22.5 },
        { t: 0.77, v: +1.50, m:  2.2 },
        { t: 0.92, v: +1.62, m:  0.0 },
      ];
      // Slash 2 (Left blade, staggered +0.14s): peak angular speed at impact t=0.82 (ang=0), clean apex at t=0.93, overshoot to 1.08
      const kAngL = [
        { t: 0.70, v: +1.60, m:   0.0 },
        { t: 0.82, v:  0.00, m: -21.5 },
        { t: 0.93, v: -1.52, m:  -2.2 },
        { t: 1.08, v: -1.62, m:   0.0 },
      ];
      const rootPos = [evalHermite(kRootX, t), Math.max(0, evalHermite(kRootY, t)), evalHermite(kRootZ, t)];
      const yaw = evalHermite(kYaw, t), headYaw = evalHermite(kHeadYaw, t);
      const pitch = evalHermite(kPitch, t), roll = evalHermite(kRoll, t), squash = evalHermite(kSquash, t);
      const rings=[], glints=[], spikes=[], streams=[], lances=[], dashScars=[];
      let rL, lL, jetsR=[], jetsL=[], energyR=0.55, energyL=0.55, dummyPos=[0, 0, 2.25], phase='';

      const flkStartR = evalSwingPlane(P_FLANK_R, -1.62, -0.26, +0.06);
      const flkEndR   = evalSwingPlane(P_FLANK_R, +1.62, +0.18, -0.04);
      const flkStartL = evalSwingPlane(P_FLANK_L, +1.60, +0.26, -0.06);
      const flkEndL   = evalSwingPlane(P_FLANK_L, -1.62, -0.18, +0.05);

      // Right blade pose (continuous across all phases, parallel prep during flank jet!)
      if (t < 0.24) {
        const u = evalHermite([{t:0,v:0,m:0},{t:0.24,v:1,m:0}], t);
        rL = blendPolar(DUAL_IDLE.rM, JET_STANCE_R, u, 0.08);
      } else if (t < 0.56) {
        const u = evalHermite([{t:0.34,v:0,m:0},{t:0.56,v:1,m:0}], t);
        rL = blendPolar(JET_STANCE_R, flkStartR, u, 0.14);
      } else if (t < 1.18) {
        const a = evalHermite(kAngR, t);
        const w = lerp(-0.26, +0.18, clamp01((a + 1.62) / 3.24));
        const c = lerp(+0.06, -0.04, clamp01((a + 1.62) / 3.24));
        rL = evalSwingPlane(P_FLANK_R, a, w, c);
      } else {
        const u = evalHermite([{t:1.18,v:0,m:0},{t:1.72,v:1,m:0}], t);
        rL = blendPolar(flkEndR, DUAL_IDLE.rM, u, 0.16);
      }

      // Left blade pose (parallel prep while R strikes, then staggered rising cleave!)
      if (t < 0.24) {
        const u = evalHermite([{t:0,v:0,m:0},{t:0.24,v:1,m:0}], t);
        lL = blendPolar(DUAL_IDLE.lM, JET_STANCE_L, u, 0.08);
      } else if (t < 0.70) {
        const u = evalHermite([{t:0.42,v:0,m:0},{t:0.70,v:1,m:0}], t);
        lL = blendPolar(JET_STANCE_L, flkStartL, u, 0.16);
      } else if (t < 1.18) {
        const a = evalHermite(kAngL, t);
        const w = lerp(+0.26, -0.18, clamp01((1.60 - a) / 3.22));
        const c = lerp(-0.06, +0.05, clamp01((1.60 - a) / 3.22));
        lL = evalSwingPlane(P_FLANK_L, a, w, c);
      } else {
        const u = evalHermite([{t:1.18,v:0,m:0},{t:1.72,v:1,m:0}], t);
        lL = blendPolar(flkEndL, DUAL_IDLE.lM, u, 0.16);
      }

      // Physics-coupled thruster jets & VFX
      if (t < 0.24) {
        const p = clamp01((t - 0.12) / 0.12);
        jetsR = [['tail', 0.85 * p], ['sideL', 0.90 * p]];
        jetsL = [['tail', 0.75 * p], ['sideL', 0.90 * p]];
        energyR = energyL = 0.35 + 0.55 * p;
        phase = '压步逼防 · 双刃竖切预燃侧翼喷口';
      } else if (t < 0.56) {
        const k = clamp01((t - 0.24) / 0.32);
        const thrust = Math.sin(clamp01(k / 0.82) * Math.PI);
        jetsR = [['sideL', 2.15 * thrust], ['tail', 1.45 * thrust]];
        jetsL = [['sideL', 2.15 * thrust], ['tail', 1.35 * thrust]];
        energyR = energyL = 0.95;
        rings.push({ center: [-0.08, 0.80, 0.52], progress: k, maxR: 1.38, vertical: true, grand: true });
        dashScars.push({ from: [-0.08, 0.82, 0.52], to: [-1.36, 0.82, 2.02], progress: k });
        glints.push({ pos: [-0.08, 0.80, 0.52], size: (1 - k) * 0.84, rot: k * 0.9 });
        phase = '侧翼爆燃 · 单次急折切入敌侧盲区（留头锁敌）';
      } else if (t < 1.18) {
        const vR = Math.max(0, evalHermiteDeriv(kAngR, t));
        const vL = Math.max(0, -evalHermiteDeriv(kAngL, t));
        const jR = clamp01(vR / 15.0), jL = clamp01(vL / 15.0);
        if (jR > 0.08) jetsR = [['spine1', jR * 1.95], ['spine2', jR * 1.85]];
        if (jL > 0.08) jetsL = [['spine1', jL * 1.95], ['spine2', jL * 1.85]];
        if (t > 0.98) {
          const br = Math.sin(clamp01((t - 0.98) / 0.20) * Math.PI);
          jetsR.push(['brake', br * 1.35]); jetsL.push(['brake', br * 1.35]);
        }
        energyR = 0.65 + 0.35 * jR; energyL = 0.65 + 0.35 * jL;
        phase = t < 0.77 ? '贴侧破防① · 主剑斜下破防切穿！' : (t < 0.96 ? '贴侧破防② · 副剑错拍反撩爆发！' : '双斩过冲卸力 · 顺势定锋');
      } else {
        const k = clamp01((t - 1.18) / 0.54);
        dummyPos = [+0.72, 0, 2.40];
        const br = Math.sin(clamp01(k / 0.68) * Math.PI);
        jetsR = [['brake', br * 1.40]]; jetsL = [['brake', br * 1.40]];
        energyR = energyL = (1 - k) * 0.35;
        phase = '反冲逆推滑步 · 拉回安全距归架';
      }

      const { rootM, bodyRenderM, headM } = makeBodyPose(rootPos, yaw, pitch, roll, squash, headYaw);
      return {
        rootPos, bodyRenderM, headM, rM: m4Mul(rootM, rL), lM: m4Mul(rootM, lL), energyR, energyL, dummyPos, jetsR, jetsL, phase, rings, glints, spikes, streams, lances, dashScars, tether: null, limitRing: null,
        trails: [
          { which: 'R', t0: 0.57, t1: 0.77, span: 0.20, fade: 0.24, power: 1.54, thread: true },
          { which: 'L', t0: 0.71, t1: 0.93, span: 0.22, fade: 0.26, power: 1.64, thread: true },
        ]
      };
    }
  },

  // ==================== #1: Q战技(单持·限额内) · 突刺抢接·零起手架势双背喷直切绕后斩 ====================
  {
    name: 'Q战技(单持·限额内) · 突刺抢接·双刃刹步斩',
    dur: 1.40,
    phases: [
      { len: 0.09, label: '锁锚转体出剑', cls: 'bg-emerald-200/90' },
      { len: 0.24, label: '直线突刺·副剑提前自喷升空！', cls: 'bg-emerald-500/90' },
      { len: 0.16, label: '接剑向敌突进、反喷刹步', cls: 'bg-teal-500/90' },
      { len: 0.20, label: '定步转锋、双刃齐斩', cls: 'bg-teal-500/90' },
      { len: 0.71, label: '卸力收刀', cls: 'bg-teal-700/90' },
    ],
    eval(t) {
      // ZERO POSE ON EITHER SWORD!
      // - Main right sword's thrust pose IS bit-for-bit identical to the exact start of P_SPIN_R (angle = YAW1 - 0.24, wristOff = +0.24 -> tipDir === dir1!).
      //   So from 0.09..0.33 it thrusts straight with ZERO pre-catch pose shift, and at exact t=0.330 flows seamlessly at 0.0mm seam straight into CW slash!
      // - Off-hand sword rises out of soil (0.11..0.22) and flips horizontal into exact catch matrix (0.22..0.33) BEFORE character arrives!
      // - At exact t=0.330, left hand catches hilt and BOTH `spine1/spine2` ignite immediately -> 270ms explosive slash-drive straight behind enemy & through enemy's back!
      const enemyPos0 = [0.00, 0, 2.20];
      const limitRing = VECTOR_CATCH_RANGE;
      const CATCH_POS = [1.56, 0, 1.32];
      const DIST1 = Math.hypot(CATCH_POS[0], CATCH_POS[2]);
      const dir1 = [CATCH_POS[0] / DIST1, 0, CATCH_POS[2] / DIST1];
      const YAW1 = Math.atan2(dir1[0], dir1[2]); // +0.8685 rad
      const left1 = [Math.cos(YAW1), 0, -Math.sin(YAW1)];

      const BEHIND_POS = [0.34, 0, 3.12]; // Directly behind enemy [0, 0, 2.20] (0.98m rear sweet spot)
      const d2 = [BEHIND_POS[0] - CATCH_POS[0], 0, BEHIND_POS[2] - CATCH_POS[2]];
      const DIST2 = Math.hypot(d2[0], d2[2]);
      const dir2 = [d2[0] / DIST2, 0, d2[2] / DIST2]; // [-0.561, 0, +0.828]

      const toEn = V3.norm([enemyPos0[0] - BEHIND_POS[0], 0, enemyPos0[2] - BEHIND_POS[2]]);
      const FACE_YAW = Math.atan2(toEn[0], toEn[2]); // -2.787 rad

      // World-space CW right-turn parallel twin slash planes:
      const P_SPIN_L = { center: [0, 0.96, 0], handR: 0.62, roll: +0.12, pitch: 0.02, yaw: 0, edgeSign: -1 };
      const P_SPIN_R = { center: [0, 0.78, 0], handR: 0.58, roll: +0.12, pitch: 0.02, yaw: 0, edgeSign: -1 };

      // Exact thrust-to-slash continuity: at angleR0 = YAW1 - 0.24 with wristOff = +0.24, ba === YAW1 -> tipDir === dir1 EXACTLY!
      const ANG_R0 = YAW1 - 0.24; // +0.6285 rad (hand naturally right-front of body, blade pointing dead-straight along dir1!)
      const ANG_L0 = YAW1 - 0.08; // +0.7885 rad (parallel upper twin right alongside R!)
      const spinStartR_W = evalSwingPlane(P_SPIN_R, ANG_R0, +0.24, 0.00);
      const spinStartL_W = evalSwingPlane(P_SPIN_L, ANG_L0, +0.18, 0.00);
      const spinEndR_W   = evalSwingPlane(P_SPIN_R, FACE_YAW - 1.86, -0.14, -0.03);
      const spinEndL_W   = evalSwingPlane(P_SPIN_L, FACE_YAW - 1.78, -0.14, -0.03);
      // Derive thrustR_loc directly from spinStartR_W in body-frame at YAW1 -> ZERO pose shift at catch (0.000mm seam)!
      const thrustR_loc = m4Mul(m4RotY(-YAW1), spinStartR_W);
      // Exact world catch matrix for left hand at CATCH_POS -> pinPos sits directly beneath it!
      const catchTargetL_W = m4Mul(m4Trans(CATCH_POS[0], 0, CATCH_POS[2]), spinStartL_W);
      const pinPos = [catchTargetL_W[12], 0, catchTargetL_W[14]];

      // Snappy, zero-pause displacement:
      // Dash 1 (0.09..0.33): Dead-straight thrust along dir1
      const kS1 = [
        { t: 0.00, v: 0.00, m: 0.0 },
        { t: 0.09, v: 0.00, m: 0.0 },
        { t: 0.20, v: 0.56, m: 6.4 },
        { t: 0.27, v: 0.90, m: 3.2 },
        { t: 0.33, v: 1.00, m: 0.8 },
      ];
      // Dash 2 (0.33..0.53): 200ms explosive `spine1/2` slash-drive straight along dir2 to BEHIND_POS!
      const kS2 = [
        { t: 0.33, v: 0.00, m: 1.8 },
        { t: 0.42, v: 0.56, m: 7.4 },
        { t: 0.48, v: 0.91, m: 3.2 },
        { t: 0.53, v: 1.00, m: 0.0 },
      ];
      let rootX, rootZ;
      if (t <= 0.33) {
        const s1 = evalHermite(kS1, t);
        rootX = dir1[0] * DIST1 * s1;
        rootZ = dir1[2] * DIST1 * s1;
      } else if (t <= 0.53) {
        const s2 = evalHermite(kS2, t);
        rootX = CATCH_POS[0] + dir2[0] * DIST2 * s2;
        rootZ = CATCH_POS[2] + dir2[2] * DIST2 * s2;
      } else {
        const settle = clamp01((t - 0.53) / 0.20);
        const step = Math.sin(settle * Math.PI * 0.5) * 0.04;
        rootX = BEHIND_POS[0] + toEn[0] * step;
        rootZ = BEHIND_POS[2] + toEn[2] * step;
      }

      // Single uninterrupted CW right-turn starting IMMEDIATELY at t=0.33 -> accelerating through FACE_YAW (-2.787) -> overshoot -> stay facing enemy!
      const kYaw = [
        { t: 0.00, v: 0.00,             m:   0.0 },
        { t: 0.09, v: YAW1,             m:   0.0 },
        { t: 0.33, v: YAW1,             m:  -4.8 },
        { t: 0.43, v: +0.20,            m:  -8.5 },
        { t: 0.52, v: -0.96,            m: -15.0 },
        { t: 0.60, v: FACE_YAW,         m: -16.5 }, // PEAK right as parallel blades bisect enemy's back!
        { t: 0.73, v: FACE_YAW - 0.80,  m:  -2.0 },
        { t: 0.83, v: FACE_YAW - 0.86,  m:   1.2 },
        { t: 1.03, v: FACE_YAW,         m:   0.0 },
        { t: 1.40, v: FACE_YAW,         m:   0.0 },
      ];
      const kHeadYaw = [
        { t: 0.00, v: 0.00,      m:   0.0 },
        { t: 0.07, v: YAW1,      m:   0.0 },
        { t: 0.31, v: YAW1,      m:  -8.5 },
        { t: 0.42, v: -0.75,     m:  -9.5 },
        { t: 0.53, v: FACE_YAW,  m:  -1.0 },
        { t: 1.40, v: FACE_YAW,  m:   0.0 },
      ];
      const kPitch = [
        { t: 0.00, v: 0.00, m:  0.0 },
        { t: 0.09, v: 0.26, m:  0.4 },
        { t: 0.33, v: 0.24, m:  0.2 },
        { t: 0.45, v: 0.26, m: -0.2 },
        { t: 0.60, v: 0.18, m: -0.4 },
        { t: 0.81, v: 0.08, m: -0.3 },
        { t: 1.06, v: 0.00, m:  0.0 },
        { t: 1.40, v: 0.00, m:  0.0 },
      ];
      const kRoll = [
        { t: 0.00, v:  0.00, m:  0.0 },
        { t: 0.31, v:  0.00, m: -1.8 },
        { t: 0.44, v: -0.22, m: -0.4 },
        { t: 0.57, v: -0.26, m:  0.2 },
        { t: 0.71, v: -0.08, m:  0.8 },
        { t: 0.83, v: +0.10, m:  0.0 },
        { t: 1.06, v:  0.00, m:  0.0 },
        { t: 1.40, v:  0.00, m:  0.0 },
      ];
      const kSquash = [
        { t: 0.00, v: 1.00, m:  0.0 },
        { t: 0.09, v: 0.84, m:  0.0 },
        { t: 0.33, v: 0.84, m:  0.0 },
        { t: 0.46, v: 0.82, m:  0.4 },
        { t: 0.60, v: 1.05, m: -0.2 },
        { t: 0.81, v: 0.88, m:  0.3 },
        { t: 1.08, v: 1.00, m:  0.0 },
        { t: 1.40, v: 1.00, m:  0.0 },
      ];

      // Explosive 270ms grab-to-cleave CW parallel slash (NO slow gliding pose!):
      const kSpinR = [
        { t: 0.33, v: ANG_R0,           m:  -4.4 }, // Instant slash acceleration straight out of thrust!
        { t: 0.43, v: +0.08,            m:  -8.2 }, // Already sweeping hard while `spine1/2` carries body behind enemy!
        { t: 0.52, v: -1.04,            m: -17.5 }, // Arriving behind enemy, full CW whip!
        { t: 0.60, v: FACE_YAW - 0.06,  m: -23.5 }, // ABSOLUTE PEAK right through enemy's back!
        { t: 0.69, v: FACE_YAW - 1.54,  m: -10.5 }, // Clean exit past target (trail t1 = 0.695)
        { t: 0.78, v: FACE_YAW - 2.02,  m:  -1.6 }, // Huge Newtonian follow-through!
        { t: 0.89, v: FACE_YAW - 1.86,  m:   0.0 },
      ];
      const kSpinL = [
        { t: 0.33, v: ANG_L0,           m:  -4.4 }, // Parallel upper twin right alongside R!
        { t: 0.43, v: +0.22,            m:  -8.2 },
        { t: 0.52, v: -0.90,            m: -17.5 },
        { t: 0.60, v: FACE_YAW + 0.08,  m: -23.5 },
        { t: 0.69, v: FACE_YAW - 1.42,  m: -10.5 },
        { t: 0.78, v: FACE_YAW - 1.94,  m:  -1.6 },
        { t: 0.89, v: FACE_YAW - 1.78,  m:   0.0 },
      ];

      const rootPos = [rootX, 0, rootZ];
      const yaw = evalHermite(kYaw, t), headYaw = evalHermite(kHeadYaw, t);
      const pitch = evalHermite(kPitch, t), roll = evalHermite(kRoll, t), squash = evalHermite(kSquash, t);
      const { rootM, bodyRenderM, headM } = makeBodyPose(rootPos, yaw, pitch, roll, squash, headYaw);

      const worldAtRoot = m4Trans(rootPos[0], rootPos[1], rootPos[2]);
      let rM, lM, jetsR=[], jetsL=[], tether=null, dummyPos=[...enemyPos0], energyR=0.75, energyL=0.65, phase='';
      const rings=[], glints=[], spikes=[], streams=[], lances=[], dashScars=[];

      const blendWorldAroundRoot = (mA, mB, u, outBoost = 0.14, yLift = 0.04) => {
        const pA = [mA[12] - rootPos[0], mA[13] - rootPos[1], mA[14] - rootPos[2]];
        const pB = [mB[12] - rootPos[0], mB[13] - rootPos[1], mB[14] - rootPos[2]];
        const a0 = Math.atan2(pA[0], pA[2]), a1 = Math.atan2(pB[0], pB[2]);
        let da = a1 - a0; if (da > Math.PI) da -= Math.PI * 2; if (da < -Math.PI) da += Math.PI * 2;
        const a = a0 + da * u;
        const r = lerp(Math.hypot(pA[0], pA[2]), Math.hypot(pB[0], pB[2]), u) + outBoost * Math.sin(u * Math.PI);
        const y = lerp(pA[1], pB[1], u) + yLift * Math.sin(u * Math.PI);
        return quatToM4(quatSlerp(m4ToQuat(mA), m4ToQuat(mB), u), [rootPos[0] + Math.sin(a) * r, rootPos[1] + y, rootPos[2] + Math.cos(a) * r]);
      };

      // Right blade path: 90ms snappy aim -> straight thrust directly into t=0.33 (ZERO pre-catch pose!) -> instant CW parallel slash (0.0mm seam!)
      if (t < 0.09) {
        const u = evalHermite([{t:0,v:0,m:0},{t:0.09,v:1,m:0}], t);
        rM = m4Mul(rootM, blendPolar(DUAL_IDLE.rM, thrustR_loc, u, 0.08));
      } else if (t < 0.33) {
        rM = m4Mul(rootM, thrustR_loc);
      } else if (t < 0.89) {
        const a = evalHermite(kSpinR, t);
        const frac = clamp01((t - 0.33) / 0.56);
        rM = m4Mul(worldAtRoot, evalSwingPlane(P_SPIN_R, a, lerp(+0.24, -0.14, frac), lerp(0.00, -0.03, frac)));
      } else if (t < 1.16) {
        const u = evalHermite([{t:0.89,v:0,m:0},{t:1.16,v:1,m:0}], t);
        rM = blendWorldAroundRoot(m4Mul(worldAtRoot, spinEndR_W), m4Mul(rootM, DUAL_IDLE.rM), u, 0.18, 0.00);
      } else {
        rM = m4Mul(rootM, DUAL_IDLE.rM);
      }

      // Left blade path: planted 5.5cm in soil (jets OFF) -> 0.11..0.22 axial upward lift via downward `brake` -> 0.22..0.33 flips horizontal BEFORE arrival -> t=0.33 instant catch-slash!
      const pinW = makeSwordM([pinPos[0], 0.78, pinPos[2]], [dir1[0]*0.22, -0.97, dir1[2]*0.22], [-left1[0], 0, -left1[2]]);
      const pinAxisUp = V3.scale(xformDir(pinW, [0, 1, 0]), -1);
      const pinEjectedW = new Float32Array(pinW);
      pinEjectedW[12] = pinW[12] + pinAxisUp[0] * 0.28;
      pinEjectedW[13] = pinW[13] + pinAxisUp[1] * 0.28;
      pinEjectedW[14] = pinW[14] + pinAxisUp[2] * 0.28;

      if (t < 0.11) {
        lM = pinW;
      } else if (t < 0.22) {
        const u = easeOut((t - 0.11) / 0.11);
        lM = new Float32Array(pinW);
        lM[12] = lerp(pinW[12], pinEjectedW[12], u);
        lM[13] = lerp(pinW[13], pinEjectedW[13], u);
        lM[14] = lerp(pinW[14], pinEjectedW[14], u);
      } else if (t < 0.33) {
        const u = easeInOut((t - 0.22) / 0.11);
        lM = blendLinear(pinEjectedW, catchTargetL_W, u);
      } else if (t < 0.89) {
        const a = evalHermite(kSpinL, t);
        const frac = clamp01((t - 0.33) / 0.56);
        lM = m4Mul(worldAtRoot, evalSwingPlane(P_SPIN_L, a, lerp(+0.18, -0.14, frac), lerp(0.00, -0.03, frac)));
      } else if (t < 1.16) {
        const u = evalHermite([{t:0.89,v:0,m:0},{t:1.16,v:1,m:0}], t);
        const midSheathL = m4Mul(rootM, makeSwordM([0.48, 0.66, 0.56], [0.72, -0.10, 0.69], [-0.55, 0.80, 0.22]));
        lM = u < 0.5
          ? blendWorldAroundRoot(m4Mul(worldAtRoot, spinEndL_W), midSheathL, u * 2, 0.34, -0.16)
          : blendWorldAroundRoot(midSheathL, m4Mul(rootM, DUAL_IDLE.lM), (u - 0.5) * 2, 0.22, -0.04);
      } else {
        lM = m4Mul(rootM, DUAL_IDLE.lM);
      }

      // 100% NEWTONIAN THRUSTERS & VFX:
      if (t < 0.09) {
        const k = clamp01(t / 0.09);
        tether = { from: [rootPos[0], 0.06, rootPos[2]], to: [pinPos[0], 0.06, pinPos[2]], active: true };
        jetsR = []; jetsL = [];
        rings.push({ center: [pinPos[0], 0.06, pinPos[2]], progress: k, maxR: 0.96, inward: true });
        energyR = 0.40 + 0.60 * k; energyL = 0.28;
        phase = '单持Q(副剑在突进范围内) · 瞬锁远处副剑出击';
      } else if (t < 0.33) {
        const kDash = clamp01((t - 0.09) / 0.19);
        const v1 = Math.max(0, evalHermiteDeriv(kS1, t)) * DIST1;
        tether = { from: [rootPos[0], 0.06, rootPos[2]], to: [pinPos[0], 0.06, pinPos[2]], active: true };
        if (t < 0.28) {
          const tailPow = t < 0.24 ? clamp01(0.55 + v1 / 9.5) * .85 : (1 - (t - 0.24) / 0.04) * .65;
          jetsR = [['tail', tailPow]];
          lances.push({
            origin: xformPt(rM, [0, -0.05, 0]),
            dir: xformDir(rM, [0, 1, 0]),
            len: 1.04,
            progress: clamp01(kDash * 2.8),
            decay: clamp01((t - 0.21) / 0.07)
          });
          rings.push({ center: [dir1[0]*0.38, 0.80, dir1[2]*0.38], progress: kDash, maxR: 0.96, normal: dir1 });
        } else {
          const bk = clamp01((t - 0.28) / 0.05);
          jetsR = [['brake', 1.35 * Math.sin(bk * Math.PI * 0.90 + 0.10)]];
        }
        if (t >= 0.11 && t < 0.23) {
          const ejK = clamp01((t - 0.11) / 0.12);
          const ejEnv = Math.sin(ejK * Math.PI);
          jetsL = [['brake', 1.45 * (0.35 + 0.65 * ejEnv)]];
          energyL = 0.45 + 0.55 * ejEnv;
          rings.push({ center: [pinPos[0], 0.06, pinPos[2]], progress: clamp01((t - 0.11) / 0.24), maxR: 1.12, grand: true });
          glints.push({ pos: [pinPos[0], lerp(0.78, 1.05, easeOut(ejK)), pinPos[2]], size: ejEnv * 0.74, rot: (t - 0.11) * 14 });
        } else {
          jetsL = [];
          if (t >= 0.23) rings.push({ center: [pinPos[0], 0.06, pinPos[2]], progress: clamp01((t - 0.11) / 0.24), maxR: 1.12, grand: true });
          energyL = t >= 0.23 ? 0.95 : 0.32;
        }
        energyR = 1.0;
        phase = t < 0.22 ? '主剑直刺奔向副剑（零换架）· 副剑已在前方提前自喷升空！' : '副剑空中翻平待握 · 角色不停顿直接抢接开斩！';
      } else if (t < 0.89) {
        // ZERO POSE! AT EXACT t=0.330, BOTH `spine1/spine2` IGNITE INSTANTANEOUSLY INTO 270ms EXPLOSIVE CW PARALLEL SLASH-DRIVE!
        const v2 = t < 0.53 ? Math.max(0, evalHermiteDeriv(kS2, t)) * DIST2 : 0;
        const vL = Math.max(0, -evalHermiteDeriv(kSpinL, t));
        const vR = Math.max(0, -evalHermiteDeriv(kSpinR, t));
        const pL = clamp01(Math.max(v2 / 7.5, vL / 14.0));
        const pR = clamp01(Math.max(v2 / 7.5, vR / 14.0));
        if (t < .40) {
          jetsL = jetsR = [['tail', .68]];
        } else if (t < .49) {
          jetsL = jetsR = [['brake', 1.15 * Math.sin(Math.PI * (t - .40) / .09)]];
        } else if (t < 0.69) {
          const release = clamp01((t - .49) / .045);
          jetsL = [['spine1', release * pL * 2.15], ['spine2', release * pL * 2.05]];
          jetsR = [['spine1', release * pR * 2.15], ['spine2', release * pR * 2.05]];
        } else {
          jetsL = []; jetsR = [];
        }
        energyR = t < 0.69 ? (0.68 + 0.32 * pR) : 0.45 * (1 - (t - 0.69) / 0.20);
        energyL = t < 0.69 ? (0.68 + 0.32 * pL) : 0.45 * (1 - (t - 0.69) / 0.20);
        phase = t < .40 ? '接剑向敌突进' : t < .49 ? '反喷刹步' : t < .69 ? '转锋 · 双刃齐斩' : '沉胯卸力';
      } else {
        const k = clamp01((t - 0.89) / 0.27);
        dummyPos = [enemyPos0[0] + toEn[0] * 0.64, 0, enemyPos0[2] + toEn[2] * 0.64];
        jetsR = []; jetsL = [];
        energyR = energyL = 0.25 * (1 - k);
        phase = t < 1.16 ? '稳步收刀' : '双持戒备';
      }

      return {
        rootPos, bodyRenderM, headM, rM, lM, energyR, energyL, dummyPos, jetsR, jetsL, phase, rings, glints, spikes, streams, lances, dashScars, tether, limitRing,
        trails: [
          { which: 'L', t0: 0.52, t1: 0.695, span: 0.16, fade: 0.20, power: 1.44, thread: false },
          { which: 'R', t0: 0.52, t1: 0.695, span: 0.16, fade: 0.20, power: 1.44, thread: false },
        ]
      };
    }
  },

  // ==================== #2: Q战技(单持·超限额) · 过载破甲推进二连重斩 ====================
  {
    name: 'Q战技(单持·超限额) · 过载破甲推进二连重斩',
    dur: 1.76,
    phases: [
      { len: 0.30, label: '超距虚线·沉胯蓄压', cls: 'bg-zinc-500/80' },
      { len: 0.42, label: '过载1斩·背尾双喷重切！', cls: 'bg-emerald-500/90' },
      { len: 0.52, label: '过载2斩·侧喷折返破甲反撩！', cls: 'bg-teal-400/90' },
      { len: 0.52, label: '过冲卸力·逆推急刹归位', cls: 'bg-teal-700/90' },
    ],
    eval(t) {
      const pinPos = [0.46, 0, 5.95], lWorld = pinnedWorldM(pinPos[0], pinPos[2]), limitRing = VECTOR_CATCH_RANGE;
      const kRootX = [
        { t: 0.00, v:  0.00, m:  0.0 },
        { t: 0.30, v: -0.22, m: -0.2 },
        { t: 0.48, v: +0.06, m:  1.4 },
        { t: 0.72, v: +0.16, m: -0.6 },
        { t: 0.92, v: -0.14, m: -1.4 },
        { t: 1.18, v: -0.20, m:  0.0 },
        { t: 1.76, v:  0.00, m:  0.0 },
      ];
      const kRootZ = [
        { t: 0.00, v:  0.00, m:  0.0 },
        { t: 0.30, v: -0.26, m:  0.4 },
        { t: 0.44, v: +0.36, m:  5.4 }, // Peak forward surge into strike 1!
        { t: 0.64, v: +0.68, m:  0.4 },
        { t: 0.74, v: +0.66, m:  1.4 },
        { t: 0.92, v: +1.14, m:  2.8 }, // Deeper surge into heavier strike 2!
        { t: 1.16, v: +1.28, m:  0.0 }, // Overshoot settle
        { t: 1.50, v: +0.42, m: -3.0 },
        { t: 1.76, v:  0.00, m:  0.0 },
      ];
      const kYaw = [
        { t: 0.00, v:  0.00, m:  0.0 },
        { t: 0.30, v: -0.88, m: -0.4 }, // Coiled deep right-rear
        { t: 0.44, v: +0.26, m:  9.2 }, // Blistering torso torque through impact 1
        { t: 0.58, v: +0.94, m:  1.4 },
        { t: 0.74, v: +1.00, m: -2.4 }, // Check-brake & coil left
        { t: 0.89, v: -0.24, m: -9.8 }, // Even heavier whip back through impact 2
        { t: 1.06, v: -1.04, m: -1.4 },
        { t: 1.24, v: -1.10, m:  0.4 },
        { t: 1.76, v:  0.00, m:  0.0 },
      ];
      // Spotting: head stays fiercely locked on target, giving slightly only at extreme overshoot
      const kHeadYaw = [
        { t: 0.00, v:  0.00, m:  0.0 },
        { t: 0.30, v: +0.08, m:  0.0 },
        { t: 0.62, v: -0.06, m:  0.0 },
        { t: 0.90, v: -0.04, m: -0.6 },
        { t: 1.16, v: -0.28, m:  0.0 }, // Brief follow-through turn respecting neck range
        { t: 1.44, v: -0.06, m:  0.6 },
        { t: 1.76, v:  0.00, m:  0.0 },
      ];
      const kPitch = [
        { t: 0.00, v:  0.00, m:  0.0 },
        { t: 0.30, v:  0.18, m:  0.2 },
        { t: 0.52, v:  0.22, m:  0.0 },
        { t: 0.74, v:  0.24, m: -0.4 },
        { t: 0.96, v: -0.04, m: -0.8 }, // Rising chest lift through armor-breaking uppercut!
        { t: 1.24, v:  0.08, m:  0.2 },
        { t: 1.76, v:  0.00, m:  0.0 },
      ];
      const kRoll = [
        { t: 0.00, v:  0.00, m:  0.0 },
        { t: 0.30, v: -0.14, m:  0.0 },
        { t: 0.46, v: +0.16, m:  0.4 },
        { t: 0.74, v: +0.18, m: -0.8 },
        { t: 0.94, v: -0.20, m:  0.0 },
        { t: 1.24, v: -0.08, m:  0.3 },
        { t: 1.76, v:  0.00, m:  0.0 },
      ];
      const kSquash = [
        { t: 0.00, v: 1.00, m:  0.0 },
        { t: 0.30, v: 0.82, m:  0.0 }, // Deep hip sink!
        { t: 0.46, v: 1.03, m:  0.3 },
        { t: 0.74, v: 0.84, m:  0.0 },
        { t: 0.94, v: 1.08, m:  0.2 },
        { t: 1.24, v: 0.88, m:  0.2 },
        { t: 1.76, v: 1.00, m:  0.0 },
      ];
      // Heavy Slash 1: peak speed right at impact t=0.43 (ang=0), apex at t=0.56
      const kAng1 = [
        { t: 0.30, v: -1.74, m:  0.0 },
        { t: 0.43, v:  0.00, m: 21.5 },
        { t: 0.56, v: +1.62, m:  2.0 },
        { t: 0.72, v: +1.72, m:  0.0 },
      ];
      // Heavy Slash 2 (rising armor-breaker): peak speed at impact t=0.89 (ang=0), apex at t=1.03, heavy overshoot to 1.22
      const kAng2 = [
        { t: 0.74, v: +1.70, m:   0.0 },
        { t: 0.89, v:  0.00, m: -19.5 },
        { t: 1.03, v: -1.64, m:  -2.2 },
        { t: 1.22, v: -1.74, m:   0.0 },
      ];

      const rootPos = [evalHermite(kRootX, t), 0, evalHermite(kRootZ, t)];
      const yaw = evalHermite(kYaw, t), headYaw = evalHermite(kHeadYaw, t);
      const pitch = evalHermite(kPitch, t), roll = evalHermite(kRoll, t), squash = evalHermite(kSquash, t);
      const { rootM, bodyRenderM, headM } = makeBodyPose(rootPos, yaw, pitch, roll, squash, headYaw);

      const hvy1Start = evalSwingPlane(P_HVY1, -1.74, -0.32, +0.08);
      const hvy1End   = evalSwingPlane(P_HVY1, +1.72, +0.20, -0.05);
      const hvy2Start = evalSwingPlane(P_HVY2, +1.70, +0.28, -0.05);
      const hvy2End   = evalSwingPlane(P_HVY2, -1.74, -0.20, +0.06);

      let rL, jetsR=[], dummyPos=[0, 0, 1.95], energyR=0.5, phase='';
      const jetsL = []; // Pinned distant blade stays OFF — zero wasted fuel!
      const rings=[], glints=[], spikes=[], streams=[], lances=[], dashScars=[];

      if (t < 0.30) {
        const u = evalHermite([{t:0,v:0,m:0},{t:0.30,v:1,m:0}], t);
        rL = blendPolar(DUAL_IDLE.rM, hvy1Start, u, 0.14);
        const pre = clamp01((t - 0.14) / 0.16);
        jetsR = [['tail', pre * 1.15], ['spine1', pre * 0.95], ['spine2', pre * 0.85]];
        energyR = 0.35 + 0.65 * u;
        phase = '单持Q(副剑在突进范围外) · 沉胯蓄压双重过载！';
      } else if (t < 0.58) {
        const a = evalHermite(kAng1, t);
        const frac = clamp01((a + 1.74) / 3.46);
        rL = evalSwingPlane(P_HVY1, a, lerp(-0.32, +0.20, frac), lerp(+0.08, -0.05, frac));
        const v1 = Math.max(0, evalHermiteDeriv(kAng1, t));
        const j1 = clamp01(v1 / 14.0);
        jetsR = [['spine1', j1 * 2.15], ['spine2', j1 * 2.05], ['tail', j1 * 1.85]];
        energyR = 1.0;
        phase = '过载重斩Ⅰ · 背喷+尾喷双重过载前冲砍穿！';
      } else if (t < 0.74) {
        const u = evalHermite([{t:0.58,v:0,m:0},{t:0.74,v:1,m:0}], t);
        rL = blendLinear(evalSwingPlane(P_HVY1, evalHermite(kAng1, 0.58), +0.18, -0.05), hvy2Start, u);
        const snap = Math.sin(u * Math.PI);
        jetsR = [['sideL', snap * 1.85], ['brake', snap * 1.40]];
        energyR = 1.0;
        dummyPos = [0, 0, 2.12];
        glints.push({ pos: [0.36, 0.86, 1.00], size: snap * 0.86, rot: u * 1.4 });
        rings.push({ center: [0.36, 0.86, 1.00], progress: u, maxR: 0.92, vertical: true });
        phase = '惯性过冲 · 侧喷急折蓄力反甩！';
      } else if (t < 1.24) {
        const a = evalHermite(kAng2, t);
        const frac = clamp01((1.70 - a) / 3.44);
        rL = evalSwingPlane(P_HVY2, a, lerp(+0.28, -0.20, frac), lerp(-0.05, +0.06, frac));
        const v2 = Math.max(0, -evalHermiteDeriv(kAng2, t));
        const j2 = clamp01(v2 / 13.0);
        jetsR = [['sideR', j2 * 2.10], ['spine1', j2 * 2.20], ['spine2', j2 * 2.10], ['tail', j2 * 1.50]];
        if (t > 1.04) jetsR.push(['brake', Math.sin(clamp01((t - 1.04) / 0.20) * Math.PI) * 1.55]);
        energyR = 0.55 + 0.45 * j2;
        dummyPos = [0, 0, 2.12];
        phase = t < 1.04 ? '过载重斩Ⅱ · 侧喷急折反撩破甲重斩！' : '重斩过冲卸力 · 高位定锋';
      } else {
        const u = evalHermite([{t:1.24,v:0,m:0},{t:1.76,v:1,m:0}], t);
        rL = blendPolar(hvy2End, DUAL_IDLE.rM, u, 0.16);
        const br = Math.sin(clamp01((t - 1.24) / 0.34) * Math.PI);
        jetsR = [['brake', br * 1.60]];
        energyR = (1 - u) * 0.30;
        dummyPos = [0, 0, 2.66];
        phase = '前段逆推急刹归位 · 远处副剑留场威慑';
      }

      return {
        rootPos, bodyRenderM, headM, rM: m4Mul(rootM, rL), lM: lWorld, energyR, energyL: 0.45, dummyPos, jetsR, jetsL, phase, rings, glints, spikes, streams, lances, dashScars, limitRing,
        tether: { from: [rootPos[0], 0.06, rootPos[2]], to: [pinPos[0], 0.06, pinPos[2]], active: false },
        trails: [
          { which: 'R', t0: 0.31, t1: 0.56, span: 0.25, fade: 0.26, power: 1.72, thread: true },
          { which: 'R', t0: 0.75, t1: 1.03, span: 0.28, fade: 0.28, power: 1.88, thread: true },
        ]
      };
    }
  },

  // ==================== #3: Space守备 · 侧喷矢量闪避 ====================
  {
    name: 'Space守备 · 侧喷矢量闪避',
    dur: 1.18,
    phases: [
      { len: 0.14, label: '沉身预燃侧喷', cls: 'bg-emerald-200/90' },
      { len: 0.42, label: '侧翼爆燃极速横移闪避', cls: 'bg-emerald-500/90' },
      { len: 0.62, label: '反侧点喷急刹归架', cls: 'bg-teal-700/90' },
    ],
    eval(t) {
      const kRootX = [
        { t: 0.00, v:  0.00, m:  0.0 },
        { t: 0.14, v: -0.06, m: -1.8 },
        { t: 0.34, v: -1.32, m: -7.2 },
        { t: 0.56, v: -1.90, m: -0.8 },
        { t: 0.66, v: -1.94, m:  0.4 }, // Slight realistic Newtonian brake overshoot
        { t: 0.78, v: -1.82, m:  1.4 },
        { t: 1.00, v: -0.58, m:  5.2 },
        { t: 1.18, v:  0.00, m:  0.0 },
      ];
      const kRootZ = [
        { t: 0.00, v: 0.00, m:  0.0 },
        { t: 0.14, v: 0.04, m:  0.6 },
        { t: 0.56, v: 0.38, m:  0.2 },
        { t: 0.78, v: 0.36, m: -0.4 },
        { t: 1.18, v: 0.00, m:  0.0 },
      ];
      const kRootY = [
        { t: 0.00, v: 0.00, m:  0.0 },
        { t: 0.14, v: 0.00, m:  0.4 },
        { t: 0.34, v: 0.08, m:  0.0 },
        { t: 0.56, v: 0.00, m: -0.2 },
        { t: 1.18, v: 0.00, m:  0.0 },
      ];
      const kYaw = [
        { t: 0.00, v: 0.00, m:  0.0 },
        { t: 0.14, v: 0.06, m:  0.8 },
        { t: 0.56, v: 0.42, m:  0.2 },
        { t: 0.78, v: 0.32, m: -0.8 },
        { t: 1.18, v: 0.00, m:  0.0 },
      ];
      // Spotting: head tracks dummy at [0, 0, 2.20] continuously throughout high-speed lateral evade!
      const kHeadYaw = [
        { t: 0.00, v: 0.00, m:  0.0 },
        { t: 0.14, v: 0.03, m:  1.0 },
        { t: 0.36, v: 0.58, m:  2.4 },
        { t: 0.62, v: 0.80, m:  0.0 },
        { t: 0.80, v: 0.76, m: -1.0 },
        { t: 1.18, v: 0.00, m:  0.0 },
      ];
      const kPitch = [
        { t: 0.00, v: 0.00, m:  0.0 },
        { t: 0.14, v: 0.22, m:  0.4 },
        { t: 0.52, v: 0.24, m: -0.2 },
        { t: 0.74, v: 0.08, m: -0.4 },
        { t: 1.18, v: 0.00, m:  0.0 },
      ];
      const kRoll = [
        { t: 0.00, v:  0.00, m:  0.0 },
        { t: 0.14, v: -0.16, m: -1.4 },
        { t: 0.34, v: -0.36, m:  0.0 },
        { t: 0.56, v: -0.06, m:  2.0 },
        { t: 0.68, v: +0.14, m:  0.0 }, // Counter-jet brake lean rebound!
        { t: 0.84, v:  0.02, m: -0.2 },
        { t: 1.18, v:  0.00, m:  0.0 },
      ];
      const kSquash = [
        { t: 0.00, v: 1.00, m:  0.0 },
        { t: 0.14, v: 0.82, m:  0.0 },
        { t: 0.56, v: 0.86, m:  0.4 },
        { t: 0.76, v: 0.96, m:  0.2 },
        { t: 1.18, v: 1.00, m:  0.0 },
      ];

      const rootPos = [evalHermite(kRootX, t), Math.max(0, evalHermite(kRootY, t)), evalHermite(kRootZ, t)];
      const yaw = evalHermite(kYaw, t), headYaw = evalHermite(kHeadYaw, t);
      const pitch = evalHermite(kPitch, t), roll = evalHermite(kRoll, t), squash = evalHermite(kSquash, t);
      const { rootM, bodyRenderM, headM } = makeBodyPose(rootPos, yaw, pitch, roll, squash, headYaw);

      let rL, lL, jetsR=[], jetsL=[], energyR=0.45, energyL=0.45, phase='';
      const rings=[], glints=[], spikes=[], streams=[], lances=[], dashScars=[];

      if (t < 0.14) {
        const u = evalHermite([{t:0,v:0,m:0},{t:0.14,v:1,m:0}], t);
        rL = blendPolar(DUAL_IDLE.rM, JET_STANCE_R, u, 0.08);
        lL = blendPolar(DUAL_IDLE.lM, JET_STANCE_L, u, 0.08);
        const pre = clamp01((t - 0.05) / 0.09);
        jetsR = [['sideL', pre * 1.10]]; jetsL = [['sideL', pre * 1.10]];
        energyR = energyL = 0.3 + 0.65 * pre;
        phase = 'Space守备 · 沉身竖刃预燃侧向微喷口';
      } else if (t < 0.56) {
        const k = clamp01((t - 0.14) / 0.42);
        rL = JET_STANCE_R; lL = JET_STANCE_L;
        const vx = Math.max(0, -evalHermiteDeriv(kRootX, t));
        const j = clamp01(vx / 4.2) * 2.15;
        jetsR = [['sideL', j], ['tail', j * 0.45]]; jetsL = [['sideL', j], ['tail', j * 0.45]];
        energyR = energyL = 0.65 + 0.35 * clamp01(j / 1.5);
        rings.push({ center: [-0.04, 0.78, 0.10], progress: k, maxR: 1.52, vertical: true, grand: true });
        streams.push({ fromX: 0.10, toX: -1.90, y: 0.76, z: 0.22, progress: k, lateral: true });
        dashScars.push({ from: [-0.04, 0.78, 0.10], to: [-1.90, 0.78, 0.38], progress: k });
        glints.push({ pos: [-0.04, 0.78, 0.10], size: (1 - k) * 0.84, rot: 0 });
        phase = 'Space矢量闪避 · 侧翼爆燃极速横移（留头死盯）！';
      } else if (t < 0.80) {
        const k = clamp01((t - 0.56) / 0.24);
        rL = JET_STANCE_R; lL = JET_STANCE_L;
        const br = Math.sin(clamp01(k / 0.88) * Math.PI);
        jetsR = [['sideR', br * 1.90]]; jetsL = [['sideR', br * 1.90]];
        energyR = energyL = 0.35 + 0.60 * br;
        rings.push({ center: [-1.92, 0.76, 0.38], progress: k, maxR: 1.00, vertical: true });
        glints.push({ pos: [-1.92, 0.76, 0.38], size: (1 - k) * 0.66, rot: k * 1.1 });
        phase = '反侧喷口点喷急刹 · 抵消惯性稳停！';
      } else {
        const u = evalHermite([{t:0.80,v:0,m:0},{t:1.18,v:1,m:0}], t);
        rL = blendPolar(JET_STANCE_R, DUAL_IDLE.rM, u, 0.08);
        lL = blendPolar(JET_STANCE_L, DUAL_IDLE.lM, u, 0.08);
        const vx = Math.max(0, evalHermiteDeriv(kRootX, t));
        const j = clamp01(vx / 4.5) * 1.20;
        if (j > 0.1) { jetsR = [['sideR', j]]; jetsL = [['sideR', j]]; }
        energyR = energyL = 0.12 + 0.25 * (1 - u);
        phase = '回架戒备 · 随时反击';
      }

      return { rootPos, bodyRenderM, headM, rM: m4Mul(rootM, rL), lM: m4Mul(rootM, lL), energyR, energyL, dummyPos: [0, 0, 2.20], jetsR, jetsL, phase, rings, glints, spikes, streams, lances, dashScars, tether: null, limitRing: null, trails: [] };
    }
  },

  // ==================== #4: E终结技 · 苍穹矢量双向对穿（中距甩掷 · 双向对穿 · 副剑独立拔土蓄势165°月牙横斩 · 双刃制动接剑） ====================
  {
    name: 'E终结技 · 苍穹矢量双向对穿',
    dur: 1.94,
    phases: [
      { len: 0.40, label: '中距甩掷副剑离手升空 · 主剑水平架刺锁心', cls: 'bg-emerald-300/90' },
      { len: 0.34, label: '地面正刺 × 苍穹背刺 同瞬双向对穿贯地！', cls: 'bg-emerald-500' },
      { len: 0.44, label: '主剑返喷急停 · 副剑拔土横架蓄刃亮锋！', cls: 'bg-teal-400/90' },
      { len: 0.34, label: '副剑独立推进 165° 大月牙横斩劈飞敌人！', cls: 'bg-emerald-400' },
      { len: 0.42, label: '斩毕直飞撞手 · 双刃逆推齐喷制动定格！', cls: 'bg-teal-700/90' },
    ],
    eval(t) {
      // CLEAR, READABLE 1.0x COMBAT PACING (1.94s total — NO blurred mush!):
      // - Target impact effects for the pierces and crescent are emitted by combat resolution.
      // - 0.86..1.04s: `L: brake` pops sword cleanly out of floor & rolls horizontal at chest height (y=0.96m) on enemy's right flank.
      // - 1.04..1.18s (140ms CLEAR ANTICIPATION BEAT): Sword holds crisp horizontal chamber (`-126°`), inward focus ring + bright blade-edge glint + spine pre-burn!
      //   At 1.0x normal speed the player IMMEDIATELY reads: "the off-hand sword just locked in to slash!"
      // - 1.18..1.40s (220ms STANDALONE 165° WIDE HORIZONTAL CRESCENT SLASH): `spine2 + spine1` -> `spine1` rips a huge 165° horizontal emerald crescent
      //   right across the enemy's chest (`t=1.28s`), paired with a matching HORIZONTAL shockwave ring (`normal:[0,1,0]`) + wide trail (`power:2.35`)!
      // - 1.40..1.52s: Crisp straight `L: tail` surge into outstretched left hand -> `1.52..1.70s` catch recoil + DUAL `R:brake + L:brake` stop -> `1.70..1.94s` turn & guard!
      const enemyPos0 = [0.00, 0, 2.20];
      const ENEMY_C = [0.00, 0.92, 2.20];
      const LINE_X = 0.30;
      const Y_CM = 0.30;

      const pitchTipUp  = (phi, yawY = 0) => [ Math.sin(yawY)*Math.cos(phi), Math.sin(phi),  Math.cos(yawY)*Math.cos(phi)];
      const pitchEdgeUp = (phi, yawY = 0) => [-Math.sin(yawY)*Math.sin(phi), Math.cos(phi), -Math.cos(yawY)*Math.sin(phi)];
      const makePitchSwordUpM = (pos, phi, yawY = 0) => {
        const s = Math.sin(phi), c = Math.cos(phi), cy = Math.cos(yawY), sy = Math.sin(yawY);
        return quatToM4(basisToQuat([-sy*s, c, -cy*s], [sy*c, s, cy*c], [cy, 0, -sy]), pos);
      };
      const makePitchSwordUpFromCM = (cmPos, phi, yawY = 0) => {
        const td = pitchTipUp(phi, yawY);
        return makePitchSwordUpM(V3.sub(cmPos, V3.scale(td, Y_CM)), phi, yawY);
      };

      const REL_HILT = [0.58, 1.32, 0.44];
      const APEX_POS = [0.00, 2.68, 3.62];
      const DIVE_DIR = V3.norm(V3.sub(ENEMY_C, APEX_POS));
      const DIVE_PHI = Math.atan2(DIVE_DIR[1], DIVE_DIR[2]) + Math.PI * 2;
      const EJ_DIR   = V3.scale(DIVE_DIR, -1);
      const APEX_CM  = V3.add(APEX_POS, V3.scale(DIVE_DIR, Y_CM));

      const CLIMB_CM0 = V3.add(REL_HILT, V3.scale(V3.norm(V3.sub(APEX_CM, REL_HILT)), Y_CM));
      const CLIMB_VEC = V3.sub(APEX_CM, CLIMB_CM0);
      const CLIMB_DIST = Math.hypot(...CLIMB_VEC);
      const CLIMB_DIR = V3.scale(CLIMB_VEC, 1 / CLIMB_DIST);
      const CLIMB_YAW = Math.atan2(CLIMB_DIR[0], CLIMB_DIR[2]);
      const CLIMB_PHI = Math.atan2(CLIMB_DIR[1], Math.hypot(CLIMB_DIR[0], CLIMB_DIR[2]));

      const pinHiltY = -0.05 - 0.865 * DIVE_DIR[1];
      const sPin = (pinHiltY - ENEMY_C[1]) / DIVE_DIR[1];
      const FLOOR_PIN = V3.add(ENEMY_C, V3.scale(DIVE_DIR, sPin));
      const pinW = makePitchSwordUpM(FLOOR_PIN, DIVE_PHI, 0);
      const pinCM0 = V3.add(FLOOR_PIN, V3.scale(DIVE_DIR, Y_CM));

      const STOP_Z = 3.2272;
      const RECOIL_DIST = 0.288;
      const FINAL_Z = STOP_Z + RECOIL_DIST;
      const EN_END = [-0.88, 0, 1.96]; // Blasted cleanly left-back by the wide horizontal crescent slash at t=1.28s!
      const END_YAW = Math.atan2(EN_END[0] - LINE_X, EN_END[2] - FINAL_Z);

      let rootZ;
      if (t < 0.16) {
        rootZ = evalHermite([{t:0.00,v:-0.20,m:0.0},{t:0.16,v:-0.08,m:0.0}], t);
      } else if (t < 0.40) {
        rootZ = evalHermite([{t:0.16,v:-0.08,m:0.0},{t:0.40,v:-0.20,m:0.0}], t);
      } else if (t < 0.68) {
        const dt = t - 0.40;
        rootZ = -0.20 + 0.5 * 36.0 * dt * dt;
      } else if (t < 0.72) {
        rootZ = 1.2112 + 10.08 * (t - 0.68);
      } else if (t < 1.04) {
        const dt = t - 0.72;
        rootZ = 1.6144 + 10.08 * dt - 0.5 * 31.5 * dt * dt;
      } else if (t < 1.52) {
        rootZ = STOP_Z;
      } else if (t < 1.70) {
        // Real catch momentum recoil skid (1.52..1.70s) braked by DUAL `R:brake + L:brake`!
        const dt = t - 1.52;
        rootZ = STOP_Z + 3.2 * dt - 0.5 * (3.2 / 0.18) * dt * dt;
      } else {
        rootZ = FINAL_Z;
      }
      const rootPos = [LINE_X, 0, rootZ];

      const kYaw = [
        { t: 0.00, v:  0.00, m:  0.0 },
        { t: 0.07, v: +0.34, m:  0.0 },
        { t: 0.16, v: -0.22, m: -2.6 },
        { t: 0.36, v:  0.00, m:  0.0 },
        { t: 1.04, v:  0.00, m:  0.0 },
        { t: 1.52, v: +0.18, m:  0.0 },
        { t: 1.70, v: +0.04, m: -0.6 },
        { t: 1.84, v:  0.00, m:  0.0 },
        { t: 1.94, v:  0.00, m:  0.0 },
      ];
      const kHeadYaw = [
        { t: 0.00, v: -0.10, m:  0.0 },
        { t: 0.07, v: +0.16, m:  0.0 },
        { t: 0.16, v: -0.14, m:  0.0 },
        { t: 0.36, v: -0.06, m:  0.0 },
        { t: 1.04, v: -0.10, m:  0.0 },
        { t: 1.52, v: +0.34, m:  0.0 },
        { t: 1.70, v: +0.06, m: -0.8 },
        { t: 1.84, v:  0.00, m:  0.0 },
        { t: 1.94, v:  0.00, m:  0.0 },
      ];
      const kPitch = [
        { t: 0.00, v:  0.00, m:  0.0 },
        { t: 0.07, v: -0.14, m:  0.0 },
        { t: 0.16, v:  0.20, m:  1.0 },
        { t: 0.40, v:  0.34, m:  0.0 },
        { t: 0.72, v:  0.32, m: -1.8 },
        { t: 0.90, v: -0.20, m:  0.0 },
        { t: 1.18, v:  0.06, m:  0.0 },
        { t: 1.52, v:  0.08, m:  0.0 },
        { t: 1.60, v: -0.22, m:  0.0 },
        { t: 1.80, v:  0.00, m:  0.0 },
        { t: 1.94, v:  0.00, m:  0.0 },
      ];
      const kRoll = [
        { t: 0.00, v:  0.00, m:  0.0 },
        { t: 0.07, v: +0.12, m:  0.0 },
        { t: 0.16, v: -0.12, m:  0.0 },
        { t: 0.40, v: -0.06, m:  0.0 },
        { t: 1.04, v:  0.00, m:  0.0 },
        { t: 1.52, v: +0.12, m:  0.0 },
        { t: 1.62, v: -0.08, m:  0.0 },
        { t: 1.80, v:  0.00, m:  0.0 },
        { t: 1.94, v:  0.00, m:  0.0 },
      ];
      const kSquash = [
        { t: 0.00, v: 1.00, m:  0.0 },
        { t: 0.07, v: 1.04, m:  0.0 },
        { t: 0.40, v: 0.78, m:  0.0 },
        { t: 0.68, v: 0.84, m:  0.0 },
        { t: 0.90, v: 0.80, m:  0.0 },
        { t: 1.20, v: 0.92, m:  0.0 },
        { t: 1.52, v: 0.92, m:  0.0 },
        { t: 1.60, v: 0.78, m:  0.0 },
        { t: 1.80, v: 1.00, m:  0.0 },
        { t: 1.94, v: 1.00, m:  0.0 },
      ];

      const yaw = evalHermite(kYaw, t), headYaw = evalHermite(kHeadYaw, t);
      const pitch = evalHermite(kPitch, t), roll = evalHermite(kRoll, t), squash = evalHermite(kSquash, t);
      const { rootM, bodyRenderM, headM } = makeBodyPose(rootPos, yaw, pitch, roll, squash, headYaw);

      const thrustR_loc = makeSwordM([-0.30, 0.92, +0.44], [0.00, 0.00, 1.00], [0.85, 0.52, 0.00]);
      const braceR_loc  = makeSwordM([-0.46, 0.82, +0.34], [0.00, 0.00, 1.00], [0.85, 0.52, 0.00]);
      const braceL_loc  = makeSwordM([+0.46, 0.84, +0.32], [0.00, 0.00, 1.00], [-0.85, 0.52, 0.00]);

      let rM, lM, jetsR=[], jetsL=[], tether=null, dummyPos=[...enemyPos0], energyR=0.80, energyL=0.90, phase='';
      const rings=[], glints=[], spikes=[], streams=[], lances=[], dashScars=[];

      // Right main blade: strictly RIGHT hand on every frame!
      if (t < 0.34) {
        const u = easeInOut(t / 0.34);
        rM = m4Mul(rootM, blendPolar(DUAL_IDLE.rM, thrustR_loc, u, 0.06));
      } else if (t < 1.04) {
        rM = m4Mul(rootM, thrustR_loc);
      } else if (t < 1.24) {
        const u = easeInOut((t - 1.04) / 0.20);
        rM = m4Mul(rootM, blendLinear(thrustR_loc, braceR_loc, u));
      } else if (t < 1.70) {
        rM = m4Mul(rootM, braceR_loc);
      } else if (t < 1.88) {
        const u = easeInOut((t - 1.70) / 0.18);
        rM = m4Mul(rootM, blendPolar(braceR_loc, DUAL_IDLE.rM, u, 0.08));
      } else {
        rM = m4Mul(rootM, DUAL_IDLE.rM);
      }

      // Left off-hand blade kinematics:
      const V_THROW = 11.5;
      const vPeakClimb = (CLIMB_DIST - 0.06 * V_THROW) / 0.12;
      const aClimbAcc = (vPeakClimb - V_THROW) / 0.12;
      const aClimbDec = -vPeakClimb / 0.12;
      const dClimbAcc = 0.5 * (V_THROW + vPeakClimb) * 0.12;

      const cockHilt = [0.78, 1.24, -0.44];
      const cockM = makePitchSwordUpM(cockHilt, CLIMB_PHI + 0.72, CLIMB_YAW + 0.24);
      const cockCM = xformPt(cockM, [0, Y_CM, 0]);
      const vThrowVec = V3.scale(CLIMB_DIR, V_THROW);
      const kThX = [{t:0.07, v:cockCM[0], m:0.0}, {t:0.16, v:CLIMB_CM0[0], m:vThrowVec[0]}];
      const kThY = [{t:0.07, v:cockCM[1], m:2.4}, {t:0.16, v:CLIMB_CM0[1], m:vThrowVec[1]}];
      const kThZ = [{t:0.07, v:cockCM[2], m:0.0}, {t:0.16, v:CLIMB_CM0[2], m:vThrowVec[2]}];

      const A_EJ = 38.0, EJ_DUR = 0.10;
      const cm096 = V3.add(pinCM0, V3.scale(EJ_DIR, 0.5 * A_EJ * EJ_DUR * EJ_DUR));

      const catchRootM = m4Mul(m4Trans(LINE_X, 0, STOP_Z), m4RotY(+0.18));
      const catchSnapM = m4Mul(catchRootM, braceL_loc);
      const catchHandP = [catchSnapM[12], catchSnapM[13], catchSnapM[14]];

      // STANDALONE, CRYSTAL-CLEAR 165° HORIZONTAL CRESCENT SLASH (`月牙横斩`, 1.18..1.40s):
      // - 0.86..0.96s: `L: brake` pops sword cleanly out of soil.
      // - 0.96..1.06s: `L: sideL + guardDown` lays sword horizontal at chest height (y=0.96m) on enemy's right flank.
      // - 1.06..1.18s (120ms UNMISTAKABLE ANTICIPATION): Blade locks in horizontal chamber (`-126°`), edge glint + inward focus ring + spine pre-burn!
      // - 1.18..1.40s (220ms WIDE 165° CRESCENT SLASH): Sweeps from -126° -> +39° right across enemy's chest (`t=1.28s`) with a huge, crisp emerald crescent trail & horizontal shockwave!
      const makeHorizSlashFromCM = (cmPos, alpha) => {
        const td = V3.norm([Math.sin(alpha), 0.08 * Math.sin(alpha + 0.6), Math.cos(alpha)]);
        const ed = V3.norm([Math.cos(alpha), 0.08 * Math.cos(alpha + 0.6), -Math.sin(alpha)]);
        return makeSwordM(V3.sub(cmPos, V3.scale(td, Y_CM)), td, ed);
      };
      const ALPHA_CH = -2.20; // -126°: initial horizontal chamber
      const ALPHA_S0 = -2.26; // -129°: coiled chamber apex -> exact C0 start of slash!
      const ALPHA_S1 = +0.58; //  +33°: full 162° wide horizontal crescent cleave!
      const cmChamber = [+0.20, 0.96, 1.98];
      const cmHold    = [+0.16, 0.96, 1.92];
      const slashStartM = makeHorizSlashFromCM(cmChamber, ALPHA_CH);
      const evalCrescentSlash = (uTarget) => {
        const u = clamp01(uTarget);
        // Fast whip slicing dead-center through enemy chest `[0, 0.96, 2.26]` at u=0.45 (t=1.28s), then `spine1` brakes ω->0!
        const alpha = evalHermite([{t:0.0, v:ALPHA_S0, m:1.6}, {t:0.45, v:-0.95, m:5.8}, {t:1.0, v:ALPHA_S1, m:0.0}], u);
        const cm = [
          lerp(cmHold[0], 0.42, u) + 0.04 * Math.sin(u * Math.PI),
          lerp(0.96, 0.94, u),
          lerp(cmHold[2], 2.66, u * (0.42 + 0.58 * u))
        ];
        return { cm, alpha };
      };
      const slashExit = evalCrescentSlash(1.0);
      const slashExitM = makeHorizSlashFromCM(slashExit.cm, slashExit.alpha);
      const slashExitHilt = [slashExitM[12], slashExitM[13], slashExitM[14]];
      const catchHiltP    = [catchSnapM[12], catchSnapM[13], catchSnapM[14]];
      const kRecX = [{t:1.40, v:slashExitHilt[0], m:1.6}, {t:1.52, v:catchHiltP[0], m:0.0}];
      const kRecY = [{t:1.40, v:slashExitHilt[1], m:0.0}, {t:1.52, v:catchHiltP[1], m:0.0}];
      const kRecZ = [{t:1.40, v:slashExitHilt[2], m:5.2}, {t:1.52, v:catchHiltP[2], m:3.2}];

      if (t < 0.07) {
        const u = easeInOut(t / 0.07);
        lM = blendLinear(m4Mul(rootM, DUAL_IDLE.lM), cockM, u);
      } else if (t < 0.16) {
        const u = easeInOut((t - 0.07) / 0.09);
        const cm = [evalHermite(kThX, t), evalHermite(kThY, t), evalHermite(kThZ, t)];
        lM = makePitchSwordUpFromCM(cm, lerp(CLIMB_PHI + 0.72, CLIMB_PHI, u), lerp(CLIMB_YAW + 0.24, CLIMB_YAW, u));
      } else if (t < 0.28) {
        const dt = t - 0.16;
        const dist = V_THROW * dt + 0.5 * aClimbAcc * dt * dt;
        lM = makePitchSwordUpFromCM(V3.add(CLIMB_CM0, V3.scale(CLIMB_DIR, dist)), CLIMB_PHI, CLIMB_YAW);
      } else if (t < 0.40) {
        const dt = t - 0.28;
        const dist = dClimbAcc + vPeakClimb * dt + 0.5 * aClimbDec * dt * dt;
        lM = makePitchSwordUpFromCM(V3.add(CLIMB_CM0, V3.scale(CLIMB_DIR, dist)), CLIMB_PHI, CLIMB_YAW);
      } else if (t < 0.50) {
        const dt = t - 0.45;
        const dy = 0.5 * 9.8 * (0.05 * 0.05 - dt * dt);
        const uFlip = easeInOut(clamp01((t - 0.40) / 0.085));
        lM = makePitchSwordUpFromCM([APEX_CM[0], APEX_CM[1] + dy, APEX_CM[2]], lerp(CLIMB_PHI, DIVE_PHI, uFlip), lerp(CLIMB_YAW, 0, uFlip));
      } else if (t < 0.74) {
        const u = (t - 0.50) / 0.24;
        const s = 0.06 * u + 0.94 * u * u;
        lM = makePitchSwordUpFromCM(V3.lerp(APEX_CM, pinCM0, s), DIVE_PHI, 0);
      } else if (t < 0.86) {
        lM = pinW;
      } else if (t < 0.96) {
        const dt = t - 0.86;
        const cm = V3.add(pinCM0, V3.scale(EJ_DIR, 0.5 * A_EJ * dt * dt));
        lM = makePitchSwordUpFromCM(cm, DIVE_PHI, 0);
      } else if (t < 1.06) {
        const u = easeInOut((t - 0.96) / 0.10);
        lM = blendLinear(makePitchSwordUpFromCM(cm096, DIVE_PHI, 0), slashStartM, u);
      } else if (t < 1.18) {
        // 120ms CLEAR CHAMBER ANTICIPATION HOLD (exact C0 continuity at 1.06s & 1.18s, pulls tightly into coiled apex!)
        const u = easeOut((t - 1.06) / 0.12);
        lM = makeHorizSlashFromCM(V3.lerp(cmChamber, cmHold, u), lerp(ALPHA_CH, ALPHA_S0, u));
      } else if (t < 1.40) {
        // 220ms STANDALONE WIDE 165° HORIZONTAL CRESCENT SLASH (`月牙横斩`)!
        const st = evalCrescentSlash((t - 1.18) / 0.22);
        lM = makeHorizSlashFromCM(st.cm, st.alpha);
      } else if (t < 1.52) {
        const u = easeInOut((t - 1.40) / 0.12);
        lM = quatToM4(
          quatSlerp(m4ToQuat(slashExitM), m4ToQuat(catchSnapM), u),
          [evalHermite(kRecX, t), evalHermite(kRecY, t), evalHermite(kRecZ, t)]
        );
      } else if (t < 1.70) {
        lM = m4Mul(rootM, braceL_loc);
      } else if (t < 1.88) {
        const u = easeInOut((t - 1.70) / 0.18);
        lM = m4Mul(rootM, blendPolar(braceL_loc, DUAL_IDLE.lM, u, 0.08));
      } else {
        lM = m4Mul(rootM, DUAL_IDLE.lM);
      }

      // Enemy reactions: 0.68s Bi-Directional Pierce -> 1.28s STANDALONE 165° Horizontal Crescent Slash blasts enemy away!
      if (t < 0.68) {
        dummyPos = [0, 0, 2.20];
      } else if (t < 1.28) {
        const h2 = clamp01((t - 0.68) / 0.18);
        dummyPos = [0, 0, lerp(2.20, 2.26, Math.sin(h2 * Math.PI * 0.5))];
      } else {
        const h3 = clamp01((t - 1.28) / 0.34);
        dummyPos = [lerp(0, EN_END[0], easeOut(h3)), 0, lerp(2.26, EN_END[2], easeOut(h3))];
      }

      // 100% CLEAN, SEPARATED VFX & THRUSTER SCHEDULE:
      if (t < 0.40) {
        jetsR = [];
        if (t < 0.16) jetsL = [];
        else if (t < 0.28) jetsL = [['tail', 2.20]];
        else jetsL = [['brake', 1.95]];
        energyR = 0.85; energyL = t >= 0.16 ? 1.0 : 0.70;
        phase = t < 0.16
          ? 'E终结Ⅰ · 中距原地甩臂猛掷副剑 · 主剑收腰水平架刺！'
          : (t < 0.28 ? 'E终结Ⅰ · 副剑离手凌空点火尾喷升空 · 主剑锁死敌心！' : 'E终结Ⅰ · 副剑前口反喷登顶 · 贴地正刺蓄势待发！');
      } else if (t < 0.72) {
        jetsR = t < 0.68 ? [['tail', 2.35]] : [];
        if (t < 0.70) {
          lances.push({ origin: xformPt(rM, [0, -0.05, 0]), dir: xformDir(rM, [0, 1, 0]), len: 1.15, progress: clamp01((t - 0.40) / 0.08), decay: clamp01((t - 0.66) / 0.04) });
        }
        if (t < 0.62) rings.push({ center: [0, 0.92, 0.10], progress: clamp01((t - 0.40) / 0.22), maxR: 1.24, normal: [0, 0, 1], grand: true });
        if (t < 0.485) {
          const rc = Math.sin(clamp01((t - 0.40) / 0.085) * Math.PI);
          jetsL = [['brake', 1.10 * rc], ['guardDown', 1.10 * rc]];
          tether = { from: ENEMY_C, to: APEX_POS, active: true };
          rings.push({ center: APEX_POS, progress: clamp01((t - 0.40) / 0.10), maxR: 1.15, normal: DIVE_DIR, inward: true });
          glints.push({ pos: APEX_POS, size: rc * 1.08, rot: (t - 0.40) * 16 });
        } else if (t < 0.50) {
          jetsL = [];
          tether = { from: ENEMY_C, to: APEX_POS, active: true };
        } else {
          jetsL = [['tail', 2.45]];
          lances.push({ origin: xformPt(lM, [0, -0.05, 0]), dir: xformDir(lM, [0, 1, 0]), len: 1.12, progress: clamp01((t - 0.50) / 0.06), decay: clamp01((t - 0.70) / 0.04) });
          rings.push({ center: APEX_POS, progress: clamp01((t - 0.50) / 0.22), maxR: 1.28, normal: DIVE_DIR, grand: true });
        }
        energyR = energyL = 1.0;
        phase = t < 0.68
          ? 'E终结Ⅱ · 地面主剑尾喷贴地正刺 × 苍穹副剑俯冲背刺 双向合击！'
          : 'E终结Ⅱ · 0.68s 天地双向十字对穿敌心！';
      } else if (t < 1.52) {
        jetsR = t < 1.04 ? [['brake', 1.90]] : [];
        if (t < 0.74) {
          jetsL = [['tail', 2.45]];
        } else if (t >= 0.86 && t < 0.96) {
          jetsL = [['brake', 1.70]];
          rings.push({ center: [FLOOR_PIN[0], 0.06, FLOOR_PIN[2]], progress: clamp01((t - 0.86) / 0.16), maxR: 1.05 });
        } else if (t >= 0.96 && t < 1.06) {
          const rc = Math.sin(clamp01((t - 0.96) / 0.10) * Math.PI);
          jetsL = [['sideL', 1.15 * rc], ['guardDown', 0.95 * rc]];
        } else if (t >= 1.06 && t < 1.18) {
          // CLEAR CHAMBER ANTICIPATION VFX: glowing blade glint + horizontal inward focus ring + brief pre-ignition flash!
          const cu = clamp01((t - 1.06) / 0.12);
          const pre = clamp01((t - 1.13) / 0.05);
          jetsL = pre > 0 ? [['spine2', 0.90 * pre], ['spine1', 0.50 * pre]] : [];
          const bladeMid = xformPt(lM, [0, 0.48, 0]);
          rings.push({ center: bladeMid, progress: cu, maxR: 0.90, normal: [0, 1, 0], inward: true });
          glints.push({ pos: xformPt(lM, [0.05, 0.65, 0]), size: Math.sin(cu * Math.PI) * 0.48, rot: cu * 2.2 });
        } else if (t >= 1.18 && t < 1.30) {
          jetsL = [['spine2', 2.65], ['spine1', 1.65]]; // Full-power crescent acceleration!
        } else if (t >= 1.30 && t < 1.40) {
          jetsL = [['spine1', 2.30]]; // `spine2` OFF, `spine1` brakes ω -> 0!
        } else if (t >= 1.40) {
          jetsL = [['tail', 2.40]]; // Straight rocket surge into left hand!
        } else {
          jetsL = [];
        }
        if (t >= 0.74 && t < 0.92) {
          rings.push({ center: [FLOOR_PIN[0], 0.06, FLOOR_PIN[2]], progress: clamp01((t - 0.74) / 0.18), maxR: 1.15, grand: true });
        }
        energyR = t < 1.04 ? 0.95 : 0.70;
        energyL = 1.00;
        phase = t < 1.06
          ? 'E终结Ⅲ · 主剑原位返喷急停 · 陨剑朝地爆喷拔土横架！'
          : (t < 1.18 ? 'E终结Ⅲ · 副剑胸高横架蓄能亮刃！' : (t < 1.40 ? 'E终结Ⅳ · 副剑独立背喷 162° 大月牙横斩劈飞敌人！' : 'E终结Ⅳ · 斩毕尾喷直扑左手！'));
      } else {
        const bk = t < 1.70 ? Math.max(0.75, 2.05 * (1 - (t - 1.52) / 0.18)) : 0;
        jetsR = bk > 0 ? [['brake', bk]] : [];
        jetsL = bk > 0 ? [['brake', bk]] : [];
        // Clean catch recoil air-rings (NO blinding white star glint sticker!)
        if (t < 1.74) {
          const ck = clamp01((t - 1.52) / 0.22);
          rings.push({ center: [LINE_X, 0.06, STOP_Z + 0.16], progress: ck, maxR: 1.08 });
          rings.push({ center: catchHandP, progress: ck, maxR: 0.62, normal: [0, 0, 1] });
        }
        energyR = energyL = t < 1.70 ? 1.00 : 0.25;
        phase = t < 1.70 ? 'E终结Ⅴ · 凌空硬接高速副剑受冲滑步 · 双刃逆推齐喷制动！' : '苍穹对穿终结 · 卸力稳立双持定格！';
      }

      return {
        rootPos, bodyRenderM, headM, rM, lM, energyR, energyL, dummyPos, jetsR, jetsL, phase, rings, glints, spikes, streams, lances, dashScars, tether, limitRing: null,
        trails: [
          { which: 'L', t0: 1.180, t1: 1.405, span: 0.22, fade: 0.36, power: 2.35, thread: false },
        ]
      };
    }
  },
];

export { MOVES as clips };
