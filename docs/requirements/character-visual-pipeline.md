# 需求：角色视觉流程约束（设定图 / 参考图集）

> 状态：**待优化（backlog）** ｜ 优先级：**P1** ｜ 记录日期：2026-11-30
> 关联：`docs/ui-node-spec.md` 命名规则、`skills/novel-characters`、`skills/character-refs`
> 目标：把「人审设定图」和「模型用参考图集」串成一条有依赖、有脏标记、有门禁的流程，而不是两张互不相关的卡。

## 0. 命名前提

| 名称 | 定义 | 来源 |
|---|---|---|
| **设定图** | 16:9 角色设定版面（半身像 + 三视图 + 细节条，一张图） | cast 的 `image.sheet` |
| **参考图集** | character-refs 的多视图/多版本资产（一图一视角） | `asset.json` + layers |
| **形象图** | 单张人物图（半身/四分之三） | cast 的 `image.prompt` |

- 视频只用**参考图集**，不用设定图。
- 不再用「角色图」统称三者。

## 1. 需求（必须满足）

### R1 设定图先审
- cast 锁定后，先生成 `image.sheet` 对应的 16:9 设定图；
- 人看造型、比例、服装、辨识度；确认后才进入参考图集生产；
- 设定图有明确的「已审 / 待审」状态，不能只有一张图没有确认。

### R2 intake 从已批准的 cast / 设定图拆
- character-refs 的 `intake` / `layers` 必须从**已批准的 cast 视觉设定**派生；
- 不允许 cast 和 character-refs 各写一套互相对不上的描述；
- 当前是手工拆 intake，后续应有「从 cast 生成 intake 骨架」的确定性步骤或至少对账检查。

### R3 锚点确认后才能用于视频
- character-refs 的 `front-full` 锚点必须 `confirmed`；
- 视频生成前校验 `ref_nodes` 指向的参考图集锚点已确认；
- 未确认的参考图集不能作为视频参考。

### R4 改 cast 视觉设定时同时标脏
改以下任一内容，必须同时标记：

- 设定图（`image.sheet` / 已生成的 sheet media）过期；
- 参考图集（`layers` / 锚点 / 派生视图）过期。

至少覆盖字段：

- `persona.appearance`
- `image.prompt`
- `image.sheet`
- 影响外观的 outfit / 造型字段

### R5 视频只用参考图集，不用设定图
- `ref_nodes` 只接受参考图集里的单视图文件（或对应资产）；
- 设定图是版面容，不允许作为视频参考；
- 工具层应能识别并拒绝「把 sheet media 当 ref_nodes」的用法。

## 2. 当前差距

| 需求 | 当前状态 |
|---|---|
| R1 | 设定图可以生成并内嵌，但没有「已审」状态和卡点；沈知微有图，其余三人没有 |
| R2 | intake 是手工从 cast 拆；没有确定性 seed / 对账 |
| R3 | 参考图集锚点有 confirm；视频生成**还没有**校验 ref_nodes 的锚点确认状态 |
| R4 | cast 字段变更不会自动让设定图/参考图集 stale；目前靠人/Agent |
| R5 | 工具没有显式拒绝 sheet 当参考图的规则 |

## 3. 验收标准

1. 改 `image.sheet` 后，角色设定卡上的设定图显示「过期」，参考图集显示「上游已变」。
2. 参考图集锚点未确认时，`comfy_generate_video(ref_nodes=[该图集])` 被拒绝并说明原因。
3. 设定图未审时，允许出参考图集，但 UI 提示「设计未锁」；或按流程配置强制先审。
4. 从 cast 重新生成参考图集 intake 时，face/hair/build/skin/outfit 与 cast 的视觉描述一致（至少对账字段无冲突）。
5. 把设定图 media 直接传 `ref_nodes` 会被拒绝，错误信息指向「请使用参考图集单视图」。

## 4. 实现建议（后期）

- **视觉修订号**：`visualRev = hash(persona.appearance, image.prompt, image.sheet, outfit)`；设定图与参考图集记录 `sourceVisualRev`；
- **依赖边**：参考图集 `dependsOn` 角色设定卡；字段级 revision；
- **审批**：新增 `visualSheet` 审批 target，或复用 `assets` 批准但绑定 `image.sheet` 哈希；
- **视频门禁**：pre-execute 校验 ref 节点 `meta.assetType='character-refs'` + 锚点 `confirmed`，拒绝 `sheet` media；
- **intake 生成**：`novel-characters` 输出可选的 `character-refs-intake.json` 骨架，character-refs `new` 直接消费。

## 5. 一句话

> **设定图负责「人确认这个角色长这样」，参考图集负责「模型每次都能生成这个样子」。**
> 它们共享角色身份，但不是同一种文件，也不是同一条生成链路。
