import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { FighterSnapshot } from '../arena/types.js';
import { getCreatureKit, getCreatureProfile, type CreatureId } from '../arena/creatureKits.js';

export const isCreature = (id: string): id is CreatureId => !!getCreatureProfile(id);

const stone = '#697984', lichen = '#a7bdb6', dark = '#283540', amber = '#ffba64';
const ink = '#283550', blue = '#548699', mint = '#9ee5da', lamp = '#fff4a3';
const paint = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
const flash = new THREE.MeshBasicMaterial({ color: '#fff3d1', side: THREE.DoubleSide });
const chargedLight = new THREE.MeshBasicMaterial({ color: '#fff3b7', side: THREE.DoubleSide });
const shade = new THREE.MeshBasicMaterial({ color: '#1a292f', transparent: true, opacity: .55, depthWrite: false });
const disc = new THREE.CircleGeometry(1, 12);
const upLight = new THREE.Vector3(-.45, .84, .3).normalize();

// Bake block faces into one vertex-coloured draw per independently moving part.
function box(x: number, y: number, z: number, w: number, h: number, d: number, color: string, roll = 0, yaw = 0) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.rotateZ(roll).rotateY(yaw).translate(x, y, z);
  return tint(g, color);
}

function tint(g: THREE.BufferGeometry, hex: string) {
  g.deleteAttribute('uv');
  const normals = g.getAttribute('normal');
  const color = new THREE.Color(hex), normal = new THREE.Vector3();
  const colors = new Float32Array(normals.count * 3);
  for (let i = 0; i < normals.count; i++) {
    const dot = normal.fromBufferAttribute(normals, i).dot(upLight);
    const value = dot > .55 ? 1 : dot > .15 ? .77 : dot > -.25 ? .55 : .34;
    colors[i * 3] = color.r * value;
    colors[i * 3 + 1] = color.g * value;
    colors[i * 3 + 2] = color.b * value;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

function combine(...parts: THREE.BufferGeometry[]) {
  const merged = mergeGeometries(parts)!;
  for (const p of parts) p.dispose();
  return merged;
}

// Overlapping stepped carapace plates, forward-facing amber sensor and split mandibles.
const crawlerBody = combine(
  box(0, .18, -.03, .54, .26, .87, dark),
  box(0, .39, -.21, .81, .17, .46, stone, 0, -.04),
  box(0, .47, -.18, .61, .08, .37, lichen, 0, -.04),
  box(0, .36, .12, .73, .21, .34, '#81949b', 0, .06),
  box(0, .47, .13, .48, .055, .27, '#bfcac0', 0, .06),
  box(0, .24, .41, .46, .21, .32, dark),
  box(0, .31, .56, .34, .085, .06, amber),
  ...[-1, 1].map(s => box(s * .17, .17, .62, .09, .11, .31, '#c2b99f', 0, -s * .27)),
);
function crawlerLeg(side: number) {
  return combine(
    box(side * .12, .08, -.03, .33, .10, .12, stone, side * .36, side * .24),
    box(side * .29, .02, 0, .12, .18, .105, dark, side * .46),
    box(side * .34, -.06, .055, .13, .075, .16, lichen, 0, -side * .25),
  );
}
const legs = [crawlerLeg(-1), crawlerLeg(1)];

// A stepped kite-shaped wing with an eye spot and a contrasting rear wing.
function mothWing(side: number) {
  const outline = new THREE.Shape();
  const points = [[0, .13], [.24, .31], [.68, .43], [.85, .46], [.86, .20],
    [.72, .17], [.72, .02], [.48, -.13], [.26, -.14], [.10, -.06]];
  points.forEach(([x, z], i) => {
    if (i) outline.lineTo(x!, z!); else outline.moveTo(x!, z!);
  });
  outline.closePath();
  const plane = new THREE.ExtrudeGeometry(outline, { depth: .042, bevelEnabled: false });
  plane.rotateX(Math.PI / 2).scale(side, 1, 1);
  return combine(
    tint(plane, blue),
    box(side * .32, -.01, -.20, .33, .065, .29, ink, 0, side * .5),
    box(side * .28, .015, -.21, .21, .035, .17, blue, 0, side * .5),
    box(side * .46, .014, .24, .48, .035, .08, mint, 0, -side * .34),
    box(side * .64, .018, .13, .13, .045, .12, ink, 0, side * .26),
    box(side * .65, .046, .13, .056, .02, .055, lamp),
  );
}
const wings = [mothWing(-1), mothWing(1)];
const mothBody = combine(
  box(0, 0, -.03, .21, .17, .47, ink),
  box(0, .03, .19, .24, .20, .21, ink),
  ...[-1, 1].flatMap(s => [
    box(s * .13, .07, .27, .07, .08, .09, mint),
    box(s * .15, .14, .36, .04, .04, .23, '#e8d187', 0, s * .43),
  ]),
);
const lantern = combine(box(0, 0, -.23, .22, .18, .27, amber),
  box(0, .095, -.24, .15, .035, .19, lamp), box(0, 0, -.36, .12, .11, .11, lamp));

type Pose = Pick<FighterSnapshot, 'state' | 'stateTime' | 'moveTime' | 'activeMove' | 'hitFlashTimer'>;
const clamp = (v: number) => THREE.MathUtils.clamp(v, 0, 1);

export class CreatureModel {
  readonly root = new THREE.Group();
  readonly body = new THREE.Group();
  readonly eyeLeft: THREE.Vector3;
  readonly eyeRight: THREE.Vector3;
  private readonly parts: THREE.Mesh[] = [];
  private readonly limbs: THREE.Mesh[] = [];
  private readonly glow?: THREE.Mesh;
  private readonly shadow = new THREE.Mesh(disc, shade);

  constructor(readonly species: CreatureId) {
    const crawler = species === 'shale_crawler';
    this.root.name = crawler ? '灰壳爬虫' : '浮灯蛾';
    this.root.add(this.shadow, this.body);
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.position.y = .018;
    this.shadow.userData.__isShadow = true;
    this.eyeLeft = new THREE.Vector3(crawler ? -.12 : -.13, crawler ? .31 : .07, crawler ? .57 : .27);
    this.eyeRight = this.eyeLeft.clone();
    this.eyeRight.x *= -1;
    const mount = (g: THREE.BufferGeometry) => {
      const part = new THREE.Mesh(g, paint);
      this.body.add(part);
      this.parts.push(part);
      return part;
    };
    mount(crawler ? crawlerBody : mothBody);
    for (const [i, side] of [-1, 1].entries()) {
      if (crawler) {
        for (let j = 0; j < 3; j++) {
          const leg = mount(legs[i]!);
          leg.position.set(side * .22, .12, (j - 1) * .29);
          this.limbs.push(leg);
        }
      } else {
        const wing = mount(wings[i]!);
        wing.position.set(side * .07, .055, .01);
        this.limbs.push(wing);
      }
    }
    if (!crawler) this.glow = mount(lantern);
    this.update({ state: 'idle', stateTime: 0, moveTime: 0, activeMove: null, hitFlashTimer: 0 });
  }

  poseAtAttackEcho() {
    const activeMove = getCreatureKit(this.species)!.lightCombo[0]!;
    const moveTime = activeMove.kinematic.echoAt;
    this.update({ state: 'attack', activeMove, stateTime: moveTime, moveTime, hitFlashTimer: 0 });
  }

  update(f: Pose) {
    const t = f.stateTime;
    const crawler = this.species === 'shale_crawler';
    const startup = f.activeMove?.startupSec ?? 0;
    const attacking = f.state === 'attack' && startup > 0;
    const wind = attacking && f.moveTime < startup ? clamp(f.moveTime / startup) : 0;
    const impact = attacking && f.moveTime >= startup ? clamp(1 - (f.moveTime - startup) / .24) : 0;
    const down = f.state === 'dead' ? clamp(t * 3.5) : 0;
    const hurt = f.state === 'hitstun' || f.state === 'stagger' ? clamp(1 - t * 3) : 0;
    const moving = f.state === 'move';

    if (crawler) {
      this.body.position.set(0, .025 + .024 * (moving ? Math.abs(Math.sin(t * 14)) : 0),
        -.10 * wind + .12 * impact);
      this.body.rotation.set(.14 * wind - .16 * impact, 0, .17 * hurt + .75 * down);
      this.body.scale.set(1 + .10 * wind, 1 - .36 * wind - .34 * down, 1 + .15 * impact);
      this.limbs.forEach((leg, i) => {
        const side = i < 3 ? -1 : 1;
        const stride = moving ? Math.sin(t * 12 + i * Math.PI) : 0;
        leg.rotation.y = side * ((i % 3 - 1) * -.4 + stride * .32 + .45 * wind);
        leg.rotation.z = side * (.17 * Math.max(0, stride) - .42 * wind + .65 * down);
      });
      this.shadow.scale.set(.52, .64, 1);
    } else {
      const flap = Math.sin(t * (moving ? 19 : 14));
      this.body.position.y = (.88 + .075 * Math.sin(t * 4.6) + .10 * wind) * (1 - down) + .10 * down;
      this.body.position.z = -.08 * impact;
      this.body.rotation.set(-.14 * wind + .13 * impact, 0, .23 * hurt + 1.1 * down);
      this.limbs.forEach((wing, i) => {
        const side = i === 0 ? -1 : 1;
        wing.rotation.z = side * ((.23 + .39 * flap) * (1 - wind) + .93 * wind - .55 * impact + .7 * down);
      });
      this.glow!.scale.setScalar(1 + .85 * wind - .22 * impact);
      this.shadow.scale.set(.39 + .1 * down, .34 + .1 * down, 1);
    }
    for (const part of this.parts) part.material = f.hitFlashTimer > .045 ? flash : paint;
    if (this.glow && wind > .48 && f.hitFlashTimer <= .045) this.glow.material = chargedLight;
  }
}
