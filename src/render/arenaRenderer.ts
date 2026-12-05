/**
 * 光点计划：八角笼 — 共享多角色 3渲2 实战渲染器（严格复用 src/render/ 统一渲染核心与 v0.2-draft VfxRegistry）
 *
 * 架构特性：
 * - 动态按 FighterSnapshot.id 管理任意数量角色实例（零双人硬编码）；
 * - 100% 复用 ModelRegistry / createCelMaterial / applyCelShadingToObject / VfxSystem / VfxRegistry；
 * - 所有刀光、穿刺光枪、蓄压星芒、冲击波环与命中火花均通过 VfxRegistry + WEAPON_CATALOG.vfxBindings 语义路由解析；
 * - 有限大小正八边形 3渲2 试炼平地 + 矮石界桩 + 动作游戏跟拍运镜 + 射线地面瞄准与世界到屏幕投影。
 */

import * as THREE from 'three';
import { buildExpeditionMesh } from './explorationTerrain.js';
import { buildTrialGround } from './trialGround.js';
import { CreatureModel, isCreature } from './expeditionCreatures.js';
import type { ExplorationFloor } from '../game/exploration.js';
import type { ArenaFrameOutput } from '../arena/arenaWorld.js';
import { isVectorAttack, vectorPinnedMatrix } from '../arena/vectorDualsMotion.js';
import { VectorBladeTrails, vectorEffectsFrame } from '../weapons/vector_duals/visualTrails.js';
import { VectorAnchorGuide } from '../weapons/vector_duals/visualRange.js';
import type { EchoArcSamplePoint, EchoFlashInstance, FighterSnapshot, WorldVfxPulse } from '../arena/types.js';
import { attackHeadYaw, connectGrip, poseWeight } from '../arena/attackPose.js';
import type { VfxCueSlot } from './actionTypes.js';
import { cloneAsEchoGhost, createCelMaterial, setObjectEnergyGlow, SHARED_LIGHT_DIR } from './celMaterial.js';
import {
  ModelRegistry,
  resolveWeaponCatalogEntry,
  type CharacterRigInstance,
  type LoadedWeaponRig,
} from './modelLoader.js';
import { clamp01, lerp, sampleSlashWindowPoints, type KinematicFrame } from './swingRig.js';
import { VfxRegistry } from './vfxRegistry.js';
import { resolveCelPalette, VfxSystem, type CelSlashPalette, type RedEyeEchoRenderItem, type SlashArcSample } from './vfxSystem.js';

interface ActorVisualSlot {
  id: string;
  weaponId: string;
  teamColorHex: string;
  root: THREE.Group;
  creature?: CreatureModel;
  rig: CharacterRigInstance | null;
  weapon: LoadedWeaponRig | null;
  parkedOffhand?: THREE.Group;
  vectorTrails?: VectorBladeTrails;
  anchorGuide?: VectorAnchorGuide;
  loading: boolean;
  bodyMaterials: THREE.ShaderMaterial[];
  baseColors: THREE.Color[];
  baseEmissives: THREE.Color[];
  eyeLocalL: THREE.Vector3;
  eyeLocalR: THREE.Vector3;
  ringMesh: THREE.Mesh;
  facingChevron: THREE.Mesh;
  guardDome: THREE.Mesh;
}

interface EchoVisualInstance {
  id: number;
  attackerId: string;
  container: THREE.Group;
  actorRoot: THREE.Group;
  materials: THREE.MeshBasicMaterial[];
  slashGeo: THREE.BufferGeometry | null;
  contributionDepth: number;
  isConvergence: boolean;
  startX: number;
  startZ: number;
  startYaw: number;
  headM: THREE.Matrix4;
  eyeLocalL: THREE.Vector3;
  eyeLocalR: THREE.Vector3;
}

export interface ScreenProjection {
  x: number;
  y: number;
  visible: boolean;
}

interface OrbitState {
  speed: number;
  edgeSeconds: number;
  mode: 'watch' | 'correct' | 'manual';
  subject: string;
}

export class ArenaRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly models = new ModelRegistry();
  readonly vfx = new VfxSystem();
  readonly vfxRegistry = new VfxRegistry();

  private readonly actorsRoot = new THREE.Group();
  private readonly echoRoot = new THREE.Group();
  private readonly arenaRoot = new THREE.Group();
  private trialGround?: THREE.Group;
  private expedition?: ExplorationFloor;
  private terrainMesh?: ReturnType<typeof buildExpeditionMesh>;
  private terrainRevision = -1;
  setExpedition(floor?: ExplorationFloor) {
    if (this.expedition === floor && (!floor || floor.revision === this.terrainRevision)) return;
    if (this.terrainMesh) {
      this.scene.remove(this.terrainMesh);
      this.terrainMesh.geometry.dispose();
      this.terrainMesh.material.dispose();
      this.terrainMesh.dispose();
      this.terrainMesh = undefined;
    }
    if (floor !== this.expedition) this.camInitialized = false;
    this.expedition = floor;
    this.arenaRoot.visible = !floor;
    if (floor) {
      this.terrainMesh = buildExpeditionMesh(floor);
      this.scene.add(this.terrainMesh);
      this.terrainRevision = floor.revision;
    }
  }
  private readonly slots = new Map<string, ActorVisualSlot>();
  private parkedBladeModel?: Promise<THREE.Group | null>;
  private readonly echoVisuals = new Map<number, EchoVisualInstance>();

  private readonly raycaster = new THREE.Raycaster();
  private readonly groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly ndcVec = new THREE.Vector2();

  private camTarget = new THREE.Vector3(0, 0.72, 0);
  private camPos = new THREE.Vector3(0, 8.6, 10.2);
  private orbit: OrbitState = { speed: 0, edgeSeconds: 0, mode: 'watch', subject: '' };
  private readonly orbitProbe = new THREE.Vector3();
  private readonly camFocusOffset = new THREE.Vector2();
  private camInitialized = false;
  private builtArenaRadius = -1;
  private shakeSeed = 0;
  private floorSlabMat: THREE.MeshBasicMaterial | null = null;
  private floorRailMat: THREE.MeshBasicMaterial | null = null;
  private logicalWidth = 1;
  private logicalHeight = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#19212c');
    this.scene.fog = new THREE.FogExp2('#19212c', 0.022);

    this.camera = new THREE.PerspectiveCamera(38, 16 / 9, 0.1, 140);
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camTarget);

    this.scene.add(this.arenaRoot);
    this.scene.add(this.echoRoot);
    this.scene.add(this.actorsRoot);
    this.scene.add(this.vfx.group);

    this.resize(window.innerWidth, window.innerHeight);
  }

  resize(width: number, height: number, forcePixelRatio?: number): void {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    this.logicalWidth = w;
    this.logicalHeight = h;
    const targetPr = forcePixelRatio ?? Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(targetPr);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  /** 快照当前运镜与场景环境色状态（用于离线 MP4 导出前后无损恢复） */
  captureVisualState(): {
    camTarget: THREE.Vector3;
    camPos: THREE.Vector3;
    orbit: OrbitState;
    camFocusOffset: THREE.Vector2;
    camInitialized: boolean;
    shakeSeed: number;
    bgColor: THREE.Color;
    floorColor: THREE.Color | null;
    railColor: THREE.Color | null;
    railOpacity: number;
  } {
    return {
      camTarget: this.camTarget.clone(),
      camPos: this.camPos.clone(),
      orbit: { ...this.orbit },
      camFocusOffset: this.camFocusOffset.clone(),
      camInitialized: this.camInitialized,
      shakeSeed: this.shakeSeed,
      bgColor: (this.scene.background as THREE.Color).clone(),
      floorColor: this.floorSlabMat ? this.floorSlabMat.color.clone() : null,
      railColor: this.floorRailMat ? this.floorRailMat.color.clone() : null,
      railOpacity: this.floorRailMat ? this.floorRailMat.opacity : 0.38,
    };
  }

  /** 恢复导出前快照的运镜与环境色状态 */
  restoreVisualState(snap: ReturnType<ArenaRenderer['captureVisualState']>): void {
    this.camTarget.copy(snap.camTarget);
    this.camPos.copy(snap.camPos);
    this.orbit = { ...snap.orbit };
    this.camFocusOffset.copy(snap.camFocusOffset);
    this.camInitialized = snap.camInitialized;
    this.shakeSeed = snap.shakeSeed;
    (this.scene.background as THREE.Color).copy(snap.bgColor);
    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.color.copy(snap.bgColor);
    }
    if (this.floorSlabMat && snap.floorColor) {
      this.floorSlabMat.color.copy(snap.floorColor);
    }
    if (this.floorRailMat && snap.railColor) {
      this.floorRailMat.color.copy(snap.railColor);
      this.floorRailMat.opacity = snap.railOpacity;
    }
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camTarget);
  }

  /** 强制下一帧瞬间对齐运镜并重置震动相位（避免导出首帧或剪辑跳切出现镜头甩动） */
  snapForCut(resetShakeSeed = false): void {
    this.camInitialized = false;
    if (resetShakeSeed) {
      this.shakeSeed = 0;
    }
  }

  /** 将屏幕像素坐标投射到战场平地 y=0 */
  screenToGround(clientX: number, clientY: number): THREE.Vector3 | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.ndcVec.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.ndcVec.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndcVec, this.camera);
    const hit = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(this.groundPlane, hit) ? hit : null;
  }

  /** 将世界坐标投影到屏幕像素坐标（供纯手绘 2D Canvas HUD 绘制头顶血条与打击字） */
  worldToScreen(x: number, y: number, z: number): ScreenProjection {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    const w = this.logicalWidth > 1 ? this.logicalWidth : this.renderer.domElement.clientWidth;
    const h = this.logicalHeight > 1 ? this.logicalHeight : this.renderer.domElement.clientHeight;
    return {
      x: (v.x * 0.5 + 0.5) * w,
      y: (-v.y * 0.5 + 0.5) * h,
      visible: v.z >= -1 && v.z <= 1,
    };
  }

  /** 获取当前镜头在地面 XZ 平面上的“屏幕上/右”单位基向量（让 WASD 永远贴合屏幕直觉） */
  getCameraBasisXZ(): { fwdX: number; fwdZ: number; rightX: number; rightZ: number } {
    const fwd = new THREE.Vector3();
    this.camera.getWorldDirection(fwd);
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
    fwd.normalize();
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x).normalize();
    return { fwdX: fwd.x, fwdZ: fwd.z, rightX: right.x, rightZ: right.z };
  }

  /** 构造有限大小的正八边形 3渲2 试炼场平地（带矮石缘坎、界桩与战术刻环） */
  private ensureArenaGeometry(inRadius: number): void {
    if (Math.abs(this.builtArenaRadius - inRadius) < 0.01) return;
    this.builtArenaRadius = inRadius;

    while (this.arenaRoot.children.length > 0) {
      this.arenaRoot.remove(this.arenaRoot.children[0]!);
    }
    this.floorSlabMat = null;
    this.floorRailMat = null;

    // 正八边形外接顶点（内切圆半径 = inRadius，对应 clampToOctagon 的 8 条边法线！）
    const circumR = inRadius / Math.cos(Math.PI / 8);
    const makeOctagonShape = (rad: number): THREE.Shape => {
      const shape = new THREE.Shape();
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4 + Math.PI / 8;
        const px = Math.cos(a) * rad;
        const py = Math.sin(a) * rad;
        if (i === 0) shape.moveTo(px, py);
        else shape.lineTo(px, py);
      }
      shape.closePath();
      return shape;
    };

    // 1. 主演武石板平地（温润浅蓝灰象牙石质，完美承托 3渲2 墨线、投影阴影与炽橙/冰银刀光！）
    const slabGeo = new THREE.ExtrudeGeometry(makeOctagonShape(circumR + 0.12), {
      depth: 0.42,
      bevelEnabled: false,
    });
    slabGeo.rotateX(Math.PI / 2);
    const slabMat = new THREE.MeshBasicMaterial({ color: '#d7dde6' });
    this.floorSlabMat = slabMat;
    const slabMesh = new THREE.Mesh(slabGeo, slabMat);
    slabMesh.position.y = -0.002;
    this.arenaRoot.add(slabMesh);

    // 2. 下层厚重暗石基座（制造立体悬浮八角笼空间感）
    const baseGeo = new THREE.ExtrudeGeometry(makeOctagonShape(circumR + 0.56), {
      depth: 1.6,
      bevelEnabled: false,
    });
    baseGeo.rotateX(Math.PI / 2);
    const baseMesh = new THREE.Mesh(
      baseGeo,
      createCelMaterial({ color: new THREE.Color('#2b3544'), metallic: 0.08 }),
    );
    baseMesh.position.y = -0.18;
    this.arenaRoot.add(baseMesh);

    // 3. 八角边缘硬朗墨线描边 + 内警戒边线
    const buildOctLine = (rad: number, y: number, color: string, opacity: number): THREE.LineLoop => {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4 + Math.PI / 8;
        pts.push(new THREE.Vector3(Math.cos(a) * rad, y, Math.sin(a) * rad));
      }
      return new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({ color, transparent: true, opacity }),
      );
    };
    this.arenaRoot.add(buildOctLine(circumR + 0.08, 0.006, '#141a24', 0.92));
    this.arenaRoot.add(buildOctLine(circumR - 0.55, 0.005, '#7c8ea6', 0.55));
    this.arenaRoot.add(buildOctLine(circumR - 1.15, 0.005, '#99a9bd', 0.35));

    // 4. 地面精细石板几何分缝 + 中心战术交锋圈
    const linePts: THREE.Vector3[] = [];
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4 + Math.PI / 8;
      linePts.push(
        new THREE.Vector3(Math.cos(a) * 1.4, 0.004, Math.sin(a) * 1.4),
        new THREE.Vector3(Math.cos(a) * (circumR - 0.55), 0.004, Math.sin(a) * (circumR - 0.55)),
      );
    }
    this.arenaRoot.add(
      new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(linePts),
        new THREE.LineBasicMaterial({ color: '#9aa8ba', transparent: true, opacity: 0.42 }),
      ),
    );

    for (const [rad, col, op] of [
      [1.4, '#6f8199', 0.5],
      [3.6, '#8f9fb2', 0.38],
      [6.0, '#9aa8ba', 0.3],
    ] as const) {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 72; i++) {
        const a = (i / 72) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * rad, 0.004, Math.sin(a) * rad));
      }
      this.arenaRoot.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(pts),
          new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: op }),
        ),
      );
    }

    // 5. 八角笼 8 根矮石界桩与 8 条低矮硬边边界围坎（清晰表达有限平地物理界限，不遮挡视角）
    const pillarMat = createCelMaterial({ color: new THREE.Color('#3b485b'), metallic: 0.16 });
    const capMat = createCelMaterial({ color: new THREE.Color('#c89c52'), metallic: 0.48 });
    const railMat = createCelMaterial({ color: new THREE.Color('#273140'), metallic: 0.12 });
    const glowMat = new THREE.MeshBasicMaterial({
      color: '#57c4e5',
      transparent: true,
      opacity: 0.38,
      side: THREE.DoubleSide,
    });
    this.floorRailMat = glowMat;

    const verts: THREE.Vector3[] = [];
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4 + Math.PI / 8;
      const vx = Math.cos(a) * (circumR + 0.12);
      const vz = Math.sin(a) * (circumR + 0.12);
      verts.push(new THREE.Vector3(vx, 0, vz));

      const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.30, 0.72, 6), pillarMat);
      pillar.position.set(vx, 0.36, vz);
      this.arenaRoot.add(pillar);

      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.24, 0.10, 6), capMat);
      cap.position.set(vx, 0.76, vz);
      this.arenaRoot.add(cap);
    }

    for (let i = 0; i < 8; i++) {
      const p0 = verts[i]!;
      const p1 = verts[(i + 1) % 8]!;
      const mid = p0.clone().add(p1).multiplyScalar(0.5);
      const edge = p1.clone().sub(p0);
      const len = edge.length();
      const rotY = Math.atan2(edge.x, edge.z);

      const curb = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.22, len), railMat);
      curb.position.set(mid.x, 0.11, mid.z);
      curb.rotation.y = rotY;
      this.arenaRoot.add(curb);

      const energyRail = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.06, len - 0.3), glowMat);
      energyRail.position.set(mid.x, 0.44, mid.z);
      energyRail.rotation.y = rotY;
      this.arenaRoot.add(energyRail);
    }
  }

  private ensureActorSlot(f: FighterSnapshot): ActorVisualSlot {
    let slot = this.slots.get(f.id);
    if (slot && slot.weaponId !== f.weaponId && (slot.creature || isCreature(f.weaponId))) {
      this.releaseSlot(slot);
      slot = undefined;
    }
    if (slot) {
      if (slot.weaponId !== f.weaponId && !slot.loading) {
        slot.weaponId = f.weaponId;
        this.loadSlotModels(slot, f);
      }
      return slot;
    }

    const root = new THREE.Group();
    root.name = `ArenaActor_${f.id}`;

    // 脚下阵营光环（极简锐利几何，一眼区分敌我与多角色归属）
    const ringMesh = new THREE.Mesh(
      new THREE.RingGeometry(0.42, 0.50, 32),
      new THREE.MeshBasicMaterial({
        color: f.teamColorHex,
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    ringMesh.rotation.x = -Math.PI / 2;
    ringMesh.position.y = 0.014;
    root.add(ringMesh);

    // 脚下朝向指示锐角三角
    const triGeo = new THREE.BufferGeometry();
    triGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-0.12, 0.016, 0.52, 0.12, 0.016, 0.52, 0, 0.016, 0.74], 3),
    );
    const facingChevron = new THREE.Mesh(
      triGeo,
      new THREE.MeshBasicMaterial({
        color: f.teamColorHex,
        transparent: true,
        opacity: 0.92,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    root.add(facingChevron);

    // 格挡态半透明棱角护弧（平时隐藏）
    const guardDome = new THREE.Mesh(
      new THREE.CylinderGeometry(0.68, 0.68, 1.05, 16, 1, true, -0.85, 1.7),
      new THREE.MeshBasicMaterial({
        color: '#7ee8ff',
        transparent: true,
        opacity: 0.26,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    guardDome.position.y = 0.74;
    guardDome.visible = false;
    root.add(guardDome);

    this.actorsRoot.add(root);

    slot = {
      id: f.id,
      weaponId: f.weaponId,
      teamColorHex: f.teamColorHex,
      root,
      rig: null,
      weapon: null,
      loading: false,
      bodyMaterials: [],
      baseColors: [],
      baseEmissives: [],
      eyeLocalL: new THREE.Vector3(-0.065, 0.035, 0.14),
      eyeLocalR: new THREE.Vector3(0.065, 0.035, 0.14),
      ringMesh,
      facingChevron,
      guardDome,
    };
    this.slots.set(f.id, slot);
    if (isCreature(f.weaponId)) {
      slot.creature = new CreatureModel(f.weaponId);
      root.add(slot.creature.root);
      slot.eyeLocalL.copy(slot.creature.eyeLeft);
      slot.eyeLocalR.copy(slot.creature.eyeRight);
    } else this.loadSlotModels(slot, f);
    return slot;
  }

  private releaseSlot(slot: ActorVisualSlot): void {
    slot.anchorGuide?.dispose();
    this.actorsRoot.remove(slot.root);
    this.slots.delete(slot.id);
    for (const marker of [slot.ringMesh, slot.facingChevron, slot.guardDome]) {
      marker.geometry.dispose();
      (marker.material as THREE.Material).dispose();
    }
    for (const material of slot.bodyMaterials) material.dispose();
  }

  private async loadSlotModels(slot: ActorVisualSlot, f: FighterSnapshot): Promise<void> {
    slot.loading = true;
    try {
      const [rig, weapon] = await Promise.all([
        slot.rig ? Promise.resolve(slot.rig) : this.models.createCharacterRig(),
        this.models.createWeaponInstance(f.weaponId),
      ]);
      if (this.slots.get(f.id) !== slot) return;

      if (!slot.rig) {
        slot.rig = rig;
        rig.bodyGroup.matrixAutoUpdate = false;
        if (rig.headGroup) rig.headGroup.matrixAutoUpdate = false;

        // 克隆角色本体材质，确保每个白板角色可独立微调阵营衣色与独立触发受击闪白！
        slot.bodyMaterials = [];
        slot.baseColors = [];
        slot.baseEmissives = [];
        const tintColor = f.bodyTintHex ? new THREE.Color(f.bodyTintHex) : null;

        rig.root.traverse((obj) => {
          if (obj instanceof THREE.Mesh && !obj.userData.__isOutline && !obj.userData.__isShadow) {
            const isEye = obj.name.includes('Eye') || (obj.parent?.name ?? '').includes('Eye');
            if (isEye) return;
            const mat = obj.material;
            if (mat instanceof THREE.ShaderMaterial && mat.uniforms.uBaseColor) {
              const clonedMat = mat.clone();
              // 对躯干（非头部球体）应用克制的白板阵营中性色调，区分敌我
              const inBody = this.isDescendantOf(obj, rig.bodyGroup);
              if (inBody && tintColor) {
                (clonedMat.uniforms.uBaseColor!.value as THREE.Color).copy(tintColor);
              }
              obj.material = clonedMat;
              slot.bodyMaterials.push(clonedMat);
              slot.baseColors.push((clonedMat.uniforms.uBaseColor!.value as THREE.Color).clone());
              slot.baseEmissives.push((clonedMat.uniforms.uEmissive!.value as THREE.Color).clone());
            }
          }
        });
        slot.root.add(rig.root);
        const eyes = this.extractHeadEyeLocals(rig.headGroup);
        slot.eyeLocalL.copy(eyes.L);
        slot.eyeLocalR.copy(eyes.R);
      }

      if (slot.weapon) {
        slot.root.remove(slot.weapon.rawMainGroup);
        if (slot.weapon.rawSheathGroup) slot.root.remove(slot.weapon.rawSheathGroup);
      }
      slot.weapon = weapon;
      weapon.rawMainGroup.matrixAutoUpdate = false;
      slot.root.add(weapon.rawMainGroup);
      if (weapon.rawSheathGroup) {
        weapon.rawSheathGroup.matrixAutoUpdate = false;
        slot.root.add(weapon.rawSheathGroup);
      }
    } finally {
      slot.loading = false;
    }
  }

  private extractHeadEyeLocals(headGroup: THREE.Group | null): { L: THREE.Vector3; R: THREE.Vector3 } {
    const defL = new THREE.Vector3(-0.065, 0.035, 0.14);
    const defR = new THREE.Vector3(0.065, 0.035, 0.14);
    if (!headGroup) return { L: defL, R: defR };
    headGroup.updateMatrixWorld(true);
    const invHead = headGroup.matrixWorld.clone().invert();
    const readEyeCenter = (name: string): THREE.Vector3 | null => {
      const obj = headGroup.getObjectByName(name);
      if (!obj) return null;
      const box = new THREE.Box3().setFromObject(obj);
      if (box.isEmpty()) return null;
      return box.getCenter(new THREE.Vector3()).applyMatrix4(invHead);
    };
    return {
      L: readEyeCenter('Eye_L') ?? defL,
      R: readEyeCenter('Eye_R') ?? defR,
    };
  }

  private showParkedOffhand(slot: ActorVisualSlot, f: FighterSnapshot): void {
    const stowed = f.stowedWeaponStates?.vector_duals;
    const deployed = f.weaponId !== 'vector_duals' && !!stowed?.offhandDeployed &&
      typeof stowed.offhandX === 'number' && typeof stowed.offhandZ === 'number';
    if (!deployed) {
      if (slot.parkedOffhand) slot.parkedOffhand.visible = false;
      return;
    }
    if (!slot.parkedOffhand) {
      // Replays may start with the other weapon already equipped.
      const holder = new THREE.Group();
      holder.matrixAutoUpdate = false;
      slot.root.add(holder);
      slot.parkedOffhand = holder;
      this.parkedBladeModel ??= this.models.createWeaponInstance('vector_duals').then(rig => rig.rawSheathGroup);
      void this.parkedBladeModel.then(model => {
        if (model && this.slots.get(slot.id) === slot) {
          const blade = model.clone(true);
          setObjectEnergyGlow(blade, 0, 0);
          holder.add(blade);
        }
      });
    }
    const parked = slot.parkedOffhand;
    parked.matrix.copy(slot.root.matrixWorld).invert().multiply(vectorPinnedMatrix(
      Number(stowed.offhandX), Number(stowed.offhandZ), Number(stowed.offhandYaw ?? 0),
    ));
    parked.matrixWorldNeedsUpdate = true;
    parked.visible = true;
  }

  private isDescendantOf(node: THREE.Object3D, ancestor: THREE.Object3D): boolean {
    let cur: THREE.Object3D | null = node;
    while (cur) {
      if (cur === ancestor) return true;
      cur = cur.parent;
    }
    return false;
  }

  private computeBodyAndHeadMatrices(frame: KinematicFrame): {
    bodyRenderM: THREE.Matrix4;
    headM: THREE.Matrix4;
  } {
    const sy = frame.squash;
    const sxz = 1 / Math.sqrt(Math.max(0.4, sy));
    const rootM = new THREE.Matrix4()
      .makeTranslation(frame.rootPos.x, frame.rootPos.y, frame.rootPos.z)
      .multiply(new THREE.Matrix4().makeRotationY(frame.bodyYaw));

    const bodyM = rootM
      .clone()
      .multiply(new THREE.Matrix4().makeRotationX(frame.bodyPitch))
      .multiply(new THREE.Matrix4().makeRotationZ(frame.bodyRoll));
    const bodyRenderM = bodyM.clone().multiply(new THREE.Matrix4().makeScale(sxz, sy, sxz));

    const neckTop = new THREE.Vector3(0, 1.04, 0).applyMatrix4(bodyRenderM);
    const headPos = new THREE.Vector3(neckTop.x, neckTop.y + 0.28, neckTop.z);
    const headYaw = attackHeadYaw(frame);
    const headPitch = frame.bodyPitch * 0.42 + (frame.slashActive ? 0.04 : 0);
    const headRoll = frame.bodyRoll * 0.50;
    const headM = new THREE.Matrix4()
      .makeTranslation(headPos.x, headPos.y, headPos.z)
      .multiply(new THREE.Matrix4().makeRotationY(headYaw))
      .multiply(new THREE.Matrix4().makeRotationX(headPitch))
      .multiply(new THREE.Matrix4().makeRotationZ(headRoll));

    return { bodyRenderM, headM };
  }

  /** 按 v0.2-draft 统一特效资产协议解析武器对应语义槽位的色板与图层参数 */
  private resolveWeaponVfxPalette(
    weaponId: string,
    cue: VfxCueSlot,
  ): {
    palette: CelSlashPalette | null;
    inkLine: boolean;
    sparkDensity: number;
    opacity: number;
    styleMode?: 'shader' | 'cel_scar' | 'chiburi_whip' | 'fractured_draw' | 'blunt_smash';
  } {
    const bindings = resolveWeaponCatalogEntry(weaponId)?.vfxBindings ?? null;
    const asset = this.vfxRegistry.resolveCue({ cue }, bindings, null);
    if (!asset) return { palette: null, inkLine: true, sparkDensity: 1.0, opacity: 1.0 };
    const ribbonLayer = asset.layers.find((l) => l.kind === 'cel_ribbon' || l.kind === 'cel_arc');
    return {
      palette: resolveCelPalette(asset.palette, ribbonLayer?.paletteOverride),
      inkLine: ribbonLayer?.params?.inkLine ?? true,
      sparkDensity: ribbonLayer?.params?.sparkDensity ?? 1.0,
      opacity: ribbonLayer?.params?.opacity ?? 0.96,
      styleMode: ribbonLayer?.params?.styleMode,
    };
  }

  /** 渲染完整一帧八角笼多角色实战画面 */
  render(frameOut: ArenaFrameOutput, rawDt: number, fxDt = rawDt, manualYawDelta = 0): void {
    if (frameOut.trial && !this.trialGround) {
      this.trialGround = buildTrialGround();
      this.scene.add(this.trialGround);
    }
    if (this.trialGround) this.trialGround.visible = !!frameOut.trial;
    this.arenaRoot.visible = !this.expedition && !frameOut.trial;
    if (this.arenaRoot.visible) this.ensureArenaGeometry(frameOut.arenaRadius);
    this.shakeSeed += fxDt * 60;

    // 清理已离场的角色视觉槽
    const aliveIds = new Set(frameOut.fighters.map((f) => f.id));
    for (const [id, slot] of this.slots) {
      if (!aliveIds.has(id)) {
        this.releaseSlot(slot);
      }
    }

    // 清空单帧瞬态 3D 刀光与火花池
    this.vfx.clear();

    // 1. 逐个更新所有角色骨架、武器、受击闪白与世界空间 3渲2 刀光/光枪
    for (const f of frameOut.fighters) {
      const slot = this.ensureActorSlot(f);
      slot.root.position.set(f.x, 0, f.z);
      slot.root.rotation.y = f.yaw;
      slot.creature?.update(f);
      slot.root.updateMatrixWorld(true);
      this.showParkedOffhand(slot, f);
      if (!slot.anchorGuide && f.controllerKind === 'player' && f.weaponId === 'vector_duals') {
        slot.anchorGuide = new VectorAnchorGuide();
        slot.root.add(slot.anchorGuide.group);
      }
      slot.anchorGuide?.update(f);
      if (f.weaponId === 'vector_duals') slot.vectorTrails ??= new VectorBladeTrails();
      slot.vectorTrails?.render(f, frameOut.matchStats.elapsedSec + frameOut.matchEndElapsed, this.vfx, this.camera.position);

      const kf = f.kinematicFrame;
      const { bodyRenderM, headM } = this.computeBodyAndHeadMatrices(kf);

      if (slot.rig) {
        slot.rig.bodyGroup.matrix.copy(bodyRenderM);
        slot.rig.bodyGroup.matrixWorldNeedsUpdate = true;
        if (slot.rig.headGroup) {
          slot.rig.headGroup.matrix.copy(headM);
          slot.rig.headGroup.matrixWorldNeedsUpdate = true;
        }
      }

      if (slot.weapon) {
        slot.weapon.rawMainGroup.matrix.copy(kf.bladeMatrix);
        slot.weapon.rawMainGroup.matrixWorldNeedsUpdate = true;
        setObjectEnergyGlow(slot.weapon.rawMainGroup, kf.bladeEnergy ?? 0, this.shakeSeed / 60, kf.energyColorHex);
        if (slot.weapon.rawSheathGroup) {
          slot.weapon.rawSheathGroup.matrix.copy(kf.sheathMatrix);
          slot.weapon.rawSheathGroup.matrixWorldNeedsUpdate = true;
          setObjectEnergyGlow(slot.weapon.rawSheathGroup, kf.sheathEnergy ?? 0, this.shakeSeed / 60, kf.energyColorHex);
        }
      }

      // 受击闪白、极限闪避高亮与大招霸体蚀紫金光环反馈
      const isUltCasting = f.state === 'attack' && f.activeMove?.slot === 'ultimate';
      const isVectorUlt = isUltCasting && f.weaponId === 'vector_duals';
      const flashRatio = clamp01(f.hitFlashTimer / 0.11);
      const evadeGlow = clamp01(f.perfectEvadeFlash / 0.42) * 0.55;
      const ultAura = isUltCasting ? 0.42 + 0.22 * (0.5 + 0.5 * Math.sin(this.shakeSeed * 0.28)) : 0;
      for (let i = 0; i < slot.bodyMaterials.length; i++) {
        const m = slot.bodyMaterials[i]!;
        const em = m.uniforms.uEmissive!.value as THREE.Color;
        const baseEm = slot.baseEmissives[i]!;
        if (flashRatio > 0.01) {
          em.setRGB(
            lerp(baseEm.r, 1.0, flashRatio),
            lerp(baseEm.g, 0.96, flashRatio),
            lerp(baseEm.b, 0.90, flashRatio),
          );
        } else if (isVectorUlt) {
          em.copy(baseEm);
          em.g += .10 * ultAura;
          em.b += .06 * ultAura;
        } else if (ultAura > 0.01) {
          em.setRGB(
            lerp(baseEm.r, 0.85, ultAura),
            lerp(baseEm.g, 0.26, ultAura),
            lerp(baseEm.b, 0.94, ultAura),
          );
        } else if (evadeGlow > 0.01) {
          em.setRGB(
            lerp(baseEm.r, 0.35, evadeGlow),
            lerp(baseEm.g, 0.85, evadeGlow),
            lerp(baseEm.b, 1.0, evadeGlow),
          );
        } else {
          em.copy(baseEm);
        }
      }

      // 格挡护弧与弹反亮金提示
      slot.guardDome.visible = f.state === 'guard';
      if (slot.guardDome.visible) {
        const gm = slot.guardDome.material as THREE.MeshBasicMaterial;
        const isParryReady = f.parryWindowTimer > 0;
        gm.color.set(isParryReady ? '#ffe878' : '#7ee8ff');
        gm.opacity = isParryReady ? 0.52 : 0.24;
      }

      // 角色脚环在倒地时隐藏；大招施放期间涌动蚀紫金霸体双环；护盾过载宕机期闪烁橙红警示；死谷成形时浮现金缘微脉动
      slot.ringMesh.visible = f.state !== 'dead';
      slot.facingChevron.visible = f.state !== 'dead';
      if (slot.ringMesh.visible) {
        const rm = slot.ringMesh.material as THREE.MeshBasicMaterial;
        if (isUltCasting) {
          const pulse = 0.5 + 0.5 * Math.sin(this.shakeSeed * 0.32);
          rm.color.set(isVectorUlt ? '#65E3B4' : pulse > 0.5 ? '#e879f9' : '#ffd866');
          rm.opacity = 0.88 + 0.12 * pulse;
          const ultScale = 1.18 + 0.12 * pulse;
          slot.ringMesh.scale.set(ultScale, ultScale, 1);
          const waveProg = (f.moveTime * 2.5) % 1;
          this.vfx.addImpactShockRing(
            new THREE.Vector3(f.x, 0.05, f.z),
            waveProg,
            isVectorUlt ? '#37B993' : '#D946EF',
            1.45,
            { startRadius: 0.42, width: 0.09, ringCount: 2, secondaryHex: isVectorUlt ? '#B5F7D9' : '#FFD866', opacity: 0.85 },
          );
        } else {
          slot.ringMesh.scale.set(1, 1, 1);
          if (f.shieldOverloadTimer > 0) {
            const pulse = 0.55 + 0.45 * Math.sin(this.shakeSeed * 0.25);
            rm.color.set('#ff6b35');
            rm.opacity = 0.55 + 0.35 * pulse;
          } else if (f.valleyScore >= 0.54) {
            const pulse = 0.5 + 0.5 * Math.sin(this.shakeSeed * 0.16);
            rm.color.set('#ffd166');
            rm.opacity = 0.66 + 0.26 * pulse;
          } else {
            rm.color.set(slot.teamColorHex);
            rm.opacity = 0.78;
          }
        }
      }

      // 构建角色世界变换矩阵（用于将局部挥砍刀光、光枪、星芒映射到真实八角笼世界空间）
      const actorWorldM = new THREE.Matrix4()
        .makeTranslation(f.x, 0, f.z)
        .multiply(new THREE.Matrix4().makeRotationY(f.yaw));
      const actorRotM = new THREE.Matrix3().setFromMatrix4(actorWorldM);
      if (f.state === 'evade' && kf.vectorJets) {
        this.vfx.addKinematicFrameExtras(kf, { actorWorldM, stripZ: new THREE.Matrix4(), camPos: this.camera.position, time: f.stateTime });
      }

      // 渲染当前招式 60 采样硬边 3渲2 刀光（优先走 VfxRegistry 语义路由色板）
      if (f.state === 'attack' && f.activeMove) {
        const move = f.activeMove;
        const t = f.moveTime;
        const authored = move.kinematic.evalFrame(t);
        const vector = isVectorAttack(move);
        const stripZ = new THREE.Matrix4().makeTranslation(0, 0, vector ? 0 : -authored.rootPos.z);
        const effects = vector ? vectorEffectsFrame(authored, kf) : kf;

        for (const sw of vector ? [] : move.kinematic.slashWindows) {
          const tLocal = t - sw.start;
          if (tLocal <= sw.tWind + 0.003 || tLocal >= sw.tSlash + sw.trailSpan) continue;
          const tHead =
            tLocal <= sw.tSlash
              ? tLocal
              : Math.min(sw.tHold ?? sw.tSlash, sw.tSlash + (tLocal - sw.tSlash) * 0.25);
          const tTail = Math.max(sw.tWind, tLocal - sw.trailSpan);
          if (tHead - tTail < 0.003) continue;

          const decay = clamp01((tLocal - sw.tSlash) / sw.trailSpan);
          const SAMPLES = 48;
          const samples: SlashArcSample[] = [];
          const rotMat = new THREE.Matrix3();

          for (let i = 0; i <= SAMPLES; i++) {
            const u = i / SAMPLES;
            const ts = lerp(tHead, tTail, u);
            const localBm = stripZ.clone().multiply(sw.sampleMatrix(ts));
            const connected = f.attackTransition
              ? connectGrip(localBm, f.attackTransition[sw.source], poseWeight(sw.start + ts)) : localBm;
            const worldBm = actorWorldM.clone().multiply(connected);
            const sampled = sampleSlashWindowPoints(sw, worldBm, u, rotMat);
            samples.push({
              pIn: sampled.pIn,
              pOut: sampled.pOut,
              edgeDir: sampled.edgeDir,
              tipDir: sampled.tipDir,
              u,
            });
          }

          // 语义槽位解析：优先尊重招式显式声明的 hueSlot，其次按副手/强化/主斩路由
          const cueSlot: VfxCueSlot =
            sw.hueSlot ??
            (sw.source === 'sheath'
              ? 'slash_offhand'
              : sw.palette === 'katana_draw_blue' || move.slot === 'ultimate'
                ? 'slash_heavy'
                : 'slash_primary');
          const resolved = this.resolveWeaponVfxPalette(f.weaponId, cueSlot);
          const renderStyle = sw.renderStyle ?? resolved.styleMode ?? 'shader';
          this.vfx.addCelSlashArc(
            samples,
            decay,
            sw.power,
            renderStyle !== 'shader' ? sw.palette : (resolved.palette ?? sw.palette),
            {
              inkLine: resolved.inkLine,
              sparkDensity: resolved.sparkDensity,
              opacity: resolved.opacity,
              renderStyle,
              camPos: this.camera.position,
            },
          );
        }

        this.vfx.addKinematicFrameExtras(effects, {
          actorWorldM,
          stripZ,
          camPos: this.camera.position,
          time: f.moveTime,
        });

        if (kf.chargeGlint) {
          const glintAsset = this.vfxRegistry.resolveCue(
            { cue: 'charge_glint' },
            resolveWeaponCatalogEntry(f.weaponId)?.vfxBindings,
          );
          const worldPos = kf.chargeGlint.pos.clone().applyMatrix4(actorWorldM);
          this.vfx.addChargeGlint(
            worldPos,
            kf.chargeGlint.intensity,
            glintAsset?.palette.coreHex ?? kf.chargeGlint.colorHex,
            glintAsset?.palette.edgeHex ?? '#FFFFFF',
          );
        }

        if (effects.thrustLance) {
          const thrustResolved = this.resolveWeaponVfxPalette(f.weaponId, 'thrust_pierce');
          const worldOrigin = effects.thrustLance.origin.clone().applyMatrix4(actorWorldM);
          const worldDir = effects.thrustLance.dir.clone().applyMatrix3(actorRotM).normalize();
          this.vfx.addCelThrustLance(
            worldOrigin,
            worldDir,
            effects.thrustLance.length,
            effects.thrustLance.progress,
            effects.thrustLance.decay,
            thrustResolved.palette ?? undefined,
          );
        }

        if (effects.impactShock) {
          const shockAsset = this.vfxRegistry.resolveCue(
            { cue: 'impact_heavy' },
            resolveWeaponCatalogEntry(f.weaponId)?.vfxBindings,
          );
          const worldPos = effects.impactShock.pos.clone().applyMatrix4(actorWorldM);
          this.vfx.addImpactShockRing(
            worldPos,
            effects.impactShock.progress,
            vector ? effects.impactShock.colorHex : (shockAsset?.palette.coreHex ?? effects.impactShock.colorHex),
            effects.impactShock.maxRadius,
            {
              ringCount: 2,
              secondaryHex: shockAsset?.palette.rimHex ?? '#FFFFFF',
            },
          );
        }
      }

      // 渲染强控蓝晶封锁（7 根多面蓝色晶刺 + 倒计时锁环）
      if (f.immobilizedTimer > 0 && f.immobilizedDuration > 0 && f.state !== 'dead') {
        const lockProgress = 1 - clamp01(f.immobilizedTimer / Math.max(0.05, f.immobilizedDuration));
        this.vfx.addCrystalPrisonSpikes(
          new THREE.Vector3(f.x, 0.94, f.z),
          lockProgress,
          this.camera.position,
          f.immobilizedColorHex ?? '#38B6FF',
        );
      }
    }

    // 2. 渲染世界空间瞬态打击/弹反/拼刀/闪避脉冲与脱手远程弹丸实体
    for (const pulse of frameOut.pulses) {
      this.renderWorldPulse(pulse);
    }
    if (frameOut.projectiles && frameOut.projectiles.length > 0) {
      this.vfx.addProjectileEntities(frameOut.projectiles, this.camera.position);
    }

    // 2.5 同步「红眼式 · 残影归一」（纯暗色剪影 + 贡献深浅眼眸光锋回流合并）
    this.syncEchoFlashes(frameOut.echoFlashes, frameOut.fighters);

    // 3. 更新动作游戏动态跟拍运镜（偏向玩家、兼顾交战群体重心 + 受击微震 + 慢动作聚焦）
    this.updateTacticalCamera(frameOut, rawDt, manualYawDelta);

    // 「残影归一」慢动作（包含子弹时间内的残影归一）：柔和压低场景明度，让暗色残影与双眸光锋干净跳出而绝不刺眼糊屏
    const slowAmt = frameOut.echoSlowActive ? clamp01(frameOut.echoSlowFactor) : 0;
    const baseBg = frameOut.bulletTimeActive ? new THREE.Color('#101927') : new THREE.Color('#19212c');
    const convDarkBg = frameOut.bulletTimeActive ? new THREE.Color('#060a13') : new THREE.Color('#0c111d');
    const bgTarget = slowAmt > 0.01 ? baseBg.lerp(convDarkBg, slowAmt) : baseBg;
    (this.scene.background as THREE.Color).lerp(bgTarget, Math.min(1, rawDt * 18));
    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.color.copy(this.scene.background as THREE.Color);
    }
    if (this.floorSlabMat) {
      const baseFloor = frameOut.bulletTimeActive ? new THREE.Color('#bcc7d6') : new THREE.Color('#d7dde6');
      const darkFloor = frameOut.bulletTimeActive ? new THREE.Color('#273245') : new THREE.Color('#3c485c');
      const targetFloorCol = baseFloor.lerp(darkFloor, slowAmt * 0.88);
      this.floorSlabMat.color.lerp(targetFloorCol, Math.min(1, rawDt * 18));
    }
    if (this.floorRailMat) {
      const targetRailCol = new THREE.Color('#57c4e5').lerp(new THREE.Color('#ffd166'), slowAmt * 0.52);
      this.floorRailMat.color.lerp(targetRailCol, Math.min(1, rawDt * 16));
      this.floorRailMat.opacity = lerp(0.38, 0.72, slowAmt);
    }

    // 保持全局主光方向稳定
    void SHARED_LIGHT_DIR;
    this.renderer.render(this.scene, this.camera);
  }

  /**
   * 同步「红眼式 · 残影归一」：
   * 1. 只保留克制的暗色透明残影剪影，严格按 contributionDepth 区分显影深浅；
   * 2. 每道残影的真正双眼（Eye_L / Eye_R）点亮随贡献明暗分级的锐利「红眼」光锋；
   * 3. 全数残影带着各自双眼曳光丝平滑滑入当前施招者体内与双眸，重合刹那融成一双耀眼凝练的终结眼芒。
   */
  private syncEchoFlashes(echoFlashes: EchoFlashInstance[], fighters: readonly FighterSnapshot[]): void {
    const activeIds = new Set<number>();
    for (const e of echoFlashes) activeIds.add(e.id);

    for (const [id, vis] of this.echoVisuals) {
      if (!activeIds.has(id)) {
        this.echoRoot.remove(vis.container);
        for (const m of vis.materials) m.dispose();
        vis.slashGeo?.dispose();
        this.echoVisuals.delete(id);
      }
    }

    const fighterMap = new Map<string, FighterSnapshot>();
    for (const f of fighters) fighterMap.set(f.id, f);

    const eyeItems: RedEyeEchoRenderItem[] = [];

    for (const echo of echoFlashes) {
      const liveAttacker = fighterMap.get(echo.attackerId);
      let vis = this.echoVisuals.get(echo.id);
      if (!vis) {
        const created = this.createEchoVisual(echo, liveAttacker);
        if (!created) continue;
        vis = created;
        this.echoVisuals.set(echo.id, vis);
        this.echoRoot.add(vis.container);
      }

      const u = clamp01(echo.age / Math.max(0.05, echo.duration));
      const depth = clamp01(echo.contributionDepth);
      // 0.00~0.18 在各出招原位定格显形姿势与同色刀光；0.18~0.68 顺畅滑入施招者本体重合归一；后段消隐
      const bodyEnv = u < 0.08 ? u / 0.08 : u < 0.56 ? 1.0 : Math.pow(clamp01(1 - (u - 0.56) / (0.28 + 0.14 * depth)), 1.45);
      const echoOpacity = (0.14 + 0.36 * depth) * bodyEnv;

      for (const m of vis.materials) {
        m.opacity = echoOpacity;
      }

      const destX = liveAttacker ? liveAttacker.x : echo.worldX;
      const destZ = liveAttacker ? liveAttacker.z : echo.worldZ;
      const destYaw = liveAttacker ? liveAttacker.yaw : echo.yaw;

      const stagger = Math.min(0.10, echo.rankIndex * 0.032);
      const rawMerge = clamp01((u - 0.18 - stagger) / 0.50);
      const mergeU = rawMerge * rawMerge * (3 - 2 * rawMerge);

      if (echo.stationaryEcho) {
        vis.actorRoot.position.set(vis.startX, 0, vis.startZ);
        vis.actorRoot.rotation.y = vis.startYaw;
      } else {
        let yawDiff = destYaw - vis.startYaw;
        while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
        while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
        const curYaw = vis.startYaw + yawDiff * mergeU;

        vis.actorRoot.position.set(lerp(vis.startX, destX, mergeU), 0, lerp(vis.startZ, destZ, mergeU));
        vis.actorRoot.rotation.y = curYaw;
      }
      vis.actorRoot.updateMatrixWorld(true);

      const startActorM = new THREE.Matrix4()
        .makeTranslation(vis.startX, 0, vis.startZ)
        .multiply(new THREE.Matrix4().makeRotationY(vis.startYaw));
      const startHeadWorldM = startActorM.multiply(vis.headM);
      const curHeadWorldM = vis.actorRoot.matrixWorld.clone().multiply(vis.headM);

      const eyeStartL = vis.eyeLocalL.clone().applyMatrix4(startHeadWorldM);
      const eyeStartR = vis.eyeLocalR.clone().applyMatrix4(startHeadWorldM);
      const eyeCurL = vis.eyeLocalL.clone().applyMatrix4(curHeadWorldM);
      const eyeCurR = vis.eyeLocalR.clone().applyMatrix4(curHeadWorldM);

      let eyeDestL = eyeCurL.clone();
      let eyeDestR = eyeCurR.clone();
      const attackerSlot = this.slots.get(echo.attackerId);
      if (attackerSlot && attackerSlot.rig?.headGroup) {
        attackerSlot.root.updateMatrixWorld(true);
        const dstHeadM = attackerSlot.rig.headGroup.matrixWorld;
        eyeDestL = attackerSlot.eyeLocalL.clone().applyMatrix4(dstHeadM);
        eyeDestR = attackerSlot.eyeLocalR.clone().applyMatrix4(dstHeadM);
      } else if (attackerSlot?.creature) {
        const body = attackerSlot.creature.body;
        body.updateWorldMatrix(true, false);
        eyeDestL = vis.eyeLocalL.clone().applyMatrix4(body.matrixWorld);
        eyeDestR = vis.eyeLocalR.clone().applyMatrix4(body.matrixWorld);
      } else if (liveAttacker) {
        const dstHead = this.computeBodyAndHeadMatrices(liveAttacker.kinematicFrame).headM;
        const dstActorM = new THREE.Matrix4()
          .makeTranslation(liveAttacker.x, 0, liveAttacker.z)
          .multiply(new THREE.Matrix4().makeRotationY(liveAttacker.yaw));
        const dstHM = dstActorM.multiply(dstHead);
        eyeDestL = vis.eyeLocalL.clone().applyMatrix4(dstHM);
        eyeDestR = vis.eyeLocalR.clone().applyMatrix4(dstHM);
      }

      eyeItems.push({
        id: echo.id,
        eyeStartL,
        eyeStartR,
        eyeCurL,
        eyeCurR,
        eyeDestL,
        eyeDestR,
        colorHex: echo.colorHex,
        contributionDepth: depth,
        ageRatio: u,
        mergeRatio: mergeU,
        rankIndex: echo.rankIndex,
        isConvergence: echo.isConvergence,
        stationaryEcho: Boolean(echo.stationaryEcho),
      });
    }

    if (eyeItems.length > 0) {
      this.vfx.addRedEyeConvergenceBatch(eyeItems, this.camera.position);
    }
  }

  private createEchoVisual(echo: EchoFlashInstance, liveAttacker?: FighterSnapshot): EchoVisualInstance | null {
    const attackerSlot = this.slots.get(echo.attackerId);
    const creature = isCreature(echo.weaponId) ? new CreatureModel(echo.weaponId) : null;
    let rigSource: CharacterRigInstance | null = attackerSlot?.rig ?? null;
    let weaponSource: LoadedWeaponRig | null = attackerSlot?.weapon ?? null;
    let eyeLocalL = attackerSlot?.eyeLocalL.clone() ?? new THREE.Vector3(-0.065, 0.035, 0.14);
    let eyeLocalR = attackerSlot?.eyeLocalR.clone() ?? new THREE.Vector3(0.065, 0.035, 0.14);

    if (!creature && (!rigSource || !weaponSource)) {
      for (const slot of this.slots.values()) {
        if (slot.rig && (!rigSource || slot.weaponId === echo.weaponId)) {
          rigSource = slot.rig;
          eyeLocalL = slot.eyeLocalL.clone();
          eyeLocalR = slot.eyeLocalR.clone();
        }
        if (slot.weapon && slot.weaponId === echo.weaponId) {
          weaponSource = slot.weapon;
        }
      }
    }
    if (!rigSource && !creature) return null;

    const startX = echo.worldX;
    const startZ = echo.worldZ;

    const container = new THREE.Group();
    container.name = `EchoFlash_${echo.id}`;

    const actorRoot = new THREE.Group();
    actorRoot.position.set(startX, 0, startZ);
    actorRoot.rotation.y = echo.yaw;

    const { bodyRenderM, headM } = this.computeBodyAndHeadMatrices(echo.kinematicSnapshot);
    if (creature) {
      creature.poseAtAttackEcho();
      creature.body.updateMatrix();
      bodyRenderM.copy(creature.body.matrix);
      headM.copy(creature.body.matrix);
      eyeLocalL.copy(creature.eyeLeft);
      eyeLocalR.copy(creature.eyeRight);
    }
    const matSet = new Set<THREE.MeshBasicMaterial>();
    const collectMats = (obj: THREE.Object3D, out: Set<THREE.MeshBasicMaterial>): void => {
      obj.traverse((child) => {
        if (child instanceof THREE.Mesh && child.material instanceof THREE.MeshBasicMaterial) {
          out.add(child.material);
        }
      });
    };

    const depth = clamp01(echo.contributionDepth);
    // 全残影（躯干/头部/武器/历史刀光弧线）严格共用完全一致的暗彩基色与完全一致的透明度，突出双眼光锋
    const silhouetteHex = `#${new THREE.Color('#182032').lerp(new THREE.Color(echo.colorHex), 0.32).getHexString()}`;
    const initOpacity = 0.14 + 0.36 * depth;

    const bodyGhost = cloneAsEchoGhost(creature?.body ?? rigSource!.bodyGroup, silhouetteHex, initOpacity, THREE.NormalBlending);
    bodyGhost.matrixAutoUpdate = false;
    bodyGhost.matrix.copy(bodyRenderM);
    bodyGhost.matrixWorldNeedsUpdate = true;
    collectMats(bodyGhost, matSet);
    actorRoot.add(bodyGhost);

    if (!creature && rigSource?.headGroup) {
      const headGhost = cloneAsEchoGhost(rigSource.headGroup, silhouetteHex, initOpacity, THREE.NormalBlending);
      headGhost.matrixAutoUpdate = false;
      headGhost.matrix.copy(headM);
      headGhost.matrixWorldNeedsUpdate = true;
      collectMats(headGhost, matSet);
      actorRoot.add(headGhost);
    }

    if (!creature && weaponSource) {
      const bladeGhost = cloneAsEchoGhost(weaponSource.rawMainGroup, silhouetteHex, initOpacity, THREE.NormalBlending);
      bladeGhost.matrixAutoUpdate = false;
      bladeGhost.matrix.copy(echo.kinematicSnapshot.bladeMatrix);
      bladeGhost.matrixWorldNeedsUpdate = true;
      collectMats(bladeGhost, matSet);
      actorRoot.add(bladeGhost);

      if (weaponSource.rawSheathGroup) {
        const sheathGhost = cloneAsEchoGhost(weaponSource.rawSheathGroup, silhouetteHex, initOpacity, THREE.NormalBlending);
        sheathGhost.matrixAutoUpdate = false;
        sheathGhost.matrix.copy(echo.kinematicSnapshot.sheathMatrix);
        sheathGhost.matrixWorldNeedsUpdate = true;
        collectMats(sheathGhost, matSet);
        actorRoot.add(sheathGhost);
      }
    }

    // 保留该次攻击原本挥出的平滑刀光弧影：同颜色、同透明度、随残影姿态一并移动归一
    let slashGeo: THREE.BufferGeometry | null = null;
    if (echo.echoArcPoints && echo.echoArcPoints.length >= 2) {
      slashGeo = this.buildEchoSlashGhostGeometry(echo.echoArcPoints);
      if (slashGeo) {
        const slashMat = new THREE.MeshBasicMaterial({
          color: new THREE.Color(silhouetteHex),
          transparent: true,
          opacity: initOpacity,
          depthWrite: false,
          blending: THREE.NormalBlending,
          side: THREE.DoubleSide,
        });
        matSet.add(slashMat);
        const slashMesh = new THREE.Mesh(slashGeo, slashMat);
        slashMesh.renderOrder = 6;
        actorRoot.add(slashMesh);
      }
    }

    container.add(actorRoot);

    return {
      id: echo.id,
      attackerId: echo.attackerId,
      container,
      actorRoot,
      materials: Array.from(matSet),
      slashGeo,
      contributionDepth: depth,
      isConvergence: echo.isConvergence,
      startX,
      startZ,
      startYaw: echo.yaw,
      headM: headM.clone(),
      eyeLocalL,
      eyeLocalR,
    };
  }

  /** 构建与角色残影姿势绑定的光滑同色同透历史刀光（弯月/直刺双形态，零锯齿、零发光刺眼） */
  private buildEchoSlashGhostGeometry(arcPts: readonly EchoArcSamplePoint[]): THREE.BufferGeometry | null {
    if (arcPts.length < 2) return null;

    let smoothIn: THREE.Vector3[];
    let smoothOut: THREE.Vector3[];

    if (arcPts.length >= 4) {
      const rawIn = arcPts.map((p) => new THREE.Vector3(...p.pIn));
      const rawOut = arcPts.map((p) => new THREE.Vector3(...p.pOut));
      const cIn = new THREE.CatmullRomCurve3(rawIn, false, 'centripetal');
      const cOut = new THREE.CatmullRomCurve3(rawOut, false, 'centripetal');
      const SEGS = 44;
      smoothIn = cIn.getPoints(SEGS);
      smoothOut = cOut.getPoints(SEGS);
    } else {
      const p0 = new THREE.Vector3(...arcPts[0]!.pIn);
      const p1 = new THREE.Vector3(...arcPts[arcPts.length - 1]!.pOut);
      const dir = p1.clone().sub(p0);
      if (dir.lengthSq() < 1e-6) return null;
      const side = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
      if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
      smoothIn = [];
      smoothOut = [];
      const SEGS = 10;
      for (let i = 0; i <= SEGS; i++) {
        const u = i / SEGS;
        const mid = p0.clone().lerp(p1, u);
        const w = 0.065 * Math.sin(u * Math.PI);
        smoothIn.push(mid.clone().addScaledVector(side, -w));
        smoothOut.push(mid.clone().addScaledVector(side, w));
      }
    }

    const n = smoothIn.length;
    const positions = new Float32Array(n * 2 * 3);
    const indices: number[] = [];

    for (let i = 0; i < n; i++) {
      const u = i / (n - 1);
      const pOut = smoothOut[i]!;
      const pInRaw = smoothIn[i]!;
      // 首尾自然收尖为平滑月牙刀锋形状
      const headPinch = clamp01(u / 0.08);
      const tailPinch = u <= 0.22 ? 1.0 : Math.pow(clamp01(1 - (u - 0.22) / 0.78), 1.45);
      const pIn = arcPts.length >= 4 ? pOut.clone().lerp(pInRaw, headPinch * tailPinch) : pInRaw;

      const idx = i * 6;
      positions[idx] = pOut.x;
      positions[idx + 1] = pOut.y;
      positions[idx + 2] = pOut.z;
      positions[idx + 3] = pIn.x;
      positions[idx + 4] = pIn.y;
      positions[idx + 5] = pIn.z;

      if (i < n - 1) {
        const a = i * 2;
        indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(indices);
    return geo;
  }

  private renderWorldPulse(pulse: WorldVfxPulse): void {
    const progress = clamp01(pulse.age / Math.max(0.01, pulse.duration));
    if (pulse.kind === 'vector_grip') {
      this.vfx.addImpactShockRing(pulse.pos, progress, pulse.colorHex, pulse.scale, { ringCount: 1 });
      return;
    }
    if (pulse.kind === 'vector_cleave') {
      this.vfx.addVectorCleave(pulse.pos, pulse.tangentYaw ?? 0, progress, this.camera.position);
      return;
    }
    if (pulse.kind === 'telegraph_flash') {
      // 敌方出刀前摇凌厉 3D 星芒 + 预警扩散细环（大招 scale >= 1.6 时追加双层蚀紫金圈）
      const spike = progress < 0.22 ? progress / 0.22 : clamp01(1 - (progress - 0.22) / 0.78);
      const isUltPulse = pulse.scale >= 1.6;
      this.vfx.addChargeGlint(pulse.pos, spike * 2.15 * pulse.scale, pulse.colorHex, isUltPulse ? '#FFD866' : '#FFFFFF');
      this.vfx.addImpactShockRing(
        new THREE.Vector3(pulse.pos.x, 0.05, pulse.pos.z),
        progress,
        pulse.colorHex,
        1.15 * pulse.scale,
        {
          startRadius: 0.14,
          width: isUltPulse ? 0.12 : 0.08,
          ringCount: isUltPulse ? 2 : 1,
          secondaryHex: isUltPulse ? '#FFD866' : '#FFFFFF',
          opacity: isUltPulse ? 0.92 : 0.75,
        },
      );
      return;
    }

    if (pulse.kind === 'shock_ring') {
      const shockAsset = this.vfxRegistry.resolveCue({ cue: 'impact_heavy' });
      this.vfx.addImpactShockRing(
        pulse.pos,
        progress,
        pulse.colorHex || shockAsset?.palette.coreHex || '#FFD479',
        1.25 * pulse.scale,
        { ringCount: 2, secondaryHex: '#FFFFFF' },
      );
      return;
    }

    if (pulse.kind === 'perfect_evade') {
      const evadeAsset = this.vfxRegistry.resolveCue({ cue: 'evade_aura' });
      const col = evadeAsset?.palette.coreHex ?? pulse.colorHex;
      this.vfx.addImpactShockRing(pulse.pos, progress, col, 1.35 * pulse.scale, {
        ringCount: 2,
        secondaryHex: evadeAsset?.palette.edgeHex ?? '#FFFFFF',
      });
      this.vfx.addHitSparkBurst(pulse.pos, progress, col, 0.85 * pulse.scale, pulse.seed, {
        particleCount: 10,
        primaryHex: '#FFFFFF',
      });
      return;
    }

    if (pulse.kind === 'clash_spark') {
      const clashAsset = this.vfxRegistry.resolveCue({ cue: 'impact_heavy' });
      const spike = progress < 0.18 ? progress / 0.18 : clamp01(1 - (progress - 0.18) / 0.82);
      // 1. 中心高对比白金十字交锋星芒
      this.vfx.addChargeGlint(pulse.pos, spike * 2.25 * pulse.scale, '#FFFFFF', pulse.colorHex || '#FFE066');
      // 2. 高密度爆裂金属火星
      this.vfx.addHitSparkBurst(
        pulse.pos,
        progress,
        pulse.colorHex || clashAsset?.palette.coreHex || '#FFE066',
        1.18 * pulse.scale,
        pulse.seed,
        {
          particleCount: 30,
          primaryHex: '#FFFFFF',
          opacity: 1.0,
        },
      );
      // 3. 剑锋对撞扩散双环气浪
      this.vfx.addImpactShockRing(
        new THREE.Vector3(pulse.pos.x, 0.08, pulse.pos.z),
        progress,
        '#FFF0A6',
        1.15 * pulse.scale,
        { startRadius: 0.16, width: 0.10, ringCount: 2, secondaryHex: '#FFFFFF' },
      );
      return;
    }

    if (pulse.kind === 'vector_hit' && pulse.sound !== 'graze') {
      this.vfx.addImpactShockRing(pulse.pos, progress, pulse.colorHex, 1.35 * pulse.scale,
        { ringCount: 2, secondaryHex: '#E4FFF5' });
    }
    const hitAsset = this.vfxRegistry.resolveCue({ cue: 'impact_hit' });
    const particleCount = pulse.sound === 'graze' ? 3 : pulse.kind === 'parry_spark' ? 20 : 12;
    this.vfx.addHitSparkBurst(
      pulse.pos,
      progress,
      pulse.colorHex || hitAsset?.palette.sparkBHex || '#FFE082',
      pulse.scale,
      pulse.seed,
      {
        particleCount,
        primaryHex: hitAsset?.palette.sparkAHex ?? '#FFFFFF',
      },
    );
  }

  private followCameraYaw(current: number, desired: number, limitDeg: number, track: boolean,
    subject: string, manualDelta: number, dt: number): number {
    if (!this.camInitialized || subject !== this.orbit.subject) {
      this.orbit = { speed: 0, edgeSeconds: 0, mode: 'watch', subject };
    }
    const orbit = this.orbit;
    if (manualDelta) {
      orbit.mode = 'manual';
      orbit.speed = orbit.edgeSeconds = 0;
      return current + manualDelta;
    }
    if (!this.camInitialized || !track) {
      if (orbit.mode !== 'manual') orbit.mode = 'watch';
      orbit.speed = orbit.edgeSeconds = 0;
      return current;
    }

    this.camera.updateMatrixWorld();
    const ndc = this.orbitProbe.project(this.camera);
    const edge = ndc.z < -1 || ndc.z > 1 ? Infinity : Math.max(Math.abs(ndc.x), Math.abs(ndc.y));
    if (edge < 0.66) {
      orbit.mode = 'watch';
      orbit.edgeSeconds = 0;
    } else if (orbit.mode === 'watch') {
      orbit.edgeSeconds = edge > 0.86 ? orbit.edgeSeconds + dt : 0;
      if (orbit.edgeSeconds >= 0.30) orbit.mode = 'correct';
    }
    if (orbit.mode !== 'correct') {
      const brake = -Math.expm1(-10 * dt);
      const travel = orbit.speed * brake / 10;
      orbit.speed *= 1 - brake;
      return current + travel;
    }
    const delta = desired - current;
    let arc = Math.atan2(Math.sin(delta), Math.cos(delta));
    // 正后方换侧时沿原转向继续，避免在 ±π 之间来回改向。
    if (Math.abs(arc) > Math.PI * 0.97 && Math.abs(orbit.speed) > 0.04) {
      arc = Math.sign(orbit.speed) * Math.abs(arc);
    }
    const limit = THREE.MathUtils.degToRad(limitDeg);
    const error = Math.max(0, Math.abs(arc) - THREE.MathUtils.degToRad(4));
    const wanted = Math.sign(arc) * Math.min(limit, error * 1.2);
    const initial = THREE.MathUtils.clamp(orbit.speed, -limit, limit);
    const response = 3;
    const blend = -Math.expm1(-response * dt);
    orbit.speed = lerp(initial, wanted, blend);
    return current + wanted * dt + (initial - wanted) * blend / response;
  }

  private updateTacticalCamera(frameOut: ArenaFrameOutput, rawDt: number, manualYawDelta = 0): void {
    const fighters = frameOut.fighters;
    if (fighters.length === 0) return;

    const player = fighters.find((f) => f.controllerKind === 'player') ?? fighters[0]!;
    const liveEnemy = (id?: string | null) => id ? fighters.find(f =>
      f.id === id && f.team !== player.team && f.state !== 'dead') : undefined;
    const enemy = player.state === 'dead' ? undefined :
      liveEnemy(player.instinctTargetId) ?? liveEnemy(player.lockedTargetId);
    const spread = enemy ? Math.hypot(enemy.x - player.x, enemy.z - player.z) : 3.2;
    const offsetX = this.camTarget.x - this.camPos.x;
    const offsetZ = this.camTarget.z - this.camPos.z;
    const currentYaw = this.camInitialized ? Math.atan2(offsetX, offsetZ) : Math.PI;
    const desiredYaw = enemy && spread > 0.05 ? Math.atan2(enemy.x - player.x, enemy.z - player.z)
      : player.yaw + attackHeadYaw(player.kinematicFrame);
    const track = enemy ? spread > 0.05 : player.state === 'move' && !frameOut.bulletTimeActive;
    const limitDeg = enemy ? lerp(14, 32, THREE.MathUtils.smoothstep(spread, 1.4, 5)) : 22;
    // 观察敌人躯干或前方四米的路面；只在它持续贴近画面边缘时调整方位。
    const ahead = enemy ? spread : 4;
    this.orbitProbe.set(player.x + Math.sin(desiredYaw) * ahead, enemy ? 0.9 : 0.1, player.z + Math.cos(desiredYaw) * ahead);
    const yaw = this.followCameraYaw(currentYaw, desiredYaw, limitDeg, track, enemy?.id ?? player.id, manualYawDelta, rawDt);
    const forwardX = Math.sin(yaw), forwardZ = Math.cos(yaw);
    const framedDistance = frameOut.trial ? Math.min(14, spread) : spread;
    const targetWeight = spread > 0 ? 0.36 * framedDistance / spread : 0;
    let focusX = enemy ? lerp(player.x, enemy.x, targetWeight) : player.x + forwardX * 1.25;
    let focusZ = enemy ? lerp(player.z, enemy.z, targetWeight) : player.z + forwardZ * 1.25;

    if (frameOut.echoSlowActive && frameOut.echoConvergencePoint) {
      const bf = clamp01(frameOut.echoSlowFactor) * 0.46;
      focusX = lerp(focusX, frameOut.echoConvergencePoint.x, bf);
      focusZ = lerp(focusZ, frameOut.echoConvergencePoint.z, bf);
    }

    // 单独缓动相对玩家的取景偏移，换敌不甩画面，跑动时镜头仍能跟上玩家。
    const leadX = focusX - player.x, leadZ = focusZ - player.z;
    const leadDelta = Math.hypot(leadX - this.camFocusOffset.x, leadZ - this.camFocusOffset.y);
    const leadAlpha = this.camInitialized ? Math.min(-Math.expm1(-2 * rawDt), 3.5 * rawDt / Math.max(leadDelta, 1e-6)) : 1;
    this.camFocusOffset.x = lerp(this.camFocusOffset.x, leadX, leadAlpha);
    this.camFocusOffset.y = lerp(this.camFocusOffset.y, leadZ, leadAlpha);
    const desiredTarget = new THREE.Vector3(player.x + this.camFocusOffset.x, 0.72, player.z + this.camFocusOffset.y);
    const echoZoom = frameOut.echoSlowActive ? lerp(1.0, 0.78, clamp01(frameOut.echoSlowFactor)) : 1.0;
    const zoomScale = Math.max(lerp(0.94, 1.32, clamp01((framedDistance - 2.6) / 7.5)), framedDistance * 0.105)
      * (frameOut.bulletTimeActive ? 0.93 : 1.0) * echoZoom;
    const alpha = this.camInitialized ? 1 - Math.exp(-6.5 * rawDt) : 1;
    this.camTarget.lerp(desiredTarget, alpha);
    const zoomAlpha = this.camInitialized ? -Math.expm1(-2.5 * rawDt) : 1;
    const radius = lerp(Math.hypot(offsetX, offsetZ), 9.45 * zoomScale, zoomAlpha);
    this.camPos.set(
      this.camTarget.x - forwardX * radius,
      lerp(this.camPos.y, 8.15 * zoomScale, zoomAlpha),
      this.camTarget.z - forwardZ * radius,
    );
    this.camInitialized = true;

    // 命中/弹反/拼刀屏幕高频微震
    const shake = frameOut.cameraShake;
    const sx = shake > 0.002 ? Math.sin(this.shakeSeed * 2.7) * shake * 0.45 : 0;
    const sy = shake > 0.002 ? Math.cos(this.shakeSeed * 3.5) * shake * 0.32 : 0;

    this.camera.position.set(this.camPos.x + sx, this.camPos.y + sy, this.camPos.z);
    this.camera.lookAt(this.camTarget.x + sx * 0.4, this.camTarget.y, this.camTarget.z);
  }
}
