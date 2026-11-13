# 05 · 上架 AutoDL Art（含激励计划）的法律风险评估

> **免责声明**：本文是工程侧的合规风险评估，**不是法律意见**。所有"建议动作"都基于公开许可原文与平台协议原文；文末单列了必须由法务 / 平台客服**书面确认**的问题。涉及合同解释、税务与境内监管的结论，请以专业意见为准。
>
> 评估对象：把 [`autodl-cloud-image-plan.md`](../../autodl-cloud-image-plan.md) 的镜像发布到 AutoDL Art 镜像区（并参与「激励活动」：镜像运行时长 × 0.05 元/小时）。
> 原文核对日期：2026-11-13。

---

## 0. 一句话结论

**有风险，但可控——前提是三条硬约束不许破**：

1. **镜像里不放权重**（代码与权重分离）；
2. **受限权重不经我们的通道分发**（Qwen-Image 2.1 只给官方源，不进我们的 OSS / 公共模型库）；
3. **GPL 组件的源码与许可随镜像提供**（ComfyUI 是 GPL-3.0）。

若三条成立，剩余风险主要是「平台单方下架 / 取消激励」「地域条款无法技术兜底」「税务与境内监管定性」——属于**可接受但需留痕**的残余风险；若三条任一被打破（例如为了"开箱即用"把 Qwen 权重打进镜像或挂到我们的桶），风险会从"民事违约"级别升到"侵权 + 平台追回奖励 + 封号"级别。

| 风险 | 等级 | 一句话 |
|---|---|---|
| **R1 Qwen-Image 2.1「仅非商用」× 激励收益** | 🔴 **高** | 许可是 research-only；而我们靠镜像时长拿现金 → 可能被认定为"以商业目的使用/分发" |
| **R2 H3 社区许可的地域排除** | 🔴 **高** | 排除 EU/UK/KR/US；技术上无法阻止海外用户拉镜像/下权重，违约风险不可完全消除 |
| **R3 GPL-3.0（ComfyUI / Manager）分发义务** | 🟠 中 | 分发二进制需随附/提供对应源码、许可、不得附加限制；打了补丁必须公开 |
| R4 平台协议的"授权担保 + 单方下架" | 🟠 中 | 你保证有权分发；平台可自行判断下架、取消资格、追回奖励 |
| R5 自定义服务「仅科研、仅本人、不得转发」 | 🟠 中 | 镜像文档若引导"把 6008 链接发给客户"即违规，封号级 |
| R6 用户生成内容合规（AUP / 侵权 / AI 标识） | 🟡 中低 | 提供工具者未必是内容提供者，但"明知+不设防"会加重责任 |
| R7 可选加速件许可不明（PDD/Pika/SeedVR2/RelayVSR/Music3） | 🟡 中低 | 默认 profile 不含它们；一旦默认装就变成我们的分发责任 |
| R8 激励收益的税务与主体 | 🟢 确定性高 / 金额低 | 现金奖励要开票或申报；公司主体与个人主体路径不同 |
| R9 「自发布自消费 / 刷时长」 | 🟢 明确违规 | 激励规则原文禁止，且视为取消资格 + 不支持提现 |
| R10 出口管制 / 模型 AUP | 🟡 中低 | 平台协议第七条 + 两个模型的 AUP；镜像 README 需引用 |

---

## 1. 先厘清：我们到底在"分发"什么

法律风险的判定取决于**分发客体**。一个 AutoDL 镜像里同时有四类东西，适用四套规则：

| 客体 | 具体内容 | 适用规则 | 我们是不是"分发者" |
|---|---|---|---|
| **① 镜像（代码 + 二进制）** | ComfyUI（**GPL-3.0**）、DSH（**MIT**）、本插件（**Apache-2.0**）、comfy-kitchen（**Apache-2.0**）、可选 custom_nodes（许可各异）、系统包 | GPL-3.0 / MIT / Apache-2.0 | **是**（用户拉取镜像即分发） |
| **② 模型权重** | H3（Community License）、Qwen-Image 2.1（Research License）、可选各家族 | 各自许可 | **取决于我们是否托管**：镜像不带权重 ⇒ 计划阶段不是；把权重挂我们的 OSS/公共模型库 ⇒ **是** |
| **③ 生成内容** | 用户出的图/视频 | 平台 AUP + 模型 AUP + 境内内容监管 | **不是**（用户是生成者），但"提供工具 + 激励"会被纳入"帮助/纵容"的评价 |
| **④ 服务** | 每个用户自己实例上的 6008 | 《实例自定义服务补充协议》 | 我们不提供服务；**但文档若教用户对外暴露，就是我们诱导违规** |

> 关键结论：**把权重与镜像解耦，是我们最主要的风险隔离手段**。镜像里只有代码，权重由用户自己的实例、按自己的许可确认去下载，则 R1/R2 的"分发行为"主体从我们变成"用户 + 上游仓库"。

---

## 2. 风险逐条（带原文）

### R1 🔴 Qwen-Image 2.1 是「研究许可」，而激励计划是「商业收益」

原文（`Qwen/Qwen-Image-2.1` LICENSE）：

> §1.i "**Non-Commercial**" shall mean for research or evaluation purposes only.
> §2.a You are granted a … limited license … to use, reproduce, distribute … the Materials **FOR NON-COMMERCIAL PURPOSES ONLY**.
> §2.b You shall not use the Materials for any commercial purpose **without obtaining a separate commercial license** from us (model-business@notice.qwencloud.com).
> §3 Redistribution … **Subject to Section 2** … you may distribute copies … provided that …(a) 随附协议副本 (b) 修改文件显著标注 (c) 保留 "Notice" 文本.

**风险点**：

- 我们的镜像**默认图片模型就是 Qwen-Image 2.1**，而镜像参与激励计划（按运行时长拿现金）⇒ 存在被认定为"**以商业目的使用/分发**"的空间。
- 即便"镜像 = 代码"不等于"分发权重"，**默认能力指向 Qwen + 现金收益**这个组合，在争议中对我们不利。
- 更危险的做法：把 Qwen 权重挂到我们的 OSS 桶或 Art 公共模型库 —— 那我们是**以商业主体的身份再分发非商用权重**，几乎是教科书式的违约。

**建议动作（按优先级）**：

1. **Qwen 权重不进我们的任何分发通道**（不进镜像、不进我们的 OSS、不上公共模型库），catalog 里只留**官方源**（`Comfy-Org/Qwen-Image-2.1` / `Qwen/Qwen-Image-2.1`），由用户在首次下载前**自己点同意**（记录时间戳）。
2. 镜像 README + 引导页显著提示：**"Qwen-Image 2.1 为 Qwen Research License（仅研究/评估，非商用）；商业用途请自行取得商业许可或改用商用许可模型。"**
3. 提供一个**可商用的图片替代 profile**（见 §6），让"商用用户"有明确出路，而不是被默认配置带进坑里。
4. 若要长期商业化：直接向通义申请商业许可（`model-business@notice.qwencloud.com`），或把默认图片模型换成商用许可的（FLUX.1-schnell / Apache-2.0 等）。

> 残余风险：即便我们不做任何 Qwen 分发，镜像"默认选它"仍可能被解读为诱导非商用模型用于商业场景。缓解靠**显式提示 + 可切换 + 不托管**三件套，无法归零。

### R2 🔴 H3 社区许可：地域排除 + 商用门槛 + NOTICE 义务

原文（`MiniMaxAI/MiniMax-H3` LICENSE）：

> §I.5 "**Excluded Territories**" means the European Union, the United Kingdom, the Republic of Korea and the United States of America.
> §III … **solely within the Applicable Territory**, you may distribute or make available the MiniMax H3 Works to Third Parties … provided that: (1) 向接收方提供本协议副本；(2) 修改过的文件要显著标注；(4) 分发须随附 `NOTICE` 文本，原文为 "MiniMax H3 is licensed under the MiniMax H3 Community License Agreement, Copyright © 2026 MiniMax. All Rights Reserved."
> §IV.1 商用年收入 > 2000 万美元须**事先书面授权**（api@minimax.io）。
> §IV.2 商用产品的 UI 上须**显著展示 "MiniMax H3"**。
> §V.4 **不得在 Applicable Territory 之外**使用、复制、修改、分发、展示该作品及其输出。

**风险点**：

1. **地域**：AutoDL 实例在中国大陆，用户也主要在国内 ⇒ 分发与使用落在 Applicable Territory 内，这条**基本成立**。但镜像是公开可拉取的，海外（尤其美国/欧盟）用户理论上能装、能跑——**技术上无法阻止**，而 §V.4 是硬约束。
2. **商用门槛**：我们显然不到 2000 万美元年收入；但"商用产品的 UI 上显著展示 MiniMax H3"这条，**从第一次商业使用起就适用**（不是到 2000 万才适用）。如果 Studio 里不显示，是**明确的违约点**（很容易修）。
3. **NOTICE / 协议副本**：只要我们从**我们的通道**分发 H3 权重（OSS/公共模型库），§III 的 (1)(2)(4) 全部适用。只要**不托管**、由用户直接从 `Comfy-Org/MiniMax-H3` 拉，我们就是"用户"而不是"分发者"，这些义务由用户自己承担（但 README 仍应提供协议链接与提示）。

**建议动作**：

1. 镜像 UI（Studio 页脚 / 关于页）与 README 都写 **"Powered by MiniMax H3"**（许可鼓励）+ 明确的模型名；不要在营销物料里暗示与 MiniMax 有官方合作（§VI.2 商标条款）。
2. 数据盘根目录放 `LICENSES/MiniMax-H3-Community-License.txt` + `NOTICE-minimax-h3.txt`（原文措辞），引导页首次下载前展示。
3. **地域声明**：README 首屏写"本镜像面向中国大陆地区使用；H3 许可排除 EU/UK/KR/US"。必要时在引导页做一次"确认不在排除地域"的勾选（形式合规，不是技术封锁）。
4. 若我们托管 H3 权重到 OSS/公共库：**完整履行 §III**（协议副本 + 修改标注 + NOTICE）。我们分发的是 Comfy-Org 的 int8 量化版（属 Model Derivatives），**不要声称是我们原创**，并保留其来源标注。

### R3 🟠 GPL-3.0：ComfyUI（以及 ComfyUI-Manager）的分发义务

事实：`comfyanonymous/ComfyUI` 的 LICENSE 是 **GNU GPL v3**；`ComfyUI-Manager` 也是 **GPL-3.0**。而我们把它**打包进镜像分发**。

GPL-3.0 的核心义务（对分发者）：

- 分发目标代码时，必须**随附或书面提供**"对应源码"（Corresponding Source）；
- 修改过的文件必须**显著标注**并公开修改；
- 许可证文本必须随附；
- **不得对接收方施加额外限制**（§10）—— 也就是说，我们不能对镜像里的 ComfyUI 加"禁止商用/禁止再分发"的条款。

**补充判断**：本插件（Apache-2.0）与 ComfyUI 是**独立进程、通过 HTTP 通信**，通常属于"聚合（aggregate）"而非"衍生"，插件本身不需要 GPL 化；但**镜像整体作为分发物**仍要满足 ComfyUI 的 GPL 义务。若我们对 ComfyUI 打补丁（`22-patches.sh`），补丁与修改后源码必须一并提供。

**建议动作（工程上很好落）**：

1. 镜像里加 `/opt/src/`：`comfyui-<commit>.tar.gz`（`git archive` 出来的纯净源码，**含我们的补丁 .patch**）+ 每个 custom_node 的源码 tarball + `comfy-kitchen` 源码 + `LICENSES/` 全量。总量 **<150MB**，对 30GB 系统盘无压力。
2. README 写清："本镜像内含 GPL-3.0 组件（ComfyUI），对应源码随镜像提供于 `/opt/src/`；上游仓库：…（commit）"。
3. **不要**在 README/协议里对 ComfyUI 施加额外限制（例如"禁止提取镜像内的 ComfyUI"这类话会被视为违反 §10）。
4. 保留 ComfyUI 的 `LICENSE` 文件与版权声明；如果打过补丁，`git diff` 存成 `.patch` 一并给出。

### R4 🟠 平台协议：授权担保 + 单方下架 + 奖励追回

原文（`autodl.art/docs/agreements/`）：

> §6.1 / §6.2：你保证上传/存储的数据是你**依法收集、获取或产生**的，且你**有权**对其进行存储、上传、分析和**分发**。
> §5.3：平台可**自行独立判断**并要求删除、限制、下架、终止。
> §1.3：平台是**中立技术服务提供者**，内容由用户自行运营并**承担全部责任**。

原文（`reward_rule`）：

> 二.2 镜像和应用中不得包含低俗、违法违规、**侵权**等内容。
> 二.3 如涉及版权纠纷的镜像，社区将**下架并取消参与活动资格和奖励**。
> 二.4 超过 6 个月未更新的镜像，默认取消参与资格。

**要点**：**"审核通过" ≠ "合规"**。Art 的审核判据是"`/root` 下有 Git 仓库且能跑通简单代码"（见 `02` §3.3），**完全不校验权重许可**。所以"平台让我上架了"不能作为免责理由；一旦权利人投诉，处理路径是**下架 + 取消资格 + 可能追回已发奖励**（协议 6.1/6.2 的担保责任还在我们这边）。

**建议动作**：上架前把 `LICENSES/`、来源清单（catalog 里每个文件的 upstream repo + license）与"不含权重"这件事**写进 README 并留档**；发生投诉时可作为"已尽合理注意"的证据。

### R5 🟠 自定义服务协议：仅科研、仅本人、不得转发

原文（`autodl.com/docs/service_agreement/`）：

> 自定义服务功能**仅能用于科研目的**；**仅由甲方独自使用，不向任何第三方转发自定义服务链接**；使用前须实名；平台会**检测对外暴露内容**，发现违规**立即封号并停止服务**。

**风险点**：镜像是给"每个用户自己开一台机器自己用"的，本身不违反。但两类动作会踩线：

1. 镜像 README/引导页教用户"把 6008 链接发给客户/同事共用"——**诱导违规**；
2. 我们把同一实例包装成"对外服务"（哪怕只是 demo 给客户看）——直接违规。

**建议动作**：README 明确"6008 仅限本人使用；多人协作请各自开实例"；不在产品文案里出现"分享链接给客户"。

### R6 🟡 用户生成内容与 AUP

- 平台 AUP + H3 的 Acceptable Use Policy + Qwen 的使用规则，都禁止违法/侵权/冒充真人等内容；H3 §V.5 还要求"若向第三方提供可生成内容的产品/服务，须实现合理的技术与组织防护措施"。
- 我们只分发**用户自用**的工具，不构成 Hosted Service，§V.5 的直接适用性弱；但"提供工具 + 参与激励"会让"明知+不设防"的评价变差。

**建议动作**：镜像里内置内容提示（首次启动弹一次"禁止生成违法违规/侵权/冒充真人内容"）；输出保留 AI 生成标识能力；README 引用两个模型的 AUP。**不需要**在镜像里做内容审核（那是服务提供者的义务，我们不是）。

### R7 🟡 可选加速件：许可不明的第三方包

默认 profile 只含 Qwen + H3 + core + comfy-kitchen（Apache-2.0），风险面小。但以下"可选"件一旦默认装/默认分发，就变成我们的分发责任：

| 组件 | 目前掌握 | 动作 |
|---|---|---|
| ComfyUI-Manager | GPL-3.0（仓库 LICENSE） | 非必需；装则同 R3 履行 GPL；或默认不装 |
| ComfyUI-SolAttn-Ampere | Apache-2.0 | 可用；保留 LICENSE |
| ComfyUI-Open-H3-Regenerate | Apache-2.0 | 可用 |
| ComfyUI-MiniMax-H3-PDD-Acc | **未核实** | 发布前必须核实；不明则只给用户自行安装 |
| Comfyui_Minimax_h3_latent_Upscaler | **未核实** | 同上 |
| PDD / Pika LoRA 权重 | **未核实**（HF 模型卡） | 不进我们的桶；只给官方源 |
| SeedVR2 / RelayVSR / RIFE / Music3 | 模型卡许可各异（SeedVR2 HF 卡未标 license） | 逐项核实后再决定是否纳入 `post`/`full` profile |

**建议动作**：catalog 每个文件强制 `license` 字段（`spdx` / `name` / `redistributable` / `acceptRequired`）；**`redistributable` 未知一律 false**，只给官方源。

### R8 🟢 激励收益的税务与主体

事实：激励按"镜像在 AutoDL 上运行的时长 × 0.05 元/小时"计，**满 100 元可提现**（支付宝/银行转账），原创加成需社区审核认定；结算周期官方**未写明**。

需要财务/法务确认：

1. 这笔现金属于**劳务报酬**还是**经营所得**（个人）／**服务收入**（公司）？谁代扣代缴？是否提供发票？
2. 以**个人**名义发布 vs 以**公司**名义发布：影响税务、影响 H3 §IV 里"商业产品"的认定、影响侵权时的责任主体。
3. 提现 100 元门槛与结算延迟导致的**收入确认时点**（会计上）。

**建议**：金额很小（几千小时也就几百元），但**主体一致性**更重要——统一用公司主体发布（若公司有），避免"个人发布、公司使用"的责任错配。

### R9 🟢 「自发布自消费 / 刷时长」是明确违规

原文：`reward_rule` 二.5"如发现有自己发布镜像自己消费镜像，以此套现奖励的，将视为违规，取消资格且不支持提现已获得的奖励"。另外"自发布自消费"容易被平台的风控识别（同账号/同支付/同 IP 模式）。

**建议**：不设计任何"挂机刷时长"的玩法；不在文档里暗示"多开实例赚激励"。

### R10 🟡 出口管制与模型 AUP

平台协议第七条要求遵守适用的出口管制与制裁法规；H3 许可 §V.1 要求遵守贸易合规；Qwen 许可 §4.a 提到中美出口管制。**现实含义**：不要把镜像/权重主动推向受制裁地区；README 的地域声明同时覆盖"许可地域"与"出口管制"两层。

---

## 3. 三条红线的落地清单（可直接照做）

### 3.1 权重与镜像解耦（隔离 R1/R2/R7）

- [ ] 镜像**零权重**；`profiles` 只描述"需要什么"，不携带文件。
- [ ] `catalog.json` 每个文件：`sources` 里**至少一个官方源**；`redistributable` 默认 `false`。
- [ ] **Qwen-Image 2.1 全家族**：`redistributable:false`，`acceptRequired:true`，只给 `Comfy-Org/Qwen-Image-2.1` 官方源；**不进我们的 OSS/公共库**。
- [ ] **H3**：`redistributable:true`（可托管），但托管时必须同时下发协议副本 + NOTICE；若不想承担分发义务，也可退化为"只给官方源"（最保守）。
- [ ] 首次下载前弹**许可确认**（原文链接 + 勾选 + 记录 `state.json` 时间戳）。
- [ ] 引导页/README 显著标注"Qwen 仅研究/非商用"。

### 3.2 许可与源码随镜像（解决 R3/R4）

- [ ] `/opt/src/`：ComfyUI@commit `git archive` + 我们的 `.patch` + 各 custom_node 源码 + comfy-kitchen 源码。
- [ ] `/opt/dsh-svs/LICENSES/`：ComfyUI(GPL-3.0)、DSH(MIT)、本插件(Apache-2.0)、comfy-kitchen(Apache-2.0)、各节点、H3 协议、Qwen 协议、NOTICE 文本。
- [ ] README「许可证」一节：逐项列"组件 / 版本或 commit / 许可 / 源码位置"。
- [ ] **不得**对 GPL 组件附加额外限制（审查 README 与 EULA 措辞）。
- [ ] APACHE-2.0 组件：随附 LICENSE；若上游有 NOTICE 需保留（本插件与 comfy-kitchen 目前无 NOTICE 文件）。
- [ ] MIT 组件（DSH）：保留版权声明与许可文本。

### 3.3 平台条款对齐（解决 R5/R9）

- [ ] README：「6008 仅限本人/本团队实例使用；不得向第三方转发自定义服务链接；如需多人协作请各自租实例」。
- [ ] README：「本镜像为开发/科研工具，不构成面向公众的生成式人工智能服务；商业使用请自行评估备案与许可义务」。
- [ ] 不在任何文案里承诺"帮你托管""给你一个对外网址"。
- [ ] 不含"刷时长/挂机"玩法；激励只作为平台的附带权益提及。

---

## 4. 上线前 checklist（发布镜像前逐项打勾）

- [ ] 镜像内 `find / -name "*.safetensors"` 结果为空（权重确实不在镜像里）。
- [ ] `catalog.json` 39 个文件全部有 `license`；`redistributable` 为 `true` 的每个都能指出**许可原文中允许再分发的条款**。
- [ ] Qwen 家族 0 个文件在我们可托管的通道上。
- [ ] `/opt/src/` 与 `/opt/dsh-svs/LICENSES/` 存在且体积正常（<200MB）。
- [ ] README 含：权重清单与来源、许可、地域声明、非商用提示、自用定位、AI 标识提示、GPL 源码位置。
- [ ] Studio 关于页含 "Powered by MiniMax H3"。
- [ ] 首次启动/首次下载有许可确认，落 `state.json`。
- [ ] 发布主体（个人/公司）与提现账户一致；税务处理方式已确认。
- [ ] 已向平台客服书面确认 §5 的 6 个问题并留档。

---

## 5. 需要**书面**问平台 / 法务的 6 个问题

> 口头答复不算，请走工单/邮件留痕（Art 的审核台有驳回理由字段，说明它具备书面沟通渠道）。

1. **镜像内含第三方权重**（哪怕只是量化版）是否允许？是否有额外的授权材料要求？（官方文档只写"审核通过上架"，未提权重）
2. **激励收益的税务处理**：平台是否代扣代缴？开具何种凭证？个人主体与公司主体分别怎么结算？
3. **"商业目的"认定**：参与激励是否会被视为对镜像内模型（尤其 research/non-commercial 权重）的商业使用？平台对此有无审核口径？
4. **地域限制**：若镜像被排除地域（EU/UK/KR/US）的用户拉取使用，平台侧是否有地域管控或免责机制？（H3 许可要求我们不得在该地域分发）
5. **自定义服务**：镜像文档指导用户"自己的实例自己访问 6008"是否合规？如果用户自行转发链接，责任在用户还是发布者？
6. **下架与追回**：投诉处理流程、申诉通道、已发奖励是否追回、是否有"整改后恢复上架"的路径？

---

## 6. 如果要做商业版：模型替换路线（降低 R1）

| 用途 | 现状（默认） | 可商用替代 | 许可 |
|---|---|---|---|
| 图片 | Qwen-Image 2.1（**research / 非商用**） | **FLUX.1-schnell**（Apache-2.0）、SDXL 系（OpenRAIL++）、或自行取得 Qwen 商业许可 | 需逐个核实模型卡 |
| 视频 | MiniMax H3（社区许可：可商用，>$20M 需授权，须显示 "MiniMax H3"） | 保持 H3（最省事）；或换有商用许可的闭源 API | H3 已是相对宽松的一档 |
| 加速/后处理 | PDD / Pika / SolAttn / SeedVR2 / RelayVSR / RIFE / Music3 | 逐项核实；不明者不纳入商业镜像 | 待核实 |

**工程做法**：把"商用 profile"（`image-commercial`）做成一个独立 profile，默认不启用；README 里写清"商用请执行 `dsh-svs-weights sync --profile image-commercial`"。

---

## 7. 原文摘录与链接（复核用）

| 文本 | 链接 | 本报告引用点 |
|---|---|---|
| MiniMax H3 Community License | <https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE> | §I.5 地域、§III 再分发条件、§IV 商用、§V.4 地域外禁止 |
| Qwen Research License | <https://huggingface.co/Qwen/Qwen-Image-2.1/blob/main/LICENSE> | §1.i 定义、§2 非商用、§3 再分发、§4.c 名称 |
| ComfyUI LICENSE（GPL-3.0） | <https://github.com/comfyanonymous/ComfyUI/blob/master/LICENSE> | R3 源码/许可/不得附加限制 |
| 本仓库 LICENSE（Apache-2.0） | 仓库根 `LICENSE` | 随镜像分发需附许可 |
| `@deepseek-ai/dsh`（MIT） | npm 包 `package.json` | 保留版权声明 |
| Art 服务协议 | <https://www.autodl.art/docs/agreements/> | §1.3 / §5.3 / §6.1-6.2 / 第七条 |
| Art 激励规则 | <https://www.autodl.art/docs/reward_rule/> | 二.2 / 二.3 / 二.5、三.1-3 |
| Art 镜像上架与审核 | <https://www.autodl.art/docs/image/> | 审核判据（Git 仓库 + 能跑通） |
| 实例自定义服务补充协议 | <https://www.autodl.com/docs/service_agreement/> | 仅科研/仅本人/不得转发/实名/检测/封号 |

> 相关底稿：[`02-art-marketplace.md`](02-art-marketplace.md)（上架流程与协议原文）、[`03-project-weight-inventory.md`](03-project-weight-inventory.md)（权重清单与来源）、[`01-platform-constraints.md`](01-platform-constraints.md)（平台口径）。
