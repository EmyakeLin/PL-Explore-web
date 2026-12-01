// Authored rigid transforms, swing planes and cubic Hermite tracks from the vector-duals previews.
const V3 = {
  add: (a, b) => [a[0]+b[0], a[1]+b[1], a[2]+b[2]],
  sub: (a, b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]],
  scale: (a, s) => [a[0]*s, a[1]*s, a[2]*s],
  lerp: (a, b, t) => [a[0]+(b[0]-a[0])*t, a[1]+(b[1]-a[1])*t, a[2]+(b[2]-a[2])*t],
  cross: (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]],
  dot: (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2],
  norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0]/l, a[1]/l, a[2]/l]; }
};
function m4Id() { return new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]); }
function m4Mul(a, b) {
  const o = new Float32Array(16);
  for (let c=0;c<4;c++) for (let r=0;r<4;r++) o[c*4+r]=a[r]*b[c*4]+a[4+r]*b[c*4+1]+a[8+r]*b[c*4+2]+a[12+r]*b[c*4+3];
  return o;
}
function m4Trans(x,y,z) { const m=m4Id(); m[12]=x; m[13]=y; m[14]=z; return m; }
function m4Scale(x,y,z) { const m=m4Id(); m[0]=x; m[5]=y; m[10]=z; return m; }
function m4RotX(a) { const c=Math.cos(a),s=Math.sin(a),m=m4Id(); m[5]=c;m[6]=s;m[9]=-s;m[10]=c; return m; }
function m4RotY(a) { const c=Math.cos(a),s=Math.sin(a),m=m4Id(); m[0]=c;m[2]=-s;m[8]=s;m[10]=c; return m; }
function m4RotZ(a) { const c=Math.cos(a),s=Math.sin(a),m=m4Id(); m[0]=c;m[1]=s;m[4]=-s;m[5]=c; return m; }

function xformPt(m, p) { return [m[0]*p[0]+m[4]*p[1]+m[8]*p[2]+m[12], m[1]*p[0]+m[5]*p[1]+m[9]*p[2]+m[13], m[2]*p[0]+m[6]*p[1]+m[10]*p[2]+m[14]]; }
function xformDir(m, p) { return V3.norm([m[0]*p[0]+m[4]*p[1]+m[8]*p[2], m[1]*p[0]+m[5]*p[1]+m[9]*p[2], m[2]*p[0]+m[6]*p[1]+m[10]*p[2]]); }
function basisToQuat(X, Y, Z) {
  const m00=X[0], m10=X[1], m20=X[2], m01=Y[0], m11=Y[1], m21=Y[2], m02=Z[0], m12=Z[1], m22=Z[2];
  const tr = m00 + m11 + m22; let x, y, z, w;
  if (tr > 0) { const s = Math.sqrt(tr+1)*2; w=0.25*s; x=(m21-m12)/s; y=(m02-m20)/s; z=(m10-m01)/s; }
  else if (m00 > m11 && m00 > m22) { const s = Math.sqrt(Math.max(0,1+m00-m11-m22))*2; w=(m21-m12)/s; x=0.25*s; y=(m01+m10)/s; z=(m02+m20)/s; }
  else if (m11 > m22) { const s = Math.sqrt(Math.max(0,1+m11-m00-m22))*2; w=(m02-m20)/s; x=(m01+m10)/s; y=0.25*s; z=(m12+m21)/s; }
  else { const s = Math.sqrt(Math.max(0,1+m22-m00-m11))*2; w=(m10-m01)/s; x=(m02+m20)/s; y=(m12+m21)/s; z=0.25*s; }
  const l = Math.hypot(x, y, z, w) || 1; return [x/l, y/l, z/l, w/l];
}
function m4ToQuat(m) { return basisToQuat(V3.norm([m[0],m[1],m[2]]), V3.norm([m[4],m[5],m[6]]), V3.norm([m[8],m[9],m[10]])); }
function quatSlerp(a, b, t) {
  let bx=b[0], by=b[1], bz=b[2], bw=b[3], cos = a[0]*bx + a[1]*by + a[2]*bz + a[3]*bw;
  if (cos < 0) { cos = -cos; bx=-bx; by=-by; bz=-bz; bw=-bw; }
  let s0, s1;
  if (1 - cos > 1e-4) { const om = Math.acos(Math.min(1, cos)), so = Math.sin(om); s0 = Math.sin((1-t)*om)/so; s1 = Math.sin(t*om)/so; }
  else { s0 = 1-t; s1 = t; }
  const q = [s0*a[0]+s1*bx, s0*a[1]+s1*by, s0*a[2]+s1*bz, s0*a[3]+s1*bw], l = Math.hypot(...q) || 1;
  return [q[0]/l, q[1]/l, q[2]/l, q[3]/l];
}
function quatToM4(q, pos=[0,0,0]) {
  const [x,y,z,w] = q, xx=x*x, yy=y*y, zz=z*z, xy=x*y, xz=x*z, yz=y*z, wx=w*x, wy=w*y, wz=w*z;
  return new Float32Array([1-2*(yy+zz),2*(xy+wz),2*(xz-wy),0, 2*(xy-wz),1-2*(xx+zz),2*(yz+wx),0, 2*(xz+wy),2*(yz-wx),1-2*(xx+yy),0, pos[0],pos[1],pos[2],1]);
}
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const lerp = (a, b, t) => a + (b - a) * t;
const easeOut = (t) => { t = clamp01(t); return 1 - Math.pow(1 - t, 3); };
const easeIn = (t) => { t = clamp01(t); return t * t * t; };
const easeInOut = (t) => { t = clamp01(t); return t < 0.5 ? 4*t*t*t : 1 - Math.pow(-2*t+2, 3)/2; };
const easeWindup = (t) => 1 - Math.pow(1 - clamp01(t), 2.3);
const easeSlashWhip = (t) => {
  const u = clamp01(t);
  return u < 0.10 ? 0.26*Math.pow(u/0.10, 1.8) : 0.26 + 0.74*(1 - Math.pow(Math.max(0, 1-(u-0.10)/0.90), 3.6));
};
// C1-continuous Cubic Hermite Keyframe Track evaluator: keys = [{ t, v, m }] (optional mIn/mOut for intentional impact stops)
function evalHermite(keys, t) {
  if (t <= keys[0].t) return keys[0].v;
  const last = keys[keys.length - 1];
  if (t >= last.t) return last.v;
  let i = 0;
  while (i < keys.length - 2 && t >= keys[i + 1].t) i++;
  const k0 = keys[i], k1 = keys[i + 1], dt = k1.t - k0.t, u = (t - k0.t) / dt;
  const u2 = u * u, u3 = u2 * u;
  const m0 = (k0.mOut !== undefined ? k0.mOut : (k0.m || 0)) * dt;
  const m1 = (k1.mIn  !== undefined ? k1.mIn  : (k1.m || 0)) * dt;
  return (2*u3 - 3*u2 + 1)*k0.v + (u3 - 2*u2 + u)*m0 + (-2*u3 + 3*u2)*k1.v + (u3 - u2)*m1;
}

function evalSwingPlane(cfg, angle, wristOff = 0, coneTilt = 0) {
  let P = m4Mul(m4RotX(cfg.pitch || 0), m4RotZ(cfg.roll || 0));
  if (cfg.yaw) P = m4Mul(m4RotY(cfg.yaw), P);
  const uRight = xformDir(P, [-1,0,0]), uFwd = xformDir(P, [0,0,1]), uNorm = xformDir(P, [0,1,0]);
  const handPos = V3.add(cfg.center, V3.add(V3.scale(uRight, Math.sin(-angle)*cfg.handR), V3.scale(uFwd, Math.cos(angle)*cfg.handR)));
  const ba = angle + wristOff;
  let tipDir = V3.add(V3.scale(uRight, Math.sin(-ba)), V3.scale(uFwd, Math.cos(ba)));
  if (coneTilt !== 0) tipDir = V3.norm(V3.add(tipDir, V3.scale(uNorm, coneTilt))); else tipDir = V3.norm(tipDir);
  const es = cfg.edgeSign || 1;
  let cutDir = V3.add(V3.scale(uRight, -Math.cos(ba)*es), V3.scale(uFwd, -Math.sin(ba)*es));
  cutDir = V3.norm(V3.sub(cutDir, V3.scale(tipDir, V3.dot(cutDir, tipDir))));
  return quatToM4(basisToQuat(cutDir, tipDir, V3.norm(V3.cross(cutDir, tipDir))), handPos);
}
function blendPolar(mA, mB, t, outBoost = 0.15) {
  const u = clamp01(t), pA = [mA[12],mA[13],mA[14]], pB = [mB[12],mB[13],mB[14]];
  const a0 = Math.atan2(pA[0], pA[2]), a1 = Math.atan2(pB[0], pB[2]);
  let da = a1 - a0; if (da > Math.PI) da -= Math.PI*2; if (da < -Math.PI) da += Math.PI*2;
  if (Math.abs(da) > 1.55 && Math.cos(a0 + da*0.5) < 0) da = da > 0 ? da - Math.PI*2 : da + Math.PI*2;
  const a = a0 + da*u, r = lerp(Math.hypot(pA[0],pA[2]), Math.hypot(pB[0],pB[2]), u) + outBoost*Math.sin(u*Math.PI);
  const y = lerp(pA[1], pB[1], u) + (Math.abs(da) > 1.4 ? 0.08 : 0.02)*Math.sin(u*Math.PI);
  return quatToM4(quatSlerp(m4ToQuat(mA), m4ToQuat(mB), u), [Math.sin(a)*r, y, Math.cos(a)*r]);
}
function blendLinear(mA, mB, t) { return quatToM4(quatSlerp(m4ToQuat(mA), m4ToQuat(mB), clamp01(t)), V3.lerp([mA[12],mA[13],mA[14]], [mB[12],mB[13],mB[14]], clamp01(t))); }
function blendFlourish(mA, mB, t, turns = 1, outBoost = 0.18) {
  const base = blendPolar(mA, mB, t, outBoost);
  return m4Mul(base, m4RotZ(easeInOut(clamp01(t)) * Math.PI * 2 * turns));
}

function evalHermiteDeriv(keys, t) {
  if (t <= keys[0].t) return keys[0].m || 0;
  const last = keys[keys.length - 1];
  if (t >= last.t) return last.m || 0;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    if (t <= b.t) {
      const dt = b.t - a.t, s = (t - a.t) / dt, s2 = s * s;
      return ((6*s2 - 6*s)*a.v + (3*s2 - 4*s + 1)*dt*a.m + (-6*s2 + 6*s)*b.v + (3*s2 - 2*s)*dt*b.m) / dt;
    }
  }
  return last.m || 0;
}

function makeSwordM(pos, dirY, edgeHint) {
  const Y = V3.norm(dirY);
  let X = V3.sub(edgeHint, V3.scale(Y, V3.dot(edgeHint, Y)));
  if (Math.hypot(...X) < 0.08) X = V3.cross(Y, [0,0,1]);
  X = V3.norm(X);
  return quatToM4(basisToQuat(X, Y, V3.norm(V3.cross(X, Y))), pos);
}

export { V3, m4Id, m4Mul, m4Trans, m4Scale, m4RotX, m4RotY, m4RotZ, xformPt, xformDir, basisToQuat, m4ToQuat, quatSlerp, quatToM4, clamp01, lerp, easeOut, easeIn, easeInOut, easeWindup, easeSlashWhip, evalHermite, evalSwingPlane, blendPolar, blendLinear, blendFlourish, evalHermiteDeriv, makeSwordM };
