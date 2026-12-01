import { Matrix3, Matrix4, Vector3 } from 'three';
import type { FighterSnapshot } from '../../arena/types.js';
import { isVectorAttack, vectorBladePose, vectorRootPosition } from '../../arena/vectorDualsMotion.js';
import { sampleSlashWindowPoints, type KinematicFrame, type SlashEffectWindow } from '../../render/swingRig.js';
import type { SlashArcSample, VfxSystem } from '../../render/vfxSystem.js';

/** Re-anchor preview plumes, glints and thrust cones when a real obstacle or anchor redirects a blade. */
export function vectorEffectsFrame(authored: KinematicFrame, live: KinematicFrame): KinematicFrame {
  const bind = (before: Matrix4, after: Matrix4) => ({
    center: new Vector3(0,.42,0).applyMatrix4(before),
    pose: after.clone().multiply(before.clone().invert()),
  });
  const hands = [bind(authored.bladeMatrix, live.bladeMatrix), bind(authored.sheathMatrix, live.sheathMatrix)];
  const nearest = (v: Vector3) => v.distanceToSquared(hands[0]!.center) <= v.distanceToSquared(hands[1]!.center)
    ? hands[0]!.pose : hands[1]!.pose;
  const point = (v: Vector3) => v.clone().applyMatrix4(nearest(v));
  const lance = authored.thrustLance;
  return {
    ...live,
    celStarGlints: authored.celStarGlints?.map(g => ({ ...g, pos: point(g.pos) })),
    celGroundRings: authored.celGroundRings?.map(r => ({ ...r, center: point(r.center) })),
    impactShock: authored.impactShock && { ...authored.impactShock, pos: point(authored.impactShock.pos) },
    smashSpikes: authored.smashSpikes && { ...authored.smashSpikes, pos: point(authored.smashSpikes.pos) },
    thrustLance: lance && { ...lance, origin: point(lance.origin), dir: lance.dir.clone().transformDirection(nearest(lance.origin)) },
  };
}

/** A finished sweep fades in world space, even when the owner chains or swaps immediately. */
export class VectorBladeTrails {
  private strokes = new Map<SlashEffectWindow, {
    points: SlashArcSample[];
    fadeStart: number;
    sealed: boolean;
  }>();
  private previousClock = -1;
  private previousTime = -1;
  private previousMove = '';

  render(f: FighterSnapshot, clock: number, vfx: VfxSystem, camera: Vector3): void {
    if (clock < this.previousClock || clock - this.previousClock > .5) this.strokes.clear();
    this.previousClock = clock;
    const move = f.activeMove;
    if (move && f.state === 'attack' && isVectorAttack(move)) {
      const now = f.moveTime;
      const newlyStarted = move.id !== this.previousMove || now < this.previousTime;
      const origin = vectorRootPosition(move, f.weaponState, now);
      for (const window of move.kinematic.slashWindows) {
        const start = window.start + window.tWind;
        const end = window.start + window.tSlash;
        if (now <= start || now >= end + window.trailSpan) continue;
        const previous = this.strokes.get(window);
        if (!newlyStarted && previous?.sealed) continue;
        const head = Math.min(end, now);
        const tail = Math.max(start, head - window.trailSpan);
        const count = Math.max(4, Math.min(42, Math.ceil((head - tail) * 150)));
        const points: SlashArcSample[] = [];
        const rotation = new Matrix3();
        for (let i = 0; i <= count; i++) {
          const u = i / count;
          const time = head + (tail - head) * u;
          const root = vectorRootPosition(move, f.weaponState, time);
          const actor = { x: f.x + root.x - origin.x, z: f.z + root.z - origin.z, yaw: f.yaw, attackTransition: f.attackTransition };
          const world = vectorBladePose(move, f.weaponState, time, actor, window.source === 'blade' ? 'right' : 'left');
          points.push({ ...sampleSlashWindowPoints(window, world, u, rotation), u });
        }
        this.strokes.set(window, {points, fadeStart: clock - Math.max(0,now-end), sealed: now >= end});
      }
      this.previousTime = now;
      this.previousMove = move.id;
    } else this.previousMove = '';

    for (const [window, stroke] of this.strokes) {
      const decay = Math.max(0,(clock - stroke.fadeStart) / window.trailSpan);
      if (decay >= 1) this.strokes.delete(window);
      else vfx.addCelSlashArc(stroke.points, decay, window.power, window.palette, {
        renderStyle: 'cel_scar', camPos: camera,
      });
    }
  }
}
