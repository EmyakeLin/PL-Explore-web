# 开发规程登记表（`develop_skills`）

## 一、文件与用途对应关系

| 文件路径 | 当前版本 | 用途 |
| :--- | :--- | :--- |
| `develop_skills/action-asset-protocol/GUIDE.md` | `v0.2-draft`（2026-11-29，渲染侧已全量接入，纯逻辑引擎待迁移） | 动作、独立特效、攻击判定框与战斗数学统一资产协议规范；明确三层资产解耦、内核封闭枚举、语义特效槽位路由及批量校验流程。 |
| `develop_skills/action-asset-protocol/EXTERNAL_AI_WEAPON_ACTION_GUIDE.md` | `v0.2-draft` | 面向外部 AI 平台的单文件自包含制作指南；内嵌角色建模规格与 3渲2 着色代码、8 件既有武器尺寸与统一色板、GLB 节点/轴向约定、`VfxAsset` / `WeaponSpec` / `ActionAsset` 规范（支持网页版 AI 单文件 HTML / `WeaponBundle` / `inlineVfx` 合写交付，再由本地 Agent 解耦校验）及自检与帕累托预算公式。 |
| `develop_skills/action-asset-protocol/vfx.schema.ts` | `v0.2-draft` | 独立统一特效资产协议类型与内核枚举定义（`VfxAsset` 多图层组合、统一 3渲2 四色阶色板 `VfxCelPalette`、8 种渲染原语 `VFX_LAYER_KINDS`）。 |
| `develop_skills/action-asset-protocol/schema.ts` | `v0.2-draft` | 行动与武器资产协议权威 TypeScript 类型与内核枚举定义（含 `WeaponSpec.vfxBindings` 路由表与彻底解耦的 `ActionAsset.vfxCues` 语义触发器）。 |
| `develop_skills/action-asset-protocol/scripts/validate-vfx.ts` | `v0.2-draft` | 独立特效资产 `*.vfx.json` 静态校验脚本；检查协议版本、ID 唯一性、四色阶色板、图层原语枚举与参数合法区间。 |
| `develop_skills/action-asset-protocol/scripts/validate-action.ts` | `v0.2-draft` | 行动资产静态校验与帕累托效率预算审计脚本；支持单文件或目录批量校验、`extends` 继承展开、拦截硬编码视觉字段，以及 `--weapon` / `--vfx-dir` 挂点、黑板与特效资产交叉核对。 |
| `develop_skills/action-asset-protocol/scripts/scaffold-action.ts` | `v0.2-draft` | 行动资产批量起稿脚手架脚本；按内置原型一键生成符合 `v0.2-draft` 语义特效槽位协议的 `*.action.json`。 |
| `develop_skills/action-asset-protocol/tools/action-viewer.html` | `v0.2-draft` | 3D 动作与特效查看器壳页面（通过 `npm run viewer` 启动）；挂载共用 Three.js 3渲2 渲染核心 `src/render/CombatRenderer`，支持拖入 `.glb`、`*.vfx.json`（热加载）、`*.weapon.json` 与 `*.action.json` 实时联调。 |
| `develop_skills/action-asset-protocol/examples/templates/base_melee_wide_cleave.template.json` | `v0.2-draft` | 近战宽弧横斩基类继承模板示例。 |
| `develop_skills/action-asset-protocol/examples/weapons/katana_spring_sheath.weapon.json` | `v0.2-draft` | 无武器种类硬编码的武器组合体示例（挂点声明 + 状态黑板 + `vfxBindings` 语义特效路由 + 物理曲线）。 |
| `develop_skills/action-asset-protocol/examples/actions/katana_iaido_eject.action.json` | `v0.2-draft` | 模板继承、黑板条件、定时弹鞘状态变更与解耦语义 `vfxCues` / 残影示例。 |
| `develop_skills/action-asset-protocol/examples/actions/scythe_outer_reap.action.json` | `v0.2-draft` | 低位可短跳、外圈甜点/内圈钝杆、连续角 `pushAngleRad` 钩拉、语义 `vfxCues` 与窄墙弹刀示例。 |

## 二、何时必须更新开发规程

1. **引擎运行时与规程对齐状态发生变化时**：一旦 `src/engine/` 接入 `ActionAsset` 运行时加载器或废除旧枚举，必须立即更新对应 `GUIDE.md` 的版本声明与同步状态，禁止保留过期陈述。
2. **新增、修改或废弃协议内核原语时**：任何对行动/特效内核封闭枚举、字段结构、合并规则或挂点/坐标系约定的改动，必须同步更新 `schema.ts`、`vfx.schema.ts`、`GUIDE.md`、`EXTERNAL_AI_WEAPON_ACTION_GUIDE.md`、对应校验/脚手架脚本及示例文件，并递增版本号与修订日期。
3. **验证阈值或流程经实机标定调整时**：当帕累托预算阈值、手感错位预警规则或批量制作工作流随实机测试调整后，必须同步更新对应脚本与 `GUIDE.md` 的局限说明。
4. **增删或重组 `develop_skills/` 下任意开发规程或工具文件时**：必须在同一变更中同步更新本 `AGENTS.md` 的文件—用途登记表与版本号。
