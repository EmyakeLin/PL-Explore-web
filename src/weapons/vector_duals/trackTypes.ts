export type XYZ = [number, number, number];
export type Jet = [string, number];
export interface BladeTrail {
  which: 'R' | 'L';
  t0: number;
  t1: number;
  span: number;
  fade: number;
  power: number;
}

export interface TrackPose {
  rootPos: XYZ;
  bodyRenderM: Float32Array;
  headM: Float32Array;
  rM: Float32Array;
  lM: Float32Array;
  phase: string;
  jetsR: Jet[];
  jetsL: Jet[];
  energyR: number;
  energyL: number;
  trails: BladeTrail[];
  rings: { center: XYZ; progress: number; maxR: number; vertical?: boolean; grand?: boolean; inward?: boolean; normal?: XYZ }[];
  glints: { pos: XYZ; size: number; rot: number }[];
  spikes: { center: XYZ; progress: number; maxR: number }[];
  lances: { origin: XYZ; dir: XYZ; len: number; progress: number; decay: number }[];
}

export interface AuthoredClip {
  name: string;
  dur: number;
  eval(t: number): TrackPose;
}
