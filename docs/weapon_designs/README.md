# 武器技能与机制设计档案

本目录集中收录**作者确立的技能/机制方案**以及**与 AI 共创细化的已实装/已原型化武器动作与机制设计**，统一存放管理，便于随时查阅、迭代以及后续接入 `v0.2-draft` 资产协议与引擎运行时。

---

## 一、全游戏统一四大技能槽位与通用机制

| 按键 / 槽位 | 名称 | 核心定位 |
| :--- | :--- | :--- |
| **左键** | **普攻** | 武器最基础的常规连段（可随武器内部状态变化，如机关鞘入鞘态自动派生拔刀斩；枪刃为纯剑术，不含射击）。 |
| **右键** | **特殊攻击** | 武器常驻的核心特色输出/功能形态（如枪刃常规射击、机关鞘出鞘收刀斩/入鞘鞘击、单手剑鞘鸣横撞）。 |
| **Q** | **战技** | 具有鲜明战术破局能力的武器招牌技（如枪刃「穿刺爆散」无视护盾、机关鞘双态强化技、单手剑「双星·金银十字」）。 |
| **E** | **终结技** | 具备不可替代战略职能的核心大招，避免与普攻/特攻职能重合（如枪刃「斜斩·四方蓝晶封锁 0.5s」、机关鞘「出鞘闪」、单手剑「苍穹·踏跃断岳」）。 |

**通用底层机制约定**：
- **武器内部黑板状态机**：如 `sheathed`（入鞘/出鞘）、`ammoCyan / ammoAmber`（双路弹药 4+4）、`bashStep`（连段计数）等，驱动同一按键在不同状态下的自然派生。
- **预备（Prep）与四通道因果贡献**：招式可通过铺垫产生预备（如`蓄压`、`预备`、`双星交势`），由后续关键招式消耗兑现；结合态变利用、窗口压缩与死局收敛形成围棋式博弈。
- **四层防御交互**：动作博弈（拼刀/格挡/闪避/窄地弹刀/短跳越低位）→ 偏转护盾（可过载、力大砖飞或被特定机制如枪刃体内爆散**完全无视**）→ 物理护甲 → 血肉生命。

---

## 二、已细化设计的武器清单

| 武器 | 设计文档 | 当前落地状态 | 关联模型 / 代码 |
| :--- | :--- | :--- | :--- |
| **枪刃（Gunblade）** | [gunblade.md](./gunblade.md) | 技能与机制定稿；3 份 3渲2 交互预览完成（0/0/0 防穿模） | `models/weapons/gunblade.glb` |
| **机关鞘弹射刀（Ejector Katana）** | [ejector_katana.md](./ejector_katana.md) | 双态全套机制与动作已实装接入实战与查看器 | `models/weapons/ejector_katana.glb` / `src/render/ejectorKatanaMoveset.ts` / `src/arena/weaponRegistry.ts` |
| **单手剑（有鞘）（One-Handed Sword）** | [one_handed_sword.md](./one_handed_sword.md) | 全套四槽位与 `v0.2-draft` JSON 资产已实装 | `models/weapons/one_handed_sword.glb` / `src/render/oneHandedSwordMoveset.ts` / `assets/actions/one_handed_sword/` |
| **苍风矢量双刃（Vector Duals）** | [vector_duals.md](./vector_duals.md) | 已接入角色选武器、角斗场、探索和动作查看器 | `src/weapons/vector_duals/` |

## 三、待后续细化设计的武器（仅存早期纯逻辑基线）

> 以下 5 把武器已在 `models/weapons/` 完成精细 3D 建模，在 `src/engine/weapons.ts` 中仅有初版纯逻辑占位，待后续按同样方式逐把设计并补入本目录：

- **双手巨剑（Greatsword）**：`models/weapons/greatsword.glb`
- **刺剑（带鞘）（Rapier）**：`models/weapons/rapier.glb`
- **手枪（Pistol）**：`models/weapons/pistol.glb`
- **长弓（Longbow）**：`models/weapons/longbow.glb`
- **镰刀（Scythe）**：`models/weapons/scythe.glb`（含 1 份协议示例 `scythe_outer_reap.action.json`）
