import * as THREE from 'three';
import { CELL, PORT, type ExplorationFloor } from '../game/exploration.js';

export type Block = [number, number, number, number, number, number, THREE.ColorRepresentation];
/** Surface silhouettes and collision are built from the same square cells. */
export function buildExpeditionMesh(floor: ExplorationFloor) {
  const blocks: Block[] = [];
  const accent = new THREE.Color(floor.theme.color);
  const stone = new THREE.Color('#34474b').lerp(accent, 0.13);
  const color = new THREE.Color();
  const add = (
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    tint: THREE.ColorRepresentation,
  ) => blocks.push([x, y, z, w, h, d, tint]);
  for (const piece of floor.pieces)
    for (const cell of piece.cells) {
      const x = cell.x * CELL,
        z = cell.z * CELL;
      const grain = Math.abs(Math.imul(cell.x + 819, 73856093) ^ Math.imul(cell.z, 19349663)) % 11;
      color.copy(stone).multiplyScalar(0.78 + grain * 0.025 + (piece.kind === 'site' ? 0.14 : 0));
      add(x, -0.25, z, CELL - 0.012, 0.5, CELL - 0.012, color.getHex());
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        if (floor.openCell(cell.x + dx, cell.z + dz)) continue;
        const bx = x + dx * CELL * 0.48,
          bz = z + dz * CELL * 0.48;
        const height = 0.32 + (grain % 3) * 0.12;
        add(bx, height / 2, bz, dx ? 0.16 : CELL, height, dz ? 0.16 : CELL, '#253440');
        add(
          bx,
          height + 0.045,
          bz,
          dx ? 0.2 : CELL,
          0.09,
          dz ? 0.2 : CELL,
          color.copy(stone).multiplyScalar(1.48).getHex(),
        );
      }
    }
  for (const p of floor.submergedCells) {
    add(p.x * CELL, -0.16, p.z * CELL, CELL, 0.06, CELL, '#477f84');
    add(p.x * CELL + 0.13, -0.118, p.z * CELL - 0.18, 0.65, 0.02, 0.055, '#90bbac');
  }
  // Pale thresholds indicate what has not yet formed, without geometry on the far side.
  for (const p of floor.frontiers) {
    const north = p.dir === 'north';
    add(p.x * CELL, 0.047, p.z * CELL, north ? PORT * CELL : 0.13, 0.07, north ? 0.13 : PORT * CELL, '#d5e5d3');
  }
  for (const c of floor.crossings)
    for (const p of [c.a, c.b]) add(p.x * CELL, 0.05, p.z * CELL, PORT * CELL, 0.08, 0.12, '#d5e5d3');
  for (const p of floor.markers) {
    const x = p.x * CELL,
      z = p.z * CELL,
      exit = p.kind === 'exit';
    const tint = exit ? '#fbd288' : floor.theme.color;
    add(x, 0.08, z, 2.2, 0.16, 2.2, '#192b32');
    for (const sign of [-1, 1]) {
      add(x + sign * 0.96, 0.19, z, 0.11, 0.12, 2.1, tint);
      add(x, 0.19, z + sign * 0.96, 2.1, 0.12, 0.11, tint);
    }
    if (exit || floor.floor === 4) {
      for (const sign of [-1, 1]) add(x + sign * 0.78, 0.85, z, 0.22, 1.7, 0.35, tint);
      add(x, 1.65, z, 1.65, 0.18, 0.35, tint);
    } else if (floor.floor === 1) {
      add(x, 0.58, z, 0.46, 0.82, 0.36, '#677f75');
      add(x, 1.18, z, 0.34, 0.36, 0.34, tint);
    } else if (floor.floor === 2) {
      add(x, 0.52, z, 0.28, 0.85, 0.3, '#516571');
      add(x, 0.99, z, 1.15, 0.18, 0.25, tint);
    } else if (floor.floor === 3) {
      add(x, 0.42, z, 0.87, 0.54, 0.52, '#b08658');
      add(x, 0.55, z, 0.16, 0.53, 0.55, tint);
    } else {
      add(x, 1.3, z, 1.4, 0.19, 0.36, tint);
      add(x, 0.86, z, 0.64, 0.65, 0.62, '#c49565');
      for (const sign of [-1, 1]) add(x + sign * 0.61, 0.66, z, 0.15, 1.34, 0.23, '#665353');
    }
  }
  return buildBlockMesh(blocks);
}

export function buildBlockMesh(blocks: Block[]) {
  const color = new THREE.Color();
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const normals = geometry.getAttribute('normal');
  const shades = new Float32Array(normals.count * 3);
  for (let i = 0; i < normals.count; i++) {
    const value = normals.getY(i) > 0.5 ? 1 : normals.getX(i) > 0.5 ? 0.73 : 0.56;
    shades.fill(value, i * 3, i * 3 + 3);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(shades, 3));
  const mesh = new THREE.InstancedMesh(
    geometry,
    new THREE.MeshBasicMaterial({ vertexColors: true }),
    blocks.length,
  );
  const transform = new THREE.Object3D();
  blocks.forEach(([x, y, z, w, h, d, tint], i) => {
    transform.position.set(x, y, z);
    transform.scale.set(w, h, d);
    transform.updateMatrix();
    mesh.setMatrixAt(i, transform.matrix);
    mesh.setColorAt(i, color.set(tint));
  });
  mesh.computeBoundingSphere();
  return mesh;
}
