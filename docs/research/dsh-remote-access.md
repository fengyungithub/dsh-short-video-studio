# DSH 远程访问：官方机制与社区插件调研

> 调研时间：2026-11-17 · 对象：DeepSeek Harness（DSH）`0.2.2-rc.1`（npm `latest`）/ `0.2.2-rc.3`（`next`）
> 目的：为 AutoDL 镜像选择「6006=DSH / 6008=ComfyUI、外网可访问」的落地方式，并盘点社区可复用的方法/插件。

---

## 0. 结论摘要

1. **官方内置的远程访问 = 反向代理 + `--public-url` + `--trusted-host`**。DSH 自己不做端口暴露：`--host` 只接受**具体网卡地址**，**明确拒绝 `0.0.0.0`**；TLS 可自带（`--tls-cert/--tls-key`）或交给代理；代理必须**保留浏览器 Host、剥掉挂载前缀、转发 WS 升级、改写 cookie Path**。
2. **认证模型是「每进程 launch token → 30 天签名 cookie」**，cookie 为 host-only / `Path=/` / `HttpOnly` / `SameSite=Strict`，并按 Host authority 绑定；Host/Origin 栅栏失败返回 **403**，未认证返回 **401**。
3. **官方已有「多用户」原语**：`@deepseek-ai/dsh-api-remote-access` 对**非 owner Peer** 做方法级 ACL（按 `session`/`workspace` 等资源 + role）；**LiveShare（实验）** 在此之上提供「分享会话给外部 viewer（view / write + 可选 fork）」的完整链路，但需要一个**独立部署的 Liveshare Relay**（本包不含 Relay 实现）。
4. **社区生态已相当活跃**（至少 12 个相关 npm 包，头部周下载 8k–14k）：分五类——反向代理/密钥网关、隧道（Tailscale/Cloudflare/frpc）、自建 E2E 中继、二维码/密码授权页、原生手机 App 桥接。大部分**不是官方维护**，兼容性与安全边界差异大。
5. **与我们的镜像**：现有 `gateway.mjs`（6006 DSH 零 token / 6008 ComfyUI 透传）是「代理层适配 AutoDL 端口映射」的方案；官方 `--public-url + --trusted-host` 若在 AutoDL nginx 下**保留 Host 且转发 WS**，可以替代网关（待实测）。多用户共享则需 LiveShare relay 或第三方中继。
6. **兼容性坑**：部分热门插件要求 **DSH ≥ 0.2.2-rc.3**（我们是 `latest=rc.1`）或 **Node ≥ 24.22.1**（我们是 24.19）。

---

## 1. 官方机制（事实，来自官方文档与包 README）

### 1.1 启动参数

| 参数 | 作用 | 约束 |
|---|---|---|
| `--host` | 监听地址 | **只接受具体 IPv4/IPv6**；`0.0.0.0`/`::` 及 mapped any **在加载时被拒绝**（避免一次暴露所有网卡） |
| `--port` | 监听端口 | 默认 3080 |
| `--public-url` | 对外公告的 HTTP(S) 根（可带挂载前缀） | 只影响打印 URL / `DSH_WEB_URL` / agent 运行时上下文，**不改变监听与信任** |
| `--trusted-host` | 追加被接受的 authority（可多次） | 不带端口=匹配任意端口；浏览器可见 host 必须在此列表，否则 API 全 403 |
| `--tls-cert` / `--tls-key` | 监听器原生 HTTPS | 两者必须同时给；不读 ACME；TLS 监听器签发的 cookie 带 `Secure` |

### 1.2 反向代理必须做的事（官方 `public-deployments` 指南）

- **保留浏览器可见的 `Host`**（不要改写成监听器地址）——Host/Origin 栅栏按它比对；
- **剥离挂载前缀**（后端只认 origin-root 路由）；
- **转发升级请求**：每个请求与 WebSocket 升级都要带 `Upgrade`/`Connection` 到监听器；
- **改写 cookie 作用域**：后端明文 HTTP 签发的 cookie 无 `Secure`、host-only、`Path=/`；代理要把 `Path` 改成挂载前缀，并只在自己的 HTTPS 链路上加 `Secure`；
- **裸挂载重定向**：`/ui` → `/ui/`（只有它能把 launch token 换成 cookie）；
- 端口本身不设防：**必须把监听端口限制在可信代理/网络内**。

### 1.3 认证与信任栅栏

- 启动时打印 `dsh web: http://127.0.0.1:<port>/?token=<launch token>`；`?token=` 一次交换 → 302/303 + 签名 cookie（默认 30 天）。
- 每个请求先过 `Host/Origin` 栅栏：Host ∈ {loopback, 绑定 IP 字面量, `trustedHosts`}；有 `Origin` 时必须与 Host 同 authority；`Sec-Fetch-Site: cross-site` 一律拒 → **403**；Host 可信但未认证 → **401**。
- `printUrl: false` 可隐藏带 token 的 URL；token 绝不出现在模型上下文/`DSH_WEB_URL`。

### 1.4 官方「多用户」原语

| 包 | 作用 |
|---|---|
| `@deepseek-ai/dsh-api-remote-access` | **方法级访问控制**：非 owner Peer 按 principal kind 注册 policy；`role {name, resource, actions}` + `binding {role, resource, condition}`；列表方法逐项过滤；每个 Peer 订阅自己的访问快照 |
| `@deepseek-ai/dsh-api-remotes` | 应用层 Remote 能力装配（BFF），不是传输 |
| `@deepseek-ai/dsh-client-connection` | 传输/认证/Peer 准入（`admit`、`/api/remote.mux` WS、cookie 签名密钥持久化） |

> 也就是说：**「远程只读/受限访问」在官方架构里是支持的**，但需要业务侧为每种资源注册 role/policy；开箱即用的「分享一个会话」由 LiveShare 提供。

### 1.5 LiveShare（实验包，官方随 DSH 交付但默认不启用）

- 包：`@deepseek-ai/dsh-experimental-liveshare`（+ `-protocol`），版本随 DSH（`0.2.2-rc.1/2/3` 均有）。
- 架构：**owner 宿主 → 出站 gateway → 独立 Relay 服务端 → viewer 页面**；Relay 只转发帧、不解析内容，viewer 永远拿不到 owner 的工具；每个 viewer 以自己的 Peer 分派，`remoteAccess` 策略判定 `share-viewer` principal。
- 分享模式：`view`（只读沙箱）/ `write`（受写上限约束的沙箱），另有独立 `allowsFork`；fork 有 `READ_ONLY_FORK_CEILING` / `WRITE_FORK_CEILING` 白名单，`bash`/`plugin_manager`/`schedule_*` 等一律拒绝。
- **启用方式**（默认不在 Web profile）：把组合包的两条行插入 `$DSH_HOME/profiles/<profile>/cordis.patch.yml`，或在 profile 的 `dsh.profile.bundles` 里选中该 bundle；需要配置 owner 身份（provider/tenant/subject）、`LIVESHARE_OWNER_STATE_FILE` 等；**Relay 地址由所有者在分享弹窗里首次填写**。
- **Relay 不在发行包内**：OAuth、数据库、路由、部署都要自己实现/部署（协议包只给帧与身份契约）。
- 风险点（官方文档明示）：`view` 档也准入 PTC `run_code`，它运行在 owner 的文件策略下，**可以读写授权范围之外的文件**；分享需谨慎。

---

## 2. 社区插件盘点（npm，2026-11-17）

> 周下载来自 npm downloads API；星数为 GitHub API 快照。**均为第三方**，除特别说明外不与官方兼容性承诺绑定。

### 2.1 反向代理 / 密钥网关类（在 DSH 前面加一层）

| 包 | 版本 | 方法 | 关键兼容/风险 | 周下载 |
|---|---|---|---|---|
| `dsh-remote-access-proxy` | 1.5.2 | 插件内起**随机路径反向代理**（可加密码），远程设备打开 secret-path 即用完整 GUI；前可接 nginx/Caddy/CF Tunnel/Tailscale | `engines.dsh: >=0.2.1-rc.2 <0.3.0`；MIT；作者自述在 0.2.0-rc.2/0.2.1-alpha.3 实测 | 104 |
| `@lemoncat7/dsh-remote-settings-compat` | 0.6.9 | 统一「可信 Origin 配置 + 独立密码网关」，透明代理 HTTP 与 WS；登录限速、会话过期、可选 IP 绑定、一键撤销 | Node ≥24.9；DSH 侧需 rc 系列；把 trustedHosts 与密码放在同一设置页 | 536 |

### 2.2 隧道 / 网络层隔离类（不自己暴露端口）

| 包 | 版本 | 方法 | 关键兼容/风险 | 周下载 |
|---|---|---|---|---|
| `@game25011/dsh-remote-access` | 0.4.2 | **仅 Tailscale**：Web UI 继续绑 127.0.0.1，唯一外门是 tailnet；设置页 + `/remote` 命令给登录链接 | `engines.dsh: >=0.2.2-rc.0 <0.3.0`；MIT | 195 |
| `dsh-plugin-remote-access`（Mzy123l） | 1.6.2 | 暴露给**指定 CIDR**（如 Tailscale 网段）+ 可选数字密码 | DSH 0.2.1+；MIT | 8★/少量 |
| `@xiaosenho/dsh-plugin-remote-access` | 0.1.4 | 局域网 + **frpc 隧道** + 认证 | 0★，较早期 | — |

### 2.3 自建中继 / E2E 类

| 包 | 版本 | 方法 | 关键兼容/风险 | 周下载 |
|---|---|---|---|---|
| `@eduwork/dsh-remote-access` | 0.1.7 | DSH 插件 + **自托管 Relay**，端到端加密，中继看不到内容；设备配对码确认、可移除；React 手机页 | **Node ≥24.22.1**（我们 24.19）；relay 需公网 HTTPS + WS；MulanPSL-2.0；仓库 ECNU/EduWork ★370 | 601 |
| `@linxin666/dsh-remote-bridge` | 0.4.19 | **原生手机 App 协议**：host 侧在 `/ios/v1` 暴露 protocol v1；自带 loopback bootstrap token、独立公共 relay、Cloudflare tunnel、LAN ingress | **DSH ≥ 0.2.2-rc.3**（我们 rc.1 不满足）；浏览器远程控制已退役，改走 App | 14,509 |
| `@linxin666/dsh-remote-web-ui` | 0.4.19 | 早期「扫码配对」浏览器远程；**已 deprecated**，能力迁往 remote-bridge | Apache-2.0；仓库 ★10.4k（`zhu1090093659/dsh-web`） | 8,959 |

### 2.4 授权页 / 令牌分发类（解决「翻日志找 token」）

| 包 | 版本 | 方法 | 关键兼容/风险 | 周下载 |
|---|---|---|---|---|
| `dsh-remote-auth` | 0.1.2 | 挂公开路由 `GET /mobile-auth`：PIN（可选）+ **二维码**，点击/扫码铸造当前进程、当前 authority 的 cookie | Node ≥22；MIT；解决 iPad/手机经 Tailscale/家庭 Wi-Fi 访问的体验问题 | 179 |
| `dsh-mobile` | 0.8.11 | 移动端适配 + 安全访问（局域网/远程、Android App、手机浏览器） | Node ^22.19 或 ≥24；Apache-2.0；仓库 ★869 | 8,830 |

### 2.5 易混淆：不是「远程 Web 访问」

| 包 | 用途 |
|---|---|
| `dsh-remote`（1.2.0，★298，周下载 76k） | **SSH 远程工作区**：跨主机并行项目、远程文件浏览/编辑，不是把 Web GUI 暴露出去 |
| `dsh-plugin-share`（0.2.5） | 离线分享**插件集合**（D1/NP1 code），与远程访问无关 |
| `dsh-plugin`（2.3.9，周 11.9k）/ `dsh-plugin-catalog` | 社区插件市场/目录（11k+ 条目），是「发现渠道」而非访问方案 |

### 2.6 生态版图小结

```text
官方：public-url + trusted-host + 反向代理   ← 推荐基线（自建代理）
      └ 多用户：api-remote-access（ACL）+ LiveShare（relay 分享，实验）
社区：
  A. 代理/密码网关      dsh-remote-access-proxy / lemoncat7 / Mzy123l / xiaosenho
  B. 隧道/网络隔离      Tailscale(game25011) / frpc / Cloudflare Tunnel / ZeroTier(easytier)
  C. 自建中继 E2E       @eduwork（relay+配对码）/ linxin666 remote-bridge（App 协议）
  D. 令牌分发           dsh-remote-auth（PIN/QR）/ dsh-mobile（移动端）
  E. 旧方案/退役        linxin666 web-ui（deprecated）/ froststarinquire（reverse-tunnel bundle）
```

---

## 3. 方法对比（面向「一台云实例，外网浏览器访问」）

| 方法 | 安全边界 | 需要公网/中继 | DSH 改动 | 移动端 | 部署成本 | 适合 |
|---|---|---|---|---|---|---|
| **官方：反代 + `--public-url/--trusted-host`** | token+cookie+Host/Origin 栅栏；端口须藏代理后 | 需要（已有 nginx/CF 即可） | 0 | 浏览器 | 低 | 自用/团队内，公网 HTTPS |
| 我们的 `gateway.mjs`（服务端换 cookie） | 网关剥 Origin、浏览器零 token；**无鉴权=谁拿到 URL 谁用** | 已有（AutoDL 端口映射） | 0（DSH 原样） | 浏览器 | 低 | AutoDL 单用户镜像、演示 |
| `dsh-remote-access`（0.0.0.0 patch） | 仅可信 LAN/VPN | 不需要 | 改 cordis.patch.yml | 浏览器 | 低 | 家庭/公司内网 |
| Tailscale 类 | WireGuard 网络层，无公网暴露 | 需 Tailscale 账号 | 插件 | 浏览器/App | 中 | 个人多设备 |
| secret-path 代理类 | 路径即密钥（+可选密码） | 可选 | 插件 | 浏览器 | 低 | 临时分享/手机 |
| 自建 Relay E2E（eduwork） | E2E、配对码、可撤销；Relay 看不到内容 | 需自建 Relay（HTTPS+WS） | 插件+Relay | 手机页/App | 高 | 跨组织、隐私敏感 |
| LiveShare（官方实验） | viewer 只拿受限沙箱；Relay 需自建 | 需自建 Relay | patch/bundle | 浏览器 viewer 页 | 高 | 把会话分享给同事（非整机远程） |
| 原生 App 桥（linxin666） | App 内配对 + bootstrap token | 自带 relay/CF | 插件（需 rc.3） | 原生 App | 中 | 手机重度用户 |

---

## 4. 与我们 AutoDL 镜像的关系（建议）

### 4.1 现状

- 镜像已实现 `gateway.mjs`：`0.0.0.0:6006 → DSH(127.0.0.1:8080)`（服务端 v1/v2 cookie、剥 Origin、`/connect` 302、WS 每次新凭证），`0.0.0.0:6008 → ComfyUI(127.0.0.1:8188)`。
- 优点：**DSH 零改动**、浏览器零 token、适配 AutoDL「容器端口 ≠ 外部端口、不同主机名」的映射；缺点：**无用户鉴权**（URL 即权限），且无法直接复用官方 trustedHosts/多用户 ACL。

### 4.2 可选的下一步（按性价比）

1. **验证官方直出**（最省代码）：在 AutoDL 上跑
   ```sh
   dsh web --host "$(hostname -i | awk '{print $1}')" --public-url https://u<...>:8443/ --trusted-host u<...>
   ```
   若 AutoDL nginx **保留 Host 且转发 WS**，则 6006 可直接由 DSH 官方机制服务（cookie/cookie 作用域由 DSH 自己按外部 Host 签发），网关可退化为纯 ComfyUI 转发。**待实测**（关键：AutoDL 代理的 Host 头、WS Upgrade 透传）。
2. **保留网关 + 加授权**：在网关前加「PIN/二维码换 cookie」页（参考 `dsh-remote-auth` 思路），把「URL 即权限」降为「PIN 即权限」；不引入第三方依赖。
3. **多用户共享**：自建 LiveShare Relay（协议包已有，Relay 需实现 OAuth/DB/路由）或采用 `@eduwork/dsh-remote-access`（relay 已开源，需 Node ≥24.22.1，可升 Node）。
4. **移动端**：`dsh-mobile`（浏览器/Android，兼容 Node ^22.19/≥24）可加；`linxin666` 系需先升 DSH 到 `0.2.2-rc.3` 再评估。

### 4.3 版本/依赖兼容清单（相对我们镜像：DSH 0.2.2-rc.1 / Node 24.19）

| 目标 | 要求 | 我们是否满足 |
|---|---|---|
| 官方 `--public-url/--trusted-host` | 无版本要求 | ✅ |
| LiveShare | 与 DSH 同版本（rc.1 有） | ✅（需自建 Relay） |
| `dsh-remote-access-proxy` | DSH `>=0.2.1-rc.2 <0.3.0` | ✅ |
| `@game25011`（Tailscale） | DSH `>=0.2.2-rc.0` | ✅ |
| `@eduwork` | **Node ≥24.22.1** | ❌（24.19，可升） |
| `@linxin666/*` | **DSH ≥0.2.2-rc.3** | ❌（rc.1，可升 `next`） |
| `dsh-mobile` | Node ^22.19 / ≥24 | ✅ |

---

## 5. 风险与合规

1. **平台协议**：AutoDL《自定义服务补充协议》要求「仅科研、仅本人、不得转发链接」；把 6006/6008 链接发给第三方属于违规，平台可检测。**多用户应各自租实例**，或走企业认证/商务。
2. **等价远程 root**：DSH Web GUI 可执行 bash、装插件、读写文件；一旦 URL 泄漏 = 主机失守。至少加 PIN/密码层（§4.2-2），并定期轮换 token。
3. **LiveShare 的 `view` 不是完全只读**：官方文档明示其 `run_code` 在 owner 文件策略下运行，可读写授权范围外文件；对外分享前需确认版本与上限。
4. **第三方插件供应链**：远程访问类插件普遍注册代理/路由、甚至改写 `webserver`/`connection` 配置（如 `dsh-remote-access` 直接改 `cordis.patch.yml` 绑 0.0.0.0）；安装即扩大攻击面，需审代码/锁版本。
5. **Node/DSH 升级**：rc.3 是 `next` 不是 `latest`；升级前用 `--dump-config`/回归验证，镜像里固定版本并记录。

---

## 6. 参考链接

**官方**
- [在反向代理之后发布 Web UI（public-deployments.zh.md）](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/public-deployments.zh.md)
- [Web server 子系统文档（监听/TLS/路由/upgrade）](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/web-server.zh.md)
- [LiveShare 子系统文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/liveshare.zh.md)
- [web-app README：`--host/--public-url/--trusted-host`](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/web-app/README.zh.md)
- [client-connection README：Host/Origin 栅栏、cookie、`admit`](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/connection/README.zh.md)
- [api/remote-access README：方法级 ACL](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/api/remote-access/README.zh.md)
- [LiveShare 协议包](https://github.com/deepseek-ai/deepseek-harness/blob/39163dd30f703a79079e2d2446545cff3c453738/packages/experimental/liveshare-protocol/README.zh.md)

**社区（npm / GitHub）**
- [dsh-remote-access-proxy](https://github.com/citydirector/dsh-remote-access-proxy)
- [@eduwork/dsh-remote-access（ECNU/EduWork）](https://github.com/ECNU/EduWork)
- [@linxin666/dsh-remote-bridge（zhu1090093659/dsh-web）](https://github.com/zhu1090093659/dsh-web)
- [@game25011/dsh-remote-access（Tailscale）](https://github.com/game25011/dsh-remote-access)
- [dsh-remote-access（0.0.0.0 patch）](https://github.com/KongXiangning/dsh-remote-access)
- [dsh-remote-auth（PIN/QR 授权页）](https://github.com/wentao75/dsh-remote-auth)
- [dsh-mobile](https://github.com/saya-ch/dsh-mobile)
- [dsh-plugin-remote-access（Mzy123l，CIDR）](https://github.com/Mzy123l/dsh-plugin-remote-access)
- [dsh-remote（SSH 远程工作区，非 Web 远程）](https://github.com/flymysql/dsh-remote)
- [社区插件目录（dshbase）](https://dshbase.com/zh/plugins/)
