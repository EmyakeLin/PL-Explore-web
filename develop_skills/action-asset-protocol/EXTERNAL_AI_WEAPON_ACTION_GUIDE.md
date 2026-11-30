# 《光点计划：八角笼》新武器、特效与动画资产制作指南（跨平台 AI 独立版）

> **适用对象**：任意外部 AI 平台（仅需上传本单个 Markdown 文件，无需额外附件）。  
> **协议版本**：`v0.2-draft`（对齐项目 `schema.ts`、`vfx.schema.ts` 与 `src/render/` 共用 3渲2 渲染内核）  
> **交付目标**：为《光点计划：八角笼》设计并产出**全新武器 3D 模型（可导出 `.glb` 的脚本 / 预览页）**、**按需新增的独立特效资产（`*.vfx.json`）**，以及完全解耦、可直接拖入项目 3D 查看器并一次性通过校验的 **`<weapon_id>.weapon.json`** 与 **`<action_id>.action.json`** 招式集。

---

## 零、给 AI 的默认执行与交付规则（用户无需重复叮嘱）

> **网页版 AI 友好说明**：你**不需要**被迫拆成十几个零散文件，也**不需要**浪费轮次反问确认细节。只要用户给出了武器想法或名称（除非用户明确说“先讨论方案”），请**默认按以下规则直出完整交付物**。交付后，**用户的本地 Agent 会自动负责解耦拆文件（`assets/vfx/`、`assets/weapons/`、`assets/actions/`）并运行校验脚本验收**。

### 默认交付行为（用户未另行指定时自动生效）
1. **精简说明、禁止长篇废话**：开头只用 **10 行以内** 简述武器定位、核心黑板机制与招式表，其余篇幅全部留给可运行代码与严格标准 JSON。
2. **默认招式与动画规格**：默认设计 **5~6 招**（自然覆盖：起手试探、破防/压制、位移/低位控距、武器独特机制互动、空中或防反技、谷底终结技）；每招 `motionTracks` 写 **5~7 个防穿模关键帧**（蓄力 → 外圈过弧中点 → 爆发 → 残心过冲 → 回正）。
3. **默认采用「形态 A：一站式单文件 HTML」合写交付**（也兼容形态 B/C）：
   - **形态 A（默认首选，单文件 HTML）**：直接输出一个完整可运行的 `.html`：
     - 复用第二章角色建模 + 新武器精细 3D 建模（带出鞘/形态切换预览与 Three.js `GLTFExporter` 一键导出 `<weapon_id>.glb` 按钮）；
     - 支持页面内切换播放这 5~6 招的动作轨道与特效示意；
     - 在 `<script id="asset-bundle" type="application/json">...</script>` 中内嵌完整 `WeaponBundle` JSON，并提供一键下载 `<weapon_id>.bundle.json` 按钮。
     - *防截断兜底*：若受平台单次输出长度限制无法在一条回复内同时塞下完整 HTML 与 6 招 JSON，请先完整输出 HTML（含角色+武器建模与 `.glb` 导出），并在末尾提示用户发一句“继续输出 JSON”以在下一条完整补齐 `WeaponBundle`。
   - **形态 B（单份合并 JSON：`WeaponBundle`）**：当用户只要求数据时，用一个 JSON 对象一次性输出：
     ```json
     {
       "bundleVersion": "0.2-draft",
       "weapon": { "...完全符合第五章 WeaponSpec..." },
       "vfxAssets": [ { "...按需新增的特效，完全符合第四章 VfxAsset..." } ],
       "actions": [ { "...全部招式，完全符合第六章 ActionAsset..." } ]
     }
     ```
     > **允许随招内联特效（供本地 Agent 自动拆离）**：在编写某个招式的 `vfxCues[]` 时，**允许**在该条 `VfxCueEvent` 中直接附加 **`"inlineVfx": { ...完整的第四章 VfxAsset 结构... }`**（仍须写明 `cue` 语义槽位，且严禁退回旧版 `vfxTracks` 散装字段）。本地 Agent 会自动抽离为独立 `assets/vfx/<id>.vfx.json` 并写入 `weapon.vfxBindings` 与 `fallbackVfxId`。
   - **形态 C（已拆分的多文件输出）**：仅在用户明确要求分文件时使用。
4. **交稿前默默完成第七章自检**：自行核对全部封闭枚举、时间轴严格递增、甜点区不等式、挂点/黑板一致性和帕累托效率预算（`<= 6.5`），确保本地 Agent 解耦入库后能一次通过 `validate-vfx.ts` 与 `validate-action.ts`。

---

## 一、项目核心设计红线（不可违背）

1. **2.5D 俯视动作 × 围棋式智斗**：核心是空间距离（甜点区）× 重心稳态 × 防线扇角 × 预备收支 × 四通道因果贡献；命中终结时旧招残影按 `echoSpec` 叠映闪耀。
2. **严禁武器种类硬编码**：武器只是一组物理曲线 + 自定义挂点（`sockets`）+ 状态黑板（`initialBlackboard`）+ 开放标签（`tags`）+ 特效路由表（`vfxBindings`）。
3. **严禁特效与动作绑死**：
   - 动作只声明“**何时、在哪个挂点、以多大倍率触发什么语义槽位**（如 `slash_primary`、`impact_heavy`、`muzzle_flash`）”；
   - 最终播放哪个 `*.vfx.json` 按 **`运行时共鸣/附魔覆写 > 武器 vfxBindings > 动作 fallbackVfxId > 全局槽位默认表`** 动态解析；
   - 因此同一套招式换武器皮肤或开元素共鸣时，**动作 JSON 零修改**；新增特效只需新增一个 `*.vfx.json`，**渲染器零修改**。
4. **严禁离散化“轻/中/重”档位**：时间、射程、甜点区、击退偏转角 `pushAngleRad`、动力学与 6 维敏感度全部使用连续浮点数。
5. **极简角色 × 精细兵器**：角色是**无四肢（不画手臂）的悬浮球头 + 圆锥身**，武器本身必须精细建模、轮廓清晰。

---

## 二、内置角色建模基准（已完整内嵌）

### 2.1 角色坐标系与关键尺寸（右手系，对齐 Three.js）

| 轴向 / 部位 | 精确约定 |
| :--- | :--- |
| **世界/局部坐标系** | **`+X` = 角色右侧（`strafe`）**，**`+Y` = 竖直向上（`z` 腾空高度）**，**`+Z` = 角色正前方（`lunge`）** |
| **角色总高** | 约 **`1.72 m`**（底面微悬于 `y = 0.05`，头顶至 `y = 1.72`） |
| **身体（`Body`）** | 32 边平滑旋转圆锥，置于 `y = 0.05`；底部圆角 `r = 0.34 → 0.425 (y=0.095)`，向上收窄至 `r = 0.115 (y=0.98)`，顶部 `y = 1.04` 圆润封口；深灰蓝 `[0.24, 0.31, 0.45]` |
| **头部（`Head`）** | 标准球体，半径 `0.35`，中心位于 `y = 1.37`；浅灰白 `[0.93, 0.94, 0.96]` |
| **双眼（`Eye_L` / `Eye_R`）** | 竖向扁椭球 `rx=0.044, ry=0.068, rz=0.024`，贴附头部前方（左右偏转 `±0.30 rad`、下倾 `0.04 rad`、前推 `0.35 * 0.96`）；纯深黑 `[0.06, 0.06, 0.08]`，**无光照、无高光、无描边、不投阴影** |
| **防穿模安全半径** | 腰部（`y ≈ 0.55`）躯干半径 `≈ 0.26 m`；底部（`y ≈ 0.15`）半径 `≈ 0.42 m`。武器握点 `pos` 水平距原点建议保持 `>= 0.32 m` |
| **默认基准挂点** | 主手 `weapon_main` 默认 `[0.34, 0.72, 0.34]`；副手/剑鞘 `sheath` 默认 `[-0.36, 0.54, 0.06]` |

### 2.2 角色建模与 3渲2 着色核心代码（可直接复用进预览页）

```js
const CHARACTER_SPEC = {
  headRadius: 0.35,
  headCenterY: 1.37,
  headColor: [0.93, 0.94, 0.96],
  bodyBaseY: 0.05,
  bodyColor: [0.24, 0.31, 0.45],
  bodySides: 32,
  bodyProfile: [
    [0.00,  0.00], [0.34,  0.00], [0.39,  0.016], [0.42,  0.048], [0.425, 0.095],
    [0.332, 0.36], [0.220, 0.68], [0.115, 0.98],  [0.09,  1.02],  [0.00,  1.04],
  ],
  eyeRadii: [0.044, 0.068, 0.024],
  eyeColor: [0.06, 0.06, 0.08], // unlit, no outline, no shadow
  eyeYawRad: 0.30,
  eyePitchRad: 0.04,
  eyeSurfacePush: 0.35 * 0.96,
  outlineWidth: 0.019,
  idleBobAmp: 0.022,
};

function buildCharacterRigThree(THREE, createMatFn) {
  const root = new THREE.Group();
  root.name = 'CharacterRigRoot';

  const pts = CHARACTER_SPEC.bodyProfile.map(([r, y]) => new THREE.Vector2(r, y));
  const bodyMesh = new THREE.Mesh(
    new THREE.LatheGeometry(pts, CHARACTER_SPEC.bodySides),
    createMatFn(CHARACTER_SPEC.bodyColor, { metallic: 0, unlit: false }),
  );
  bodyMesh.name = 'Body';
  bodyMesh.position.y = CHARACTER_SPEC.bodyBaseY;
  const bodyGroup = new THREE.Group();
  bodyGroup.add(bodyMesh);
  root.add(bodyGroup);

  const headGroup = new THREE.Group();
  headGroup.name = 'Head';
  headGroup.position.y = CHARACTER_SPEC.headCenterY;
  headGroup.add(new THREE.Mesh(
    new THREE.SphereGeometry(CHARACTER_SPEC.headRadius, 28, 22),
    createMatFn(CHARACTER_SPEC.headColor, { metallic: 0, unlit: false }),
  ));

  const eyeGeo = new THREE.SphereGeometry(1, 16, 12);
  eyeGeo.scale(...CHARACTER_SPEC.eyeRadii);
  const eyeMat = createMatFn(CHARACTER_SPEC.eyeColor, { unlit: true });
  for (const side of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.rotation.order = 'YXZ';
    pivot.rotation.y = side * CHARACTER_SPEC.eyeYawRad;
    pivot.rotation.x = CHARACTER_SPEC.eyePitchRad;
    const eye = new THREE.Mesh(eyeGeo, eyeMat);
    eye.name = side < 0 ? 'Eye_L' : 'Eye_R';
    eye.position.z = CHARACTER_SPEC.eyeSurfacePush;
    pivot.add(eye);
    headGroup.add(pivot);
  }
  root.add(headGroup);
  return { root, bodyGroup, headGroup };
}
```

```glsl
// 统一 3渲2 着色规则（对齐 src/render/celMaterial.ts）
// 主光: normalize(vec3(0.55, 1.25, 0.60)) | 阴影 tint: vec3(0.50, 0.55, 0.68) | 缘光: vec3(0.55, 0.86, 1.0)
// 三段漫反射: b1 = smoothstep(-0.07, -0.01, ndl); b2 = smoothstep(0.43, 0.50, ndl);
// 金属高光: sp = pow(max(dot(N, normalize(L + V)), 0.0), 26.0); smoothstep(0.50, 0.58, sp) * metallic * 0.76;
// 缘光: smoothstep(0.49, 0.60, pow(1.0 - max(dot(N, V), 0.0), 3.0)) * smoothstep(-0.2, 0.4, ndl + 0.42) * 0.36;
// 描边: 空间顶点焊接平滑法线 BackSide 外扩（角色 0.019 / 武器 0.010），颜色 #0b0e16。
```

---

## 三、新武器 3D 建模规范（GLB 契约与视觉统一）

### 3.1 既有 8 件武器相对尺度标杆（匹配身高 `1.72 m`）

| 既有武器 | 原生主轴 | 独立 `Sheath` | 全长 / 核心尺寸 | 特征参考 |
| :--- | :---: | :---: | :--- | :--- |
| 机关鞘弹射刀 | `+Y` | 是 | 刃 `0.88 m`，全长 `1.24 m` | 镂空侧窗中空鞘 + 弹射气缸 + 橙光条 |
| 单手剑 | `+Y` | 是 | 刃 `0.96 m`，全长 `1.28 m` | 圆盘剑首 + 十字格 + 六边形中空绯红鞘 |
| 刺剑 | `+Y` | 是 | 刃 `1.18 m`，全长 `1.48 m` | 篮式多环护手 + 细长菱形针刃 |
| 双手巨剑 | `+Y` | 否 | 刃 `1.44 m`，全长 `2.10 m` | 宽 `0.22 m` 厚重双刃 + `0.48 m` 护翼十字格 |
| 镰刀 | 杆 `±Y` / 刃 `+X` | 否 | 杆 `1.95 m`，月刃 `1.30 m` | 折弯同轴战杆 + 尾刺 + 一体弧线后勾反刺 |
| 枪刃 | `+X` | 否 | 全长 `1.25 m` | 流线机匣 + 4+4 双排短弹匣 + 镂空分体双锋 |
| 手枪 | `+X` | 否 | 全长 `0.35 m` | 后倾握把 + 倒角滑套 + 三点准星 + 中空枪口 |
| 长弓 | 射向 `+X` / 弓身 `±Y` | 否 | 弓高 `1.60 m`，箭长 `0.90 m` | CNC 镂空弓把 + 分叉碳纤臂 + 偏心滑轮 + 光弦 |

### 3.2 统一色板与 PBR 材质映射

导入 `.glb` 后，`celMaterial.ts` 会自动读取 `MeshStandardMaterial` 的 `color`、`metalness`、`emissive`：

| 语义 | 名称 | Hex 参考 | 建议 `metalness` | 语义 | 名称 | Hex 参考 | 建议 `metalness` |
| :--- | :--- | :---: | :---: | :--- | :--- | :---: | :---: |
| 锋利刃口 | `EDGE` | `#F2F7FF` | `0.95~0.98` | 黄铜镶件 | `BRASS` | `#D9AB52` | `0.85~0.90` |
| 亮钢刃身 | `STEEL` | `#C2CCDB` | `0.88~0.95` | 红铜配件 | `COPPER` | `#B8703D` | `0.85~0.92` |
| 深钢结构 | `DSTEEL` | `#758091` | `0.78~0.86` | 握把缠绳 | `GRIP` | `#332624` | `0.12~0.18` |
| 枪铁机匣 | `GUNMET` | `#38404D` | `0.70~0.82` | 皮革 / 木 | `LEATHER`/`WOOD` | `#613629` / `#805430` | `0.15~0.25` |
| 炭黑护板 | `CHARC` | `#242933` | `0.45~0.65` | 绯红漆饰 | `CRIMSON` | `#A33033` | `0.20~0.35` |
| 暖橙光效 | `GLOW_O` | `#FF8F33` | `emissive` | 冰青光效 | `GLOW_C` | `#5CE6FF` | `emissive` |

### 3.3 GLB 节点命名、轴向与导出方式
1. **握持原点**：握柄/护手交界置于 `(0, 0, 0)` 附近。
2. **轴向对齐**：
   - **冷兵器**：原生刃身沿 **`+Y`**（切削刃朝 `+X`），加载器按 `align: 'y_to_z'` 自动映射到挂点局部 **`+Z`**；
   - **枪械/弓弩**：原生枪口/箭尖沿 **`+X`**（瞄具朝 `+Y`），加载器按 `align: 'x_to_z'` 自动映射到挂点局部 **`+Z`**；
   - 因此在 `.weapon.json` 与 `.action.json` 中，武器前向一律沿挂点局部 **`+Z`**。
3. **副部件分离**：可独立运动的剑鞘/辅刃/副盾节点必须命名为 **`Sheath`**；若为刀鞘需做真实中空内腔。
4. **描边安全**：所有实体建议厚度 `>= 0.006 m`、法线严格朝外、不使用单面纸片或负缩放、不依赖外部贴图。
5. **交付方式**：若环境无法直接产出 `.glb`，请交付**单文件 HTML（Three.js + `GLTFExporter` 一键下载 `<weapon_id>.glb` + 复用第二章角色同屏预览）**或 **Blender `.py` 导出脚本**。

---

## 四、独立统一特效资产协议（`assets/vfx/*.vfx.json`，`VfxAsset`）

特效与动作**完全解耦**。如果现有公共特效库已满足新武器需求，可以直接在 `weapon.vfxBindings` 中复用；如果需要专属视觉效果，请按本规范新增 `assets/vfx/<vfx_id>.vfx.json`。

### 4.1 特效内核封闭枚举（仅 4 组，严禁自造）

| 枚举名 | 唯一合法值与渲染表现 |
| :--- | :--- |
| **`VfxLayerKind`** | `cel_ribbon`（双挂点 3渲2 四色阶弯月刀光+墨黑压痕+切风火花） \| `cel_arc`（绕角色扫出的硬边扇形弧光） \| `cel_lance`（穿心炽白光枪+外气锥+音爆环） \| `cel_ring`（硬边扩散波环，支持贴地/法向与多层同心环） \| `cel_glint`（十字星芒+晶核） \| `cel_burst`（放射状硬边菱形爆裂火星） \| `cel_cone`（双层硬边枪口/喷口焰锥） \| `camera_cue`（顿帧 `hitstopMs` + 镜头微震 `shakeAmp`） |
| **`VfxBlendMode`** | `normal` \| `additive` |
| **`VfxAlignMode`** | `socket_forward` \| `socket_pair` \| `world_up` \| `actor_facing` |
| **`VfxCurveKind`** | `linear` \| `ease_out` \| `ease_in` \| `bell` \| `spike` |

### 4.2 `VfxAsset` 类型契约（支持单文件多图层组合）

```ts
export interface VfxCelPalette {
  shadowHex: string;   // 必填 #RRGGBB：内缘暗钢/冷影底色
  rimHex: string;      // 必填 #RRGGBB：过渡锐色
  coreHex: string;     // 必填 #RRGGBB：主核心高亮带
  edgeHex: string;     // 必填 #RRGGBB：最外缘炽白锋刃
  inkHex?: string;     // 可选，墨黑破风线，默认 "#121724"
  sparkAHex?: string;  // 可选，火花主色，默认取 edgeHex
  sparkBHex?: string;  // 可选，火花副色，默认取 coreHex
}

export interface VfxAsset {
  protocolVersion: '0.2-draft';
  id: string;                 // 唯一 ID，如 "vfx_slash_lightning"
  displayName: string;
  tags: string[];             // 开放检索标签
  description?: string;
  palette: VfxCelPalette;     // 顶层默认四色阶色板
  echoTintHex?: string;       // 可选：当被武器/共鸣覆写时联动染色的残影色
  layers: Array<{             // 至少 1 个图层，可叠加任意原语组合成复合特效
    id: string;               // 同资产内不可重复
    kind: VfxLayerKind;
    delayNorm?: number;       // 相对 Cue 时长的起始延迟 [0, 1)，默认 0
    durationNorm?: number;    // 相对 Cue 时长的存续占比 (0, 1]，默认 1 - delayNorm
    blend?: VfxBlendMode;     // 默认 'normal'
    align?: VfxAlignMode;
    offsetLocal?: [number, number, number];
    paletteOverride?: Partial<VfxCelPalette>;
    params?: {
      power?: number;         // >0，爆发强度倍率（默认 1.0）
      inkLine?: boolean;      // cel_ribbon / cel_arc 是否画墨黑压痕线（默认 true）
      sparkDensity?: number;  // 刀光附带火花密度 0~2（默认 1.0）
      sampleCount?: number;   // 丝带采样段数 8~96（默认 48）
      width?: number;         // 弧宽/环厚 (m)
      length?: number;        // 光枪/焰锥长度 (m)
      radius?: number;        // 起始半径/锥底半径 (m)
      maxRadius?: number;     // 波环最大半径 (m)
      ringCount?: number;     // 同心环/音爆环数 1~6
      particleCount?: number; // 爆裂火星菱形数 1~48
      scale?: number;         // 几何缩放（默认 1.0）
      opacity?: number;       // [0, 1]（默认 0.95）
      fadeCurve?: VfxCurveKind;
      seed?: number;
      hitstopMs?: number;     // camera_cue 顿帧毫秒
      shakeAmp?: number;      // camera_cue 震屏幅度
    };
  }>;
}
```

### 4.3 项目内置公共特效库与标准语义槽位（可直接复用）

| 标准语义槽位 (`cue`) | 默认内置 `VfxAssetId` | 视觉效果摘要 |
| :--- | :--- | :--- |
| `slash_primary` | `vfx_slash_silver` | 寒银弯月刀光（冰银四色阶 + 墨黑纹 + 切风火花） |
| `slash_offhand` | `vfx_slash_gold` | 鎏金琥珀鞘弧（用于剑鞘/副手钝击） |
| `slash_heavy` | `vfx_slash_sovereign` | 苍穹星辉重劈（苍金白高密火星重刀光） |
| `slash_arc` | `vfx_slash_crimson_arc` | 绯红宽弧外圈斩（`cel_arc` 长柄/范围横扫） |
| *(炽橙刀光可选)* | `vfx_slash_amber` | 炽橙机关弹射斩（暗钢+朱红+炽橙+极白） |
| `thrust_pierce` | `vfx_thrust_platinum` | 白金贯日穿心光枪（`cel_glint` + `cel_lance` 双音爆环） |
| `impact_heavy` | `vfx_shock_gold` | 鎏金震地冲击波（双层贴地 `cel_ring` + `cel_burst` 碎火） |
| `impact_hit` | `vfx_hit_spark_amber` | 琥珀爆裂火星（14 道放射菱形火花 + 瞬时闪核） |
| `charge_glint` | `vfx_charge_glint` | 蓄压星芒闪耀（钟形曲线十字星芒） |
| `muzzle_flash` | `vfx_muzzle_flash` | 战术枪口双层焰锥（`cel_cone` + `cel_glint` + `cel_burst`） |
| `evade_aura` | `vfx_aura_evade` | 退势闪避青绿风环 |
| `heal_aura` | `vfx_aura_heal` | 战术修复翠绿双环 + 星辉 |
| `hitstop_light` / `hitstop_heavy` | `vfx_hitstop_light` / `vfx_hitstop_heavy` | 轻击（45ms）/ 重击（72ms）顿帧与微震 |

### 4.4 多图层 `*.vfx.json` 范例（`assets/vfx/vfx_shock_gold.vfx.json`）

```json
{
  "protocolVersion": "0.2-draft",
  "id": "vfx_shock_gold",
  "displayName": "鎏金震地冲击波",
  "tags": ["impact", "shock", "gold", "ground"],
  "description": "落地重劈与鞘撞震击复合特效：双层鎏金硬边贴地波环 + 放射状菱形碎火。",
  "palette": {
    "shadowHex": "#4A341C",
    "rimHex": "#F59E0B",
    "coreHex": "#FFD479",
    "edgeHex": "#FFFBEB",
    "sparkAHex": "#FFF7CC",
    "sparkBHex": "#F59E0B"
  },
  "layers": [
    {
      "id": "ground_double_ring",
      "kind": "cel_ring",
      "delayNorm": 0.0,
      "durationNorm": 1.0,
      "align": "world_up",
      "params": { "radius": 0.16, "maxRadius": 1.45, "width": 0.16, "ringCount": 2, "opacity": 0.92 }
    },
    {
      "id": "impact_sparks",
      "kind": "cel_burst",
      "delayNorm": 0.0,
      "durationNorm": 0.72,
      "params": { "particleCount": 10, "scale": 0.9, "seed": 7, "opacity": 0.94 }
    }
  ]
}
```

---

## 五、`*.weapon.json` 规范（`WeaponSpec` + `vfxBindings`）

路径约定：`assets/weapons/<weapon_id>.weapon.json`。

```ts
export interface WeaponSpec {
  protocolVersion: '0.2-draft';
  id: string;
  displayName: string;
  tags: string[];
  physics: {
    mass: number;                // 轻 0.6~0.9 / 中 1.0~1.4 / 重 1.6~2.8
    inertia: number;             // 0.6 ~ 2.4
    requiredStrength: number;    // 6 ~ 18
    basePenetration: number;     // 0.85 ~ 1.35
    baseGuardArcHalfRad: number; // 0.70 ~ 1.30
    defaultSweetSpot: {
      idealMin: number; idealMax: number; sweetBonus: number; innerEfficiency: number; rangedClosePenalty?: boolean;
    };
  };
  sockets: Array<{
    name: string;
    parent: string;              // 内置 'body' | 'weapon_main' 或同表已声明挂点（最多 3 级链）
    localOffset: [number, number, number]; // 对齐 +Z 前向后的局部偏移 [x, y, z]
    description?: string;
  }>;
  initialBlackboard: Record<string, number | boolean | string>; // 招式读写的所有黑板键必须在此声明
  vfxBindings?: Record<string, string>; // 语义槽位 -> assets/vfx/<id>.vfx.json（解耦核心！）
  actionIds: string[];
}
```

**范例（`assets/weapons/one_handed_sword_sheath.weapon.json`）**：

```json
{
  "protocolVersion": "0.2-draft",
  "id": "one_handed_sword_sheath",
  "displayName": "单手剑（有鞘）",
  "tags": ["blade", "one_handed", "sheathable", "balanced", "duelist"],
  "physics": {
    "mass": 1.15, "inertia": 0.98, "requiredStrength": 9,
    "basePenetration": 1.02, "baseGuardArcHalfRad": 1.04,
    "defaultSweetSpot": { "idealMin": 0.65, "idealMax": 2.15, "sweetBonus": 1.12, "innerEfficiency": 0.88 }
  },
  "sockets": [
    { "name": "blade_base", "parent": "weapon_main", "localOffset": [0.0, 0.0, 0.08] },
    { "name": "blade_tip",  "parent": "weapon_main", "localOffset": [0.0, 0.0, 0.97] },
    { "name": "sheath",     "parent": "body",        "localOffset": [-0.36, 0.56, 0.06] },
    { "name": "sheath_tip", "parent": "sheath",      "localOffset": [0.0, 0.0, 1.02] }
  ],
  "initialBlackboard": { "sheathed": false, "sheathFlow": 0 },
  "vfxBindings": {
    "slash_primary": "vfx_slash_silver",
    "slash_offhand": "vfx_slash_gold",
    "slash_heavy": "vfx_slash_sovereign",
    "thrust_pierce": "vfx_thrust_platinum",
    "impact_heavy": "vfx_shock_gold",
    "impact_hit": "vfx_hit_spark_amber",
    "charge_glint": "vfx_charge_glint",
    "hitstop_light": "vfx_hitstop_light",
    "hitstop_heavy": "vfx_hitstop_heavy"
  },
  "actionIds": ["ohs_sheath_deflect_bash", "ohs_crescent_draw", "ohs_low_sweep_rebound", "ohs_vault_plunge", "ohs_twilight_cross", "ohs_sovereign_pierce"]
}
```

---

## 六、`*.action.json` 规范（`ActionAsset` + 语义 `vfxCues`）

路径约定：`assets/actions/<weapon_id>/<action_id>.action.json`。

### 6.1 行动内核封闭枚举权威表（严禁拼写错误或自造！）

| 编号 | 枚举名 | 唯一合法值 |
| :--- | :--- | :--- |
| 1 | `HitShape` | `annular_sector` \| `capsule_sweep` \| `circle_zone` \| `ray` \| `projectile` |
| 2 | `CoordFrame` | `actor_facing` \| `aim_point` \| `target_pos` |
| 3 | `VerticalPlane` | `low` (`0.05~0.52m`) \| `mid` (`0.55~1.32m`) \| `high` (`1.32~2.05m`) \| `all` (`0.05~2.05m`) |
| 4 | `DomainLayer` | `momentum` \| `material` \| `spacetime` \| `cognitive` |
| 5 | `WindowKind` | `cancelable` \| `invulnerable` \| `super_armor` \| `guard_override` \| `heal_channel` |
| 6a | `EasingKind` | `linear` \| `inQuad` \| `outQuad` \| `inOutQuad` \| `inExpo` \| `outExpo` \| `outBack` \| `step` |
| 6b | `EventHook` | `on_start` \| `on_hit` \| `on_blocked` \| `on_clash_win` \| `on_clash_loss` \| `on_wall_clank` \| `on_evaded` \| `on_convergence` \| `on_interrupted` |
| 7a | `ConditionOp` | `state_eq` \| `state_gte` \| `state_lte` \| `has_prep` \| `resource_gte` \| `target_in_range` \| `is_airborne` \| `has_socket` \| `has_weapon_tag` |
| 7b | `EffectOp` | `set_state` \| `add_state` \| `grant_prep` \| `consume_prep` \| `modify_resource` \| `heal_vitality` \| `spawn_projectile` |
| 附 | `ReactiveTrigger` | `on_clash_loss` \| `on_incoming_lethal` |

### 6.2 `ActionAsset` 类型契约（注意 `vfxCues` 取代旧 `vfxTracks`）

```ts
export interface VfxCueEvent {
  id: string;
  cue: string;               // 语义槽位（开放字符串，如 "slash_primary" / "impact_heavy" / "muzzle_flash"）
  fallbackVfxId?: string;    // 武器/共鸣未绑定时的默认 VfxAssetId（必须存在于 assets/vfx）
  tStart: number;
  tEnd: number;
  socket: string;            // 必须存在于 body / weapon_main / weapon.sockets
  secondarySocket?: string;  // 丝带刀光(cel_ribbon)或双点光枪(cel_lance)填副挂点，如 blade_tip
  frame?: CoordFrame;
  intensity?: number;        // >0，动作级强度倍率（默认 1.0）
  scale?: number;            // >0，动作级空间缩放（默认 1.0）
  triggerHook?: EventHook;   // 可选：如 "on_hit"
  inlineVfx?: VfxAsset;      // 【仅网页版合写草稿允许】随招内联完整第四章 VfxAsset，交付后由本地 Agent 自动抽离为独立 *.vfx.json
  // 严禁在 VfxCueEvent 顶层写散装的 primitive / colorHex / sweetColorHex / hitstopMs / shakeAmp！
}

export interface ActionAsset {
  protocolVersion: '0.2-draft';
  id: string;
  displayName: string;
  extends?: string;
  meta: { sourceType: string; weaponTags?: string[]; intentTags: string[]; cooldown?: number; description?: string; };
  rules: {
    requires: Array<{ op: ConditionOp; key?: string; value?: number | boolean | string; min?: number; max?: number; }>;
    costs: { spirit?: number; stamina?: number; consumePreps?: string[]; };
    timedEffects: Array<{ t: number; effect: RuleEffect; }>;
    hookedEffects: Array<{ hook: EventHook; effect: RuleEffect; }>;
  };
  timeline: {
    phases: { startup: number; active: number; recovery: number; };
    windows: Array<{ id: string; kind: WindowKind; tStart: number; tEnd: number; allowTags?: string[]; guardArcHalfRad?: number; }>;
  };
  motionTracks: {
    body: Array<{ t: number; lunge: number; strafe: number; z: number; tiltRad?: number; yawOffsetRad?: number; ease: EasingKind; }>;
    sockets: Record<string, Array<{ t: number; pos: [number, number, number]; rotRad: [number, number, number]; scale?: number; param?: number; ease: EasingKind; }>>;
  };
  hitWindows: Array<{
    id: string; tStart: number; tEnd: number;
    geometry: {
      shape: HitShape; frame: CoordFrame; minReach: number; maxReach: number;
      arcStartRad?: number; arcEndRad?: number; width?: number; offsetForward?: number; radius?: number;
      projectileSpeed?: number; projectileLifetime?: number; verticalPlane: VerticalPlane; checkWallClank: boolean;
    };
    sweetSpot: { idealMin: number; idealMax: number; sweetBonus: number; innerEfficiency: number; rangedClosePenalty?: boolean; };
    math: {
      domainLayer: DomainLayer;
      dynamics: { impulse: number; penetration: number; initiative: number; guardBreakBias: number; };
      shaping: { balanceDelta: number; forceRetreat: number; pushAngleRad: number; guardDisrupt?: number; cognitiveNoise?: number; };
      sensitivity: { balanceDeficit: number; freedomDeficit: number; guardExposure: number; recoveryWindow: number; prepAbsence: number; cognitiveDisrupt: number; };
      shieldRules?: { overloadMult?: number; bruteBypassBonus?: number; armorWearMult?: number; ignoreDeflection?: boolean; };
      prepOps?: { grants?: Array<{ id: string; label: string; duration: number; potency: number; reactiveTrigger?: 'on_clash_loss' | 'on_incoming_lethal'; }>; consumes?: string[]; };
    };
  }>;
  vfxCues: VfxCueEvent[];
  echoSpec: {
    snapshotAt: number;
    cue?: string;            // 可选语义槽位：共鸣/皮肤覆写时自动联动残影色
    glowColorHex: string;
    stackOffsetAngleRad: number;
    stackOffsetStep: number;
    convergenceScale: number;
  };
}
```

### 6.3 动作动画求值与手感技巧（对齐 `src/render/rig.ts`）
1. **矩阵乘法**：`bodyRootMatrix = Translate(strafe, z, lunge) * RotateY(yawOffsetRad)`；`socket = bodyRootMatrix * Translate(pos) * RotateYXZ(rotRad)`；`ease` 作用于**上一帧 → 本帧**区间。
2. **欧拉角速记（武器对齐局部 `+Z`，顺序 `'YXZ'`）**：`ry` 控制左右横挥（`+` 左偏 / `-` 右偏）、`rx` 控制上下俯仰（`-` 上扬举起 / `+` 下压劈落）、`rz` 控制刃面滚转。
3. **四拍手感（建议 5~8 帧）**：起手回拉蓄力（`outQuad`）→ 爆发中段加 1~2 帧把 `pos` 推向身前外圈防穿胸（`inExpo` / `outExpo`）→ 残心微过冲定格（`outBack`）→ 顺势回收戒备位（`outQuad`）。带 `Sheath` 时同时写 `weapon_main` 和 `sheath` 两条轨道。

### 6.4 真实招式 JSON 范例（`assets/actions/one_handed_sword/ohs_sovereign_pierce.action.json`）

```json
{
  "protocolVersion": "0.2-draft",
  "id": "ohs_sovereign_pierce",
  "displayName": "贯日·归鞘决刺",
  "meta": {
    "sourceType": "weapon",
    "weaponTags": ["blade", "one_handed", "sheathable"],
    "intentTags": ["finisher", "press_center"],
    "cooldown": 0.75,
    "description": "左手剑鞘平端身前作导轨定准，剑刃借鞘口稳固笔直贯刺而出；极窄判定绝对免疫窄墙弹刀。"
  },
  "rules": {
    "requires": [{ "op": "has_socket", "key": "sheath" }],
    "costs": { "spirit": 0, "stamina": 20, "consumePreps": ["counter_tempo"] },
    "timedEffects": [{ "t": 0.10, "effect": { "op": "set_state", "key": "sheathed", "value": false } }],
    "hookedEffects": []
  },
  "timeline": {
    "phases": { "startup": 0.22, "active": 0.11, "recovery": 0.34 },
    "windows": [{ "id": "pierce_cancel", "kind": "cancelable", "tStart": 0.52, "tEnd": 0.67, "allowTags": ["evade"] }]
  },
  "motionTracks": {
    "body": [
      { "t": 0.00, "lunge": -0.18, "strafe": 0.0, "z": 0.0, "tiltRad": -0.16, "yawOffsetRad": 0.0, "ease": "outQuad" },
      { "t": 0.16, "lunge": -0.12, "strafe": 0.0, "z": 0.0, "tiltRad": 0.10, "yawOffsetRad": 0.0, "ease": "inQuad" },
      { "t": 0.24, "lunge": 1.65, "strafe": 0.0, "z": 0.04, "tiltRad": 0.34, "yawOffsetRad": 0.0, "ease": "inExpo" },
      { "t": 0.67, "lunge": 1.50, "strafe": 0.0, "z": 0.0, "tiltRad": 0.00, "yawOffsetRad": 0.0, "ease": "outQuad" }
    ],
    "sockets": {
      "weapon_main": [
        { "t": 0.00, "pos": [0.06, 0.78, -0.35], "rotRad": [0.00, 0.00, 0.00], "ease": "outQuad" },
        { "t": 0.16, "pos": [0.04, 0.78, -0.22], "rotRad": [0.00, 0.00, 0.00], "ease": "inQuad" },
        { "t": 0.24, "pos": [0.02, 0.78, 1.15], "rotRad": [0.00, 0.00, 0.78], "ease": "inExpo" },
        { "t": 0.67, "pos": [0.34, 0.72, 0.30], "rotRad": [0.02, 0.20, 0.00], "ease": "outQuad" }
      ],
      "sheath": [
        { "t": 0.00, "pos": [-0.08, 0.76, -0.05], "rotRad": [0.00, 0.00, 0.00], "ease": "outQuad" },
        { "t": 0.24, "pos": [-0.26, 0.72, 0.08], "rotRad": [0.06, -0.25, 0.00], "ease": "outExpo" },
        { "t": 0.67, "pos": [-0.36, 0.56, 0.06], "rotRad": [0.10, -0.35, 0.00], "ease": "outQuad" }
      ]
    }
  },
  "hitWindows": [
    {
      "id": "sovereign_rail_thrust",
      "tStart": 0.21,
      "tEnd": 0.32,
      "geometry": {
        "shape": "capsule_sweep", "frame": "actor_facing",
        "minReach": 0.30, "maxReach": 2.75, "width": 0.34, "verticalPlane": "mid", "checkWallClank": false
      },
      "sweetSpot": { "idealMin": 1.35, "idealMax": 2.68, "sweetBonus": 1.28, "innerEfficiency": 0.62 },
      "math": {
        "domainLayer": "momentum",
        "dynamics": { "impulse": 1.22, "penetration": 1.56, "initiative": 1.32, "guardBreakBias": 1.12 },
        "shaping": { "balanceDelta": -0.26, "forceRetreat": 0.55, "pushAngleRad": 0.0, "guardDisrupt": 0.35 },
        "sensitivity": { "balanceDeficit": 1.35, "freedomDeficit": 1.25, "guardExposure": 1.42, "recoveryWindow": 1.28, "prepAbsence": 1.10, "cognitiveDisrupt": 0.95 },
        "shieldRules": { "overloadMult": 1.10, "bruteBypassBonus": 0.12, "armorWearMult": 1.25 },
        "prepOps": { "consumes": ["counter_tempo", "cross_tempo"] }
      }
    }
  ],
  "vfxCues": [
    { "id": "rail_charge_glint", "cue": "charge_glint", "fallbackVfxId": "vfx_charge_glint", "tStart": 0.10, "tEnd": 0.21, "socket": "sheath", "intensity": 1.15 },
    { "id": "sovereign_lance", "cue": "thrust_pierce", "fallbackVfxId": "vfx_thrust_platinum", "tStart": 0.21, "tEnd": 0.36, "socket": "blade_base", "secondarySocket": "blade_tip", "frame": "actor_facing", "intensity": 1.4 },
    { "id": "pierce_hitstop", "cue": "hitstop_heavy", "fallbackVfxId": "vfx_hitstop_heavy", "tStart": 0.21, "tEnd": 0.32, "socket": "blade_tip", "triggerHook": "on_hit", "intensity": 1.1 }
  ],
  "echoSpec": { "snapshotAt": 0.25, "cue": "thrust_pierce", "glowColorHex": "#FFF3B0", "stackOffsetAngleRad": 0.0, "stackOffsetStep": 0.10, "convergenceScale": 1.65 }
}
```

---

## 七、强制自检清单与帕累托效率预算（对齐 `validate-vfx.ts` & `validate-action.ts`）

交付前，AI **必须逐条自查以下 8 项**：

1. **协议版本**：所有 `.vfx.json`、`.weapon.json`、`.action.json` 的 `protocolVersion` 必须严格为 `"0.2-draft"`。
2. **特效规范合规检查**：`.action.json` 中**绝不允许出现**旧版 `vfxTracks`，也不允许在 `vfxCues[]` 顶层散写 `primitive`、`colorHex`、`sweetColorHex`、`hitstopMs`、`shakeAmp`；若在网页版合写时使用了 `inlineVfx`，其内部必须严格符合第四章完整 `VfxAsset` 结构（由本地 Agent 自动抽离解耦）。
3. **枚举零错拼**：全部枚举值严格来自 4.1 节与 6.1 节的封闭枚举表。
4. **独立 VFX 自检**：每个新增 `*.vfx.json` 必须含合法 `#RRGGBB` 四色阶 `palette`、至少 1 个 `layers[]`（图层 `id` 不重复）、`0 <= delayNorm < 1` 且 `delayNorm + durationNorm <= 1`、`opacity ∈ [0, 1]`、`power > 0`。
5. **时间轴严格合法**：
   - `totalDuration = startup + active + recovery > 0`；
   - `windows`、`hitWindows` 满足 `0 <= tStart < tEnd <= totalDuration`；`vfxCues` 满足 `0 <= tStart <= tEnd <= totalDuration`；
   - `motionTracks.body` 与每条 `motionTracks.sockets[name]` 的 `t` **严格单调递增**且不越界；
   - 首段判定窗 `|hitWindows[0].tStart - startup| <= 0.08`。
6. **几何与甜点区**：`0 <= minReach <= idealMin <= idealMax <= maxReach`；`annular_sector` 必填 `arcStartRad < arcEndRad`；`projectile` 必填 `projectileSpeed > 0` 与 `projectileLifetime > 0`。
7. **挂点 / 黑板 / VFX 路由交叉一致**：
   - 所有挂点必须在 `body`、`weapon_main` 或 `weapon.sockets` 中声明；所有黑板键必须在 `weapon.initialBlackboard` 中声明；
   - `weapon.vfxBindings` 和 `vfxCues[].fallbackVfxId` 引用的每个特效 ID 都必须是 4.3 节内置公共 ID 或本次一同交付的新增 `*.vfx.json` ID。
8. **帕累托效率预算（每段 `hitWindow` 控制 `score <= 6.5`）**：
   - `arcSpan = (shape === 'annular_sector') ? min(2π, arcEndRad - arcStartRad) : 0.7`；
   - `coverageFactor = 0.65 + (maxReach / 3.0) * 0.35 + (arcSpan / π) * 0.35`；
   - `score = (impulse * penetration * coverageFactor * sweetBonus) / totalDuration`。
   - 所有 JSON 均为严格标准 JSON（无注释、无尾逗号、弧度写数字不写 `Math.PI`）。

---

## 八、产物回传项目后的本地解耦与验收步骤（供用户 / 本地 Agent 参考）

1. **本地 Agent 自动解耦入库**：
   - 将网页版 AI 交付的单文件 HTML / `WeaponBundle` 中的 `.glb` 放入 `models/weapons/<weapon_id>.glb`；
   - 若合写包中包含 `vfxAssets[]` 或动作内 `vfxCues[].inlineVfx`，抽离为独立文件写入 `assets/vfx/<vfx_id>.vfx.json`（与已有公共特效重名或同效时优先复用公共库），并在 `weapon.vfxBindings` 与 `cue.fallbackVfxId` 中建立映射、移除动作中的 `inlineVfx`；
   - 将拆分后的武器与招式分别写入 `assets/weapons/<weapon_id>.weapon.json` 与 `assets/actions/<weapon_id>/*.action.json`；
2. 依次运行独立特效校验与行动资产交叉校验：
   ```powershell
   npx tsx develop_skills/action-asset-protocol/scripts/validate-vfx.ts assets/vfx
   npx tsx develop_skills/action-asset-protocol/scripts/validate-action.ts `
     assets/actions/<weapon_id> `
     --weapon assets/weapons/<weapon_id>.weapon.json `
     --vfx-dir assets/vfx
   ```
3. 运行 `npm run viewer` 启动 3D 查看器，依次将 `.glb`、新增 `*.vfx.json`、`.weapon.json`、`.action.json` 拖入窗口即可热重载联调。
