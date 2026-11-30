# 动作、特效、判定框与战斗数学统一资产协议指南（`ActionAsset` & `VfxAsset` Protocol）

> **协议版本**：`v0.2-draft`（修订日期：`2026-11-29`）  
> **适用范围**：仅限当前项目工作区（`光点计划：八角笼`）  
> **v0.1 → v0.2 核心变更**：
> - **特效与动作彻底解耦**：废除 `ActionAsset` 中硬编码颜色与原语的 `vfxTracks`，改为纯语义触发器 `vfxCues`（时机 + 挂点 + 语义槽位 + 强度/缩放倍率）；
> - **独立多图层特效协议**：新增 [`vfx.schema.ts`](./vfx.schema.ts)（`*.vfx.json`），支持多图层组合、统一 3渲2 四色阶色板与零代码扩展；
> - **三层路由优先级**：`运行时共鸣/附魔覆写 (overrideBindings)` > `武器绑定表 (weapon.vfxBindings)` > `招式默认回退 (fallbackVfxId)` > `全局语义槽默认表`。
>
> **诚实版本声明（给后续开发者与 AI 模型的强制提醒）**：
> 1. **渲染侧已全量打通 `v0.2-draft` 共用内核**：[`src/render/`](../../src/render/) 已实现游戏本体与 3D 查看器共用的 Three.js 3渲2 渲染器（`CombatRenderer`、`rig.ts`、`celMaterial.ts`、`modelLoader.ts`、`vfxRegistry.ts`、`vfxSystem.ts`、`hitboxVisualizer.ts`），支持独立加载与拖入热重载 `*.vfx.json`、`*.weapon.json`、`*.action.json` 与 `.glb`；
> 2. **战斗纯逻辑内核尚未迁移**：[`src/engine/`](../../src/engine/) 仍处于纯逻辑 v0.1 基线，尚未接入 `ActionAsset` 运行时加载器。

---

## 一、核心目标：三类独立资产，零改代码批量产出

| 资产类型 | 路径约定 | 权威 Schema | 职责边界 |
| :--- | :--- | :--- | :--- |
| **独立特效资产** | `assets/vfx/<vfx_id>.vfx.json` | [`vfx.schema.ts`](./vfx.schema.ts) | 定义多图层 3渲2 特效原语、四色阶色板、生命周期曲线与镜头顿帧参数；可跨武器、跨共鸣无限复用。 |
| **武器组合体** | `assets/weapons/<weapon_id>.weapon.json` | [`schema.ts`](./schema.ts) | 定义物理曲线、自定义挂点 `sockets`、状态黑板 `initialBlackboard`、开放标签 `tags` 与 **`vfxBindings` 语义特效路由表**。 |
| **行动资产** | `assets/actions/<group>/<action_id>.action.json` | [`schema.ts`](./schema.ts) | 定义规则条件、权威时间轴、躯干与挂点动画轨道、判定几何与战斗数学，以及**纯语义 `vfxCues` 触发器**（严禁写死颜色或底层特效原语）。 |

---

## 二、反硬编码原则：武器无种类、特效无动作绑死

1. **严禁在引擎中编写 `if (weaponKind === 'gunblade')` 或封闭武器种类枚举**。招式只检查挂点是否存在、标签是否匹配、黑板状态是否满足。
2. **严禁在动作中硬编码视觉颜色/原语，也严禁在渲染器中硬编码武器配色**。同一套招式换一把火焰武器或开启雷鸣共鸣时，只需更换 `weapon.vfxBindings` 或传入 `overrideBindings`，无需改动任何 `*.action.json`。

---

## 三、内核封闭枚举边界（`schema.ts` + `vfx.schema.ts`）

### A. 行动与战斗内核枚举（[`schema.ts`](./schema.ts)）
1. **判定几何体 `HitShape`**：`annular_sector | capsule_sweep | circle_zone | ray | projectile`
2. **空间参考系 `CoordFrame`**：`actor_facing | aim_point | target_pos`
3. **弱化 Z 轴层 `VerticalPlane`**：`low | mid | high | all`
4. **物理作用域 `DomainLayer`**：`momentum | material | spacetime | cognitive`
5. **时间窗语义 `WindowKind`**：`cancelable | invulnerable | super_armor | guard_override | heal_channel`
6. **插值与事件节点**：
   - `EasingKind`: `linear | inQuad | outQuad | inOutQuad | inExpo | outExpo | outBack | step`
   - `EventHook`: `on_start | on_hit | on_blocked | on_clash_win | on_clash_loss | on_wall_clank | on_evaded | on_convergence | on_interrupted`
7. **原子规则算子**：
   - `ConditionOp`: `state_eq | state_gte | state_lte | has_prep | resource_gte | target_in_range | is_airborne | has_socket | has_weapon_tag`
   - `EffectOp`: `set_state | add_state | grant_prep | consume_prep | modify_resource | heal_vitality | spawn_projectile`

### B. 独立特效渲染内核枚举（[`vfx.schema.ts`](./vfx.schema.ts)）
1. **图层渲染原语 `VfxLayerKind`**：`cel_ribbon | cel_arc | cel_lance | cel_ring | cel_glint | cel_burst | cel_cone | camera_cue`
2. **混合模式 `VfxBlendMode`**：`normal | additive`
3. **空间对齐 `VfxAlignMode`**：`socket_forward | socket_pair | world_up | actor_facing`
4. **衰减包络 `VfxCurveKind`**：`linear | ease_out | ease_in | bell | spike`

### C. 开放字符串与连续浮点红线
- **开放字符串**：武器 ID、武器标签、黑板键名、预备 ID（`PrepId`）、自定义挂点名、**语义特效槽位名（`VfxCueSlot`，如 `slash_primary`、`slash_offhand`、`impact_heavy`、`muzzle_flash`）**、独立特效 ID（`VfxAssetId`）。
- **连续浮点数**：时间、射程、甜点区、连续推拉角 `pushAngleRad`、动力学、6 维敏感度与全部特效几何参数。

---

## 四、批量制作与双脚本校验工作流

### 1. 脚手架起稿
```powershell
npx tsx develop_skills/action-asset-protocol/scripts/scaffold-action.ts `
  --id spear_low_sweep `
  --name "长枪贴地扫" `
  --archetype wide_cleave `
  --out assets/actions/spear/spear_low_sweep.action.json
```

### 2. 校验独立特效库（`validate-vfx.ts`）
```powershell
npx tsx develop_skills/action-asset-protocol/scripts/validate-vfx.ts assets/vfx
```
自动审计：协议版本、ID 唯一性、四色阶十六进制色板合法性、图层原语/对齐/混合/曲线枚举、归一化时间区间 `[delayNorm, delayNorm + durationNorm] ⊆ [0, 1]` 与参数安全区间。

### 3. 校验武器与行动资产（`validate-action.ts`）
```powershell
npx tsx develop_skills/action-asset-protocol/scripts/validate-action.ts `
  assets/actions/one_handed_sword `
  --weapon assets/weapons/one_handed_sword_sheath.weapon.json `
  --vfx-dir assets/vfx
```
自动执行 **7 项静态审计**：
1. 拦截已废除的 `vfxTracks` 与在 `vfxCues` 内硬编码颜色/原语的违规字段；
2. 内核封闭枚举合法性检查；
3. 时间轴一致性检查与首段判定窗 `±0.08s` 手感错位预警；
4. 几何与甜点区不等式检查；
5. 挂点、黑板与武器交叉核对；
6. **`vfxBindings` 与 `vfxCues.fallbackVfxId` 与 `assets/vfx` 真实资产存在性核对**；
7. 帕累托效率预算告警（阈值 `6.5`）。

---

## 五、可视化工具与范例索引

- 3D 动作与特效查看器（`npm run viewer`）：[`tools/action-viewer.html`](./tools/action-viewer.html)（支持拖入 `.glb`、`*.vfx.json`、`*.weapon.json`、`*.action.json` 实时热重载预览）
- 跨平台外部 AI 单文件制作指南：[`EXTERNAL_AI_WEAPON_ACTION_GUIDE.md`](./EXTERNAL_AI_WEAPON_ACTION_GUIDE.md)
- 标准公共特效库：[`assets/vfx/`](../../assets/vfx/)（14 个可组合 3渲2 特效资产）
- 模板与示例：[`examples/templates/base_melee_wide_cleave.template.json`](./examples/templates/base_melee_wide_cleave.template.json)、[`examples/weapons/katana_spring_sheath.weapon.json`](./examples/weapons/katana_spring_sheath.weapon.json)、[`examples/actions/katana_iaido_eject.action.json`](./examples/actions/katana_iaido_eject.action.json)、[`examples/actions/scythe_outer_reap.action.json`](./examples/actions/scythe_outer_reap.action.json)
