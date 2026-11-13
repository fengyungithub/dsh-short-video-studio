# AutoDL 容器实例 · 平台侧硬约束

- **抓取日期**：2026-11-13（所有页面均为当日抓取；平台会改规则，落地前请复核）
- **范围**：`www.autodl.com/docs` 容器实例（含「容器实例 Pro」「弹性部署」的**对照**）、计费、端口、数据保留、API。**不含** autodl.art / 镜像社区上架规则（另一个任务负责）。
- **写法约定**
  - 「**官方**」= 官方文档明写，后附链接。
  - 「**未找到官方说明**」= 我把 `docs` 全站 104 个页面抓下来全文检索过，没有找到该口径。
  - 「**推算（依据…）**」= 我的推导，不是官方口径。
- 全站页面清单来自 `https://www.autodl.com/docs/sitemap.xml`（共 104 页），正文抽取后对关键词做过全文检索，用于回答「文档里到底有没有写」。

---

## 0. 结论速览（10 条）

| # | 硬约束 | 数字 | 对本项目的含义 |
|---|---|---|---|
| 1 | 自定义镜像**只能**由「关机 → 保存镜像」把**系统盘**整体打包产生，**不能导入外部 Docker 镜像** | — | 无法用 Dockerfile/CI 构建镜像；必须在实例里装好 DSH + ComfyUI + 依赖，再保存系统盘 |
| 2 | 普通容器实例**系统盘固定 30GB、不支持扩容**；Pro 才可扩到 500GB | 30GB / 500GB | 权重（数十 GB）**不能进系统盘**，也就**不能进镜像**（镜像=系统盘） |
| 3 | 数据盘默认免费 **50GB**，可付费扩容 | 0.0066 元/日/GB（会员价） | 权重放 `/root/autodl-tmp`；但不进镜像 ⇒ 每个新实例都要重新下载/拷贝 |
| 4 | 镜像计费：**30GB 以内免费**，超出 0.01 元/GB/日；**最多 20 个镜像** | 0.01 元/GB/日 | 一个 ~10GB 的「环境镜像」免费；把权重打进镜像既装不下也不划算 |
| 5 | 实例**无独立公网 IP**，只有 **6006 / 6008** 两个端口被映射到公网；映射是**实例级自带**，无需申请 | 2 个端口 | ComfyUI(8188) 和 DSH Web(3080) 必须做反向代理到 6006，或走 SSH 隧道 |
| 6 | **6006/6008 只需实名认证**（"企业认证"是开放 6006/6008 之外的任意端口才要）；但协议限定「**仅科研用途、仅本人使用、不得转发链接**」 | — | 这条路线只能自用/pilot，不能当公共 SaaS 托管；多人共用需企业认证/另议 |
| 7 | 普通容器实例**没有官方「开机自启」机制**：systemd/rc.local/supervisor/`.bashrc` 四路都不成立；API 也没有 `start_command` | — | 必须自带「幂等启动脚本 + 开机后先跑它」；Pro API 的 `start_command` / 弹性部署 `cmd` 才是官方自启钩子 |
| 8 | 关机保数据，但**连续关机 15 天释放**（Pro 60 天）；主机下架也会释放 | 15 天 | 权重不能当「唯一副本」放实例里；镜像必须能重建环境，权重走外部仓库/网盘 |
| 9 | **无卡模式**：0.5 核 / 2GB 内存 / 无 GPU，**0.1 元/小时**，同账号同时只能 1 个 | 0.1 元/时 | 下权重/改镜像可以不开 GPU；但 2GB 内存跑不了 ComfyUI 采样 |
| 10 | API 分三套且能力差异极大：通用 API 几乎为空壳、**普通容器实例无管理 API**、Pro/弹性部署才有 | — | 「API 一键拉起 ComfyUI 实例」只能走 Pro API（`/api/v1/dev/instance/pro/*`） |

---

## 1. 镜像：怎么产生、存在哪、多大、收费、能不能公开

### 1.1 产生方式：只有一条路——保存系统盘

| 事实 | 数值/口径 | 对本项目的含义 | 来源 |
|---|---|---|---|
| 支持把实例**系统盘**（整个 `/`，数据盘除外）保存为镜像 | 保存整个系统盘 | 镜像 = 环境（含 `/root/miniconda3`、apt 包、代码），不含权重（权重若放数据盘） | [save_image](https://www.autodl.com/docs/save_image/)、[image](https://www.autodl.com/docs/image/) |
| 保存镜像必须先**关机**，入口在「更多操作 → 保存镜像」 | — | 保存是一次停机操作，不能热保存 | [image](https://www.autodl.com/docs/image/) |
| **当前 AutoDL 不支持导入自定义镜像** | 明确写「当前AutoDL不支持导入自定义镜像」 | 不能在本地/CI 用 Dockerfile 构建后 push 上来；一切靠实例内配置 | [image](https://www.autodl.com/docs/image/) |
| 弹性部署 API 同样写「镜像为在AutoDL中创建并保存的自定义镜像…暂不支持从外部导入镜像」 | 同上 | 交叉印证第 3 条不是笔误 | [esd_api_doc](https://www.autodl.com/docs/esd_api_doc/) |
| 容器实例内**不支持使用 Docker**（需 docker 要联系客服租裸金属） | — | 镜像里不能带 docker-in-docker；ComfyUI 只能裸装或 conda/pip | [env](https://www.autodl.com/docs/env/) |
| 加载镜像：租新实例或「更换镜像」时选自己保存的镜像，恢复系统盘全部内容 | — | 这是唯一的「复现环境」手段 | [image](https://www.autodl.com/docs/image/) |
| **数据盘不能保存进镜像** | `不能保存至镜像中` | 权重放数据盘 = 不进镜像；放系统盘 = 进镜像但 30GB 装不下 | [env](https://www.autodl.com/docs/env/) |

### 1.2 体积上限

| 事实 | 数值 | 含义 | 来源 |
|---|---|---|---|
| 普通容器实例系统盘 | **30GB，不支持扩容**（Pro 对照表原文：「系统盘不支持扩容」） | 镜像内容 ≤ 系统盘使用量 ⇒ ≈30GB 上限 | [instance_pro](https://www.autodl.com/docs/instance_pro/) 对照表；[env](https://www.autodl.com/docs/env/) |
| 容器实例 Pro 系统盘 | 默认 30GB，**最大扩到 500GB**（付费、不支持缩容） | 若走 Pro 路线，镜像理论上可到数百 GB，但按 0.01 元/GB/日计费 | [instance_pro_data](https://www.autodl.com/docs/instance_pro_data/)、[instance_pro_api](https://www.autodl.com/docs/instance_pro_api/)（`expand_system_disk_by_gb` 取值 0–500） |
| **单个镜像的体积上限** | **未找到官方说明** | 文档只给「系统盘 30GB」与「镜像数量 20 个」「按总容量计费」，没有单镜像 size cap | 全站检索无果 |
| 系统盘 30GB 是「毛容量」，基础镜像 + conda 已占相当部分 | 具体剩余需实例内 `source ~/.bashrc` / `df -h` 实测（官方给的查看方式见 qa1） | 实际能留给自装环境的空间明显小于 30GB | [qa1](https://www.autodl.com/docs/qa1/) |

> **推算（依据 1.1 与 1.2）**：镜像体积 ≈ 系统盘已用量，上限 ≈ 30GB（普通实例）。因此「DSH + ComfyUI + 依赖 + 权重」全打进一个镜像在普通容器实例上**不可能**——权重必须外置。

### 1.3 存放位置与跨地区

| 事实 | 数值/口径 | 含义 | 来源 |
|---|---|---|---|
| 保存后出现在控制台「**镜像**」菜单（账号私有镜像列表） | — | 归属账号，不是公开市场 | [image](https://www.autodl.com/docs/image/) |
| 私有镜像**跨地区首次创建实例会从公网传输，较慢**，创建中状态不计费 | 无具体耗时数字 | 北方/西北/内蒙/佛山/重庆/扬州多地区部署时，每个地区首次拉取都要等 | [migrate_instance](https://www.autodl.com/docs/migrate_instance/) |
| 官方小技巧：创建时设「定时关机」（当前时间+3 分钟）避免创建完就计费 | 3 分钟 | 首次跨区建实例可照做 | [migrate_instance](https://www.autodl.com/docs/migrate_instance/) |
| 镜像列表 API 能查 `image_uuid` / `status` / `image_size`（字节） | — | 自检脚本可据此判断镜像是否 `finished` 与体积 | [instance_pro_api](https://www.autodl.com/docs/instance_pro_api/)、[esd_api_doc](https://www.autodl.com/docs/esd_api_doc/) |

### 1.4 收费

| 事实 | 数值 | 来源 |
|---|---|---|
| 可保存镜像数量 | 默认 **20 个**，更多需联系客服 | [price](https://www.autodl.com/docs/price/#_1) |
| 计费方式 | 按**所有镜像总容量**计费，与数量无关 | [price](https://www.autodl.com/docs/price/) |
| 免费额度 | **30GB 以下免费** | [price](https://www.autodl.com/docs/price/) |
| 单价 | **￥0.01/GB/日**，按当日自然日最大容量结算，次日凌晨扣费；超出免费额最低 0.01 元 | [price](https://www.autodl.com/docs/price/) |
| 官方举例 | 当日 50GB ⇒ (50-30)×0.01 = **0.2 元/日** | [price](https://www.autodl.com/docs/price/) |
| 欠费处理 | 欠费超 50 元平台保留删数据的权利（会谨慎）；连续 3 个月未登录也是触发条件之一 | [price](https://www.autodl.com/docs/price/) |

> **含义**：一个 ~10GB 的环境镜像**完全免费**；就算多个版本共 30GB 也免费。**真正贵的是把权重往镜像里塞**（30GB 之后每天 0.01 元/GB）。

### 1.5 能否公开上架镜像市场

| 事实 | 口径 | 来源 |
|---|---|---|
| 官方文档提供的「共用」手段只有**共享给指定用户**：保存镜像后 →「共享」→ 填对方用户 ID | 点对点，不是公开 | [image](https://www.autodl.com/docs/image/) |
| 租用页可选「基础镜像 / 社区镜像」，说明平台上**存在**社区镜像 | 存在 | [quick_start](https://www.autodl.com/docs/quick_start/) |
| **用户自助「上架到镜像市场 / 变成社区镜像」的流程** | **未找到官方说明**（`docs` 全站无此入口描述，也没有提审/审核规则） | — |
| 官方明确「更多新上线的镜像请联系客服」 | 说明公共镜像是平台侧维护 | [instance_pro_api](https://www.autodl.com/docs/instance_pro_api/) 附录 |

> **未找到官方说明**：个人把私有镜像公开放到镜像市场自助上架。可确认的公开分享路径只有「共享给指定用户 ID」。镜像社区/上架规则（若存在）在 autodl.art 侧，由另一任务覆盖。

### 1.6 镜像相关 API

| 能力 | 接口 | 适用产品 | 来源 |
|---|---|---|---|
| 保存镜像 | `POST /api/v1/dev/instance/pro/image/save`（body: `instance_uuid` + `image_name`） | **仅 Pro** | [instance_pro_api](https://www.autodl.com/docs/instance_pro_api/) |
| 私有镜像列表 | `POST /api/v1/dev/instance/pro/image/private/list`（Pro）；`POST /api/v1/dev/image/private/list`（弹性部署） | Pro / 弹性部署 | [instance_pro_api](https://www.autodl.com/docs/instance_pro_api/)、[esd_api_doc](https://www.autodl.com/docs/esd_api_doc/) |
| 通用 API 文档里的「保存镜像」小节 | **正文为空**：只有标题，没有请求方法/参数/示例 | 通用 | [common_api](https://www.autodl.com/docs/common_api/) |

> ⚠️ 通用 API 文档的「保存镜像」章节是**空壳**（抓取当日 HTML 里该 `h2` 下无任何内容）。社区流传的普通实例保存镜像接口**未找到官方口径**，不要照抄。

### 1.7 专项核查：系统盘是否可选、镜像是否占配额、单镜像上限、能否跨区（Lead 三问之③）

#### 1.7.1 系统盘 30GB 是「固定」还是「可选」

| 结论 | 原文/依据 | 证据等级 |
|---|---|---|
| **普通容器实例：固定 30GB，不可选、不可扩容** | 官方产品对照表原文：「默认系统盘 **30GB** + 数据盘 50GB，默认容量**免费**，数据盘可付费扩容，**系统盘不支持扩容**」 | **官方**（[instance_pro](https://www.autodl.com/docs/instance_pro/)） |
| 租用页那列「**硬盘 / 可扩容**」指的是**数据盘**，不是系统盘 | 快速开始："如果你需要更大的硬盘用于存放数据，那么请留意「硬盘」这列「可扩容」大小。数据盘的路径请参考文档" | **官方**（[quick_start](https://www.autodl.com/docs/quick_start/)） |
| 系统盘扩容只存在于 **Pro**：默认 30GB，最大 500GB，按日付费（30GB 部分 **￥0.1/日**） | "扩容后…不支持缩容，可间接通过克隆实例完成；实际可用容量会略低于参数容量（例：默认 30G，扩 100G，实际可用 128G 而非 130G）" | **官方**（[instance_pro_data](https://www.autodl.com/docs/instance_pro_data/)、[price](https://www.autodl.com/docs/price/)） |
| qa1 页只教「怎么清系统盘」，**没有**任何扩容入口 | qa1 全文是 `du -sh`、删 conda 缓存、清 Trash | **官方**（[qa1](https://www.autodl.com/docs/qa1/)） |

> **含义（关键）**：普通容器实例上「系统盘 30GB」是**硬天花板**，扩容无门。所以「镜像做大一点把权重塞进去」这条路在本产品线上**根本不存在**（Pro 才有，但 Pro 无数据盘、系统盘是网络存储、且按日计费）。

#### 1.7.2 保存的镜像是否占配额 / 是否收费 / 有没有数量上限

| 问题 | 官方口径 | 来源 |
|---|---|---|
| 占不占配额 | 镜像**单独计费**，不计入数据盘/文件存储配额；数量上限与容量分别管 | [price](https://www.autodl.com/docs/price/) |
| 收费吗 | **收费，但有免费额度**：按**所有镜像总容量**计费，**30GB 以下免费**，超出 **￥0.01/GB/日**，按当日最大容量次日凌晨结算，超出额最低 0.01 元（官方例：50GB ⇒ 0.2 元/日） | [price](https://www.autodl.com/docs/price/) |
| 数量上限 | **默认 20 个**，更多需联系客服；计费与数量无关，只看总容量 | [price](https://www.autodl.com/docs/price/) |
| 欠费 | 欠费 >50 元或连续 3 个月未登录，平台保留删数据的权利 | [price](https://www.autodl.com/docs/price/) |

> **含义**：一个 ~10GB 的环境镜像 == **完全免费**；多个版本合计只要 ≤30GB 也免费。40GB 的权重若硬塞进镜像，光镜像存储就 **约 0.1 元/日**（还装不下，见 1.7.1）。

#### 1.7.3 单镜像体积上限

- **未找到官方说明**。官方只有「系统盘 30GB」与「镜像按总容量计费、30GB 免费」两条，**没有任何「单个镜像最大 N GB」的数字**，也没有「保存镜像失败」的体积阈值文档。
- **推算（依据 1.7.1）**：单镜像体积 ≈ 系统盘实际已用量 ⇒ 普通实例上**天花板 ≈30GB**；Pro 上随系统盘扩容上限（500GB）。
- 第三方二手摘要也是这个口径（"系统盘约 30GB；关机保留；可进镜像 / 数据盘 50GB 起可扩容；不进镜像"）。[ImChong/Robotics_Notebooks · autodl.md](https://github.com/ImChong/Robotics_Notebooks/blob/2033b31ece49e9604eca71ae9f3e4d09c15d8a27/sources/sites/autodl.md)（**非官方**，仅作旁证）
- 落地时要**实测一次**：装好环境 `df -h /` 看已用量 → 保存镜像 → 在「镜像」列表看 `image_size`（Pro API 会返回字节数）→ 对比两者，得出本团队环境的真实压缩比。

#### 1.7.4 镜像能否跨地区使用

| 结论 | 依据 | 来源 |
|---|---|---|
| **可以**。跨地区迁移系统盘的官方推荐做法就是「保存镜像 → 在新地区用『我的镜像』创建实例」 | 原文："无论是同地区还是跨地区迁移，迁移系统盘均推荐使用**保存镜像**功能。保存镜像后，可在新地区选择[我的镜像]创建新实例" | [migrate_instance](https://www.autodl.com/docs/migrate_instance/) |
| 代价：**新地区首次创建实例会从公网传输镜像，比较耗时**（创建中状态**不计费**） | 官方给的小技巧：设「定时关机」= 当前时间+3 分钟，创建完自动关机省钱 | [migrate_instance](https://www.autodl.com/docs/migrate_instance/) |
| 跨**账号**也可：镜像「共享」给目标账号 + 数据盘另搬 | 「系统盘保存成私有镜像后分享给目标账号」 | [migrate_instance](https://www.autodl.com/docs/migrate_instance/) |
| 镜像**归属地区**、需按地区拉取缓存 | 弹性部署实践："每次更新后有一个重新缓存镜像到每台主机的过程，因此会影响第一次启动容器的时间" | [elastic_deploy_practice](https://www.autodl.com/docs/elastic_deploy_practice/) |

> **含义**：镜像**可以**做成"一次构建、多地区复用的环境基线"；但**权重不能跟着镜像走**（体积），且**每进一个新地区首次开机都要等一次全量拉取**。这决定"预热"策略必须按地区做。

---

## 2. 磁盘：四类挂载点与容量

| 名称 | 路径 | 容量/计费 | 性能/可靠性 | 关键约束 | 来源 |
|---|---|---|---|---|---|
| 系统盘 | `/`（除下列特殊路径外全是系统盘） | **30GB**，容器实例免费且**不支持扩容**；Pro 30→500GB 付费 | 本地盘，快；**无冗余副本** | 关机不丢；随迁移/保存镜像带走；重置系统会被清空 | [env](https://www.autodl.com/docs/env/)、[instance_pro](https://www.autodl.com/docs/instance_pro/) |
| 数据盘 | `/root/autodl-tmp` | 默认**免费 50GB**，可扩可缩；超出部分 **0.0066 元/日/GB**（会员价，以网站为准），按**当日最大容量**计费，**关机也计费** | 本地盘（多为 NVMe），快；**无冗余** | 关机不丢；**不能进镜像**；重置系统/换镜像**不受影响** | [local_disk](https://www.autodl.com/docs/local_disk/)、[env](https://www.autodl.com/docs/env/) |
| 文件存储 | `/root/autodl-fs` | 免费 **20GB**，超出 **0.01 元/GB/日**；单用户默认总容量 **200GB**；**inode 上限 20 万** | 网络盘，IO 一般；**多副本、可靠性高**；同地区多实例共享；**不受实例释放影响** | 需要先在控制台「文件存储」初始化该地区；已开机实例需重启才挂载；连续 3 个月未登录或欠费 50 元会清空 | [fs](https://www.autodl.com/docs/fs/) |
| 公共数据 | `/root/autodl-pub` | 只读 | 网络盘，慢 | 只读，不能写 | [env](https://www.autodl.com/docs/env/) |
| 公网网盘 | AutoPanel（落在 `/root/autodl-tmp`） | 免费 20GB，扩容 **0.30 元/GB/月** | 上传下载一般 **5~20MB/s**（与网盘会员/权益包有关） | 支持阿里云盘/夸克/百度/OSS(S3 兼容)；>10GB 文件要先算 Hash，无卡模式下更慢 | [netdisk](https://www.autodl.com/docs/netdisk/)、[price](https://www.autodl.com/docs/price/) |

补充事实：
- 系统盘与数据盘**一般为本地 SSD**，少量为云盘；**无冗余副本**，官方明示「不提供可靠性承诺与服务」，要求自行备份到文件存储或本地。[env](https://www.autodl.com/docs/env/)
- 本地磁盘故障的赔偿口径：造成实例数据全部损坏丢失时，**赔偿该实例历史消费的所有费用**（代金券形式）。[maintenance](https://www.autodl.com/docs/maintenance/)
- 数据盘扩容入口在租用页选「可扩容」的主机，租用后也可扩/缩容。[local_disk](https://www.autodl.com/docs/local_disk/)
- ⚠️ **`/root/autodl-nas` 出现在 qa1 的「不占系统盘的特殊文件夹」列表里，但 env 的目录表没有它**——以 env 表为准，nas 属历史/专用 NFS 场景（`common_api` 有切换专用 NFS 的接口）。[qa1](https://www.autodl.com/docs/qa1/)、[common_api](https://www.autodl.com/docs/common_api/)

---

## 3. 实例生命周期：关机 / 释放 / 升降配置 / 重置系统 / 迁移

### 3.1 一张表看清「什么保留、什么丢」

| 操作 | 系统盘 `/` | 数据盘 `/root/autodl-tmp` | 文件存储 `/root/autodl-fs` | 网盘 | GPU 计费 | 来源 |
|---|---|---|---|---|---|---|
| **关机** | 保留 | 保留 | 保留 | 保留 | **停止**（按量）；包年包月**照计** | [instance_data](https://www.autodl.com/docs/instance_data/)、[price](https://www.autodl.com/docs/price/) |
| **无卡模式开机** | 保留 | 保留 | 保留 | 保留 | 按 0.1 元/时计，GPU 释放 | [save_money](https://www.autodl.com/docs/save_money/) |
| **释放** | **清空，不可恢复** | **清空** | 不受影响 | 保留 | 终止 | [instance_data](https://www.autodl.com/docs/instance_data/)、[fs](https://www.autodl.com/docs/fs/) |
| **连续关机 15 天** | 自动释放 → 清空 | 清空 | 不受影响 | 保留 | 终止 | [instance_data](https://www.autodl.com/docs/instance_data/) |
| **主机下架**（租期到期） | 实例一并释放 → 清空 | 清空 | 不受影响 | 保留 | 终止 | [instance_data](https://www.autodl.com/docs/instance_data/) |
| **重置系统** | **清空，回到镜像初始状态** | **不受影响** | 不受影响 | 不受影响 | 不变 | [reset_instance](https://www.autodl.com/docs/reset_instance/)、[instance_data](https://www.autodl.com/docs/instance_data/) |
| **更换镜像** | **清空** | **不受影响** | 不受影响 | 不受影响 | 不变 | [image](https://www.autodl.com/docs/image/) |
| **升降配置** | 保留（推算，见下） | 保留（推算） | 不受影响 | 保留 | 按新配置重新计价 | [update_config](https://www.autodl.com/docs/update_config/) |

关键补充：
- 「实例在数据在」：开关机以及包年包月到期**都不影响数据**；唯一的问题是**释放周期**。[instance_data](https://www.autodl.com/docs/instance_data/)
- **重置系统 ≠ 清空一切**：如果用的是自定义镜像，重置后回到**该镜像保存时**的状态，所以系统盘仍然占着空间。[reset_instance](https://www.autodl.com/docs/reset_instance/)
- 已释放的实例**数据找不回**（官方 FAQ 明确）。[qa](https://www.autodl.com/docs/qa/)
- 包年包月到期后实例**关停但数据不受影响**，可开「到期转按量计费」。[price](https://www.autodl.com/docs/price/)

### 3.2 升降配置的数据影响

- 官方只写：**按量计费**实例、**先关机**、在「更多」里改 **GPU 数量**，CPU/内存按倍数联动；包年包月要先转按量才能升降。[update_config](https://www.autodl.com/docs/update_config/)
- 官方**没有明说**升降配置是否会迁移主机/是否保留数据盘子目录。文档里的「升级小技巧」是让你先看**当前主机**的空闲 GPU 够不够，不够则「迁移到其他满足需求的主机」——说明升降配置**在原主机上完成**。
- **推算（依据上一条）**：升降配置 = 同一实例、同一主机、只改 GPU/CPU/内存配额 ⇒ 系统盘与数据盘数据保留。**落地前建议实测一次**（小数据打标记，升降后核对）。

### 3.3 迁移

| 目标 | 做法 | 速度/成本 | 来源 |
|---|---|---|---|
| 同地区迁移系统盘 | ① 克隆实例（以当前系统盘为模板创建新实例）② 保存镜像 → 目标实例更换镜像 ③ 跨实例拷贝数据 →「拷贝系统盘」 | 快 | [migrate_instance_2](https://www.autodl.com/docs/migrate_instance_2/) |
| 同地区迁移数据盘 | 克隆实例时勾选「同时拷贝数据盘」；或「更多 → 跨实例拷贝数据 → 拷贝数据盘」（源路径填 `*` 即整盘） | **约 100MB/s+**，小文件也做了优化 | [migrate_instance](https://www.autodl.com/docs/migrate_instance/) |
| 跨地区迁移系统盘 | **必须**保存镜像 → 在新地区用「我的镜像」创建实例 | 首次要从公网传输，慢；创建中不计费 | [migrate_instance](https://www.autodl.com/docs/migrate_instance/) |
| 跨地区迁移数据盘 | 源实例 `scp -rP <port>` 到目标；或 `tar cf - * \| ssh ...`；或网盘中转 | **约 10MB/s**，小文件多时**再慢数倍** | [migrate_instance](https://www.autodl.com/docs/migrate_instance/) |
| 跨账号 | 镜像「共享」给目标账号 + 数据盘按跨地区方法搬 | — | [migrate_instance](https://www.autodl.com/docs/migrate_instance/) |

> **含义**：权重（数十 GB）跨地区搬一次按 10MB/s 算，30GB ≈ 50 分钟；同地区跨实例拷贝 100MB/s+ 则 ≈5 分钟。**把权重放在「同地区文件存储/网盘」比放实例数据盘更抗迁移**。

---

## 4. 对外可访问的端口与 Web UI 暴露

### 4.1 事实

| 事实 | 数值/口径 | 对本项目的含义 | 来源 |
|---|---|---|---|
| 实例**无独立公网 IP** | 明确 | 不能直接 `公网IP:8188` | [port](https://www.autodl.com/docs/port/)、[network](https://www.autodl.com/docs/network/) |
| 每个实例固定把容器内 **6006** 与 **6008** 两个端口映射到公网 | **2 个**（6008 是 2025-07-24 新增，见弹性部署更新日志「支持映射2个端口至公网，除了以前支持的6006端口还增加了6008端口」） | ComfyUI(8188) / DSH Web(3080) 都得转成 6006/6008，或在同一个端口上做路由 | [port](https://www.autodl.com/docs/port/)、[elastic_deploy_update_log](https://www.autodl.com/docs/elastic_deploy_update_log/) |
| 映射地址在「**自定义服务**」入口复制，形如 `https://u39-b3fb-39a640fd.nmb2.seetacloud.com:8443` | 域名+端口 | 地址随实例变化，脚本里不要硬编码 | [port](https://www.autodl.com/docs/port/) |
| 协议可选 **TCP 或 HTTP** | — | gRPC/WebSocket 场景选 TCP 或确认 HTTP 代理支持升级 | [port](https://www.autodl.com/docs/port/) |
| **开放任意端口需要「企业认证」**（6006/6008 之外）；个人用户用 SSH 隧道代理任意端口 | — | 个人账号 = 6006/6008 + SSH 隧道两条路（**6006/6008 本身只需实名**，见 4.3） | [port](https://www.autodl.com/docs/port/) |
| 自定义服务**需实名认证**（不需要企业认证） | — | 未实名 = 连 6006 都用不了 | [service_agreement](https://www.autodl.com/docs/service_agreement/) |
| ⚠️ `proxy_in_instance` 文档写「自定义服务仅支持暴露**一个**端口」，与 `port` 文档（6006+6008 两个）**口径不一致** | 1 vs 2 | 保守设计：**只依赖一个端口（6006）做反向代理**，6008 当备份 | [proxy_in_instance](https://www.autodl.com/docs/proxy_in_instance/) vs [port](https://www.autodl.com/docs/port/) |
| 多个容器内服务要暴露时，官方给的方案是：**在 6006 上跑一个路由转发程序**，按 `route_path` 转发到 127.0.0.1 的多个端口 | 官方提供 `proxy_in_instance` 二进制 + `config.yaml`（`proxies: [{host_and_port, route_path}]`） | 正好适配「ComfyUI + DSH Web 两个服务」 | [proxy_in_instance](https://www.autodl.com/docs/proxy_in_instance/) |
| SSH 隧道 | `ssh -CNg -L 6006:127.0.0.1:6006 root@<host> -p <port>`；反向 `-R` | 不需要实名/企业认证的兜底通道 | [ssh_proxy](https://www.autodl.com/docs/ssh_proxy/) |
| SSH 登录 | 形如 `ssh -p 10309 root@connect.nmb1.seetacloud.com`，**root 用户**，密码登录；支持在「设置密钥登录」配公钥实现免密 | root | [ssh](https://www.autodl.com/docs/ssh/) |
| 实例 P 口外还有 JupyterLab 的独立域名入口（与 6006/6008 分开） | Pro `snapshot` 返回 `jupyter_domain` / `service_6006_domain` / `service_6008_domain` | 三个对外入口：JupyterLab、6006、6008 | [instance_pro_api](https://www.autodl.com/docs/instance_pro_api/) |

### 4.2 ⚠️ 合规红线（这条会直接影响产品形态）

《实例自定义服务补充协议》原文要点：

- 自定义服务功能**仅能用于科研目的**；
- **「仅由甲方独自使用，不向任何第三方转发自定义服务链接」**；
- 使用前**必须实名认证**；
- 禁止挖矿、密码破解、AI 生成违法内容、跨境经营等；
- 乙方会**检测对外暴露内容**，发现违规**立即封号并停止服务**；
- 一开启即为「互联网上的开放服务」，任何人和程序都可能访问到。[service_agreement](https://www.autodl.com/docs/service_agreement/)

> **含义**：把 ComfyUI/DSH Web 暴露成「客户直接点的网址」在个人账号下是**违反协议**的（不得转发链接、仅科研）。要么只做本人/内部 pilot（走 SSH 隧道或自用 6006），要么走企业认证 + 与平台/客服确认商业用法。**这是方案里必须显式写的一条**。

### 4.3 专项核查：6006/6008 到底要不要企业认证？地址稳不稳？能跑 WebSocket 吗？

#### 4.3.1 「企业认证」管的是「任意端口」，不是 6006/6008

三份官方文本可以互相钉死：

| 文本 | 原文关键句 | 推出的口径 |
|---|---|---|
| [port](https://www.autodl.com/docs/port/) | "**开放端口**需要进行企业认证…由于实例无独立公网 IP，因此**不能开放任意端口**。但是 AutoDL 为每个实例的 6006 和 6008 端口都映射了一个可公网访问的地址" | 企业认证 = 开放**6006/6008 之外**的端口（"开放端口"功能）；6006/6008 是**每个实例自带**的映射 |
| [service_agreement](https://www.autodl.com/docs/service_agreement/) §2(2) | "甲方通过**实名认证**，方可使用乙方提供的**自定义服务**功能"（该协议第一条把"自定义服务"定义为"在其实例内的 6006、6008 等端口上建立…服务"） | **自定义服务（=6006/6008）= 实名认证即可**，不要求企业认证 |
| [visdom](https://www.autodl.com/docs/visdom/) | 「**自定义服务方法**：开机实例，找到「自定义服务」入口…我们只需将 Visdom 启动在 6006 端口即可从「自定义服务」入口访问」 | 面向所有用户的常规用法，通篇没提企业认证 |

**结论：个人账号完成实名认证后，把服务监听在 6006（或 6008）就能从「自定义服务」拿到的公网地址访问；「企业认证」是开放 6006/6008 以外任意端口才需要。**（证据等级：**官方**，三份文本交叉一致。）

⚠️ 但仍受 4.2 的协议约束：**仅科研、仅本人使用、不得转发链接**——"能用"不等于"能拿去对外提供服务"。

#### 4.3.2 映射何时生效

- 官方口径是「AutoDL 为**每个实例**的 6006 和 6008 端口都映射了一个可公网访问的地址」——映射是**实例级**的，不是你要"申请/添加"的。地址在「自定义服务」入口复制。[port](https://www.autodl.com/docs/port/)
- **推算（依据上一条 + Pro `snapshot` 恒返回 `service_6006_domain`/`service_6008_domain`）**：实例处于运行状态时映射即生效，**无需任何控制台配置动作**；实例关机时自然不可达。
- 注意：**端口映射 ≠ 地址固定**（见下条）。

#### 4.3.3 地址是否固定

- **未找到官方说明**。官方只给了地址样例（`https://u39-b3fb-39a640fd.nmb2.seetacloud.com:8443`）与"点击复制可以获取"，**没有承诺它跨开关机/跨迁移不变**。
- 能确认的是：地址**与实例绑定**（Pro `snapshot` 每次按 `instance_uuid` 返回该实例自己的 `service_6006_domain`），所以**重建实例一定变**；同一实例**关机再开机是否变**，官方没写。
- **工程结论（不依赖未确认信息）**：把 6006/6008 地址当**易失配置**——
  - 人工场景：每次开机从控制台复制；
  - 自动化（Pro）：每次 `power_on` 后调 `snapshot` 重新取 `service_6006_domain`，**不要硬编码进配置文件/前端**；
  - 稳定性要求高时，客户端改用 **SSH 隧道**（地址只是 host:port，从 ssh 指令取，天然每次现取）。

#### 4.3.4 协议与 WebSocket（ComfyUI 的 `/ws` 能不能用）

| 事实 | 内容 | 来源 |
|---|---|---|
| 官方可选协议 | 映射协议**支持 TCP 或 HTTP，可自行选择** | [port](https://www.autodl.com/docs/port/) |
| 弹性部署可分别在 API 里设 | `service_6006_port_protocol` / `service_6008_port_protocol`，取值 `http`/`tcp`，**默认 http** | [esd_api_doc](https://www.autodl.com/docs/esd_api_doc/) |
| ComfyUI `/ws` 是否能穿过 HTTP 映射 | **未找到官方说明**（官方从未提 WebSocket） | — |
| 社区是否报告过 6006 上 ComfyUI 队列不刷新/`Reconnecting…` | 检索到的都是 ComfyUI 自身的通用 WS 问题（如 [Comfy-Org/ComfyUI#15240](https://github.com/Comfy-Org/ComfyUI/issues/15240)、[Numonic: ComfyUI stuck on Reconnecting](https://www.numonic.ai/integrations/comfyui-errors/reconnecting-websocket)），**没有找到"AutoDL 6006 不支持 WS"的确证或反证** | — |

**工程结论（含兜底顺序）：**
1. 先按默认（HTTP 映射 + 6006）实测 ComfyUI `/ws`；能连就用最简架构。
2. 不通时按顺序兜底：
   - 把自建反代（`proxy_in_instance` / Nginx）放在 6006，转发到 8188 时**透传** `Upgrade` / `Connection: Upgrade` 头（反代层自己支持 WS 升级即可绕开映射层对 WS 的处理方式）；
   - 或换 **SSH 隧道**：`ssh -CNg -L 6006:127.0.0.1:6006 …` 是纯 TCP 转发，**WS 一定可用**（确定性兜底），代价是每人每条隧道；
   - 或改用**轮询** `/history` + `/queue` 取结果（ComfyUI 的 HTTP API 完整，只有推送走 WS），牺牲实时进度。
3. ⚠️ 不要假设「TCP 映射一定更好」：官方只在弹性部署 API 暴露了协议选择字段，**容器实例（网页版）的 6006 能否切 TCP 未找到官方说明**。

---

## 5. 开机自启（能不能让 ComfyUI + Node 服务随实例起来）

### 5.1 结论先行（Lead 三问的答案）

| 问题 | 结论 | 证据等级 |
|---|---|---|
| ① 容器内能否用 `systemd` / `/etc/rc.local` / `supervisor` / `.bashrc` 在**实例开机时**自动拉起进程 | **四条路都不成立**（分别：无 PID1 init、无 init 调用者、自身仍需被拉起、`.bashrc` 只在登录/开终端时执行）。AutoDL 实例开机后，平台只做一件事：按镜像自带的 entrypoint 起 JupyterLab 等平台进程，**不执行任何用户脚本** | **推算**（依据：官方「容器实例是 Docker Container」+ 全站无自启文档 + 私有云才有该能力）；验证命令见 5.7 |
| ② JupyterLab 是否随实例开机自动起；能否借它的启动钩子拉起我们的服务 | **JupyterLab 是平台常驻进程，随实例开机即起**（有官方侧面证据）。借它拉起服务**技术上可行**（jupyter_server 扩展），但**AutoDL 是否读取我们的 jupyter 配置：未找到官方说明**，必须实测 | JupyterLab 常驻 = **官方侧面证据**；借钩子拉起 = **推算 + 待实测** |
| ③ 市场/社区的 ComfyUI 镜像实际怎么做到「开机就能用 webui」 | **它们并没有自启**。找到的同类镜像（MiniMax H3 + ComfyUI，与本项目同一模型）的使用说明写的是「租机加载镜像后**手动执行** `bash /root/start.sh`」。`/etc/rc.local`、systemd 之类都不可靠 | **社区证据**（GitHub 镜像 README） |

> 一句话：**普通容器实例没有「开机自启」这一层**，方案必须自带「一键启动脚本 + 开机后第一件事执行它」。想要真正的自启，只有两条官方路径：容器实例 **Pro API 的 `start_command`**、或**弹性部署**的 `cmd`（见 5.3）。

### 5.2 官方文档里「没有」的东西

- 官方「守护进程」文档解决的是**SSH 断连**，不是**开机自启**。它给的三种方式是：`screen`、`tmux`（需 `apt-get install tmux`）、**JupyterLab 终端**；并建议日志重定向 `> train.log 2>&1`。[daemon](https://www.autodl.com/docs/daemon/)
- **普通容器实例（www 控制台租的那种）**：我把 `docs` 全站 104 页抓下来对 `开机自启 / 自启动 / systemd / rc.local / supervisor / 启动脚本 / 开机后` 做了全文检索，**除 Pro API 的 `start_command` 与弹性部署的 `cmd` 外没有任何入口** ⇒「**未找到官方说明**」支持开机自启。
- **对比证据（最强）**：AutoDL **私有云**（`private.autodl.com`）的管理员后台有 `容器创建完成后执行脚本`、`容器每次开机后执行脚本` 两个配置项 —— 说明这个能力**平台有**，但**公有云（www.autodl.com）用户侧没开放**。[private/practice_6](https://private.autodl.com/docs/practice_6/)
- **反证**：如果镜像能自启，官方「守护进程」文档就不必教用户手工 `screen`/打开 JupyterLab 终端跑长任务。[daemon](https://www.autodl.com/docs/daemon/)

### 5.3 官方「有」的钩子（两条，都不是普通实例）

| 路径 | 钩子 | 行为细节 | 来源 |
|---|---|---|---|
| **容器实例 Pro API** | `start_command`（`pro/create` 与 `pro/power_on` 都支持） | 「实例开机后执行此命令，该命令执行成功与否不影响实例开机运行，不会因命令执行失败而关机」；`power_on` 传的会**覆盖**创建时设置的 | [instance_pro_api](https://www.autodl.com/docs/instance_pro_api/) |
| **弹性部署** | `container_template.cmd` | 「容器在启动后就会立即执行您设置的启动命令，**命令结束容器也会停止并释放**」；后台跑要 `nohup ... &` + `sleep infinity`（否则父进程退出=容器关机） | [elastic_deploy](https://www.autodl.com/docs/elastic_deploy/)、[elastic_deploy_practice](https://www.autodl.com/docs/elastic_deploy_practice/) |

### 5.4 逐项核查：常规自启路线在本平台成不成立

| 机制 | 本平台是否可行 | 依据 | 证据等级 |
|---|---|---|---|
| `systemd` / `systemctl enable` | **不可行**。容器实例是 **Docker 容器**，PID 1 由平台 entrypoint 启动（不会给你 init）；`systemctl` 会报 "System has not been booted with systemd" | 官方只写「容器实例是使用 Docker 技术进行资源划分与隔离的 Container」「容器实例内不支持使用 Docker」，全站未出现 systemd/服务管理说明 | **推算**（可 1 分钟实测，见 5.7 验证清单） |
| `/etc/rc.local` | **不可行**。`rc.local` 要有 init/服务管理器去调用；没有 init 它就是**一个没人执行的普通文件**（但它会随系统盘进镜像、看着像"配置好了"，最容易误判） | 同上；文件本身在系统盘里，保存镜像后会存在 | **推算** |
| `supervisor` / `pm2` / `s6` 等进程守护 | **半可行，但不解决"第一下被谁拉起"**。它们能托管多进程并自动重启（比裸 `nohup` 强），但 `supervisord`/`pm2 resurrect` 本身仍需一个外部触发 | 需自行 `apt/pip` 安装（容器有 root、可 apt；官方依赖安装文档给的就是 root 权限玩法） | **推算**（工具行为） |
| `~/.bashrc`（或 `/etc/profile.d/*.sh`） | **不是自启，是"登录时执行"**；SSH 登录、JupyterLab 开终端都会触发 ⇒ **会重复启动多份**，除非脚本自己做幂等判断（`pgrep -f` 命中就退出） | bash 语义（交互式非登录/登录 shell 分别读 `.bashrc`/`.bash_profile`）；官方 daemon 文档推荐用 JupyterLab 终端跑任务，说明终端 = 登录会话 | **推算（bash 语义）** |
| `cron @reboot` | **不可行**。crond 本身也要被 init 拉起 | 同上 | **推算** |
| 私有云的「容器每次开机后执行脚本」 | 公有云**没有这个开关** | 见 5.2 对比证据 | **官方**（私有云文档） |

### 5.5 JupyterLab 随实例自启 + 「借 Jupyter 钩子拉起服务」可行性

**已确认：JupyterLab 是平台常驻进程，随实例开机即起。**
- Pro `snapshot` 接口对任何 running 实例都返回 `jupyter_token` / `jupyter_domain`，说明 JupyterLab 由平台在开机流程里拉起。[instance_pro_api](https://www.autodl.com/docs/instance_pro_api/)
- 官方 daemon 文档原文：「最简单的方式是通过 jupyterlab 的终端来执行，**只要 jupyterlab 不出现重启（几乎不会）**，jupyterlab 的终端就会一直运行」——即 JupyterLab 自身是常驻的、且用户进程挂在它下面活。[daemon](https://www.autodl.com/docs/daemon/)

**可尝试（但未找到官方说明，必须实测）：用 jupyter_server 扩展在「JupyterLab 启动时」执行我们的启动脚本。**

思路（jupyter_server 官方机制，不是 AutoDL 专有）：
1. 写一个小 Python 包（如 `dshboot`），实现 `_load_jupyter_server_extension(server_app)`，在函数里 `subprocess.Popen(["/root/start.sh"])`；
2. 在 `~/.jupyter/jupyter_server_config.py` 里写 `c.ServerApp.jpserver_extensions = {"dshboot": True}`；
3. 只要 AutoDL 的 JupyterLab 进程读的是这个 HOME 下的配置，下次开机它一起来就会把我们的服务带起来。

**三个前提都必须实测确认，缺一不可：**
- AutoDL 的 JupyterLab 是否读 `~/.jupyter/`（可能用自有 `--config` 或 `JUPYTER_CONFIG_DIR` 覆盖）；
- 是否用 `root` 的 HOME 启动（官方 JupyterLab 工作目录是 `/root`，倾向于是，但**未找到官方说明**）；
- 扩展加载是否被平台白名单限制（**未找到官方说明**）。

⇒ **不要把这条写进方案主路径**，作为「可选的自动化增强」；主路径仍是 5.7 的手动/外部触发。

### 5.6 社区与市场镜像的实际做法（Lead 三问之③）

**找到的最强证据：一个与本项目同模型（MiniMax H3）的 AutoDL 镜像，明确要求手动执行启动脚本。**

| 事实 | 内容 | 来源 |
|---|---|---|
| 镜像 | ComfyUI 0.31.0 + PyTorch 2.8.0 + Python 3.12 + Ubuntu 22.04 + CUDA 12.8，含官方 MiniMax H3 原生支持 | [Rwmankai/AutoDLUseMINIMAXH3](https://github.com/Rwmankai/AutoDLUseMINIMAXH3)（README） |
| 「使用方式（租机加载本镜像后只需 3 步）」 | ① `bash /root/download_h3_models.sh`（自动下 H3 量化模型**约 40G 起步** + 插件 + 工作流）② `bash /root/start.sh` ③ 浏览器访问（SSH 隧道或 AutoDL 自定义服务） | 同上 |
| `/root/start.sh` 做了什么 | 修 torchaudio 兼容 → 查模型完整性 → **显存 <40G 自动低显存模式** → 已装 SageAttention 则启用 → **6006/6008 端口自适应** → 后台启动 + 自检；看到 "✔ 6006 就绪" 即成功 | 同上 |
| 模型放哪 | **模型目录软链到数据盘，模型不占系统盘**（与本报 1.2 的 30GB 推论完全一致） | 同上 |
| 是否开机自启 | **没有**。README 通篇是「用户手动跑脚本」，没有任何 rc.local/systemd/自启描述 | 同上 |

**其它旁证与「未找到」：**
- 官方 daemon 文档只教 `screen`/`tmux`/JupyterLab 终端 ⇒ 反证没有自启机制。[daemon](https://www.autodl.com/docs/daemon/)
- B 站有视频《1分钟开跑MiniMax-H3！AutoDL镜像一键部署ComfyUI即刻开始制作短剧》（[BV1EKug6HEqG](https://www.bilibili.com/video/BV1EKug6HEqG/)）。标题里的「一键部署」指**选镜像 + 租机这一下**，不等于「开机自动起服务」；未逐帧核实视频内容，仅作旁证。
- **「市场镜像开机自动起 WebUI」：未找到**官方或可信社区证据。
- ⚠️ 容易混淆的一点：autodl.art 的「**应用**」形态可以自带入口/启动命令，那是**另一个平台的机制**（由另一任务覆盖），**不能用来说明 www.autodl.com 的容器实例会自动起服务**。

### 5.7 落地写法（本项目：普通容器实例，无钩子）

**推算（依据 5.1/5.2）**：普通实例唯一可靠的做法是「**开机后手动执行一条自举脚本**」，脚本内部把两个服务拉成脱离当前会话的守护进程。可用的写法（均为 POSIX 常规手段，非 AutoDL 专有）：

```bash
# /root/autodl-tmp/stack/up.sh —— 开机后手动跑一次（或放进 JupyterLab 终端）
# 做成幂等：重复执行不会起第二份
set -u
LOG=/root/autodl-tmp/stack/logs
mkdir -p "$LOG"

start() {  # start <名字> <匹配串> <命令...>
  name=$1; pat=$2; shift 2
  if pgrep -f "$pat" >/dev/null 2>&1; then
    echo "[skip] $name 已在运行"; return 0
  fi
  # setsid + nohup：脱离当前会话，SSH/JupyterLab 断了也不死
  nohup setsid "$@" >"$LOG/$name.log" 2>&1 &
  echo "[ok] $name started (pid $!)"
}

# ComfyUI：内部监听 8188（不对公网）
start comfyui "ComfyUI/main.py" \
  /root/miniconda3/bin/python /root/autodl-tmp/ComfyUI/main.py --listen 127.0.0.1 --port 8188

# DSH / Node 服务：内部监听 3080（示例，按实际入口文件改）
start dsh "dsh/server" \
  node /root/autodl-tmp/dsh/server.js --host 127.0.0.1 --port 3080

# 6006 统一入口：/comfy/* -> 8188，/web/* -> 3080（官方 proxy_in_instance + config.yaml）
# 注意：proxy_in_instance 读「当前目录」下的 config.yaml，必须先进目录
start proxy "proxy_in_instance" \
  bash -c 'cd /root/autodl-tmp/stack && exec ./proxy_in_instance'

sleep 3
echo "---- 自检 ----"
curl -fsS -o /dev/null -w 'comfyui 8188: %{http_code}\n' http://127.0.0.1:8188/system_stats || echo 'comfyui 8188: FAIL'
curl -fsS -o /dev/null -w 'dsh 3080:    %{http_code}\n' http://127.0.0.1:3080/ || echo 'dsh 3080: FAIL'
ss -lntp 2>/dev/null | grep -E ':(6006|8188|3080)\b' || true
```

- `nohup setsid` 是让进程脱离 SSH/JupyterLab 会话的关键（`setsid` 让它成为新 session leader，不受 SIGHUP 影响）；`screen`/`tmux` 等价但需要交互式恢复。
- 用 `pgrep -f` 做幂等，之后**即使**把它挂进 `~/.bashrc` 也只会在登录时补起缺失的服务（但仍**不建议**依赖 `.bashrc`：JupyterLab 终端、SSH、`su -` 都会触发，日志会互相覆盖）。
- **不要**指望 `/etc/rc.local`：文件会随系统盘进镜像、看着像已配置，但容器里没有 init 去执行它。
- **落地前必须实测**（这一步不能靠文档推断）：
  ```bash
  ps -p 1 -o comm=            # 预期不是 systemd/init；确认无 PID1 init
  systemctl status 2>&1 | head -2    # 预期报 "System has not been booted with systemd"
  ls -l /etc/rc.local; ls -l /etc/init.d/ 2>/dev/null | head
  jupyter --paths 2>/dev/null; ps -ef | grep -m1 [j]upyter   # 看 JupyterLab 真实启动命令与配置目录
  ```
  然后**关机 → 开机 → 不跑 up.sh 先试一次访问**（应失败），再跑一次 up.sh 复测（应成功）——这一步才真正证明「开机后必须人工执行」。
- 若选 Pro 路线，则把 `start_command` 设为 `cd /root/autodl-tmp/stack && bash up.sh` 即可真正自启（`start_command` 执行失败不影响开机、也不会告警，所以要靠脚本尾部的自检输出 + 日志目录确认；同时要接受 Pro 的系统盘按日计费与网络盘 IO）。
- 若选弹性部署路线，`cmd` 要写成**前台** `bash up.sh && sleep infinity`（官方明确：cmd 结束 = 容器停止并释放）。[elastic_deploy_practice](https://www.autodl.com/docs/elastic_deploy_practice/)
- **交付物清单**（无论哪条路都必须有）：`/root/start.sh`（幂等启动 + 自检）、`/root/download_models.sh`（权重下到数据盘 + 软链）、README 第一行写「开机后先执行 `bash /root/start.sh`」。这三件与本报告 5.6 的同类镜像做法一致。

---

## 6. GPU 卡型、显存、地区、无卡模式

### 6.1 卡型与显存（官方文档列出的型号）

| 型号 | 单卡显存 | 官方备注 | 来源 |
|---|---|---|---|
| Tesla P40 | 24GB | Pascal，老架构 | [gpu](https://www.autodl.com/docs/gpu/) |
| TITAN Xp | 12GB | 入门 | 同上 |
| 1080 Ti | 11GB | 入门 | 同上 |
| 2080 Ti | 11GB | 图灵，混合精度性价比高 | 同上 |
| V100 | 16/32GB | 老一代专业卡 | 同上 |
| 3060 | 12GB | 需 CUDA 11.x | 同上 |
| A4000 | 16GB | 需 CUDA 11.x | 同上 |
| 3080 Ti | 12GB | 需 CUDA 11.x | 同上 |
| A5000 | 24GB | 需 CUDA 11.x | 同上 |
| 3090 | 24GB | 「性价比首选」，需 CUDA 11.x | 同上 |
| A40 | 48GB | 3090 扩显存版 | 同上 |
| A100 SXM4 | 40/80GB | NVLink，多卡加速比高 | 同上 |
| 4090 | 24GB | 「性价比非常高」；多机并行效率低 | 同上 |

**容器实例 Pro 在售规格**（API 附录，含型号与显存，可直接当「现在能租到什么大卡」的依据）：

| 前台显示 | 规格类型 | `gpu_spec_uuid` | 来源 |
|---|---|---|---|
| H800-80G | 通用型 | `h800` | [instance_pro_api](https://www.autodl.com/docs/instance_pro_api/) |
| 4090-48G | 通用型 | `v-48g` | 同上 |
| PRO6000-96G | 性能型 | `pro6000-p` | 同上 |
| 4080(S)-32G | 性能型 | `v-32g-p` | 同上 |
| 3090-48G | 通用型 | `v-48g-350w` | 同上 |
| 5090-32G | 性能型 | `5090-p` | 同上 |
| 4090D | 通用型 | `4090D` | 同上 |

补充：
- **GPU 非共享**，每个实例对 GPU 独占；CPU/内存按 GPU 数量**线性成倍**分配（示例口径：32GB 内存/GPU、8 核/GPU ⇒ 1 卡=8核32G，2 卡=16核64G）。实例内存是**硬上限**，超了进程被 Kill。[gpu](https://www.autodl.com/docs/gpu/)、[price](https://www.autodl.com/docs/price/)
- **H100 未在官方文档的型号表里出现**（检索 `H100` 无命中）⇒ **未找到官方说明**；现役大卡以 Pro 规格表为准（H800-80G / PRO6000-96G / 5090-32G 等）。
- 具体某地区有哪些卡、什么价，**官方一律写「以网站实时价格 / 算力市场显示为准」**，`latest_price` 页最后更新停在 2022 年，不可作为价格依据。[latest_price](https://www.autodl.com/docs/latest_price/)、[price](https://www.autodl.com/docs/price/)

### 6.2 地区（`region_sign`，可做 API 调度）

西北企业区 `westDC2`、西北B区 `westDC3`、北京A区 `beijingDC1`、北京B区 `beijingDC2`、L20专区（原北京C区）`beijingDC4`、V100专区（原华南A区）`beijingDC3`、内蒙A区 `neimengDC1`、佛山区 `foshanDC1`、重庆A区 `chongqingDC1`、3090专区 `yangzhouDC1`、内蒙B区 `neimengDC3` —— 共 11 个。[esd_api_doc](https://www.autodl.com/docs/esd_api_doc/) 附录 1

容器内可通过环境变量拿到地区：`AutoDLDataCenter`（还有 `AutoDLContainerUUID`、`AutoDLDeploymentUUID`）。[esd_api_doc](https://www.autodl.com/docs/esd_api_doc/)

### 6.3 无卡模式（下权重/调环境省钱的关键）

| 事实 | 数值 | 来源 |
|---|---|---|
| 配置 | **0.5 核 CPU + 2GB 内存 + 无 GPU** | [save_money](https://www.autodl.com/docs/save_money/) |
| 价格 | **统一 ￥0.1/小时** | [save_money](https://www.autodl.com/docs/save_money/) |
| 限制 | **同一主账号同时只能有一个无卡模式实例**；无卡模式会**释放 GPU**，之后再正常开机若被他人租走需等待/克隆 | [save_money](https://www.autodl.com/docs/save_money/) |
| 用法 | **先关机**，再用「无卡模式开机」；对前后数据无影响 | [save_money](https://www.autodl.com/docs/save_money/) |
| API | `power_on` 的 `payload` 只接受 `gpu`：**暂不支持 API 以无卡模式开机** | [instance_pro_api](https://www.autodl.com/docs/instance_pro_api/) |
| 自动关机 | 程序后接 `/usr/bin/shutdown`（`;` 或 `&&` 连接），或 Python 里 `os.system("/usr/bin/shutdown")` | [save_money](https://www.autodl.com/docs/save_money/) |
| 无卡模式下的副作用 | 大文件算 Hash 更慢；ComfyUI 采样跑不动（2GB 内存） | [netdisk](https://www.autodl.com/docs/netdisk/) + 推算 |

### 6.4 计费口径（影响「怎么开着不烧钱」）

| 口径 | 内容 | 来源 |
|---|---|---|
| 按量计费 | **开机开始计费、关机结束计费**；费用=时长×单价，精确到秒，最低 0.01 元；**整点扣一次 + 关机扣一次**；计费只看开关机，不看是否在用 GPU | [price](https://www.autodl.com/docs/price/) |
| 按量缺点 | 关机后 **GPU 不预留**，下次开机可能没卡 | [price](https://www.autodl.com/docs/price/) |
| 包年包月 | 预付费、**预留 GPU**、单价更低；租期内**无论开关机都计时**；支持按日/周/月 | [price](https://www.autodl.com/docs/price/) |
| 价格变更 | 按量实例以**开机时**的价格为准，中途调价不影响；重启后才用新价 | [qa](https://www.autodl.com/docs/qa/) |
| 网络 | 同地区**共享带宽 3~10Gbps，上下行相等，不单独计费、不限流量** | [network](https://www.autodl.com/docs/network/) |
| 学术加速 | `source /etc/network_turbo` 走内置代理，覆盖 `github.com` / `githubusercontent.com` / `githubassets.com` / `huggingface.co`；**不承诺稳定性**；用完建议 `unset http_proxy && unset https_proxy` | [network_turbo](https://www.autodl.com/docs/network_turbo/) |

---

## 7. AutoDL API 能力边界

- HOST：`https://api.autodl.com`；鉴权 header：`{"Authorization": "<token>"}`；Token 在 **控制台 → 账号 → 设置 → 开发者 Token**。[common_api](https://www.autodl.com/docs/common_api/)、[instance_pro_api](https://www.autodl.com/docs/instance_pro_api/)

### 7.1 三套 API 对照

| API | 面向产品 | 实际能力 | 来源 |
|---|---|---|---|
| **通用 API**（`common_api`） | 全站 | 只有 ① 查余额 `POST /api/v1/dev/wallet/balance`（`assets`/`accumulate`/`voucher_balance`，单位千分之一元）② 「保存镜像」小节**正文为空** ③ 切换专用 NFS/文件存储 `POST /api/v1/dev/exclusive_nfs/mount` | [common_api](https://www.autodl.com/docs/common_api/) |
| **容器实例 Pro API**（`instance_pro_api`） | **仅容器实例 Pro**（需个人实名或企业认证） | 创建 `POST /api/v1/dev/instance/pro/create`、详情 `GET .../snapshot`、状态 `GET .../status`、列表 `POST .../list`、开机 `POST .../power_on`、关机 `POST .../power_off`、释放 `POST .../release`、保存镜像 `POST .../image/save`、私有镜像列表 `POST .../image/private/list` | [instance_pro_api](https://www.autodl.com/docs/instance_pro_api/) |
| **弹性部署 API**（`esd_api_doc`） | **仅企业用户** | 镜像列表、创建部署（ReplicaSet/Job/Container）、部署列表、容器事件、容器列表、停止某容器、改副本数、停止部署、删除部署、调度黑名单、**GPU 库存查询** `POST /api/v1/dev/machine/region/gpu_stock`、时长包余量 | [esd_api_doc](https://www.autodl.com/docs/esd_api_doc/) |

### 7.2 关键边界

| 边界 | 内容 | 来源 |
|---|---|---|
| **普通容器实例没有管理 API** | 官方对照表直接写：容器实例「是否支持API：**无**」，Pro「有」；Pro 的劣势里也没提这点，但优势写了「有API支持，可自动化创建、管理、销毁实例」 | [instance_pro](https://www.autodl.com/docs/instance_pro/) |
| Pro `create` 只支持**按量计费** | 「默认以按量计费方式创建实例，暂不支持选择其他计费方式创建实例」 | [instance_pro_api](https://www.autodl.com/docs/instance_pro_api/) |
| Pro `create` 的 GPU 数量范围 | `req_gpu_amount` **最小值 1、最大值 4** | [instance_pro_api](https://www.autodl.com/docs/instance_pro_api/) |
| Pro 系统盘扩容范围 | `expand_system_disk_by_gb`：**0–500**（GB） | [instance_pro_api](https://www.autodl.com/docs/instance_pro_api/) |
| Pro 开机不能用无卡模式 | `payload` 只有 `gpu` | [instance_pro_api](https://www.autodl.com/docs/instance_pro_api/) |
| 释放前必须先关机 | 「在释放实例前请先关机实例，否则可能无法释放」 | [instance_pro_api](https://www.autodl.com/docs/instance_pro_api/) |
| `snapshot` 能拿到什么 | `ssh_command`/`ssh_port`/`root_password`/`jupyter_token`/`jupyter_domain`/`service_6006_domain`/`service_6008_domain`/协议、`payg_price`（折扣价）/`origin_pay_price`、磁盘 used/total、`pull_image_progress` | [instance_pro_api](https://www.autodl.com/docs/instance_pro_api/) |
| 价格接口 | 没有独立「查价」接口；`snapshot.payg_price` / `origin_pay_price` 就是价（单位以官方示例看是 **分/小时**：1970 ⇒ 19.7 元/时） | [instance_pro_api](https://www.autodl.com/docs/instance_pro_api/) + 推算 |
| API 能否替代「人工点保存镜像」 | Pro 可以；普通实例**不能**（无接口） | 7.1 对照 |

> **含义**：想把「拉起一台带 ComfyUI 的机器 → 跑批 → 关机」做成自动化，**只有容器实例 Pro 或弹性部署两条路**；普通容器实例必须人点控制台。

---

## 8. 相邻产品对照（决定「镜像做成什么形态」时必须知道）

| 对比项 | 容器实例（普通） | 容器实例 Pro | 弹性部署 |
|---|---|---|---|
| 是否支持 API | **无** | 有 | 有（**仅企业**） |
| 磁盘 | 系统盘 30GB（不可扩）+ 数据盘 50GB 起（可扩） | 系统盘 30GB 起、**最大 500GB**（付费）；**无数据盘** | **数据盘固定 50GB、不可扩** |
| 磁盘 IO | 本地 NVMe，最高 | 系统盘为**网络存储**，IO 低于本地盘 | — |
| 释放周期 | 连续关机 **15 天** | 连续关机 **60 天** | **关机即释放数据，不保留** |
| 能否重启 | 未释放就能开机 | 未释放就能开机 | **停止后无法重启**，只能重建部署 |
| 进入方式 | JupyterLab / SSH / 6006 / 6008 | 同左 | **无 JupyterLab**，只能 SSH |
| 启动命令 | 平台固定，无自定义 | `start_command` | `container_template.cmd`（cmd 结束=容器结束） |
| 数据盘扩容 | 支持 | 不支持（无数据盘） | 不支持 |
| 来源 | [instance_pro](https://www.autodl.com/docs/instance_pro/)、[instance_data](https://www.autodl.com/docs/instance_data/) | 同左 + [instance_pro_data](https://www.autodl.com/docs/instance_pro_data/) | [elastic_deploy](https://www.autodl.com/docs/elastic_deploy/) |

> 弹性部署额外限制：**仅面向企业用户**（控制台 → 账号安全 → 实名认证）。[elastic_deploy](https://www.autodl.com/docs/elastic_deploy/)

---

## 9. 「对本项目的含义」汇总（硬约束 → 设计含义）

| # | 硬约束（带数字） | 设计含义 |
|---|---|---|
| 1 | 不能导入外部镜像（只能保存系统盘） | 没有 `Dockerfile → build → push` 路径；镜像构建 = **一次性在实例里 setup + 保存系统盘**，必须写成可重放的 shell 脚本（否则环境不可复现） |
| 2 | 普通实例系统盘 **30GB 且不可扩容** | 镜像最多装「DSH + ComfyUI + Python 依赖」；**权重绝不能进系统盘/镜像**（一装就满，还会抬高镜像费与跨区拉取时间） |
| 3 | 镜像 **30GB 内免费**、0.01 元/GB/日、**最多 20 个** | 环境镜像应压到 30GB 以内（最好 10–15GB）；版本用少数几个镜像管理，不要每次改动都存一个新镜像 |
| 4 | 数据盘免费 **50GB**、扩容 0.0066 元/日/GB、**关机也计费** | 权重放 `/root/autodl-tmp`；但要算清「扩容的数据盘整天都在计费」，用完**缩容到 0 付费** |
| 5 | **权重不进镜像 + 数据盘关机保留但会随释放清空** | 方案必须包含「权重获取通道」（内部网盘/对象存储/HF 镜像站），镜像只保证「一条命令能拉下载」；否则每次换实例重下几十 GB |
| 6 | 只有 **6006 / 6008** 两个公网端口 | ComfyUI(8188) + DSH Web(3080) **必须共用一个端口**：6006 上跑路由（官方 `proxy_in_instance`）或 Nginx 反代；或只暴露一个、另一个走 SSH 隧道 |
| 7 | 6006/6008 **实名认证即可**（企业认证只管任意端口）；但协议**仅科研、仅本人、不得转发** | 产品对外只能定位为「**自用/内部 pilot 镜像**」；若要给客户点网址用，需要企业认证 + 与平台确认，**不能默认写进方案** |
| 8 | 6006/6008 地址**未承诺固定**（跨开关机未知，重建实例必变） | 地址当**易失配置**：Pro 走 `power_on` → `snapshot` 现取；人工场景每次从控制台复制；**不要硬编码进前端/配置** |
| 9 | 普通实例**无开机自启**（systemd/rc.local/supervisor/.bashrc 均不成立，也无 start_command） | 交付物必须带幂等 `start.sh`，README 第一行写「开机后先跑它」；或改走 Pro API `start_command` / 弹性部署 `cmd` 才能真正自启 |
| 10 | 连续关机 **15 天释放**（数据不可恢复）+ 主机可能下架 | 镜像 + 权重外部化是唯一可靠的持久化；实例当「一次性算力」用 |
| 11 | **无卡模式 0.1 元/时、0.5核/2GB、同账号仅 1 个** | 「首次装环境/下权重」阶段用无卡模式省钱；但 2GB 内存跑不了 ComfyUI，**首次 smoke test 必须开卡**（最小可用卡：3090 24G / 4090 24G） |
| 12 | 共享带宽 3~10Gbps、上下行相等、不限流量 | 权重从公网拉是可行路线（几十 GB 几分钟级），但要配合 `source /etc/network_turbo`（仅加速 github/hf 域名） |
| 13 | 普通实例**无管理 API** | 「一键起机器跑片」只能走 Pro API（`pro/create` + `start_command`）或弹性部署（企业）；普通实例路线必须接受人工开机 |
| 14 | ComfyUI `/ws` 能否穿过 6006 的 HTTP 映射：**未找到官方说明** | 编排层必须能降级：① 反代透传 `Upgrade` 头；② SSH 隧道（纯 TCP，WS 必通）；③ 退化为轮询 `/history`+`/queue` |

---

## 10. 未确认 / 建议向客服或实测确认的清单

**A. 开工前 5 分钟就能自己测掉的（建议进实例立刻做）**

1. `ps -p 1 -o comm=` + `systemctl status` —— 确认容器**无 PID1 init**，systemd 路线彻底排除。
2. `ls -l /etc/rc.local` + 重启后看有无执行痕迹 —— 确认 rc.local 是**死文件**。
3. `jupyter --paths` + `ps -ef | grep [j]upyter` —— 看 JupyterLab 真实启动命令与配置目录，判断 5.5 的「借 Jupyter 扩展开机拉起服务」是否可行。
4. `df -h /` 记录装好环境后的系统盘已用量；保存镜像后在「镜像」列表看体积 —— 得出**真实压缩比**，决定镜像能不能压在 30GB 内。
5. 关机 → 开机 → 从控制台复制「自定义服务」地址，**对比是否与上次相同** —— 确认 4.3.3 的地址稳定性；同时用浏览器 F12 看 ComfyUI `/ws` 是否 101 切换成功（4.3.4）。

**B. 文档层面查不到、需要客服或实测的**

6. **单个自定义镜像的体积上限**是否存在硬阈值（官方只有「系统盘 30GB」）——**未找到官方说明**。
7. **升降配置是否 100% 保留数据盘**（官方只说「先关机再改 GPU 数」，未写数据）——**需实测**。
8. **普通容器实例能否通过 API 保存镜像**（通用 API 文档该节为空壳、正文为空）——**未找到官方说明**，不要依赖。
9. **6006/6008 到底能同时暴露几个**（`port` 说 2 个、`proxy_in_instance` 说仅 1 个）——以**实测/客服**为准；设计上按「6006 一个做主、6008 备用」。
10. **ComfyUI `/ws` 能否穿过 6006 的 HTTP 映射**——**未找到官方说明**；已给三条兜底（4.3.4）。
11. **6006/6008 地址是否跨开关机固定**——**未找到官方说明**；一律当易失配置。
12. **容器实例（网页版）的 6006/6008 能否切换映射协议 HTTP↔TCP**——API 只有弹性部署/Pro 暴露了协议字段，网页版**未找到官方说明**。
13. **商业/多人使用自定义服务**是否可行（个人账号协议明令禁止转发链接）——需**企业认证 + 平台书面确认**。
14. **H100 是否有货**——官方型号表无 H100，以算力市场 / Pro 规格表为准。
15. **公有云是否有未公开的「开机脚本」开关**（私有云有，公有云文档没有）——可问客服，但**方案不能依赖它**。

---

## 11. 来源清单（全部 2026-11-13 抓取）

| 页面 | URL | 用到的内容 |
|---|---|---|
| 保存镜像 | https://www.autodl.com/docs/save_image/ | 保存系统盘为镜像、入口 |
| 镜像 | https://www.autodl.com/docs/image/ | 不支持导入、保存/加载/更换/共享、更换镜像清空系统盘 |
| 概要（实例） | https://www.autodl.com/docs/env/ | 系统盘 30GB、数据盘 50GB 起、文件存储 20GB、公共数据只读、不支持容器内 Docker |
| 快速开始 | https://www.autodl.com/docs/quick_start/ | 创建流程、关机保数据、15 天释放、可扩容硬盘 |
| 实例数据 | https://www.autodl.com/docs/instance_data/ | 数据保留规则、15 天释放、重置只清系统盘 |
| 本地数据盘 | https://www.autodl.com/docs/local_disk/ | 50GB 免费、扩容、0.0066 元/日/GB |
| 文件存储 | https://www.autodl.com/docs/fs/ | 20GB 免费、0.01 元/GB/日、200GB 上限、inode 20 万、3 个月清空 |
| 公网网盘 | https://www.autodl.com/docs/netdisk/ | AutoPanel、5~20MB/s、各网盘限额 |
| 升降配置 | https://www.autodl.com/docs/update_config/ | 先关机、仅按量、CPU/内存联动 |
| 转换计费方式 | https://www.autodl.com/docs/change_billing_method/ | 两种计费互转、退款规则 |
| 重置系统 | https://www.autodl.com/docs/reset_instance/ | 重置/换镜像只清系统盘、自定义镜像回到保存态 |
| 迁移实例 | https://www.autodl.com/docs/migrate_instance/ | 跨区 10MB/s、同区跨实例 100MB/s、镜像跨区首次传输 |
| 迁移实例(同地区) | https://www.autodl.com/docs/migrate_instance_2/ | 克隆实例（含数据盘选项） |
| 实例间数据拷贝 | https://www.autodl.com/docs/cross_instance/ | scp 跨实例 |
| 守护进程 | https://www.autodl.com/docs/daemon/ | screen/tmux/JupyterLab 终端、日志重定向 |
| 开放端口 | https://www.autodl.com/docs/port/ | 无独立公网 IP、6006/6008、任意端口需企业认证、地址形如 `*.seetacloud.com:8443` |
| 暴露多个服务 | https://www.autodl.com/docs/proxy_in_instance/ | 单端口限制、`proxy_in_instance` + config.yaml 路由 |
| SSH 隧道 | https://www.autodl.com/docs/ssh_proxy/ | `ssh -CNg -L`、`-R`、Windows 工具 |
| SSH | https://www.autodl.com/docs/ssh/ | root 登录、密钥登录 |
| GPU 选型 | https://www.autodl.com/docs/gpu/ | 型号-显存-算力表、GPU 独占、CPU/内存按卡倍数 |
| 性能实测 | https://www.autodl.com/docs/gpu_perf/ | 各卡实测吞吐（选型参考，不含新卡） |
| 充值与计费 | https://www.autodl.com/docs/price/ | 镜像计费（20 个 / 0.01 元/GB/日 / 30GB 免费）、系统盘计费、数据盘计费、网盘计费、按量 vs 包月 |
| 省钱绝招 | https://www.autodl.com/docs/save_money/ | 无卡模式 0.1 元/时、0.5 核 2GB、同账号 1 个、shutdown 自动关机 |
| 系统盘空间不足 | https://www.autodl.com/docs/qa1/ | 系统盘清理、不占系统盘的目录 |
| 常见问题 | https://www.autodl.com/docs/qa/ | 已释放实例数据找不回、内存超限被 Kill、按量价格以开机时为准 |
| 压缩/解压 | https://www.autodl.com/docs/arc/ | `arc` 工具、tar 推荐 |
| 网络 | https://www.autodl.com/docs/network/ | 共享带宽 3~10Gbps、上下行相等、不单独计费 |
| 学术资源加速 | https://www.autodl.com/docs/network_turbo/ | `source /etc/network_turbo`、覆盖域名、不承诺稳定 |
| API 文档（通用） | https://www.autodl.com/docs/common_api/ | 余额接口、「保存镜像」空壳、NFS 挂载 |
| 容器实例 Pro API | https://www.autodl.com/docs/instance_pro_api/ | create/start_command/expanded disk 0–500/save image/规格 ID 表/公共镜像 UUID |
| 容器实例 Pro | https://www.autodl.com/docs/instance_pro/ | 普通实例无 API、系统盘不支持扩容、15 vs 60 天、IO 差异 |
| 容器实例 Pro 数据 | https://www.autodl.com/docs/instance_pro_data/ | 60 天释放、30→500GB、不支持缩容 |
| 弹性部署 | https://www.autodl.com/docs/elastic_deploy/ | 仅企业、cmd 生命周期、数据不保留、50GB 不可扩 |
| 弹性部署最佳实践 | https://www.autodl.com/docs/elastic_deploy_practice/ | 启动命令注意事项、文件存储 100MB/s 与大文件口径 |
| 弹性部署更新日志 | https://www.autodl.com/docs/elastic_deploy_update_log/ | 2025-07-24 新增 6008 端口映射 |
| 弹性部署 API | https://www.autodl.com/docs/esd_api_doc/ | 镜像列表、部署/容器 API、GPU 库存、地区码 11 个、容器内环境变量 |
| 服务协议（自定义服务） | https://www.autodl.com/docs/service_agreement/ | 仅科研、仅本人、不得转发、需实名、内容检测与封号 |
| 维护与故障 | https://www.autodl.com/docs/maintenance/ | 宕机/网络/磁盘故障赔偿口径、本地盘无冗余 |
| 最新价格 | https://www.autodl.com/docs/latest_price/ | 仅历史调价，2022 年后未更新（不可作价依据） |
| 私有云最佳实践 6 | https://private.autodl.com/docs/practice_6/ | 管理员后台有「容器创建完成后/每次开机后执行脚本」——**公有云用户侧没有** |
| Visdom（6006 用法） | https://www.autodl.com/docs/visdom/ | 「把服务跑在 6006 → 从自定义服务入口访问」的标准用法，未提企业认证 |

### 11.1 非官方来源（可靠性标注，仅作旁证，不作方案依据）

| 来源 | 类型 | 用到的内容 | 可靠性 |
|---|---|---|---|
| [Rwmankai/AutoDLUseMINIMAXH3](https://github.com/Rwmankai/AutoDLUseMINIMAXH3) | GitHub 镜像 README（与本项目**同模型** H3 + ComfyUI） | 镜像组成、`/root/start.sh` 三步手动启动、模型约 40G 起步、模型软链到数据盘、6006/6008 端口自适应 → **证明同类镜像不自启** | 较高（一手作者文档，可逐条复核脚本） |
| [ImChong/Robotics_Notebooks · autodl.md](https://github.com/ImChong/Robotics_Notebooks/blob/2033b31ece49e9604eca71ae9f3e4d09c15d8a27/sources/sites/autodl.md) | 他人整理的 AutoDL 摘要 | 「系统盘约 30GB；关机保留；可进镜像 / 数据盘 50GB 起；不进镜像」 | 中（与官方一致，二手） |
| [B 站 BV1EKug6HEqG](https://www.bilibili.com/video/BV1EKug6HEqG/) | 视频标题 | 「AutoDL 镜像一键部署 ComfyUI 即刻开始制作短剧」——"一键"指选镜像+租机 | 低（未逐帧核实） |
| [Comfy-Org/ComfyUI#15240](https://github.com/Comfy-Org/ComfyUI/issues/15240)、[Numonic: ComfyUI stuck on Reconnecting](https://www.numonic.ai/integrations/comfyui-errors/reconnecting-websocket) | ComfyUI 上游 issue / 第三方排障文 | ComfyUI `/ws` 本身有已知卡顿问题（**不是** AutoDL 的问题） | 中（与 AutoDL 无关，用于排除误判） |

> 已排除的不可靠来源：CSDN/问答站的"AutoDL 上传镜像失败""systemctl 报错"类文章多为 AI 生成或答非所问（例如声称"在控制台自定义服务里添加端口号"，与官方文档矛盾），**未采信**。
