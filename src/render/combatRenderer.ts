/**
 * 光点计划：八角笼 — 统一 Three.js 3渲2 核心渲染器（游戏本体与 3D 动作查看器严格共用）
 *
 * 视觉管线：
 * - 三段硬阶梯 3渲2 光照 + 焊接法线反面墨线描边 + 实时投影地面平面阴影；
 * - 角色 Body / Head 分离骨骼驱动（挤压拉伸 + 头部视线锁敌）；
 * - 武器 Blade / Sheath 独立双持驱动；
 * - 60 采样硬边 3渲2 弯月刀光 + 菱形切风火花 + 穿心白金光枪 + 冲击波环；
 * - 同时支持 KinematicMoveSpec（高精度挥砍平面动力学）与 ActionAssetData JSON 预览。
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type {
  ActionAssetData,
  SocketDefinition,
  VfxAssetData,
  VfxAssetId,
  VfxCueSlot,
  WeaponCatalogEntry,
} from './actionTypes.js';
import { cloneAsEchoGhost, createCelMaterial, setObjectEnergyGlow } from './celMaterial.js';
import { HitboxVisualizer } from './hitboxVisualizer.js';
import {
  ModelRegistry,
  listWeaponCatalogEntries,
  resolveWeaponCatalogEntry,
  type CharacterRigInstance,
  type LoadedWeaponRig,
} from './modelLoader.js';
import { evaluateActionPose, type EvaluatedPose } from './rig.js';
import { clamp01, lerp, sampleSlashWindowPoints, type KinematicFrame, type KinematicMoveSpec } from './swingRig.js';
import { VfxRegistry } from './vfxRegistry.js';
import { VfxSystem, type SlashArcSample } from './vfxSystem.js';

export type CameraPresetKey = 'iso' | 'top' | 'side' | 'front' | 'weapon';

export interface RenderToggleOptions {
  showTrail: boolean;
  showHitbox: boolean;
  showEcho: boolean;
  showWall: boolean;
  showCharacter?: boolean;
  showWeapon?: boolean;
  showSockets?: boolean;
}

export class CombatRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly models = new ModelRegistry();
  readonly hitboxes = new HitboxVisualizer();
  readonly vfx = new VfxSystem();
  readonly vfxRegistry = new VfxRegistry();

  private readonly container: HTMLElement;
  private readonly actorRoot = new THREE.Group();
  private readonly echoGroup = new THREE.Group();
  private readonly wallPillar: THREE.Mesh;

  private characterRig: CharacterRigInstance | null = null;
  private weaponRig: LoadedWeaponRig | null = null;
  private characterLabel = '加载中...';
  private weaponLabel = '加载中...';
  private activeWeaponKey = 'one_handed_sword';
  private activeWeaponMeta: WeaponCatalogEntry =
    resolveWeaponCatalogEntry('one_handed_sword') ?? listWeaponCatalogEntries()[0]!;
  private customSocketsOverride: SocketDefinition[] | null = null;
  private customVfxBindingsOverride: Record<VfxCueSlot, VfxAssetId> | null = null;
  private vfxOverrideBindings: Record<VfxCueSlot, VfxAssetId> | null = null;

  private echoCacheKey = '';
  private echoBodyGhost: THREE.Object3D | null = null;
  private echoHeadGhost: THREE.Object3D | null = null;
  private echoBladeGhost: THREE.Object3D | null = null;
  private echoSheathGhost: THREE.Object3D | null = null;
  private bodyTintHex: string | null = null;
  private readonly socketGizmos = new THREE.Group();
  private floorDisc: THREE.Mesh | null = null;

  constructor(container: HTMLElement) {
    this.container = container;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.display = 'block';
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();

    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(39, w / h, 0.1, 120);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 2.0;
    this.controls.maxDistance = 14.0;
    this.controls.maxPolarAngle = Math.PI * 0.49;

    this.buildArenaGuides();

    // 窄墙测试柱（3渲2 风格化体素柱）
    this.wallPillar = new THREE.Mesh(
      new THREE.BoxGeometry(0.76, 2.1, 0.76),
      createCelMaterial({ color: new THREE.Color(0x8c3b4c), metallic: 0.1 }),
    );
    this.wallPillar.position.set(-1.35, 1.05, 1.35);
    this.wallPillar.visible = false;
    this.scene.add(this.wallPillar);

    this.scene.add(this.actorRoot);
    this.scene.add(this.echoGroup);
    this.scene.add(this.hitboxes.group);
    this.scene.add(this.vfx.group);
    this.socketGizmos.visible = false;
    this.scene.add(this.socketGizmos);

    this.setCameraPreset('iso');
    this.resize();
  }

  private buildArenaGuides(): void {
    const floorMat = new THREE.MeshBasicMaterial({ color: '#1b2432', transparent: true, opacity: 0.45 });
    const floorGeo = new THREE.CircleGeometry(3.8, 8);
    floorGeo.rotateX(-Math.PI / 2);
    floorGeo.rotateY(Math.PI / 8);
    this.floorDisc = new THREE.Mesh(floorGeo, floorMat);
    this.floorDisc.position.y = -0.001;
    this.scene.add(this.floorDisc);

    const mainMat = new THREE.LineBasicMaterial({ color: 0x7ea0c4, transparent: true, opacity: 0.28 });
    const subMat = new THREE.LineBasicMaterial({ color: 0x5c7391, transparent: true, opacity: 0.15 });

    // 参考环（0.55m 站位圈 + 1.65m 近战交锋圈 + 2.5m 突刺圈）
    for (const [rad, mat] of [
      [0.55, subMat],
      [1.65, mainMat],
      [2.50, subMat],
    ] as const) {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 64; i++) {
        const a = (i / 64) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.sin(a) * rad, 0.004, Math.cos(a) * rad));
      }
      this.scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat));
    }

    // 前向准星箭头（指向 +Z 正前方）
    const fwdPts = [
      new THREE.Vector3(0, 0.004, -0.55),
      new THREE.Vector3(0, 0.004, 2.20),
      new THREE.Vector3(-0.15, 0.004, 1.98),
      new THREE.Vector3(0, 0.004, 2.20),
      new THREE.Vector3(0.15, 0.004, 1.98),
      new THREE.Vector3(0, 0.004, 2.20),
    ];
    this.scene.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(fwdPts), mainMat));
  }

  resize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  setCameraPreset(preset: CameraPresetKey): void {
    const target = new THREE.Vector3(0, 0.84, 0.30);
    if (preset === 'iso') {
      this.camera.position.set(2.35, 2.85, 3.65);
    } else if (preset === 'top') {
      target.set(0, 0.25, 0.55);
      this.camera.position.set(0.05, 6.2, 1.05);
    } else if (preset === 'side') {
      target.set(0, 0.86, 0.45);
      this.camera.position.set(4.45, 1.42, 0.55);
    } else if (preset === 'weapon') {
      target.set(0.05, 0.78, 0.28);
      this.camera.position.set(1.45, 1.38, 1.85);
    } else {
      target.set(0, 0.84, 0.35);
      this.camera.position.set(0.68, 1.65, 4.35);
    }
    this.controls.target.copy(target);
    this.controls.update();
  }

  setCharacterBodyTint(hex: string | null): void {
    this.bodyTintHex = hex;
    this.applyBodyTintToCurrentRig();
    this.echoCacheKey = '';
  }

  setStageTheme(theme: 'dark' | 'ivory'): void {
    if (!this.floorDisc) return;
    const mat = this.floorDisc.material as THREE.MeshBasicMaterial;
    if (theme === 'ivory') {
      mat.color.set('#d7dde6');
      mat.opacity = 0.92;
    } else {
      mat.color.set('#1b2432');
      mat.opacity = 0.45;
    }
  }

  private applyBodyTintToCurrentRig(): void {
    if (!this.characterRig) return;
    const targetHex = this.bodyTintHex ?? '#3d4f73';
    const targetColor = new THREE.Color(targetHex);
    this.characterRig.bodyGroup.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || obj.userData.__isOutline || obj.userData.__isShadow) return;
      const isEye = obj.name.includes('Eye') || (obj.parent?.name ?? '').includes('Eye');
      if (isEye) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const nextMats = mats.map((mat) => {
        if (mat instanceof THREE.ShaderMaterial && mat.uniforms.uBaseColor) {
          const cloned = mat.userData.__bodyCloned ? mat : mat.clone();
          cloned.userData.__bodyCloned = true;
          (cloned.uniforms.uBaseColor!.value as THREE.Color).copy(targetColor);
          return cloned;
        }
        return mat;
      });
      obj.material = Array.isArray(obj.material) ? nextMats : nextMats[0]!;
    });
  }

  getModelStatus(): { character: string; weapon: string; weaponKey: string; weaponMeta: WeaponCatalogEntry } {
    return {
      character: this.characterLabel,
      weapon: this.weaponLabel,
      weaponKey: this.activeWeaponKey,
      weaponMeta: this.activeWeaponMeta,
    };
  }

  setCustomWeaponSockets(sockets: SocketDefinition[] | null): void {
    this.customSocketsOverride = sockets;
  }

  setCustomWeaponVfxBindings(bindings: Record<VfxCueSlot, VfxAssetId> | null): void {
    this.customVfxBindingsOverride = bindings;
  }

  setVfxOverrideBindings(overrides: Record<VfxCueSlot, VfxAssetId> | null): void {
    this.vfxOverrideBindings = overrides;
  }

  registerVfxAsset(asset: VfxAssetData): void {
    this.vfxRegistry.register(asset);
  }

  async loadDefaultCharacter(): Promise<void> {
    try {
      const rig = await this.models.createCharacterRig();
      this.replaceCharacter(rig, 'character_raw.glb');
    } catch (err) {
      this.characterLabel = `加载失败 (${(err as Error).message})`;
    }
  }

  async loadWeaponByKey(key: string): Promise<void> {
    const meta = resolveWeaponCatalogEntry(key);
    if (!meta) return;
    this.activeWeaponKey = key;
    this.activeWeaponMeta = meta;
    this.customSocketsOverride = null;
    this.customVfxBindingsOverride = null;
    try {
      const rig = await this.models.createWeaponInstance(key);
      this.replaceWeapon(rig);
    } catch (err) {
      this.weaponLabel = `加载失败 (${(err as Error).message})`;
    }
  }

  async loadCustomGlbFile(file: File): Promise<'character' | 'weapon'> {
    const lower = file.name.toLowerCase();
    const outlineW = lower.includes('char') ? 0.019 : 0.010;
    const { scene, nodeNames } = await this.models.parseGlbBuffer(await file.arrayBuffer(), outlineW);
    const isChar = lower.includes('char') || nodeNames.some((n) => n.includes('Character') || n === 'Head');
    if (isChar) {
      const rig = await this.models.createCharacterRig(scene);
      this.replaceCharacter(rig, file.name);
      return 'character';
    }
    const matchedEntry = listWeaponCatalogEntries().find((e) => lower.includes(e.key));
    const align = matchedEntry?.align ?? 'y_to_z';
    if (matchedEntry) {
      this.activeWeaponKey = matchedEntry.key;
      this.activeWeaponMeta = matchedEntry;
    }
    const rig = this.models.splitWeaponScene(scene, align, file.name);
    this.replaceWeapon(rig);
    return 'weapon';
  }

  private replaceCharacter(rig: CharacterRigInstance, label: string): void {
    if (this.characterRig) this.actorRoot.remove(this.characterRig.root);
    this.characterRig = rig;
    this.characterRig.bodyGroup.matrixAutoUpdate = false;
    if (this.characterRig.headGroup) this.characterRig.headGroup.matrixAutoUpdate = false;
    this.actorRoot.add(this.characterRig.root);
    this.characterLabel = label;
    this.applyBodyTintToCurrentRig();
    this.echoCacheKey = '';
  }

  private replaceWeapon(rig: LoadedWeaponRig): void {
    if (this.weaponRig) {
      this.actorRoot.remove(this.weaponRig.rawMainGroup);
      if (this.weaponRig.rawSheathGroup) this.actorRoot.remove(this.weaponRig.rawSheathGroup);
      this.actorRoot.remove(this.weaponRig.mainGroup);
      if (this.weaponRig.sheathGroup) this.actorRoot.remove(this.weaponRig.sheathGroup);
    }
    this.weaponRig = rig;
    for (const g of [rig.rawMainGroup, rig.rawSheathGroup, rig.mainGroup, rig.sheathGroup]) {
      if (!g) continue;
      g.matrixAutoUpdate = false;
      this.actorRoot.add(g);
    }
    this.weaponLabel = rig.sourceLabel;
    this.echoCacheKey = '';
  }

  private computeBodyAndHeadMatrices(frame: KinematicFrame): {
    bodyRenderM: THREE.Matrix4;
    headM: THREE.Matrix4;
    rootM: THREE.Matrix4;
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

    // 头部独立追踪前方目标（眼睛锁定对手，跟随躯干挤压颈顶！）
    const neckTop = new THREE.Vector3(0, 1.04, 0).applyMatrix4(bodyRenderM);
    const headPos = new THREE.Vector3(neckTop.x, neckTop.y + 0.28, neckTop.z);
    const headYaw = frame.headYaw ?? frame.bodyYaw * 0.36;
    const headPitch = frame.bodyPitch * 0.42 + (frame.slashActive ? 0.04 : 0);
    const headRoll = frame.bodyRoll * 0.50;
    const headM = new THREE.Matrix4()
      .makeTranslation(headPos.x, headPos.y, headPos.z)
      .multiply(new THREE.Matrix4().makeRotationY(headYaw))
      .multiply(new THREE.Matrix4().makeRotationX(headPitch))
      .multiply(new THREE.Matrix4().makeRotationZ(headRoll));

    return { bodyRenderM, headM, rootM };
  }

  private ensureEchoGhosts(colorHex: string, useAlignedWeapon = false): void {
    const key = `${this.characterLabel}|${this.weaponLabel}|${colorHex}|${useAlignedWeapon ? 'aligned' : 'raw'}`;
    if (key === this.echoCacheKey) return;
    this.echoCacheKey = key;
    while (this.echoGroup.children.length > 0) this.echoGroup.remove(this.echoGroup.children[0]!);
    this.echoBodyGhost = null;
    this.echoHeadGhost = null;
    this.echoBladeGhost = null;
    this.echoSheathGhost = null;

    if (this.characterRig) {
      this.echoBodyGhost = cloneAsEchoGhost(this.characterRig.bodyGroup, colorHex, 0.20);
      this.echoBodyGhost.matrixAutoUpdate = false;
      this.echoGroup.add(this.echoBodyGhost);
      if (this.characterRig.headGroup) {
        this.echoHeadGhost = cloneAsEchoGhost(this.characterRig.headGroup, colorHex, 0.22);
        this.echoHeadGhost.matrixAutoUpdate = false;
        this.echoGroup.add(this.echoHeadGhost);
      }
    }
    if (this.weaponRig) {
      const bladeSrc = useAlignedWeapon ? this.weaponRig.mainGroup : this.weaponRig.rawMainGroup;
      const sheathSrc = useAlignedWeapon ? this.weaponRig.sheathGroup : this.weaponRig.rawSheathGroup;
      this.echoBladeGhost = cloneAsEchoGhost(bladeSrc, colorHex, 0.36);
      this.echoBladeGhost.matrixAutoUpdate = false;
      this.echoGroup.add(this.echoBladeGhost);
      if (sheathSrc) {
        this.echoSheathGhost = cloneAsEchoGhost(sheathSrc, colorHex, 0.30);
        this.echoSheathGhost.matrixAutoUpdate = false;
        this.echoGroup.add(this.echoSheathGhost);
      }
    }
  }

  /**
   * 渲染高精度挥砍平面动力学模组（如单手剑 8 项帅气演出），返回当前帧元数据
   */
  renderKinematicMove(move: KinematicMoveSpec, t: number, opts: RenderToggleOptions): KinematicFrame {
    this.controls.update();
    this.wallPillar.visible = opts.showWall;

    const frame = move.evalFrame(t);
    const { bodyRenderM, headM, rootM } = this.computeBodyAndHeadMatrices(frame);

    const showChar = opts.showCharacter ?? true;
    const showWeapon = opts.showWeapon ?? true;

    if (this.characterRig) {
      this.characterRig.root.visible = showChar;
      this.characterRig.bodyGroup.matrix.copy(bodyRenderM);
      this.characterRig.bodyGroup.matrixWorldNeedsUpdate = true;
      if (this.characterRig.headGroup) {
        this.characterRig.headGroup.matrix.copy(headM);
        this.characterRig.headGroup.matrixWorldNeedsUpdate = true;
      }
    }

    if (this.weaponRig) {
      this.weaponRig.mainGroup.visible = false;
      if (this.weaponRig.sheathGroup) this.weaponRig.sheathGroup.visible = false;

      this.weaponRig.rawMainGroup.visible = showWeapon;
      this.weaponRig.rawMainGroup.matrix.copy(frame.bladeMatrix);
      this.weaponRig.rawMainGroup.matrixWorldNeedsUpdate = true;
      setObjectEnergyGlow(this.weaponRig.rawMainGroup, frame.bladeEnergy ?? 0, t, frame.energyColorHex);

      if (this.weaponRig.rawSheathGroup) {
        this.weaponRig.rawSheathGroup.visible = showWeapon;
        this.weaponRig.rawSheathGroup.matrix.copy(frame.sheathMatrix);
        this.weaponRig.rawSheathGroup.matrixWorldNeedsUpdate = true;
        setObjectEnergyGlow(this.weaponRig.rawSheathGroup, frame.sheathEnergy ?? 0, t, frame.energyColorHex);
      }
    }

    // 3D 因果残影快照
    if (opts.showEcho && move.hitWindows.length > 0) {
      this.echoGroup.visible = true;
      this.ensureEchoGhosts(move.echoColorHex);
      const ef = move.evalFrame(move.echoAt);
      const eMats = this.computeBodyAndHeadMatrices(ef);
      if (this.echoBodyGhost) {
        this.echoBodyGhost.matrix.copy(eMats.bodyRenderM);
        this.echoBodyGhost.matrixWorldNeedsUpdate = true;
      }
      if (this.echoHeadGhost) {
        this.echoHeadGhost.matrix.copy(eMats.headM);
        this.echoHeadGhost.matrixWorldNeedsUpdate = true;
      }
      if (this.echoBladeGhost) {
        this.echoBladeGhost.matrix.copy(ef.bladeMatrix);
        this.echoBladeGhost.matrixWorldNeedsUpdate = true;
      }
      if (this.echoSheathGhost) {
        this.echoSheathGhost.matrix.copy(ef.sheathMatrix);
        this.echoSheathGhost.matrixWorldNeedsUpdate = true;
      }
    } else {
      this.echoGroup.visible = false;
    }

    // 3D 判定体（默认关闭保持干净画风，开启后精准叠加甜点区与推拉向量）
    if (opts.showHitbox) {
      const dummyPose: EvaluatedPose = {
        body: {
          lunge: frame.rootPos.z,
          strafe: frame.rootPos.x,
          z: frame.rootPos.y,
          tiltRad: frame.bodyPitch,
          yawOffsetRad: frame.bodyYaw,
        },
        bodyRootMatrix: rootM,
        bodyVisualMatrix: bodyRenderM,
        sockets: {},
      };
      this.hitboxes.update(dummyPose, move.hitWindows, t, true, move);
    } else {
      this.hitboxes.clear();
    }

    // 60 采样硬边 3渲2 刀光 + 切风火花 + 穿刺光枪 + 冲击环
    this.vfx.clear();
    if (opts.showTrail) {
      for (const sw of move.slashWindows) {
        const tLocal = t - sw.start;
        if (tLocal <= sw.tWind + 0.003 || tLocal >= sw.tSlash + sw.trailSpan) continue;
        const tHead =
          tLocal <= sw.tSlash
            ? tLocal
            : Math.min(sw.tHold ?? sw.tSlash, sw.tSlash + (tLocal - sw.tSlash) * 0.25);
        const tTail = Math.max(sw.tWind, tLocal - sw.trailSpan);
        if (tHead - tTail < 0.003) continue;

        const decay = clamp01((tLocal - sw.tSlash) / sw.trailSpan);
        const SAMPLES = 60;
        const samples: SlashArcSample[] = [];
        const rotMat = new THREE.Matrix3();

        for (let i = 0; i <= SAMPLES; i++) {
          const u = i / SAMPLES;
          const ts = lerp(tHead, tTail, u);
          const bm = sw.sampleMatrix(ts);
          const sampled = sampleSlashWindowPoints(sw, bm, u, rotMat);
          samples.push({
            pIn: sampled.pIn,
            pOut: sampled.pOut,
            edgeDir: sampled.edgeDir,
            tipDir: sampled.tipDir,
            u,
          });
        }
        const cuePal = sw.hueSlot
          ? this.vfxRegistry.resolveCue({ cue: sw.hueSlot }, this.activeWeaponMeta.vfxBindings, this.vfxOverrideBindings)
          : null;
        const style = sw.renderStyle ?? 'shader';
        const finalPal =
          style !== 'shader'
            ? sw.palette
            : cuePal
              ? {
                  steel: new THREE.Color(cuePal.palette.shadowHex),
                  rim: new THREE.Color(cuePal.palette.rimHex),
                  core: new THREE.Color(cuePal.palette.coreHex),
                  white: new THREE.Color(cuePal.palette.edgeHex),
                  ink: new THREE.Color(cuePal.palette.inkHex ?? '#121724'),
                  sparkA: new THREE.Color(cuePal.palette.sparkAHex ?? cuePal.palette.edgeHex),
                  sparkB: new THREE.Color(cuePal.palette.sparkBHex ?? cuePal.palette.coreHex),
                }
              : sw.palette;
        this.vfx.addCelSlashArc(samples, decay, sw.power, finalPal, {
          renderStyle: style,
          camPos: this.camera.position,
        });
      }

      this.vfx.addKinematicFrameExtras(frame, {
        actorWorldM: new THREE.Matrix4(),
        stripZ: new THREE.Matrix4(),
        camPos: this.camera.position,
        time: t,
      });

      if (frame.chargeGlint) {
        this.vfx.addChargeGlint(frame.chargeGlint.pos, frame.chargeGlint.intensity, frame.chargeGlint.colorHex);
      }
      if (frame.thrustLance) {
        this.vfx.addCelThrustLance(
          frame.thrustLance.origin,
          frame.thrustLance.dir,
          frame.thrustLance.length,
          frame.thrustLance.progress,
          frame.thrustLance.decay,
        );
      }
      if (frame.impactShock) {
        this.vfx.addImpactShockRing(
          frame.impactShock.pos,
          frame.impactShock.progress,
          frame.impactShock.colorHex,
          frame.impactShock.maxRadius,
        );
      }
    }

    this.renderer.render(this.scene, this.camera);
    return frame;
  }

  /**
   * 渲染外部拖入的 ActionAssetData JSON 文件（沿用同一套 3渲2 渲染器）
   */
  renderActionAsset(asset: ActionAssetData, t: number, opts: RenderToggleOptions): void {
    this.controls.update();
    this.wallPillar.visible = opts.showWall;

    const socketsDef = this.customSocketsOverride ?? this.activeWeaponMeta.sockets;
    const pose = evaluateActionPose(asset, socketsDef, t);

    const showChar = opts.showCharacter ?? true;
    const showWeapon = opts.showWeapon ?? true;

    if (this.characterRig) {
      this.characterRig.root.visible = showChar;
      this.characterRig.bodyGroup.matrix.copy(pose.bodyVisualMatrix);
      this.characterRig.bodyGroup.matrixWorldNeedsUpdate = true;
      if (this.characterRig.headGroup) {
        const neck = new THREE.Vector3(0, 1.32, 0).applyMatrix4(pose.bodyVisualMatrix);
        this.characterRig.headGroup.matrix
          .makeTranslation(neck.x, neck.y, neck.z)
          .multiply(new THREE.Matrix4().makeRotationY(pose.body.yawOffsetRad * 0.25));
        this.characterRig.headGroup.matrixWorldNeedsUpdate = true;
      }
    }

    if (this.weaponRig) {
      this.weaponRig.rawMainGroup.visible = false;
      if (this.weaponRig.rawSheathGroup) this.weaponRig.rawSheathGroup.visible = false;
      this.weaponRig.mainGroup.visible = showWeapon;
      if (pose.sockets.weapon_main) {
        this.weaponRig.mainGroup.matrix.copy(pose.sockets.weapon_main.matrix);
        this.weaponRig.mainGroup.matrixWorldNeedsUpdate = true;
      }
      if (this.weaponRig.sheathGroup) {
        this.weaponRig.sheathGroup.visible = showWeapon;
        const sh = pose.sockets.sheath ?? pose.sockets.weapon_main;
        if (sh) {
          this.weaponRig.sheathGroup.matrix.copy(sh.matrix);
          this.weaponRig.sheathGroup.matrixWorldNeedsUpdate = true;
        }
      }
    }

    const activeVfxBindings = this.customVfxBindingsOverride ?? this.activeWeaponMeta.vfxBindings;

    if (opts.showEcho && asset.echoSpec) {
      const echoColor = this.vfxRegistry.resolveEchoColor(asset.echoSpec, activeVfxBindings, this.vfxOverrideBindings);
      this.echoGroup.visible = true;
      this.ensureEchoGhosts(echoColor, true);
      const ep = evaluateActionPose(asset, socketsDef, asset.echoSpec.snapshotAt);
      if (this.echoBodyGhost) {
        this.echoBodyGhost.matrix.copy(ep.bodyVisualMatrix);
        this.echoBodyGhost.matrixWorldNeedsUpdate = true;
      }
      if (this.echoHeadGhost) {
        const neck = new THREE.Vector3(0, 1.32, 0).applyMatrix4(ep.bodyVisualMatrix);
        this.echoHeadGhost.matrix
          .makeTranslation(neck.x, neck.y, neck.z)
          .multiply(new THREE.Matrix4().makeRotationY(ep.body.yawOffsetRad * 0.25));
        this.echoHeadGhost.matrixWorldNeedsUpdate = true;
      }
      if (this.echoBladeGhost && ep.sockets.weapon_main) {
        this.echoBladeGhost.matrix.copy(ep.sockets.weapon_main.matrix);
        this.echoBladeGhost.matrixWorldNeedsUpdate = true;
      }
      if (this.echoSheathGhost) {
        const sh = ep.sockets.sheath ?? ep.sockets.weapon_main;
        if (sh) {
          this.echoSheathGhost.matrix.copy(sh.matrix);
          this.echoSheathGhost.matrixWorldNeedsUpdate = true;
        }
      }
    } else {
      this.echoGroup.visible = false;
    }

    if (opts.showHitbox) {
      this.hitboxes.update(pose, asset.hitWindows ?? [], t, true);
    } else {
      this.hitboxes.clear();
    }
    if (opts.showTrail) {
      this.vfx.updateForAction(
        asset,
        socketsDef,
        pose,
        t,
        this.vfxRegistry,
        activeVfxBindings,
        this.vfxOverrideBindings,
      );
    } else {
      this.vfx.clear();
    }
    this.renderer.render(this.scene, this.camera);
  }
}
