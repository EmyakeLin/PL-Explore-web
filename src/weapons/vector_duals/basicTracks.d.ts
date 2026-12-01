import type { AuthoredClip, XYZ } from './trackTypes.js';
export const clips: AuthoredClip[];
export const idle: { rM: Float32Array; lM: Float32Array };
export const nozzles: Record<string, { pos: XYZ; dir: XYZ; scale: number }>;
