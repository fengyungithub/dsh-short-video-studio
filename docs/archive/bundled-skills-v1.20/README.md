# 归档：v1.20 自带 skill（11 个）

> **归档日期**：2026-11-25 ｜ **归档时版本**：dsh-short-video-studio 1.20.0
> **依据**：`docs/refactor-skill-first-architecture.md` 决策 **D4**（删 11 个自带 skill，只留 `skill-dryrun-debugger`）+ **D7**（先归档再删）
> **为什么归档而不是直接删**：这些 skill 里有真实拍片经验（七列镜头表规范、失败梯度、六问空间对账、运镜词表），以及 `smoke-skill-contract.mjs` 的 ~80 条可执行断言。将来做 skill 融合时要能直接翻，靠 `git show` 需要先知道去哪个提交找，摩擦太大。

---

## 1. 归档清单

| # | skill | 文件数 | SKILL.md 行数 | 归档原因 | 去向 |
| --- | --- | --- | --- | --- | --- |
| 1 | `story-short-generator` | 18 | 1119 | 片型流程；与 shuohao 全流程触发词撞车 | 流程由 shuohao 六件接替 |
| 2 | `short-drama-series-production` | 8 | 526 | 同上（系列层总控） | 同上 |
| 3 | `short-drama-series-writer` | 12 | 600 | 同上（编剧层）；与 `novel-script` 撞车 | `novel-script` 接替 |
| 4 | `brand-promo-video-generator` | 4 | 474 | 片型流程 | `gates.json` 机制保留其门集声明能力 |
| 5 | `image-generate` | 3 | 110 | 能力入口；工具 description 已承载同一信息 | 能力面 |
| 6 | `video-generate` | 3 | 73 | 同上 | 能力面 |
| 7 | `h3-prompt-writing` | 6 | 135 | 方法论；与 `novel-storyboard/references/h3-prompt.md` **重复** | **shuohao**（决策 D8） |
| 8 | `h3-image-prompt-writing` | 7 | 109 | 方法论 | 能力面 `promptContract` |
| 9 | `qwen-image-prompt-writing` | 7 | 198 | 同上（`accepts` 槽位注入已在 `workflows/*.json`） | 同上 |
| 10 | `camera-direction` | 7 | 223 | 运镜词表 —— **实验功能** | **归档处理**（决策 D8） |
| 11 | `blockout-3d` | 12 | 357 | 3D 白模用法 —— **实验功能** | **归档处理**（决策 D8） |

**合计 88 个文件**，与删除前 `skills/<name>/` 逐字节一致（已用 sha256 逐个校验）。

---

## 2. 没有归档的东西（还活着）

下面的内容**不属于 skill**，删除 skill 时**没有动**：

| 内容 | 位置 | 说明 |
| --- | --- | --- |
| 3D 白模的确定性工具 | `scripts/blockout-{build,film,cams,still,actors,check}.mjs` | 建场 / 渲代表帧 / 渲白模视频 / 检查；`npm run blockout:*` 仍可用 |
| 空间一致性脚本 | `scripts/spatial-*.mjs`、`scripts/topview-doctor.mjs`、`scripts/cam-to-topview.mjs` | 实验功能，**保留** |
| `blockout` 相关门与设置 | `settings.storyboardMode`、`smoke-blockout-gate.mjs` | 字段保留；R13 顺序门改由 `gates.json` 声明驱动 |
| 方法论 skill 的调试工具 | `skills/skill-dryrun-debugger/` | **未归档**，仍在 `skills/` 里 |

> 一句话：**方法论归档，工具保留。** 归档的是"教模型怎么用"的说明书，不是"能用"的机器。

---

## 3. 怎么取回

### 直接读文件

```bash
# 归档就在仓库里，随便读
ls docs/archive/bundled-skills-v1.20/story-short-generator/
less docs/archive/bundled-skills-v1.20/story-short-generator/SKILL.md
```

### 临时装回宿主试用

```bash
# 拷到项目级技能目录（rank 100，优先级最高，不影响别的项目）
mkdir -p <项目>/.dsh/skills
cp -R docs/archive/bundled-skills-v1.20/story-short-generator <项目>/.dsh/skills/
```

⚠ 装回后它**不会**被插件管理（没有 `.dsh-studio-manifest` 版本戳），升级插件时不会被改动也不会被回收。

### 取回对应的自测

`scripts/smoke-skill-contract.mjs`（~80 条断言，专门读下面这些 skill 的文本）与 `scripts/smoke-image-prompt-skill.mjs` 在归档同日被删除。取回方式：

```bash
git log --diff-filter=D --oneline -- scripts/smoke-skill-contract.mjs
git show <该提交>^:scripts/smoke-skill-contract.mjs > /tmp/smoke-skill-contract.mjs
```

---

## 4. 各 skill 里值得保留的具体资产（给未来的融合）

| 资产 | 在哪 | 建议去向（下一步规划） |
| --- | --- | --- |
| **七列镜头表规范**（列定义 / 填法 / 一致性要求） | `story-short-generator/references/` + `SKILL.md` | 若 shuohao 需要"镜头表视图"，从这里取 |
| **失败梯度 0→4**（不许原样重试同一请求） | `story-short-generator/SKILL.md` | 通用原则，可进插件 GUIDANCE 的一句硬约束 |
| **六问三态空间对账**（支撑面 / 地标序 / 踏步数 / 朝向 / 景深景别 / 机位道具） | `story-short-generator/SKILL.md` | 并入 `spatial` 门的判据 provider |
| **运镜词表**（H3 官方词 + 中文对照） | `camera-direction/` | 可由 shuohao 并入 `novel-storyboard/references/` |
| **七套视觉风格**（含风格锁后缀与负向矩阵） | `story-short-generator/references/styles/` | 已由 `workflows/*.json` 的 prompt 前缀承载，可弃 |
| **episode-package v1 schema 的用法** | `short-drama-series-production/references/` | `schemas/episode-package.schema.json` **仍在**，schema 本身没删 |

---

## 5. 与 `~/.dsh/skills/` 的关系

老用户机器上 `~/.dsh/skills/` 里这 11 个目录**带本插件的版本戳**（`.dsh-studio-manifest`）。升级到本版本后，插件启动时的**孤儿回收**会自动删除它们（`syncBundledSkills()` 的既有逻辑——动机就是"改名/下线时清掉旧目录，否则新旧触发词打架"）。

**如果不想被回收**：

```bash
# 方式 1：关掉刷新与回收（只做首次安装 + 冲突提示）
DSH_SVS_SKILL_REFRESH=off <重启 DSH>

# 方式 2：先把目录改成"用户改过的"（去掉版本戳即可，无戳目录永不删除）
rm ~/.dsh/skills/story-short-generator/.dsh-studio-manifest
```

> 二级细节见 `lib/index.js` 的 `syncBundledSkills()` 注释（四种目标态 + 孤儿回收）。
