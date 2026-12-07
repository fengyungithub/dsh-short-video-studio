# skill 启停与配置档（Skill Profiles）设计稿

> **目标**：让插件能控制「哪套 skill 对模型可见」——两套 skill 的触发词打架时关掉一套、启用另一套；
> 平时也能单开单关。形态类似 profile。
>
> 状态：**调研 + 设计，未实施**。下文所有宿主行为均来自读 `dsh-skill-filesystem` / `dsh-skill` 源码实测。

---

## 1. 宿主是怎么发现 skill 的（实测）

技能目录有 **6 个扫描根**，按 `rank` 排优先级（**数字小者胜**，`left.rank - right.rank` 升序）：

| rank | 根 | 来源 |
| --- | --- | --- |
| 100 | `<projectRoot>/.dsh/skills` | 项目 |
| 200 | `<projectRoot>/.agents/skills` | 项目 |
| 300 | `customSkillDirs[]`（DSH 配置项） | 自定义 |
| 400 | `~/.dsh/skills` | 用户 |
| 500 | `~/.agents/skills` | 用户 |
| — | `bundledSkillDir` | 内置 |

三条关键事实：

1. **同名遮蔽靠 rank**：`SkillRegistry` 的注释写得很清楚——「同名条目就近层胜出，rank 只在同一层内决定重复」。
2. **宿主没有 per-skill 启停**。`enabled` 字段只控制文件 watcher（`watch` 配置），不是技能开关。想禁用只能让它**不出现在扫描根里**。
3. **软链目录会被跟随**：扫描时 `entry.isSymbolicLink()` 为真则 `stat()` 后判 `isDirectory()`，watcher 默认 `watchFollowSymlinks: true`。⇒ **软链农场方案在技术上成立**。

另外 DSH 有两个可用配置项：`includeDefaultRoots`（能否关掉上面那些默认根）与 `customSkillDirs`（追加根，rank 300）。

---

## 2. 冲突的真实形态（取证）

冲突不是「同名」，而是**不同名但触发词重叠**：

| shuohao `novel-storyboard` 的 triggers | 插件 `story-short-generator` 的 whenToUse 里也有的词 |
| --- | --- |
| `分镜` / `出分镜` / **`镜头表`** / `切镜` / `首帧` | 「镜头表」「分镜」「角色一致性」 |

同理：

| shuohao | 插件 | 重叠 |
| --- | --- | --- |
| `novel-script`（剧本/写剧本/写台词） | `short-drama-series-writer`（短剧剧本） | 剧本 |
| `novel-outline`（短剧大纲/小说转短剧/拆大纲） | `short-drama-series-writer` / `story-short-generator` | 大纲 |

**这正是 rank 遮蔽解决不了的情况**——名字不同，谁也遮不住谁。模型只能靠描述自己选，选错就走到另一套流程上。

⇒ 想真正解决，只能让其中一套**从扫描根里消失**。

---

## 3. 四类机制与评估

| 方案 | 怎么实现 | 优点 | 缺点 | 判定 |
| --- | --- | --- | --- | --- |
| **A. 目录搬迁** | 把禁用的 skill 目录移到 `~/.dsh/skills-disabled/` | 宿主无关、立刻生效（watcher 重扫） | 动了用户的目录；外部 skill 需授权 | ✅ **主机制** |
| **B. 软链农场** | `~/.dsh/skills/<name>` 换成指向 profile 目录的软链，切换即改链 | 原文件不动；可随时切回；软链被跟随（已确认） | 仍写入用户目录；Windows 软链要权限 | ✅ **主机制的实现形态** |
| **C. DSH 配置隔离** | 设 `customSkillDirs=[profile 目录]` + `includeDefaultRoots:false` | 最彻底：扫描根里根本没有别的 | 要改宿主配置并 reload；`includeDefaultRoots:false` 会连**项目级** skill 一起关掉，影响其它插件 | 🟡 **「彻底隔离」可选档** |
| **D. 命名空间前缀** | 安装时把 skill 名改成 `<prefix>-<name>` | 零副作用 | **只解决名字冲突，不解决触发词冲突**；改了名会让已有引用失效 | ❌ 不采用 |

结论：**A 作为行为，B 作为实现方式；C 作为「我要彻底干净」的高阶开关；D 否决。**

---

## 4. 推荐方案：两层正交

这是本设计最重要的结构决定：

```
① 可见性层（profile）   ← 本稿新增：哪套 skill 出现在扫描根里
         ↓ 解决「触发词冲突」
② 流程层（gates.json）  ← 已实现：这套 skill 用插件的哪些门
         ↓ 解决「流程不匹配」
```

**两层互不替代**：

- 只做 ②（已做）：两套 skill 都可见，模型仍可能选错那套 —— 而选错之后 gates 只能决定流程门，救不了「走错流程」。
- 只做 ①：选定一套后，它该不该用插件的镜头表门，仍需 ② 说了算。

---

## 5. 所有权与安全边界（最要紧的一节）

插件会动 `~/.dsh/skills`，所以必须把「动谁」写死：

| 类别 | 判据 | 插件能否启停 |
| --- | --- | --- |
| **插件自装的** | 目录里有 `.dsh-studio-manifest` | ✅ 可以（本来就是它装的） |
| **用户显式托管的** | 在 profile 的 `managed` 名单里 | ✅ 可以（用户明确授权） |
| **用户自己的** | 以上都不是 | ❌ **只报告、不动手** |

另外三条硬规矩：

1. **永不删除**：禁用 = `rename` 到 `~/.dsh/skills-disabled/<name>`，原文件一个字节不改。
2. **可回滚**：启用 = 移回原位；同一分区用 `rename` 保证原子性。
3. **先快照再动手**：每次切换前把「移动清单」写进 `~/.dsh-svs/skill-profiles/history/<时间戳>.json`，出问题可一键回滚。

> 这一节的立场和前几轮一致：**能力面只做护栏，替用户做决定要留痕**。

---

## 6. Profile 文件格式

```jsonc
// ~/.dsh-svs/skill-profiles/shuohao.json
{
  "schemaVersion": 1,
  "name": "shuohao",
  "note": "用 shuohao-skills 的七件套，关掉插件自带的同题材流程 skill",
  "enabled": ["novel-outline", "novel-characters", "novel-art", "novel-script",
              "novel-staging", "novel-storyboard", "character-refs"],
  "disabled": ["story-short-generator", "short-drama-series-production",
               "short-drama-series-writer"],
  "managed": ["novel-outline", "novel-characters", "novel-art", "novel-script",
              "novel-staging", "novel-storyboard", "character-refs"],
  "keep": ["camera-direction", "image-generate", "video-generate"]
}
```

- `enabled` / `disabled`：显式清单；**未列出的保持现状**（不猜）。
- `managed`：允许插件对这些（可能是用户自己装的）做移入/移出。
- `keep`：明确不参与管理的（能力入口类 skill 通常放这里，它们在哪个项目都可能要用）。
- 当前生效的 profile 记在 `~/.dsh-svs/skill-profiles/active`（一个文件名）。

**切换后无需重启**：宿主 watcher 会重扫被改动的根。

---

## 7. 冲突检测（比手动开关更有价值）

切换/安装时扫一遍所有**可见** skill 的 `name` / `description` / `whenToUse` / `triggers`，做词袋重叠：

```
⚠ 检测到触发词冲突：
  「镜头表」  story-short-generator ↔ novel-storyboard
  「分镜」    story-short-generator ↔ novel-storyboard ↔ camera-direction
  「剧本」    short-drama-series-writer ↔ novel-script
建议 profile「shuohao」：启用 novel-*，禁用 story-short-generator / short-drama-series-*（其余保留）
```

产出可直接执行的 profile JSON —— **让用户从「知道冲突」到「一键消解」只差一次确认**。

实现上不需要 LLM：中文按 2-gram、英文按词，去停用词后算 Jaccard；阈值 + 只报「跨套」的重叠（同套内部的词重叠是正常的）。

---

## 8. 入口设计

| 入口 | 做什么 | 为什么这样分工 |
| --- | --- | --- |
| **设置页「Skills」面板** | 两列（启用/禁用），可勾选、可切换 profile、显示冲突告警 | 人做决定的主入口 |
| `canvas_set_state` | **不放**：不是画布级概念 | 可见性是用户/机器级的，不该随项目漂 |
| Agent 工具 `skill_profile(action='status')` | **只读**：告诉 agent 当前启用了哪套 | 避免 agent 自己把 skill 关掉——那会让它「拔掉自己的插件」 |
| CLI/安装脚本 | `npm run skills:profile -- use shuohao` | 换机器/CI 时批量设置 |

**明确不开放给 agent 写入**：skill 的可见性直接决定 agent 能干什么，让 agent 改这个等于给了它自修改权。

---

## 9. 与现有机制的关系

| 已有机制 | 关系 |
| --- | --- |
| `installBundledSkills()`（插件自装 skill） | profile 的 `enabled/disabled` 在**安装阶段**决定复制哪些；已装的按清单移入/移出 |
| `.dsh-studio-manifest` | 判断「是不是插件装的」，profile 据此决定能不能动 |
| `gates.json`（已实现） | 正交：profile 决定「谁可见」，gates 决定「可见的这套用哪些门」 |
| `DSH_SVS_SKILL_SYNC` | 管「要不要同步」；profile 管「同步哪些」。两者可叠加：dev 态不同步 + profile 只记录意图 |

---

## 10. 实施计划

### 阶段 1：只读盘点 + 冲突报告（零风险）

- `scripts/skill-profile.mjs --inventory`：列出每个 skill 的来源根 / rank / 是否插件装的 / 触发词
- `--conflicts`：词袋重叠检测，输出报告与建议 profile
- **不动任何文件**，先把「现在是什么状态」做成可看的

### 阶段 2：profile 切换（只动插件装的）

- `--use <profile>`：只对带 `.dsh-studio-manifest` 的条目做移入/移出
- 每次切换写 history 快照；`--rollback <时间戳>` 回滚
- 设置页面板

### 阶段 3：托管外部 skill

- `managed` 名单生效；首次托管要一次选项卡确认（复用项目里已有的「人答过」账本思路）
- 外部 skill 用 `git pull` 更新时，软链方式天然跟随；搬迁方式在启用时重新登记

### 阶段 4：C 档（可选）

- `--strict`：写 DSH 配置 `customSkillDirs=[profile 目录]` + `includeDefaultRoots:false`
- 需要 reload；做成显式动作，不自动改宿主配置

---

## 11. 风险与对策

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| **动坏了用户的 skill 目录** | 最严重 | 只 rename 不删除；history 快照 + 一键回滚 |
| **两套都禁用** | agent 无 skill 可用 | profile 校验：`enabled` 为空或与 `disabled` 冲突时拒绝应用 |
| **watcher 并发** | 半移状态被扫到 | 同分区 `rename` 原子操作；批量时先写「切换中」标记，完成再清 |
| **profile 与 gates 不一致** | 启用了 skill 却把它要的门关着 | 切换后跑一次自检：读该 skill 的 `gates.json`，提示「需要采纳」 |
| **Windows 软链权限** | B 方案在 Windows 上不可用 | 退回 A（真实目录搬迁），行为一致 |
| **用户手改目录** | 与 profile 记录不符 | 每次操作前重新盘点；以真实目录为准，profile 只是意图 |
| **外部 skill 更新后被移走** | `git pull` 后条目不全 | 托管时记 hash；检测到内容变化提示重新登记 |

---

## 12. 验收标准

| # | 断言 |
| --- | --- |
| 1 | 盘点能列出每套 skill 的来源根与 rank（不猜） |
| 2 | 冲突检测能命中 `镜头表` / `分镜` / `剧本` 这三组真实重叠 |
| 3 | `--use shuohao` 只移动 `managed` 与插件自装的条目，用户其它 skill 不受影响 |
| 4 | 禁用后再盘点：该 skill 不出现在任何扫描根，宿主目录里原名不存在 |
| 5 | `--rollback` 能把目录与 profile 都恢复到切换前 |
| 6 | 不存在的 skill 名、空 `enabled`、`enabled`∩`disabled` 非空 → 拒绝应用并说明原因 |
| 7 | 切换后 `gates.json` 与 profile 冲突时给出提示而不是静默 |
| 8 | 全程不删除任何文件（断言：切换前后文件总数守恒） |

---

## 13. 待拍板

1. **profile 的粒度**：机器级（`~/.dsh-svs`）还是项目级（`.dsh/skill-profiles`）？
   项目级更贴合「这个项目用哪套」，但宿主只能遮蔽同名、无法跨项目禁用不同名 skill——
   **除非走 C 档**。倾向前者（机器级）+ 文档说明。
2. **是否允许 agent 改 profile**：本文倾向**不允许**（只读状态）。若允许，需复用「人答过」账本。
3. **C 档（改 DSH 配置）要不要做**：它最彻底，但改了会影响所有插件看到的 skill。
4. **托管外部 skill 的确认强度**：一次性确认即可，还是每次切换都要确认？
