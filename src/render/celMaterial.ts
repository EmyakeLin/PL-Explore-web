/**
 * 统一 3渲2 阶梯光照材质、反面墨线描边与平面阴影系统（游戏本体与 3D 查看器 100% 共用）
 *
 * 对齐参考视觉标杆：
 * - 三段清晰硬阴影色阶 + 冷色暗部补光；
 * - 金属刀锋硬高光（pow 26 + smoothstep）+ 轮廓缘光 + 原材质自发光；
 * - 焊接平滑法线反面挤出墨黑轮廓线（Inverted-Hull Ink Outline）；
 * - 沿主光方向压平至 y=0.003 的实时地面平面阴影（剑影随挥砍扫过地面）。
 */

import * as THREE from 'three';

export const SHARED_LIGHT_DIR = new THREE.Vector3(0.55, 1.25, 0.60).normalize();

const CEL_VERTEX = /* glsl */ `
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vLocalY;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vLocalY = position.y;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const CEL_FRAGMENT = /* glsl */ `
  uniform vec3 uBaseColor;
  uniform vec3 uEmissive;
  uniform float uSelfGlow;
  uniform float uMetallic;
  uniform float uUnlit;
  uniform float uOpacity;
  uniform vec3 uLightDir;
  uniform vec3 uShadowTint;
  uniform vec3 uRimColor;
  uniform float uEnergy;
  uniform float uPhase;
  uniform vec3 uEnergyCol;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vLocalY;

  void main() {
    if (uUnlit > 0.5) {
      gl_FragColor = vec4(uBaseColor, uOpacity);
      return;
    }
    vec3 N = normalize(vWorldNormal);
    vec3 L = normalize(uLightDir);
    vec3 V = normalize(cameraPosition - vWorldPos);
    float ndl = dot(N, L);

    float b1 = smoothstep(-0.07, -0.01, ndl);
    float b2 = smoothstep(0.43, 0.50, ndl);
    vec3 c = mix(uBaseColor * uShadowTint, uBaseColor * 0.96, b1);
    c = mix(c, min(uBaseColor * 1.14 + 0.03, vec3(1.0)), b2);

    // 刀锋硬阶梯金属高光
    vec3 H = normalize(L + V);
    float sp = pow(max(dot(N, H), 0.0), 26.0);
    c += vec3(1.0, 0.98, 0.94) * smoothstep(0.50, 0.58, sp) * uMetallic * 0.72;

    // 轮廓缘光
    float rim = smoothstep(0.49, 0.60, pow(1.0 - max(dot(N, V), 0.0), 3.0)) * smoothstep(-0.2, 0.4, ndl + 0.42);
    c = mix(c, uRimColor, rim * 0.38);

    // 武器/部件自发光色带（对齐标杆 vMat.y：高饱和自亮而非泛黄过曝）
    if (uSelfGlow > 0.01) {
      c = mix(c, min(uBaseColor * 1.35 + 0.08, vec3(1.0)), clamp(uSelfGlow, 0.0, 1.0));
    }

    // 机关蓄能脉冲波沿轴线高速涌动（从鞘尾 y=1.0 涌向鞘口 y=0.0）
    if (uEnergy > 0.01) {
      float wave = 0.5 + 0.5 * sin(vLocalY * 14.0 + uPhase * 28.0);
      float band = smoothstep(0.35, 0.75, wave);
      float fres = pow(1.0 - max(dot(N, V), 0.0), 1.8);
      float boost = uEnergy * (0.28 + 0.55 * band + 0.60 * fres);
      c = mix(c, uEnergyCol, clamp(boost * 0.78, 0.0, 0.92));
      c += vec3(0.75, 0.95, 1.0) * smoothstep(0.78, 0.95, wave) * uEnergy * 0.45;
    }

    // 保留运行时受击/闪避瞬时自发光叠加
    c = min(c + uEmissive * 1.25, vec3(1.0));
    gl_FragColor = vec4(c, uOpacity);
  }
`;

const OUTLINE_VERTEX = /* glsl */ `
  attribute vec3 aSmoothNormal;
  uniform float uOutlineWidth;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vec3 wn = normalize(mat3(modelMatrix) * aSmoothNormal);
    wp.xyz += wn * uOutlineWidth;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const OUTLINE_FRAGMENT = /* glsl */ `
  uniform vec3 uOutlineColor;
  void main() {
    gl_FragColor = vec4(uOutlineColor, 1.0);
  }
`;

const SHADOW_VERTEX = /* glsl */ `
  uniform vec3 uLightDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    float t = max(wp.y, 0.0) / max(uLightDir.y, 0.25);
    wp.x -= uLightDir.x * t;
    wp.z -= uLightDir.z * t;
    wp.y = 0.003;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SHADOW_FRAGMENT = /* glsl */ `
  uniform vec4 uShadowColor;
  void main() {
    gl_FragColor = uShadowColor;
  }
`;

export function createCelMaterial(opts: {
  color: THREE.Color;
  emissive?: THREE.Color;
  selfGlow?: number;
  metallic?: number;
  unlit?: boolean;
  opacity?: number;
  side?: THREE.Side;
}): THREE.ShaderMaterial {
  const opacity = opts.opacity ?? 1.0;
  return new THREE.ShaderMaterial({
    vertexShader: CEL_VERTEX,
    fragmentShader: CEL_FRAGMENT,
    transparent: opacity < 0.999,
    side: opts.side ?? THREE.FrontSide,
    uniforms: {
      uBaseColor: { value: opts.color.clone() },
      uEmissive: { value: (opts.emissive ?? new THREE.Color(0x000000)).clone() },
      uSelfGlow: { value: opts.selfGlow ?? 0.0 },
      uMetallic: { value: opts.metallic ?? 0.0 },
      uUnlit: { value: opts.unlit ? 1.0 : 0.0 },
      uOpacity: { value: opacity },
      uLightDir: { value: SHARED_LIGHT_DIR.clone() },
      uShadowTint: { value: new THREE.Color(0.50, 0.55, 0.68) },
      uRimColor: { value: new THREE.Color(0.55, 0.86, 1.0) },
      uEnergy: { value: 0.0 },
      uPhase: { value: 0.0 },
      uEnergyCol: { value: new THREE.Color(0.14, 0.80, 1.0) },
    },
  });
}

/**
 * 计算按空间顶点位置焊接后的平滑外扩法线（防止硬边模型反面挤出墨线时裂开缝隙）
 */
function attachSmoothedOutlineNormal(geometry: THREE.BufferGeometry): void {
  if (geometry.getAttribute('aSmoothNormal')) return;
  const pos = geometry.getAttribute('position');
  const norm = geometry.getAttribute('normal');
  if (!pos || !norm) return;

  const acc = new Map<string, [number, number, number]>();
  const keys = new Array<string>(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const k = `${Math.round(pos.getX(i) * 800)},${Math.round(pos.getY(i) * 800)},${Math.round(pos.getZ(i) * 800)}`;
    keys[i] = k;
    let sum = acc.get(k);
    if (!sum) {
      sum = [0, 0, 0];
      acc.set(k, sum);
    }
    sum[0] += norm.getX(i);
    sum[1] += norm.getY(i);
    sum[2] += norm.getZ(i);
  }

  const smooth = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const s = acc.get(keys[i]!)!;
    const len = Math.hypot(s[0], s[1], s[2]) || 1;
    smooth[i * 3] = s[0] / len;
    smooth[i * 3 + 1] = s[1] / len;
    smooth[i * 3 + 2] = s[2] / len;
  }
  geometry.setAttribute('aSmoothNormal', new THREE.BufferAttribute(smooth, 3));
}

export interface CelUpgradeOptions {
  outlineWidth?: number;
  castPlanarShadow?: boolean;
  skipOutlineNames?: string[];
}

/**
 * 将 GLB 场景树递归升级为完整 3渲2 资产：
 * 1) PBR 材质转硬阶梯 CelShader
 * 2) 附加焊接法线反面墨线轮廓子网格
 * 3) 附加实时投影平面阴影子网格
 */
export function applyCelShadingToObject(root: THREE.Object3D, opts: CelUpgradeOptions = {}): void {
  const outlineWidth = opts.outlineWidth ?? 0.012;
  const castShadow = opts.castPlanarShadow ?? true;
  const skipOutline = new Set(opts.skipOutlineNames ?? ['Eye', 'Eye_L', 'Eye_R']);

  const meshes: THREE.Mesh[] = [];
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && !obj.userData.__isOutline && !obj.userData.__isShadow) {
      meshes.push(obj);
    }
  });

  const outlineMat = new THREE.ShaderMaterial({
    vertexShader: OUTLINE_VERTEX,
    fragmentShader: OUTLINE_FRAGMENT,
    side: THREE.BackSide,
    uniforms: {
      uOutlineWidth: { value: outlineWidth },
      uOutlineColor: { value: new THREE.Color(0x0b0e16) },
    },
  });

  const shadowMat = new THREE.ShaderMaterial({
    vertexShader: SHADOW_VERTEX,
    fragmentShader: SHADOW_FRAGMENT,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uLightDir: { value: SHARED_LIGHT_DIR.clone() },
      uShadowColor: { value: new THREE.Vector4(0.02, 0.03, 0.06, 0.36) },
    },
  });

  for (const mesh of meshes) {
    const isEye = skipOutline.has(mesh.name) || skipOutline.has(mesh.parent?.name ?? '');

    const convert = (mat: THREE.Material): THREE.Material => {
      if (mat instanceof THREE.MeshStandardMaterial) {
        const displayColor = mat.color.clone().convertLinearToSRGB();
        const rawEm = mat.emissive.clone().multiplyScalar(mat.emissiveIntensity ?? 1);
        const hasBakedEmissive = rawEm.r + rawEm.g + rawEm.b > 0.02;
        return createCelMaterial({
          color: displayColor,
          emissive: hasBakedEmissive ? new THREE.Color(0x000000) : rawEm.convertLinearToSRGB(),
          selfGlow: hasBakedEmissive ? 0.95 : 0.0,
          metallic: mat.metalness,
          unlit: isEye,
          opacity: mat.opacity,
          side: mat.side,
        });
      }
      return createCelMaterial({ color: new THREE.Color(0xdbe6f4), unlit: isEye });
    };

    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(convert) : convert(mesh.material);

    if (!isEye && outlineWidth > 0.0005) {
      attachSmoothedOutlineNormal(mesh.geometry);
      const outMesh = new THREE.Mesh(mesh.geometry, outlineMat);
      outMesh.name = `${mesh.name}_outline`;
      outMesh.userData.__isOutline = true;
      mesh.add(outMesh);
    }

    if (!isEye && castShadow) {
      const shMesh = new THREE.Mesh(mesh.geometry, shadowMat);
      shMesh.name = `${mesh.name}_planarShadow`;
      shMesh.userData.__isShadow = true;
      shMesh.renderOrder = -1;
      mesh.add(shMesh);
    }
  }
}

/** 为因果残影快照（Echo Replay）克隆半透明发光网格（自动剔除描边与地面阴影子网格） */
export function cloneAsEchoGhost(
  root: THREE.Object3D,
  colorHex: string,
  opacity = 0.28,
  blending: THREE.Blending = THREE.AdditiveBlending,
): THREE.Object3D {
  const clone = root.clone(true);
  const ghostMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(colorHex),
    transparent: true,
    opacity,
    depthWrite: false,
    blending,
    side: THREE.DoubleSide,
  });
  const toRemove: THREE.Object3D[] = [];
  clone.traverse((obj) => {
    if (obj.userData.__isOutline || obj.userData.__isShadow) {
      toRemove.push(obj);
    } else if (obj instanceof THREE.Mesh) {
      obj.material = ghostMat;
    }
  });
  for (const r of toRemove) r.parent?.remove(r);
  return clone;
}

/** 驱动模型（如机关鞘/刀锋）的沿轴充能脉冲着色参数，zero-hardcode 兼容所有 Cel 材质网格 */
export function setObjectEnergyGlow(
  root: THREE.Object3D | null | undefined,
  energy: number,
  phase: number,
  colorHex = '#24CCFF',
): void {
  if (!root) return;
  const col = new THREE.Color(colorHex);
  if (root.userData.independentEnergy) {
    root.userData.energy = energy;
    root.userData.energyPhase = phase;
    root.userData.energyColor = col;
    // Per-draw uniforms avoid cloning fourteen cel materials per hand. A planted
    // blade stays dark while the other hand's nozzles and blade edge fire.
    if (!root.userData.energyHookBound) {
      root.traverse(mesh => {
        if (!(mesh instanceof THREE.Mesh) || mesh.userData.__isOutline || mesh.userData.__isShadow) return;
        mesh.onBeforeRender = (_r, _s, _c, _g, mat) => {
          if (!(mat instanceof THREE.ShaderMaterial) || !mat.uniforms.uEnergy) return;
          mat.uniforms.uEnergy.value = root.userData.energy;
          mat.uniforms.uPhase!.value = root.userData.energyPhase;
          mat.uniforms.uEnergyCol!.value.copy(root.userData.energyColor);
          mat.uniformsNeedUpdate = true;
        };
      });
      root.userData.energyHookBound = true;
    }
    return;
  }
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || obj.userData.__isOutline || obj.userData.__isShadow) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (mat instanceof THREE.ShaderMaterial && mat.uniforms.uEnergy) {
        mat.uniforms.uEnergy.value = energy;
        mat.uniforms.uPhase!.value = phase;
        (mat.uniforms.uEnergyCol!.value as THREE.Color).copy(col);
      }
    }
  });
}
