# Sol-H3 双 API 封装 + 阿里云函数计算 GPU 部署方案

> 调研日期：2026-11-12 · 上游：`NVlabs/Sana` @ `sol-engine`（HEAD `1e3c9c2`，2026-11-09）
> 目标：把 `models/minimax_h3/Sol-H3-RTX5090`（two-stage）封装成 ① **ComfyUI 兼容门面** ② **通用视频生成 API**，部署到**阿里云函数计算（FC）GPU 函数**。
> 相关：[`sol-h3-vae-ab.md`](sol-h3-vae-ab.md) · [`open-h3-regenerate-2k.md`](open-h3-regenerate-2k.md) · [`../video-regenerate.md`](../video-regenerate.md)
> 状态：**方案（未实施）**。文中标 `【待核实】` 的是必须在开工前用真实账号验证的点，不要当结论用。

---

## 0. 一句话结论

**硬件能对上，规格对不上。**

- 阿里云 FC 已有 **`fc.gpu.blackwell.1`（32 GB 显存，104.8 TFLOPS FP16）** —— 算力数值与 RTX 5090 一致、同属 SM120 这一代，Sol-H3-RTX5090 的验证硬件（32 GB / SM120 / driver 580）与它对得上，**这是本方案能成立的前提**（具体卡型仍以控制台/工单确认为准）。
- 但 FC 的四个硬约束会改写上游的运行假设：**权重 ~140 GB 塞不进镜像（GPU 镜像配额 30 GB）/ 临时盘（60 GB）**、**Initializer 最长 300 s**（上游冷启动 881 s + LTX autotune ~15 min）、**单实例并发度必须 = 1**（32 GB 显存独占）、**blackwell 不支持常驻实例/常驻资源池**（只有 Ada / Hopper 等支持）⇒ 只能走「弹性实例 + 最小实例数 ≥ 1 + 浅休眠」保活。
- 两个 API 都**必须**建立在「同一张卡上的常驻 worker」之上；纯按需冷启在 FC 上不可接受（单请求首包 > 15 分钟）。
- 成本是真问题：blackwell.1 活跃态 ≈ **39.6 元/小时**（16 vCPU + 96 GB + 60 GB 盘），**浅休眠保活 ≈ 8.34 元/小时**（其中 GPU 底价 3.55 元/h 不可再降）。7×24 活跃 ≈ 2.9 万元/月，7×24 仅保活 ≈ **6,100 元/月**。**只有单卡吞吐跑满（~80 条/h）才划算**。⇒ 默认给「分时保活」而不是全天常驻。
- 许可先于技术：精修链里的 **H3 ×2 upscaler 权重「未声明许可」**、LTX-2.5 是 gated 社区许可 —— 对外提供 API 之前必须先把这两条法务线走完。

---

## 1. 上游项目事实基线（决定一切设计）

### 1.1 出片规格（two-stage 是**单一固定配方**，没有档位/尺寸自由度）

| 项 | 值 | 来源 |
|---|---|---|
| 交付分辨率 | **1344 × 768**（768p，16:9） | `configs/default.json` → `output` |
| 帧数 / 帧率 | **121 帧 / 24 fps**（≈ 5.04 s） | 同上 |
| 视频编码 | H.264 High、yuv420p、**CRF 19 / preset veryfast** | 同上；实测样片 `yuv420p(tv, bt709)` |
| 音频 | **32 kHz 立体声 AAC**（来自 H3 原始 PCM，不参与精修） | 同上；实测 128 kbps |
| 其它分辨率/时长/画幅 | **无**（`width/height/frames/fps` 写死在 recipe 里，改配置会被拒绝） | `default.json` + `Sol-H3-Spark` README「Changing this record alone is rejected」 |
| Stage1 草稿 | **672 × 384 × 124 帧**，4 步，W8A8 FP8 DiT + FastH3 VSA DataFree LoRA | `stage1` 段 |
| Stage1 注意力 | VSA，**视频稀疏度 90%**，64-token block，cuDNN BSA 后端 | 同上 |
| 潜空间交接 | 学习式 H3 **×2 latent upscaler** → H3→LTX latent adapter（无 H3 VAE 解码，CPU 张量文件中转） | `handoff` 段 |
| Stage2 精修 | **LTX-2.5 dev BF16 + distilled LoRA 450 @0.8，3 步**，σ `[0.909375, 0.725, 0.421875, 0]`，Triton Sol-Attn（taus 1/1.25/1.5） | `stage2` 段 |
| Stage2 条件 | **固定通用 prompt**：`4K, refined, high quality, cinematic detail, clean textures, natural motion.`（在线不加载文本编码器） | 同上；Spark README「one generic refinement prompt」 |
| 解码 | LTX Conv VAE（分块：temporal 128/overlap 24，h 448/64，w 768/64） | `stage2.decoder` |

### 1.2 质量定位（要对外卖之前必须说清的一句）

- **语义/构图/动作/台词由 384p 的 4 步草稿决定，纹理与锐度由 3 步 LTX 精修补**。精修阶段用的是**与用户 prompt 无关的固定通用条件**，所以：
  - 提示词遵循度 ≈ 「384p 4 步 draft」的水平；
  - 大画面主体、镜头运动、音频（含对白/口型）都在草稿阶段一次性定稿，**精修不修音、不重排动作**；
  - 小目标（手指、远景人脸、**画面内小字/字幕**）是 384p 放大出来的，风险最高。
- 上游**明确不宣称画质等价**：`minimax_h3/README.md`「No matched end-to-end baseline or **perceptual quality gate** exists, so no speedup or quality-pass claim is made」；ComfyUI 侧只做了「9 条首帧片的目视对照」。
- 上游自己的默认降质开关：Ref2VA 的 `--ref-image-match` 默认 `stage1`（参考图按 **672×384 的面积预算**缩放），文档承认「Smaller references may lose fine identity or accessory details」。做 API 时应把它默认改成 `stage2`（更贵但更像）。
- FL2VA/Ref2VA 在 **Spark 上只有「有界功能覆盖」**，在 5090 上「未做 GPU 验证」（`Sol-H3-RTX5090/docs/validation.md` Limits）。⇒ 我们的 API 若开放首末帧/参考图，必须自己在目标卡上重测，不能引用上游结论。

### 1.3 启动与耗时（决定 FC 保活与定价策略）

| 指标 | 值 | 条件 |
|---|---|---|
| 单请求活跃态（常驻 Qwen） | **35.5 s**（中位：35.5 / 36.0 / 35.3 / 35.4） | ComfyUI 图，1344×768×121，模型已加载 |
| 同上，但 Qwen 每请求加载 | **90.3–91.4 s**（Qwen 读盘 56 s） | 90 GB RAM 主机、页面缓存被丢弃 |
| 阶段拆分 | Stage1 21.1–22.2 s；Stage2 12.5–13.1 s | 同上 |
| CLI 口径 | 39.8 s（一次正式请求） | 含 Qwen 加载 + 传输 + mux；**单次测量** |
| 首次加载 + 完整 warmup | **881 s**（LTX autotune 首次） | 之后复用 `TORCHINDUCTOR_CACHE_DIR` |
| GPU 峰值显存 | 21,583 MiB / 32 GB | 2 s 采样，可能漏峰 |
| 主机内存 | LTX 常驻时 **68–74 GB**；Stage1 加载 BF16 峰值 73 GB | 90 GB RAM 实测 |
| 依赖环境 | Stage1/Qwen：Py3.12 + torch 2.12.0+cu130 + Triton 3.7；Stage2：Py3.13 + torch 2.13.0+cu132 + ltx-core/pipelines/kernels（含 `all2all_cpp` 扩展） | `dependencies.json` |
| 权重的两级搬运 | ① 存储→主机内存：**140 GB/次冷启**；② 主机内存→显存：H3 body block 逐个流式搬运，**每个 forward 约 29 GB**（W8A8 FP8 常驻 CPU），LTX 同样走 streaming builder | `default.json` + validation「H3 retained at most one active body block」 |

> **两级搬运要分清**：存储方案（NAS/OSS）只影响第 ①级（冷启动 233–280 s）；第 ②级是 CPU-offload 架构的固有代价——每个 forward 把整个 FP8 body 过一遍 PCIe，**不影响存储账单，但吃掉单条耗时的一部分**（按 PCIe 4.0 x16 实测 ~20 GB/s 估算：H3 4 forward × 29 GB + LTX 3 update × 44 GB ≈ 248 GB ≈ 12 s，约占 35.5 s 的三分之一；需在目标宿主实测 PCIe 代际/虚拟化损耗）。这也是显存峰值只有 21.6 GB 的原因：**用 PCIe 流量换显存**。

### 1.4 权重清单（≈140 GB，**镜像装不下**）

| 组件 | 体积 | 许可 |
|---|---|---|
| MiniMax-H3 快照（transformer / vae / audio_vae，按 task 分 pattern） | 数十 GB 量级【待核实：以快照实际为准】 | MiniMax-H3 Community License |
| NVFP4 AWQ Qwen 文本编码器 | 15.69 GB | 同上 |
| LTX-2.5 transformer（BF16 22B） | 42.02 GB | LTX-2.x Community License（gated） |
| LTX distilled LoRA 450 | 8.90 GB | 同上 |
| LTX video VAE / audio VAE | 1.45 / 0.36 GB | 同上 |
| FastH3 VSA DataFree LoRA | 5.34 GB | H3 Community License |
| LightX2V Ref2VA 4-step LoRA | 1.38 GB | LoRA 卡 Apache-2.0（底座仍受 H3 条款） |
| **H3 ×2 latent upscaler** | 0.69 GB | **`No explicit license declared at pinned revision`** ⚠ |
| H3→LTX latent adapter | 0.39 GB | 「No new weight license assigned by model card」 ⚠ |
| 离线 Gemma INT8 + dev connector（仅建缓存用，运行时不加载） | 15.37 + 21.50 GB | LTX-2.x（gated） |

---

## 2. 阿里云函数计算（FC）能力核对

### 2.1 规格：blackwell.1 就是目标卡

| 实例类型 | 显存 | FP16 算力 | 单卡 vCPU / 内存档位 |
|---|---|---|---|
| **fc.gpu.blackwell.1** | **32 GB** | 104.8 TFLOPS | 4 核 → 16–32 GB；8 核 → 32–64 GB；**16 核 → 64–120 GB**；24 核 → 96–184 GB |
| fc.gpu.hopper.2 | 141 GB | 148 TFLOPS | 4/8/16/24 核，最高 248 GB |
| fc.gpu.ada.3 | 48 GB | 148 TFLOPS | 4/8/16 核 |
| fc.gpu.ampere.1 | 24 GB | 125 TFLOPS | 8/16 核，≤ 32 GB |

**选型**：`fc.gpu.blackwell.1`、**16 vCPU / 96 GB**（两阶段常驻顶部 ~74 GB，留 20 GB 给 OS/缓存/NAS 缓冲）。若 96 GB 档不可用则 24 vCPU / 128 GB。

#### 2.1.1 140 GB 权重 vs 内存/显存：够不够？

**够，因为 140 GB 不需要同时驻留。** 这是最容易误判的一点：

| 层级 | 容量 | 实际占用 | 说明 |
|---|---|---|---|
| 磁盘/对象存储 | — | 140 GB | 权重总量（含离线缓存用的 Gemma/connector 可另存） |
| **主机内存（稳态）** | 96 GB | **68–74 GB** | H3 FP8 29 GB + LTX + Qwen 15.7 GB + VAE/LoRA/adapter；上游实测「with LTX loaded the session holds 68–74 GB, no OOM」 |
| **主机内存（峰值）** | 96 GB | **73 GB** | H3 加载 BF16 后在线量化为 W8A8 的那一瞬间（之后释放 BF16，回落到 29 GB） |
| **显存** | 32 GB | **21.6 GB** | 峰值；H3 一次只驻留 1 个 body block，Qwen 常驻在**主机内存**、按请求上卡 |

结论：
- **96 GB 是下限而不是余量**：73 GB 峰值 + 系统/page cache/OSS 客户端/编译缓存 ≈ 逼近 96 GB。**64 GB 档（8 vCPU）直接不可行**。
- 建议把内存拉到 **120 GB**（16 vCPU 档上限），比 96 GB 的代价是：活跃 +1.43 元/h、浅休眠 +0.95 元/h（7×24 保活 +693 元/月），换 24 GB 余量。
- 显存侧 32 GB 有约 10 GB 余量，**不是瓶颈**；真正的瓶颈是主机内存与 PCIe（见 §1.3）。

### 2.2 FC 硬约束 → 对上游假设的冲击

| FC 约束 | 值 | 对 Sol-H3 的影响 |
|---|---|---|
| GPU 镜像大小上限 | **30 GB**（配额项：`GPU镜像大小上限`）；GPU 函数文档另一处给 15 GB，以配额中心实际为准【待核实】 | 权重不能进镜像 ⇒ 必须 NAS/OSS |
| 临时磁盘 | GPU 实例 **60 GB**（限制页）；规格页写「512 MB 默认 / 10–200 GB 步长 10 GB」【两处不一致，待核实】 | 不能当权重盘；只能放临时产物 |
| 函数最大运行时间 | **86,400 s** | 够；但单请求本身只要 36 s |
| Initializer 最长 | **300 s** | **不能**用它加载模型（881 s）⇒ 只能在请求内加载或预热接口 |
| 同步调用请求体 | 32 MB | ComfyUI 图 + base64 参考图可能超 ⇒ 图走 `/upload/image` |
| **异步**调用请求体 | **128 KB**（最多 256 KB） | 用 FC 异步调用直传工作流**不可行** |
| 单实例并发度 | 1–200 | GPU 32 GB 独占 + CUDA 上下文 ⇒ **必须 1** |
| 单地域 GPU 卡配额 | 默认 30【以配额中心为准】 | 水平扩容上限 30 卡 |
| 挂载点 | NAS 5 个 / OSS 5 个 | 够用 |
| **常驻实例（专属资源池）** | **仅 Ada.1/Ada.2/Ada.3/Hopper/Xpu.1 可绑定** | **blackwell 不支持** ⇒ 只能弹性实例 + `最小实例数 ≥ 1` + 浅休眠 |
| 浅休眠计费 | vCPU 免费；GPU 按活跃 **11.7%–23%**（blackwell 2.1 → 0.28 CU/(GB·s) ≈ 13.3%） | 保活成本 ≈ 活跃态的 1/5.5 |
| 内存上限 | 规格表允许到 184 GB，但「配额与使用限制」页仍写「函数最大申请内存 32 GB」*【矛盾，开工前必须工单确认】* | 若真是 32 GB ⇒ **两阶段直接不可行**，只能退 one-stage/单阶段 |

> **P0 风险**：若 32 GB 内存上限为真，本方案的两阶段不可落地（需 68–74 GB）。备选：① 只上 one-stage（HyperFlow 8 步，67 s/条，内存需求低得多）；② 改 ECS/ACK 承载推理、FC 只做 API 层。

### 2.3 成本（CU 计费）

计价：CU 单价 0.00011 元/CU（阶梯 1）。注意 **2024-08-27~2026-08-27 的 0.000088 活动价已到期**（本文写作时 2026-11），按原价算。blackwell.1 系数：GPU `2.1 CU/(GB·s)`（浅休眠 **0.28**）、vCPU `1.0`（浅休眠 **0**）、内存 `0.15`（浅休眠 **0.10**）、磁盘 `0.05`（前 10 GB 免费）。

以 **32 GB 卡 + 16 vCPU + 96 GB + 60 GB 盘** 计：

| 状态 | CU/s | 元/小时（原价） | 元/小时（活动价） |
|---|---|---|---|
| 活跃（推理中） | 32×2.1 + 16×1 + 96×0.15 + 50×0.05 = **100.1** | **≈ 39.6** | ≈ 31.7 |
| 浅休眠（保活） | 32×0.28 + 0 + 96×0.10 + 50×0.05 = **21.1** | **≈ 8.35** | ≈ 6.7 |
| 深休眠/停机 | 仅存储 | — | — |

单条 5 s 片（活跃 36 s + 5 s 开销）≈ **0.45 元**（原价）；单卡满打满算 **~80 条/小时**。
⇒ 成本结构的核心结论：**活跃成本只占 1/3，保活成本才是大头**。7×24 保活 ≈ 6,000 元/月/卡，7×24 活跃 ≈ 2.85 万元/月/卡。

---

## 3. 总体架构

```
                    ┌────────────── 公网 / 自定义域名（HTTPS） ──────────────┐
                    │  FC HTTP 触发器（函数 URL） + API 网关（WAF/限流/鉴权） │
                    └───────────────┬─────────────────────────────────────────┘
                                    │
                 ┌──────────────────┴───────────────────┐
                 │        Sol-H3 API 进程（FC 实例内）     │
                 │  ┌─────────────┐   ┌───────────────┐  │
                 │  │ A. ComfyUI  │   │ B. 通用视频 API │  │
                 │  │   兼容门面   │   │  (/v1/videos)  │  │
                 │  └──────┬──────┘   └───────┬───────┘  │
                 │         └───────┬──────────┘          │
                 │         ┌───────┴────────┐             │
                 │         │  Job 队列/状态机 │  (内存 + OSS 落盘) │
                 │         └───────┬────────┘             │
                 │   ┌─────────────┴───────────────┐      │
                 │   │ Worker Supervisor（单并发）  │      │
                 │   │  ├ Qwen（常驻，NVFP4）       │      │
                 │   │  ├ Stage1（H3 W8A8 + VSA）   │      │
                 │   │  └ Stage2（LTX + Sol）       │      │
                 │   └─────────────────────────────┘      │
                 └───────────────┬────────────────────────┘
                                 │
              ┌──────────────────┼───────────────────┐
              │ NAS（权重/编译缓存）│ OSS（产物/日志/任务快照）│
              └──────────────────┴───────────────────┘
```

### 3.1 进程模型（关键设计）

| 进程 | 依赖 | 职责 |
|---|---|---|
| `gateway` | FastAPI/uvicorn，**不 import torch** | 两个 API、鉴权、参数校验、任务状态机、产物签名 URL、指标 |
| `worker` | 独立 venv（torch 2.12/2.13） | 调上游 `Pipeline`，独占 GPU；通过 JSON 通道与 gateway 通信（沿用上游 `Sol-H3-ComfyUI` 已验证的 worker 子进程模式） |
| `supervisor` | 无 | 拉起/重启 worker、健康检查、显存清理、任务取消 |

**为什么拆**：上游已验证「ComfyUI 进程不 import torch、worker 独立进程」；FC 上这样也能让 gateway 在 worker 崩溃时返回结构化错误而不是 502。同时 gateway 可做「预热中」的快速失败（503 + `Retry-After`），避免客户端 45 分钟超时。

### 3.2 任务状态机

```
received → queued → loading(可选) → running → encoding → succeeded
                                   ↘ failed(code, message)
                                   ↘ canceled
```

- 任务记录：`{id, kind, params_hash, status, created_at, started_at, finished_at, attempts, error, output:{oss_key,width,height,fps,frames,duration,has_audio}, usage:{gpu_s,cold_start_s}}`
- **单实例单并发**：gateway 维护长度为 1 的信号量；占满时新请求立即 `429` 或 `503 + Retry-After`（不要排队超过 60 s，FC 侧排队 + 客户端超时会互相伤害）。
- **幂等**：`Idempotency-Key` 头 + `params_hash`；同 key 返回同一 job id（24 h 内）。
- **取消**：`DELETE /v1/jobs/{id}` → 置取消标记 + 通知 worker 在下一步采样前退出（上游无中断钩子，最短生效粒度为「一个 stage」）。

### 3.3 模型生命周期（FC 上最容易翻车的地方）

1. **不要在 Initializer 里加载模型**（300 s 上限 vs 881 s）。
2. 实例拉起后先跑 `warm()`：加载 Qwen → Stage1 → Stage2 → 触发一次 121 帧形状的 LTX autotune（写 `TORCHINDUCTOR_CACHE_DIR` 到 NAS，第二次起跳过）。
3. `warm()` 完成前，gateway 对业务请求返回 `503 {code:"warming", eta_s}`。
4. **保活**：`最小实例数 = 1` + 浅休眠。浅休眠期间 vCPU 不计费、GPU 计 13.3%；进程被冻结，**CUDA 上下文与显存是否保留必须在目标区域实测**（P0 验证项）。若不保留 ⇒ 保活失效，方案退化为「每次冷启 15 分钟」，不可接受，需换 ECS/ACK。
5. **分时伸缩**：用 FC 定时/弹性规则在业务时段保 1 实例，夜间降到 0（接受一次 15 分钟冷启代价），或夜间只保留 gateway（无 GPU）而把 GPU 函数停掉。

---

## 4. API A：ComfyUI 兼容门面（伪装成 ComfyUI）

### 4.1 目标契约（以现有客户端实际调用为准，已核对 `lib/index.js`）

| 端点 | 方法 | 必须实现 | 说明 |
|---|---|---|---|
| `/prompt` | POST | ✅ | body `{prompt: <graph>, client_id}` → `{prompt_id, number}`；失败返回 `{error, node_errors}` |
| `/history/{prompt_id}` | GET | ✅ | 返回 `{[prompt_id]: {status:{status_str, completed}, outputs:{<node_id>:{images|videos|gifs|audio:[{filename,subfolder,type}]}}}}`；**未完成时返回 `{}`** |
| `/view` | GET | ✅ | `?filename=&subfolder=&type=` → 二进制；`type=input` 也要能回放（否则加载类节点行为不对） |
| `/upload/image` | POST | ✅ | multipart，字段名 **`image`**（图片/音频/视频都走它），`overwrite` 可选 → `{name, subfolder, type:"input"}` |
| `/object_info/{class_type}` | GET | ✅ | 已注册返回 `{class: {input, output, ...}}`，未知返回 `{}`（客户端据此判可用性） |
| `/queue` | GET | 建议 | 返回 `{queue_running, queue_pending}` |
| `/interrupt` | POST | 建议 | 取消当前任务 |
| `/system_stats` | GET | 建议 | 容量/显存/版本，便于运维 |
| `/ws` | GET | 可选 | 只做「进度事件最小集」；**不实现也不影响现有客户端**（它纯轮询） |

> 兼容性红线的来源：客户端轮询间隔 2 s、单请求超时 2700 s、只认 `status.completed` 与 `status.status_str=="error"`、只从 `outputs[*].{images,videos,gifs,audio}` 收产物、并**跳过 `item.type=="input"`**（防止把加载节点回显当产物）。

### 4.2 图 → 任务 的映射策略

门面**不解释整张 ComfyUI 图**，只做「签名匹配 + 关键字段抽取」：

| 识别签名 | 映射 |
|---|---|
| 含 `MiniMaxH3ReferenceToVideo`（r2v） | 任务类型 `t2v`/`ref2v`；`ref_images` 从该节点的图像输入（`LoadImage`/`LoadVideo` 上游）取 |
| 含 `MiniMaxH3ImageToVideo`（i2v） | `fl2va`；`first_frame` / `last_frame` 从图输入取 |
| 含 `MiniMaxH3MotionContext*` / `OpenH3SaveRefinedLatent` | **不支持**：链式续接依赖服务端 Motion Context latent，本运行时无此能力 ⇒ 返回 `400 unsupported_feature` 并在 `node_errors` 里点名节点 |
| `CreateVideo` / `SaveVideo` | 产物写回节点：`SaveVideo` 的 node id 即 `outputs` 的 key |
| `UNETLoader`/`CLIPLoader`/`VAELoader` 的 `unet_name` 等 | 只校验（白名单），**不切换权重**：本运行时是固定配方 |

抽取字段：`prompt`（正向条件文本）、`width/height`、`length`（帧数）、`seed`、`steps`（忽略并回显 `warnings`）。
- **尺寸**：只接受 1344×768（或比例等价映射到 16:9）。其它值 → `400`（**不要静默出 1344×768**，否则客户端以为拿到了请求尺寸）。
- **帧数**：只接受 121（±1）；`length=124` 这类旧清单可直接接受并映射到 121，同时在响应里带 `warnings`。
- **图内节点数/类型不匹配** → `400 workflow-validation`，`node_errors` 逐节点给出原因。

### 4.3 执行时序（FC 上的取舍）

```
client                gateway                worker
  │  POST /prompt        │                     │
  │─────────────────────>│ 校验+入队            │
  │<──── {prompt_id} ────│ 立即返回（< 1s）      │
  │                      │── run job ─────────>│ (单并发)
  │  GET /history/{id}   │                     │
  │─────────────────────>│ 状态来自内存/OSS      │
  │<──── {} 或 completed ┘                     │
```

> **关键问题**：FC 在「HTTP 响应返回」后是否会冻结实例？官方浅休眠判定包含「实例未处理任何 HTTP 请求**或后台任务**」，说明**后台任务**是保持活跃的合法状态。因此 `/prompt` 立即返回 + 后台任务继续跑是可行的，但**必须在目标区域实测**（P0）。若不可行，降级为「`/prompt` 同步阻塞到出片再返回」（客户端表现为提交慢、查询快，功能仍正确）。

### 4.4 错误映射（对齐客户端错误码前缀）

| 场景 | HTTP | body |
|---|---|---|
| 图不认识 / 字段非法 | 400 | `{error:{type:"workflow-validation"}, node_errors:{...}}` |
| 未预热完成 | 503 | `{error:{type:"warming", eta_s}, retry_after:30}` |
| 单卡忙 | 429 | `{error:{type:"busy"}, retry_after:5}` |
| 推理失败 | 500 | `{error:{type:"generation-error", message}}`，history 里 `status_str="error"` |
| 超时 | 504 | 同上（客户端自己也有 2700 s 兜底） |

---

## 5. API B：通用视频生成 API

### 5.1 设计原则

- **资源化 + 异步轮询**（三家主流的一致形态）：`创建任务 → 轮询 → 下载`。
- 一套内部模型，三种外边：`/v1/videos`（OpenAI 形态）为**规范端点**；`/v1/contents/generations/tasks`（Seedance 形态）与 `/v1/video_generation` + `/v1/query/video_generation`（MiniMax 形态）作为**别名路由**，字段做映射，不另起实现。
- 因为底层只有一个固定配方，**参数要么映射要么明确拒绝**，不做「接受后忽略」。

### 5.2 规范端点

```http
POST /v1/videos
Authorization: Bearer <key>
Content-Type: application/json
Idempotency-Key: 8f3c...

{
  "model": "sol-h3-two-stage",
  "prompt": "integrated_multimodal_description: ... overall_soundscape: ...",
  "reference_images": ["https://.../char.png"],   // 可选，≤4 张（运行时上限以实测为准）
  "first_frame": "https://.../f0.png",             // 与 reference_images 互斥
  "last_frame": "https://.../f1.png",              // 仅与 first_frame 同用
  "audio_reference": "https://.../voice.wav",      // 可选，≤15s
  "duration": 5,
  "resolution": "768p",
  "aspect_ratio": "16:9",
  "seed": 42,
  "generate_audio": true,
  "callback_url": "https://your/cb"
}
→ 202
{ "id": "vid_01JB...", "object": "video", "status": "queued",
  "created_at": 1762900000, "model": "sol-h3-two-stage" }
```

```http
GET /v1/videos/{id}
→ 200
{ "id": "vid_01JB...", "status": "succeeded",
  "progress": 100,
  "output": { "url": "https://oss.../vid.mp4?sig=...",
              "width": 1344, "height": 768, "fps": 24,
              "frames": 121, "duration": 5.042, "has_audio": true,
              "audio": { "codec": "aac", "sample_rate": 32000, "channels": 2 } },
  "usage": { "gpu_seconds": 36.0, "cold_start": false },
  "error": null }

GET /v1/videos/{id}/content        → 302 到 OSS 签名 URL（或直接流式）
DELETE /v1/videos/{id}             → 204（仅取消未完成/删除产物）
```

### 5.3 三家字段映射

| 语义 | OpenAI `/v1/videos` | Seedance（方舟） | MiniMax | 本服务 |
|---|---|---|---|---|
| 创建 | `POST /v1/videos`（multipart） | `POST /api/v3/contents/generations/tasks` | `POST /v1/video_generation` | `POST /v1/videos` |
| 任务 id | `id` | `id` | `task_id` | `id` |
| 内容 | `prompt` + `input_reference` | `content[]: text / image_url` | `prompt` + `first_frame_image` | `prompt` + `reference_images` / `first_frame` |
| 比例/时长 | `size`（像素） | `ratio` + `duration` | `duration`（秒） | `aspect_ratio` + `duration`（只接受 16:9 / 5） |
| 查询 | `GET /v1/videos/{id}` | `GET .../tasks/{id}` | `GET /v1/query/video_generation?task_id=` | `GET /v1/videos/{id}` |
| 状态枚举 | `queued/in_progress/completed/failed` | `queued/running/succeeded/failed` | `Preparing/Queueing/Processing/Success/Fail` | `queued/running/succeeded/failed/canceled` |
| 取文件 | `GET /v1/videos/{id}/content` | 结果里 `content.video_url` | `file_id` → `GET /v1/files/retrieve` | `/content`（302） |
| 参考音频 | 无标准 | 无 | 部分模型支持 | `audio_reference`（H3 Ref2VA 原生） |

**拒绝策略（重要）**：`duration != 5`、`resolution != "768p"`、`aspect_ratio != "16:9"` 一律 `400 unsupported_parameter`，并附 `supported` 列表 —— 不要静默截断（上游 recipe 改不了，静默会毁掉客户信任）。

### 5.4 回调

- `callback_url` 需在控制台白名单域，HMAC-SHA256 签名（`X-Signature` + `X-Timestamp`，防重放 5 min）。
- 重试：指数退避 5 次（1/5/30/120/600 s），失败进死信表。
- 回调体 = `GET /v1/videos/{id}` 的同一 schema（含 `id/status/output/error`）。

---

## 6. 阿里云函数计算部署方案

### 6.1 资源选型

| 项 | 值 | 备注 |
|---|---|---|
| 实例类型 | `fc.gpu.blackwell.1` | 32 GB / SM120，与上游验证硬件同代 |
| 规格 | 16 vCPU / **96 GB** | 24 vCPU / 128 GB 为备选 |
| 实例并发度 | **1** | 显存独占 |
| 最小实例数 | 业务时段 1，夜间 0 | 浅休眠保活 |
| 最大实例数 | 3（先按配额与成本试） | 受地域 GPU 卡配额 |
| 临时磁盘 | 60 GB | 只放临时产物 + 编译中间文件 |
| 超时 | 单请求 1800 s（函数上限 86400 s） | 冷启预热可能吃掉几次请求 |
| 网络 | VPC + NAT（拉 ACR/OSS），NAS 同 VPC | 内网拉镜像更快 |

### 6.2 镜像（必须 < 15 GB，配额 30 GB）

```dockerfile
# 主体：gateway（无 torch）+ worker venv（两套解释器）
FROM registry.cn-hangzhou.aliyuncs.com/serverless_devs/pytorch:24.xx-py3   # 平台官方 GPU 基础镜像
# 1) 只装运行时依赖，不装权重、不装 driver（禁止 libcuda.so）
# 2) Stage1/Qwen venv：py3.12 + torch cu130 + triton 3.7 + fastvideo(patched) + fa4 + sageattention(sm120) + cudnn frontend
# 3) Stage2 venv：py3.13 + torch cu132 + ltx-core/ltx-pipelines/ltx-kernels（含 all2all_cpp 编译产物）
# 4) gateway：fastapi/uvicorn（不 import torch）
# 5) 入口：uvicorn app:app --host 0.0.0.0 --port 9000
```

**风险**：两套 torch（cu130 + cu132）≈ 10 GB+，加上 FA4/Sage/cuDNN 很可能超镜像配额。缓解顺序：① 合并到单一 torch（若 LTX 依赖允许）；② 把 `fa4`/`sage`/`all2all_cpp` 等重编译件放 NAS、运行时 `PYTHONPATH` 注入（镜像瘦身但牺牲首包）；③ 申请 GPU 镜像配额。

### 6.3 权重与缓存：NAS vs OSS + OSS 加速器

三类数据、三种结论（详见 §6.3.1）：

| 数据 | 体量 | 访问模式 | 推荐 |
|---|---|---|---|
| 权重 | ~140 GB，只读、版本化 | 每次实例启动顺序读一遍，之后常驻内存/显存 | NAS **性能型**（POSIX/mmap 省心）或 **OSS + 加速器**（更便宜、600 MB/s 保底） |
| 编译缓存 `torchinductor` / fixed-prompt | 10–30 GB，小文件多、读写频繁 | 需要 rename/fsync/目录遍历 | **必须 NAS**（容量型即可）；ossfs 语义不够 |
| 产物 MP4 | 3–6 MB/条 | 写一次、读多次、对外分发 | **必须 OSS**（签名 URL / CDN），不进 NAS |

#### 6.3.1 能力与成本对比（140 GB 权重口径）

| 维度 | 通用型 NAS（性能型） | 极速型 NAS | OSS 标准 | **OSS + OSS 加速器** |
|---|---|---|---|---|
| 协议语义 | NFS v3 / v4.0，POSIX 完整（mmap 可用） | NFS v3 only，POSIX | HTTP/S3 API | 需部署 ossfs（FUSE）才有目录视图 |
| **单客户端带宽** | **读+写合计封顶 500 MB/s**（通用型 NAS 限制） | 按容量阶梯：140 GB 档 高级型 **250 MB/s** / 标准型 **150 MB/s**；要 1 GB/s 需买到 1 TiB | 共享标准带宽（单流通常百 MB/s 级，取决于并发） | **MAX[600, 300×容量(TB)] MB/s**；140 GB 容量 → **600 MB/s 起**，每 TB +300 MB/s，最高百 GB/s 突发 |
| 4K 延迟 | 未公开（NFS 正常量级） | 高级型 0.3 ms / 标准型 1.2 ms | 单次 RTT 十 ms 级 | 单路 128 KB **< 10 ms** |
| 装载 140 GB 理论下限 | **≈ 280 s** | 250 MB/s → **≈ 560 s**（要更快得加容量） | 取决于并发，单流可能 **> 20 min** | 600 MB/s → **≈ 233 s**（缓存命中后） |
| 价格（中国站参考） | 性能型 ≈ ¥1.6–2.2/GB/月 → **≈ ¥224–308/月** | 高级型 ≈ ¥2.2/GB/月，但 100 GiB 起售且带宽随容量 → 140 GB 档 **≈ ¥308/月只买到 250 MB/s** | 标准 **¥0.12/GB/月** → **≈ ¥17/月** | 存储 ¥17 + 加速器 **0.7 元/GB/月**（按配置容量计费，与用量无关，50 GB 起）→ 140 GB **≈ ¥98/月**，合计 **≈ ¥115/月** + 请求费 |
| 写语义 | 完整（rename/append/锁） | 完整 | 对象覆盖写，无 rename/append | ossfs 模拟，小文件写与 rename 不可靠 |
| 一致性 / 版本 | 快照（另收费） | 快照（高级型） | 版本控制 + 生命周期 + 跨区复制 | 强一致；加速器自动感知更新 |
| 冷/热特性 | 无缓存层，每次都从文件系统读 | 全闪，低延迟 | 每次回源 | **缓存跨实例持久**：一次预热，之后新实例都命中 NVMe |
| 与 FC 的挂载 | NAS 挂载点（≤5） | NAS 挂载点（≤5） | OSS 挂载点（≤5，走 ossfs） | 同 OSS（加速器只是内网加速域名，需**同可用区 + 同 VPC**） |

> 结论 1：**140 GB 这个体量下，极速型 NAS 是陷阱**——它的带宽按容量阶梯给，140 GB 只能拿到 150–250 MB/s，反而比通用型 NAS（500 MB/s）和 OSS 加速器（600 MB/s）都慢；要到 1 GB/s 得买 1 TiB（月成本四位数）。
> 结论 2：带宽差异（500 vs 600 MB/s）对总冷启时间的影响，远小于 LTX autotune（~15 min）——**存储选型的价值在"别拖后腿 + 成本 + 语义正确"，不在抢那 100 MB/s**。
> 结论 3：**OSS 加速器真正的优势是"缓存跨实例、跨重启"**：NAS 的页缓存随实例消失，而加速器把 140 GB 钉在同 AZ 的 NVMe 上，扩容/重建实例时不用重新从后端拉。

#### 6.3.2 选型建议

| 场景 | 选 |
|---|---|
| 单卡常驻、实例数 ≤ 3、想少踩坑（**本方案默认**） | 权重 **NAS 性能型**；缓存 **NAS 容量型**（同文件系统划目录）；产物 **OSS** |
| 频繁冷启/弹性扩容、权重版本多、多可用区部署 | 权重 **OSS + 加速器**（140 GB 容量）+ 只读 ossfs；缓存挂小 NAS；产物 OSS |
| 要做 2K/训练等重 IO、需要 1 GB/s+ 顺序读 | 极速型 NAS **≥ 1 TiB**（成本先算清）或 CPFS |
| 纯内部试跑、接受 20 min 冷启 | OSS 标准（不买加速器），SDK 并行下载到 `/tmp` 分片装载 |

**混合方案成本（推荐落地口径）**：权重 NAS 性能型 140 GB ≈ ¥224 + 缓存 NAS 容量型 50 GB ≈ ¥18 + 产物 OSS（1000 条/月 ≈ 5 GB）≈ ¥1 → **≈ ¥243/月**。
**全 OSS 方案**：≈ ¥115/月 + 请求费，但必须先把 ossfs/mmap/预热验证过（见 §10 第 7 条）。

#### 6.3.3 OSS 加速器的四个坑（必须写进验收）

1. **按配置容量计费，不看实际缓存量**：配 140 GB 就收 140 GB，哪怕只预热了 10 GB；最小 50 GB，扩容每小时只能改 1 次。
2. **只有内网加速域名**：`<az>-internal.oss-data-acc.aliyuncs.com`；必须**同地域内网**（跨可用区可用但有延迟惩罚，建议与计算同 AZ），公网不可用。缓存**没有 TTL**——按容量 LRU 淘汰，且是**单副本**（硬件故障需重新预热）。
3. **写语义**：加速器对写请求只是转发/同步缓存，**不提供 POSIX**；`torch.compile` 缓存、`rename`、`append` 这类操作不要放上去。
4. **请求费照收**：命中缓存也产生 OSS 请求费；`mmap` 小页读会把请求数放大（140 GB 按 4 KB 页 = 3500 万次请求），**必须把 ossfs 预读块调到 1 MB 级或改用 SDK 顺序读**，否则请求费可能比存储费还高。

### 6.4 目录结构（若选 NAS 为主）

```
/mnt/solh3/
  weights/
    MiniMax-H3/{transformer,vae,audio_vae}/
    qwen/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors
    ltx-2.5/{transformer,loras,vae}/
    loras/{FastH3-VSA,ref2v-turbo-4step}/
    H3-upscaler/minimax_h3_latent_upscaler_3d_bf16.safetensors
    H3-to-LTX-Latent-Adapter/
  cache/
    torchinductor/                 # LTX autotune + regional compile 产物（第二轮起命中）
    fixed-prompt.pt                # 通用精修条件缓存（离线建一次）
  out/                             # 临时产物，随后推 OSS 并清理
```

- NAS 选**性能型**；注意通用型 NAS 是**单客户端读写合计 500 MB/s 封顶**（140 GB ≈ 280 s），想要 1 GB/s 只能上极速型且容量 ≥ 1 TiB（见 §6.3.1）。
- `TORCHINDUCTOR_CACHE_DIR=/mnt/solh3/cache/torchinductor` 必须持久化，否则每次冷启都要重新 autotune（15 min）。
- 权重版本用目录名或 manifest 固定（`weights/rev-<sha256前8位>/`），避免线上被覆盖。

### 6.5 部署步骤（可照做）

1. **建 NAS**：同地域性能型，容量 ≥ 300 GB；建 `/solh3/weights`、`/solh3/cache`、`/solh3/out`。
2. **灌权重**：在一台同地域 ECS 上 `download_checkpoints.py` 拉全量 → rsync 到 NAS；用 `configs/checkpoints.json` 的 `sha256` 做一次校验并落 `manifest.json`。
3. **建 ACR 企业版**（个人版在某些地域虽提到 10 GB，GPU 配额仍按 30 GB 算），构建并推镜像到同地域。
4. **建函数**：选「自定义容器」，`fc.gpu.blackwell.1`，16 vCPU / 96 GB，端口 **9000**，实例并发度 1，挂载 NAS（`/mnt/solh3`）。
5. **环境变量**：`SOL_H3_WEIGHTS=/mnt/solh3/weights`、`SOL_H3_CACHE=/mnt/solh3/cache`、`SOL_H3_OUT=/mnt/solh3/out`、`OSS_BUCKET/OSS_PREFIX`、`API_KEYS`、`MAX_ACTIVE_JOBS=1`、`WARM_ON_START=1`。
6. **触发器**：HTTP 触发器（函数 URL）+ 自定义域名 + HTTPS；API 网关做限流/WAF/鉴权（与函数内 API Key 双层）。
7. **预热**：控制台手动调 `/internal/warm`（或让实例启动即预热），观察日志到 `warm_ready`。
8. **冒烟**：`POST /v1/videos` 一条标准 prompt → 轮询 → 下载 → `ffprobe` 校验 1344×768/121/24fps/AAC 32k。
9. **接回本项目**：把 `DSH_SVS_COMFY_URL` 指向门面，跑一条真实镜（含参考图 + 中文台词），核对 `/prompt`→`/history`→`/view` 全链路与产物尺寸。
10. **灰度**：先只开 `/prompt`（内部用），再开 `/v1/videos`（外部用），分别打点。

### 6.6 可观测性

- 指标（请求级）：`queue_depth`、`job_duration_s`、`stage1_s`、`stage2_s`、`cold_start_s`、`gpu_mem_peak_mb`、`429/503 率`。
- 日志：结构化 JSON，带 `job_id`；**不落 prompt 原文**（脱敏只留 hash 与长度）。
- 告警：预热失败、连续 3 次 generation-error、浅休眠唤醒失败、NAS 读取 < 200 MB/s。

---

## 7. 成本模型：保活 vs 全冷启

### 7.1 单价与存储口径

| 项 | 值 |
|---|---|
| 活跃态 | **39.6 元/h** = 0.0110 元/s（32 GB 卡 + 16 vCPU + 96 GB + 60 GB 盘） |
| 浅休眠 | **8.34 元/h** = 0.00232 元/s |
| 方案 A 存储（NAS 性能型 140 GB + 容量型 50 GB + 产物 OSS） | ≈ **242 元/月** |
| 方案 B 存储（OSS 标准 140 GB + 加速器 140 GB） | ≈ **115 元/月** + 请求费 |

### 7.2 单次成本（关键：冷启动是**在本次调用内**发生、按时长计费）

| 情形 | 活跃时长 | 计算成本 | 备注 |
|---|---|---|---|
| warm 请求（模型已就绪） | ~36 s | **0.40 元** | 上游实测中位 35.5 s |
| 冷启 · 无编译缓存 | ~920 s | **10.1 元** | 881 s 加载+warmup（含 LTX autotune） |
| 冷启 · 编译缓存命中 | ~440 s | **4.8 元** | 复用 `TORCHINDUCTOR_CACHE_DIR`，**待实测** |
| 冷启 · 缓存烘进镜像 | ~240 s | **2.6 元** | 权重仍要从 OSS 读 140 GB（≈233 s 的极限已在其中） |

> 冷启成本 = 冷启秒数 × 0.0110 + 本条生成本身 0.40 元。冷启次数是唯一变量，**存储方案只影响每次冷启多花/少花几十秒**。

### 7.3 月成本对比（22 个工作日 × 10 h 窗口，V = 条/月）

- **A 分时保活**：`220 h × 8.34 + 0.42 V + 242`
- **B 全冷启**：`冷启次数 × 4.8 + (V − 冷启次数) × 0.42 + 115`（编译缓存命中的乐观口径）

| V（条/月） | A 分时保活 + NAS | B 每条都冷启 | B 每天只冷启 1 次（批量） |
|---:|---:|---:|---:|
| 100 | 2,119 | **595** | **253** |
| 300 | 2,203 | 1,555 | **337** |
| 600 | 2,329 | 2,995 | **463** |
| 1,200 | 2,581 | 5,875 | **715** |
| 3,000 | 3,337 | 14,515 | **1,471** |

> 若编译缓存没做成（每次冷启 881 s），B 列全部 ×2，盈亏点左移一半。

### 7.4 盈亏点

| 对比 | 盈亏点 | 换算 |
|---|---|---|
| A（分时保活）vs B（每条都冷启，400 s） | V ≈ **448 条/月** | ≈ 20 条/天 |
| A（分时保活）vs B（每条都冷启，881 s） | V ≈ **202 条/月** | ≈ 9 条/天 |
| A（7×24 保活）vs B（每条都冷启，400 s） | V ≈ **1,420 条/月** | ≈ 65 条/天 |
| A（分时保活）vs B（每天批量冷启 1 次） | B 几乎恒胜 | 但每条要等 5–8 分钟 |

### 7.5 结论

1. **只要请求能批量成簇（一次冷启服务多条）**，全冷启 + OSS 加速器几乎在所有量级都更便宜——存储省 127 元/月，计算省掉整段保活费。
2. **保活买的是延迟，不是算力**：冷启把"秒级响应"变成"5–8 分钟"。对外 API 必须保活（或至少把冷启藏进异步队列 + 通知），内部批渲则完全不必。
3. **最优解通常是混合**：白天分时保活接交互/审片；夜间 min=0 跑批量（每批 1 次冷启，后续 warm）。
4. 优化项：编译缓存烘进镜像或挂只读 NAS（把 10.1 元压到 4.8/2.6）；权重走 OSS 加速器（跨实例缓存）；CU 资源包。

### 7.6 实例释放与「热窗口」（决定冷启次数的真正旋钮）

| 项 | 值 |
|---|---|
| **默认释放**（GPU 延迟释放未调时） | **一次请求结束后 5 分钟无新请求 → 销毁**；期间按浅休眠 8.34 元/h 计费（不是免费） |
| 可配置范围 | **5–60 分钟** |
| 该功能开放情况 | 2025-11-12 起按卡型、**按地域逐步开放**，上线前需确认目标地域已开放 |
| 最小实例数 ≥ 1 | 不受延迟释放影响，持续存在（同样按浅休眠计费） |
| 窗口内来新请求 | 解冻实例、**免冷启**（毫秒–秒级） |

「热窗口」成本 = `8.34 × 分钟数 / 60`；一次冷启 = **4.8 元**（编译缓存命中）/ **10.1 元**（无缓存）。
⇒ 热窗口拉到 35 分钟 ≈ 一次冷启（400 s）的钱；73 分钟 ≈ 一次冷启（881 s）的钱。

**操作规则**：请求间隔 **< 35 分钟**就让它别释放（设长延迟释放或最小实例数）；**> 35 分钟**索性让它释放、付冷启；批量任务务必排在一起吃同一次冷启。

#### 7.6.1 时间盈亏点（秒）

保活按浅休眠价 `0.0023166 元/s`（8.34/h），冷启按活跃价 `0.011011 元/s`（39.6/h），两者比值 **4.75**：

> **盈亏点秒数 = 冷启秒数 × 4.75** 　（等价：保活 1 分钟 ≈ 冷启 12.6 秒的钱）

| 冷启时长 | 盈亏点（秒） | 换算 |
|---:|---:|---|
| 240 s（缓存烘进镜像） | 1,141 s | **19.0 分钟** |
| 400 s（编译缓存命中，估算） | 1,901 s | **31.7 分钟** |
| 881 s（无编译缓存，实测口径） | 4,187 s | **69.8 分钟** |

反向看常见延迟释放窗口，折算成「等价冷启时长」：

| 延迟释放窗口 | 空闲成本 | 只有当冷启 > 这个时长才划算 |
|---:|---:|---:|
| 5 分钟（默认） | 0.70 元 | 63 s |
| 15 分钟 | 2.08 元 | 189 s |
| 30 分钟 | 4.17 元 | 379 s |
| 60 分钟（上限） | 8.34 元 | **757 s** |

⇒ 我们的冷启是 **400–881 s，远超 63 s**：**5 分钟的默认窗口永远值得开**；但 60 分钟窗口只有在"没有编译缓存、冷启 881 s"时才勉强划算，编译缓存做成后（400 s）开满 60 分钟反而更贵。


---

## 8. 里程碑与验收

| 里程碑 | 内容 | 验收（可执行） |
|---|---|---|
| **M0 可行性（1–2 天）** | 在目标地域开一个 blackwell.1 函数，验证 4 个 P0：① 96 GB 内存能否申请；② 32 GB 显存能否跑通两阶段；③ 浅休眠后 CUDA 上下文/显存是否保留；④ NAS 读 140 GB 的实测带宽 | 一条 5 s 片端到端成功 + 冷启/热启耗时记录 + 浅休眠唤醒后**不重新加载**直接出片 |
| **M1 ComfyUI 门面** | `/prompt` `/history` `/view` `/upload/image` `/object_info` + 图签名匹配 + 单并发队列 | 本项目客户端把 `baseUrl` 指过来，跑通 1 条 r2v 镜与 1 条 i2v 镜；`/object_info` 返回非空 |
| **M2 通用 API** | `/v1/videos` + 三家别名 + 回调 + 幂等 + OSS 签名 URL | Postman/curl 全流程；重复 `Idempotency-Key` 不重复出片；回调签名校验通过 |
| **M3 压测与成本** | 连续 100 条，测 P50/P95、429 率、显存碎片、NAS 抖动 | P95 活跃 ≤ 60 s；无 OOM；单条成本与预估误差 < 20% |
| **M4 灰度** | 外部域名 + 鉴权 + 内容审核 + 法务过审 | 小流量 1 周，零 5xx |

---

## 9. 风险登记

| # | 风险 | 影响 | 缓解 |
|---|---|---|---|
| R1 | **内存上限 32 GB 的文档矛盾** | 两阶段不可行 | 开工第一件事：控制台实测 96 GB；否则退 one-stage 或改 ECS |
| R2 | **blackwell 无常驻实例**，只能浅休眠 | 保活可靠性/成本不确定 | M0 验证浅休眠保留显存；否则改包年 ECS |
| R3 | **浅休眠后 CUDA 上下文失效** | 每次冷启 15 min | M0 实测；失效则放弃 FC 保活路线 |
| R4 | 双 torch 超镜像配额 | 部署失败 | 合并 torch / 重编译件放 NAS / 申请配额 |
| R5 | NAS 带宽不足 | 冷启 20 min+ | 性能型 NAS + 权重预热 + 只在必要时冷启 |
| R6 | **许可**：upscaler 无明确许可、LTX gated、H3 社区条款 | 不能对外商用 | 先法务；拿不到就换掉 upscaler（会掉画质）或不上两阶段 |
| R7 | 单卡单并发，突发即 429 | 体验差 | API 层排队 + 明确 `Retry-After`；按需扩容多卡（受配额 30） |
| R8 | 固定配方 vs 客户预期（尺寸/时长/比例） | 投诉 | 显式 `400 unsupported_parameter` + `supported` 列表；文档写死 |
| R9 | 384p 草稿导致的字幕/小字崩坏 | 内容质量 | 门面在 prompt 含字幕/小字时返回 `warnings`；或强制走 one-stage |
| R10 | 回调丢失 | 客户状态卡住 | 轮询兜底 + 死信 + 重放接口 |

---

## 10. 待核实清单（按优先级）

1. **blackwell.1 在目标地域是否可开通**、GPU 卡配额、是否要求白名单。
2. **函数最大申请内存**到底 32 GB 还是 96/184 GB（限制页 vs 规格页矛盾）。
3. **浅休眠**对 GPU 进程的语义：显存/CUDA 上下文是否保留、唤醒耗时、是否计入「实例活跃」。
4. GPU 函数**镜像配额**是 15 GB 还是 30 GB；两套 torch 能否压进去。
5. 单实例后台任务在 HTTP 响应返回后是否继续运行（决定 `/prompt` 是同步还是异步语义）。
6. NAS 实测吞吐（顺序读 140 GB，通用型单客户端 500 MB/s 是否真的吃得到）。
7. **ossfs 能否以 mmap 方式加载 safetensors**、默认预读块大小与实际请求数（直接决定请求费）；加速器异步预热 140 GB 需要多久。
8. 上游 **FL2VA / Ref2VA 在 blackwell.1 上的实际可用性**（上游只在 Spark 做过有界覆盖）。
9. 音频/对白质量：32 kHz stereo 是否满足客户；4 步草稿的语音可辨度（需主观评测）。
10. 许可：upscaler 与 adapter 的授权路径（联系 LBH-123-AI / Efficient-Large-Model）。
11. 单条真实耗时在 FC 上（NAS 冷读 + 网络）与本地 35.5 s 的差距。
12. 加速器与 FC 是否同可用区、`oss-data-acc` 内网域名在 FC 容器内是否可达。

---

## 11. 附：门面最小契约（OpenAPI 摘要）

```yaml
openapi: 3.1.0
info: { title: Sol-H3 Facade, version: 0.1.0 }
paths:
  /prompt:
    post:
      requestBody:
        content:
          application/json:
            schema:
              type: object
              required: [prompt]
              properties:
                prompt: { type: object, description: ComfyUI 图 }
                client_id: { type: string }
      responses:
        "200": { description: "{prompt_id, number}" }
        "400": { description: "{error, node_errors}" }
        "429": { description: busy }
        "503": { description: warming }
  /history/{prompt_id}:
    get:
      responses:
        "200": { description: "{} 或 {prompt_id: {status, outputs}}" }
  /view:
    get:
      parameters: [filename, subfolder, type]
      responses: { "200": { description: binary } }
  /upload/image:
    post:
      requestBody:
        content:
          multipart/form-data:
            schema:
              type: object
              properties:
                image: { type: string, format: binary }
                overwrite: { type: string }
      responses: { "200": { description: "{name, subfolder, type}" } }
  /object_info/{class_type}:
    get:
      responses: { "200": { description: "{class: {input, output}} 或 {}" } }
  /v1/videos:
    post:
      responses: { "202": { description: job }, "400": { description: unsupported } }
  /v1/videos/{id}:
    get: { responses: { "200": { description: job state } } }
  /v1/videos/{id}/content:
    get: { responses: { "302": { description: OSS signed url } } }
```

---

## 12. 结论与建议

1. **技术上可做，但只在 `fc.gpu.blackwell.1` 上可做**（Hopper/Ada/Tesla 卡跑不了 SM120 的 FA4/W8A8/BSA 组合，换卡等于重做推理内核）。
2. **先做 M0 四个 P0 验证再投入**：内存上限、浅休眠保显存、镜像配额、NAS 带宽。任一条不成立，方案就要改成「ECS/ACK 承载推理 + FC 承载 API 层」。
3. **门面的价值大于通用 API**：现有客户端只依赖 5 个端点、纯轮询，实现成本低、可快速把 Sol-H3 接进生产流程；通用 API 是对外卖相，参数空间被固定配方锁死，务必显式拒绝而不是静默忽略。
4. **成本上不要 7×24 常驻**：分时保活 + 按量活跃是唯一能自洽的模式；否则单卡月成本会吃掉全部毛利。
5. **许可先行**：upscaler 无明确许可 + LTX gated 是硬门槛，对外提供 API 前必须解决；否则只能内部使用。
