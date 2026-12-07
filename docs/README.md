# 文档索引

> 先读 README 的 [30 秒速览](https://github.com/fengyungithub/dsh-short-video-studio#30-秒速览) 与 [社区加速与放大技术](https://github.com/fengyungithub/dsh-short-video-studio#社区加速与放大技术2026-11-重点)；本页是深入层的入口。
> 约定：**实测数字的 canonical 口径在 [`benchmarks.md`](benchmarks.md)**；历史测量（冷/热未统一）只出现在发布日志与调研文档。

## 架构与契约
- [`ARCHITECTURE.md`](ARCHITECTURE.md) — 分层、数据流、画布/设置页/路由
- [`entity-template-theme.md`](entity-template-theme.md)
- [`research/video-generation-node-design.md`](research/video-generation-node-design.md) — **视频生成归属与视频节点放置方案（已拍板）**：storyboard 出分镜、novel-video 编排渲染、video 节点 + meta 关联 — **record → entity + 节点默认 template / skill theme 覆盖的架构定稿**
- [`plans/entity-template-theme-plan.md`](plans/entity-template-theme-plan.md) — 上述重构的分阶段开发计划
- [`workflow-contract.md`](workflow-contract.md) — 清单（manifest）契约、注入原语、资产槽
- [`tier-strategy-design.md`](tier-strategy-design.md) — 档位 / 策略 / 解析语义
- [`unified-tier-tool-design.md`](unified-tier-tool-design.md) — 统一档位与工具面的设计定稿
- [`unified-refine-contract.md`](unified-refine-contract.md) — **统一精修契约 `video.refine` + 1080p 目标分辨率（已拍板 v1.1）**：sizing/redraw/chunking 三轴、keep/cover 口径、6 项决策（D1–D6）、迁移与验收
- [`analysis/image-tier-resolution-contract.md`](analysis/image-tier-resolution-contract.md) — **图片「档位 × 分辨率」契约 v2**：分辨率独立成轴（`area`(MP) / `long_side`(px) / 项目 `imageCanvas`）、native 区间夹取、`policy=follow-input`、输入框分辨率选择
- [`USAGE-ROUTING.md`](USAGE-ROUTING.md) — 三个内置 skill 的触发边界与重叠
- [`channel-delivery.md`](channel-delivery.md) — 飞书 / TUI 交付
- [`prompt-bank.md`](prompt-bank.md) — 提示词库（每镜一份；兼容旧的 fast/balanced/quality 三段）
- [`skill-profiles-design.md`](skill-profiles-design.md) — **skill 启停与配置档（设计稿）**：宿主 6 个扫描根与 rank 实测、触发词冲突取证、目录搬迁/软链农场/DSH 配置隔离三方案评估、所有权边界与回滚
- [`skill-gate-manifest-design.md`](skill-gate-manifest-design.md) — **skill 声明式门控（设计稿）**：7 道门清点 + 4 种开关机制并成 1 个解析器、`gates.json` 声明格式与优先级、可行性/风险/验收
- [`architecture-capability-vs-skill.md`](architecture-capability-vs-skill.md) — 能力面与 skill 耦合体检：取证、归因、逐步解耦记录
- [`architecture-review-2026-12.md`](architecture-review-2026-12.md) — **架构审查（当前）**：10 倍增长后的结构性缺口（策略层缺位、契约文本与运行态不一致、无测试缝、跨存储无事务、无迁移层），附旧审查 9 条复检与离线检查实测结果
- [`architecture-evolution-canvas-graph-2026-12.md`](architecture-evolution-canvas-graph-2026-12.md) — **画布架构 v2 分析 + 重构方案（当前）**：四件事（render 进画布 / 可编辑回写 / 上下游图谱 / 节点上可见可编辑的依赖）实为同一缺口「只投影值、未投影值的来历」；提出三条不变量（一个值来源 / 值不落画布 / 依赖=输入指纹）+ build.inputs + 报告视图化 + 单一 commit，另含 **§5.8–5.11 节点粒度（数据卡/产物卡）、视图引用（`#view`）、硬/软边编辑规则** 与 P0–P3 迁移路线、可复现实测
- 本地交互原型（**不入库**）：`docs/prototypes/canvas-v3-realdata.html` —— v3 是 UI 基线（硬/软边图谱、详情可跳转关系条、媒体改词抽卡）；v2/v1 作历史参考，v4 不采纳。说明见本地 `docs/prototypes/README.md`。
- [`context-assembly-design.md`](context-assembly-design.md) — **下游生成的上下文装配**：上游依赖分三档（确定性映射 / 需判断的 packet / 服务端解析的最终串），`needs` 声明 + `canvas_context` 带指纹的上下文包 + `ctxId` 记账，解决「agent 写提示词时抄漏上游」与「每镜重复搬运」；以 character-refs 的 intake 60% 关键词对账为反例
- [`canvas-card-view-design.md`](canvas-card-view-design.md) — 画布卡片视图方案（已实现）与实测数据

## 能力实现
- [`video-upscale.md`](video-upscale.md) — 视频超分（像素 U3 / SeedVR2 / RelayVSR），尺寸与分块契约；**已并入 `video.refine`（preserve）**
- [`video-regenerate.md`](video-regenerate.md) — Open-H3 Regenerate（目标网格、latent 交接、A/B；**已并入 `video.refine`**）
- [`video-interpolate.md`](video-interpolate.md) — RIFE 补帧（D2 尾部补齐、非整数倍）
- [`hires-two-pass-upscale.md`](hires-two-pass-upscale.md) — 生成内两阶段放大
- [`learned-latent-upscale-2k.md`](learned-latent-upscale-2k.md) — 学习式 3D latent ×2
- [`shot-chain-continuity.md`](shot-chain-continuity.md) — 链式续接机制与实测矩阵
- [`video-shape-contract.md`](video-shape-contract.md) — r2v / i2v 形状与参数契约
- [`h3-prompt-integration.md`](h3-prompt-integration.md) — H3 提示词接入
- [`h3-voice-consistency-plan.md`](h3-voice-consistency-plan.md) — 声线一致性 / 试镜 / 路线图

## 实测与基准
- [`benchmarks.md`](benchmarks.md) — **canonical 实测数据**（冷/热、条件、复现命令）
- [`minimax-h3-video-benchmark.md`](minimax-h3-video-benchmark.md) — H3 分辨率 × 档位 × LoRA × Sol 全矩阵、成本模型
- [`minimax-h3-acceleration-lora.md`](minimax-h3-acceleration-lora.md) — LoRA 全家福、shift/steps 硬约束、PDD / Sol 细节
- [`acceleration.md`](acceleration.md) — 可选加速件（Pika / PDD / Sol / int8 VAE）明细
- [`upscale-latency-optimization-research.md`](upscale-latency-optimization-research.md) — 提分辨率路线调研（历史测量）
- [`2k-acceleration-variants-analysis.md`](2k-acceleration-variants-analysis.md) · [`2k-pdd-ab-verdict.md`](2k-pdd-ab-verdict.md) — 2K 加速变体与 PDD A/B
- [`fps-interpolation.md`](fps-interpolation.md) — 补帧数据与结论
- [`research/h3-lora-training-guide.md`](research/h3-lora-training-guide.md) — **训自己的 H3 LoRA**：工具链选型（SimpleTuner / Fizgig / AI-Toolkit / DiffSynth）、块图与配方模板、数据 SOP、后处理与上线验收
- [`research/h3-style-lora/README.md`](research/h3-style-lora/README.md) — **风格 LoRA × 加速 LoRA 多 LoRA 叠加**：社区盘点（HF 41 条 / Civitai 18 条）、叠加可行性证据、C-lite+B2 落地方案与「int8_convrot 归零诊断」验证计划

## 生产流程与 skill
- [`multi-agent-production-plan.md`](multi-agent-production-plan.md) — **哪些制作环节能上多 agent**：P0/P1/P2 分级、画布写租约、信任模型与红线、落地路线图（配 [`analysis/multi-agent/`](analysis/multi-agent/) 三份事实底稿）
- [`camera-direction-design.md`](camera-direction-design.md) — **运镜设计 skill 的调研与方案**：英 / 中社区调研逐条判断（只有名词层、缺决策函数）、三层流程（四轴读戏 → 功能优先选运动 → 九条硬规则）、E1–E6 自检、11 镜 A/B 与局限
- [`series-production-flow.md`](series-production-flow.md) — 短剧系列制片总控流程
- [`short-drama-series-integration-research.md`](short-drama-series-integration-research.md) — 短剧系列化集成研究
- [`short-drama-skills-structure-report.md`](short-drama-skills-structure-report.md) — 短剧 skill 结构
- [`skills-pipeline-artifact-graph.md`](skills-pipeline-artifact-graph.md) — **管线各阶段产物的上下游与依赖关系**（文件级 / 画布级 / 运行时级三种通道、字段级依赖矩阵、变更传播与已知断点，含 mermaid 关系图）
- [`pipeline-prompt-assembly.md`](pipeline-prompt-assembly.md) — **每个阶段的提示词怎么拼、上下文怎么交接、最终传给模型什么**（区分 Agent 上下文与生成载荷；逐阶段 + 字段级矩阵 + payload 速查）
- [`three-view-experiment.md`](three-view-experiment.md) · [`step0-comparison.md`](step0-comparison.md) — 角色卡三视图 / STEP 0 对照
- [`consistency-optimization-plan.md`](consistency-optimization-plan.md) · [`min-patch-prompt-gating.md`](min-patch-prompt-gating.md) — 一致性与提示词门

## 空间一致性 / 预演（previs）
- [`agent-previs-director-plan.md`](agent-previs-director-plan.md) — **Agent 版「导演台」方案（2026-11-19）**：白模工程 → 每镜白模视频 → H3 `control_video` → 数字验收；三个契约、`video.control2video` 能力、`previsGate`、成本与实测（3 镜 89 s）
- [`spatial-consistency-research.md`](spatial-consistency-research.md) — 三机制（A/B/C）与本机实测：blockout 渲染、H3 Fun-ControlNet、ReShot depth、Topview 3D、全景/重建边界
- [`topview-workflow.md`](topview-workflow.md) — 引入 Topview 后的 12 步工作流（S0–S12、G0–G12）
- [`industrial-spatial-workflow.md`](industrial-spatial-workflow.md) — 工业生产流程（场次表 / 地理卡 / 相机表 / blockout / 场记）与 AI 对应物
- [`director-tools-integration.md`](director-tools-integration.md) — 鲲鹏导演台 / DirectorDesk 的结合点评估
- [`position-drift-selfcheck-design.md`](position-drift-selfcheck-design.md) — 位置漂移的跨镜自检（`spaceGate`）设计与落地

## 选型 / 对标 / 其它
- [`i2v-vs-ref2v-and-model-comparison.md`](i2v-vs-ref2v-and-model-comparison.md) — i2v 与 ref2v 的概念差别、跨模型选型
- [`video-workflow-comparison.md`](video-workflow-comparison.md) · [`toonflow-comparison.md`](toonflow-comparison.md) — 工作流与同类产品对照
- [`research/singularity-h3-ab.md`](research/singularity-h3-ab.md) — **Singularity vs 官方 base 单镜 A/B 实测**（4 臂 × 2 seed，含加速件兼容、显存/耗时、客观画质与音频指标）
- [`research/singularity-h3-assessment.md`](research/singularity-h3-assessment.md) — **Minimax-h3_Singularity**（H3 融合微调全量 checkpoint）评估：文件矩阵、宣称改进、与加速件/风格 LoRA 的关系、接入与验证清单
- [`research/sol-h3-api-platform-plan.md`](research/sol-h3-api-platform-plan.md) — **Sol-H3 双 API 封装 + 阿里云函数计算 GPU 部署方案**：ComfyUI 兼容门面 + 通用视频 API、blackwell.1 选型、权重/NAS/保活、成本与风险
- [`autodl-cloud-image-plan.md`](autodl-cloud-image-plan.md) — **AutoDL 云镜像方案**：DSH + 本插件 + ComfyUI 装进一台 AutoDL 实例（30GB 系统盘的镜像分层、88–231GB 权重的按清单动态下载与 LRU 淘汰、首启/预热/端口编排、许可与上架）；底稿在 [`research/autodl/`](research/autodl/)
- [`ref2va-shot-continuity-research.md`](ref2va-shot-continuity-research.md) · [`right-sidebar-canvas-research.md`](right-sidebar-canvas-research.md) · [`architecture-review.md`](architecture-review.md) — 研究 / 设计评审
- [`workflows-catalog.md`](workflows-catalog.md) — 内置工作流清单明细
- [`open-issues.md`](open-issues.md) — 已查证但暂不实施的问题

> 实验与专题报告在 [`research/`](research/) 下（Pika、Sol-H3-VAE、Open-H3 选型、音频路线图等）。
- [14 类节点详情页实施记录](plans/canvas-detail-views-plan.md)
