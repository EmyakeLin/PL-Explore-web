import * as THREE from 'three';
import { HEAL_RADIUS, TRIAL_SIZE, healingPads, trialCover } from '../game/trialTerrain.js';
import { buildBlockMesh, type Block } from './explorationTerrain.js';

export function buildTrialGround(): THREE.Group {
  const group = new THREE.Group();
  const blocks: Block[] = [];
  const half = TRIAL_SIZE / 2;
  blocks.push([0, -0.42, 0, TRIAL_SIZE + 0.4, 0.76, TRIAL_SIZE + 0.4, '#303c48']);
  const tiles = ['#adbbc2', '#a9b8c0', '#b0bec4', '#aebbc4'];
  for (let x = -half; x < half; x += 5) {
    for (let z = -half; z < half; z += 5) {
      const shade = Math.abs(x * 13 + z * 7 + x * z) % tiles.length;
      blocks.push([x + 2.5, -0.025, z + 2.5, 4.98, 0.05, 4.98, tiles[shade]!]);
    }
  }
  for (const sign of [-1, 1]) {
    blocks.push([sign * (half + 0.16), 0.28, 0, 0.32, 0.56, TRIAL_SIZE, '#495b65'],
      [0, 0.28, sign * (half + 0.16), TRIAL_SIZE, 0.56, 0.32, '#495b65']);
    for (let p = -48; p <= 48; p += 8) {
      blocks.push([sign * half, 0.58, p, 0.34, 0.06, 2, '#e7ae68'],
        [p, 0.58, sign * half, 2, 0.06, 0.34, '#e7ae68']);
    }
  }
  for (const { x, z, w, d } of trialCover) {
    blocks.push([x + 0.25, 0.013, z + 0.3, w + 0.16, 0.018, d + 0.18, '#75858b'],
      [x, 0.14, z, w, 0.28, d, '#42515b'],
      [x, 0.88, z, w - 0.12, 1.26, d - 0.12, '#667782'],
      [x, 1.57, z, w, 0.16, d, '#91a1a8']);
    for (const sign of [-1, 1]) {
      const horizontal = w > d;
      blocks.push([x + (horizontal ? sign * (w / 2 - 0.7) : 0), 1.661,
        z + (horizontal ? 0 : sign * (d / 2 - 0.7)), horizontal ? 0.34 : w - 0.6,
        0.018, horizontal ? d - 0.6 : 0.34, '#f1bf76']);
    }
  }
  const disc = new THREE.CircleGeometry(HEAL_RADIUS, 48).rotateX(-Math.PI / 2);
  const rim = new THREE.RingGeometry(HEAL_RADIUS - 0.16, HEAL_RADIUS, 48).rotateX(-Math.PI / 2);
  const padMaterial = new THREE.MeshBasicMaterial({ color: '#498e7f' });
  const rimMaterial = new THREE.MeshBasicMaterial({ color: '#96ffe2' });
  for (const { x, z } of healingPads) {
    const pad = new THREE.Mesh(disc, padMaterial), edge = new THREE.Mesh(rim, rimMaterial);
    pad.position.set(x, 0.025, z);
    edge.position.set(x, 0.032, z);
    group.add(pad, edge);
    blocks.push([x, 0.045, z, 2.2, 0.014, 0.6, '#daffed'],
      [x, 0.051, z, 0.6, 0.014, 2.2, '#daffed']);
  }
  group.add(buildBlockMesh(blocks));
  return group;
}
