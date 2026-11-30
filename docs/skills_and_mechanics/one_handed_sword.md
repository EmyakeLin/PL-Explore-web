# 单手剑（有鞘 / One-Handed Sword）— 技能、动作与机制设计书

> **状态**：已全量实装渲染侧高水准动力学模组（[src/render/oneHandedSwordMoveset.ts](../../src/render/oneHandedSwordMoveset.ts)）及 `v0.2-draft` 数据资产（[assets/weapons/one_handed_sword_sheath.weapon.json](../../assets/weapons/one_handed_sword_sheath.weapon.json) 与 `assets/actions/one_handed_sword/*.action.json`）  
> **参考模型**：`models/weapons/one_handed_sword.glb`（0.96m 骑士直剑 + 左腰红金剑鞘）

---

## 一、核心气质与战斗定位

- **定位**：**攻守最均衡的骑士基准剑器 × 剑鞘双持协同**（下限极稳，无明显短板但单招极值不过度膨胀）。
- **物理曲线**：质量 `1.15`、惯量 `0.98`、力量需求 `9`、理想甜点区 `0.65m – 2.15m`（`sweetBonus = 1.12`，内圈效能高达 `0.88`）。
- **黑板状态机**：`sheathed`（收/出鞘）与 `sheathFlow`（剑鞘连携流势层数）。
- **视觉刀光体系**：
  - 主手直剑：**寒银冰蓝锋光**（`vfx_slash_silver` / `#9BE7FF`）
  - 副手剑鞘：**鎏金厚重破防光**（`vfx_slash_gold` / `#FFD479`）
  - 终结/重刺：**白金贯日穿心光枪 & 君王金银双光**（`vfx_thrust_platinum` / `vfx_slash_sovereign`）

---

## 二、已实装动作与技能清单

### 1. 渲染侧动力学模组（`src/render/oneHandedSwordMoveset.ts`）
| 招式 ID | 名称 | 动作编排与机制特点 |
| :--- | :--- | :--- |
| `ohs_idle` | **持剑待机** | 骑士中段戒备，右前自然持剑，红金剑鞘垂挂左腰。 |
| `ohs_hit1` | **1段 · 寒银袈裟** | 右肩起手斜斩，零穿胸外弧过渡。 |
| `ohs_hit2` | **2段 · 逆风反撩** | 承接左下收势灵动反撩右高，冰银上挑弧。 |
| `ohs_hit3` | **3段 · 斩铁横扫** | 沉肘平扫大弧，强力横斩压制正面防线。 |
| `ohs_sovereign_pierce` | **4段 · 贯日决刺** | 右肋外侧收腰架剑蓄势，踏步突刺释放白金穿心光枪（窄线免弹刀、高穿透终结）。 |
| `ohs_sheath_bash` | **鞘鸣 · 破防横撞** | 左手提红金剑鞘横撞破防（高动量、高破防偏置、免弹刀），右手直剑护于右体侧待发。 |
| `ohs_twilight_cross` | **双星 · 金银十字** | 左手剑鞘上挑金弧 × 右手直剑交叉劈落银弧，两段连续判定并在交点绽放双色十字星芒。 |
| `ohs_vault_plunge` | **苍穹 · 踏跃断岳** | 后仰腾空避头蓄势，重力加速过顶纵劈并触发双层鎏金地面震荡环（全高度 `all`、高破衡迫退）。 |

### 2. 已校验的 `v0.2-draft` 数据资产（`assets/actions/one_handed_sword/`）
- [ohs_sheath_deflect_bash.action.json](../../assets/actions/one_handed_sword/ohs_sheath_deflect_bash.action.json)：剑鞘偏转横撞（破防、叠 `sheathFlow`）
- [ohs_crescent_draw.action.json](../../assets/actions/one_handed_sword/ohs_crescent_draw.action.json)：弦月拔剑斩
- [ohs_low_sweep_rebound.action.json](../../assets/actions/one_handed_sword/ohs_low_sweep_rebound.action.json)：低位回掠斩（可短跳越过）
- [ohs_vault_plunge.action.json](../../assets/actions/one_handed_sword/ohs_vault_plunge.action.json)：踏跃断岳劈
- [ohs_twilight_cross.action.json](../../assets/actions/one_handed_sword/ohs_twilight_cross.action.json)：金银十字双连
- [ohs_sovereign_pierce.action.json](../../assets/actions/one_handed_sword/ohs_sovereign_pierce.action.json)：贯日决刺
