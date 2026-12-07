# FORK：本插件随包分发的 shuohao-skills 副本

> **fork 日期**：2026-11-25 ｜ **fork 时上游**：`shuohao-skills` @ `8af10e0`（2026-11-23）
> **依据**：`docs/refactor-skill-first-architecture.md` 决策 **D3**（skill 随插件分发）+ **Q-H3/Q-L/Q-M**（11 处 ⛔ 加强制，强绑定 askId，strict 默认开）

---

## 1. 这是什么

本目录下的 10 个 skill 都随 `dsh-short-video-studio` 插件分发（`syncBundledSkills()` 拷到 `~/.dsh/skills/`）。其中 **7 个是 `shuohao-skills` 的 fork 副本**，另外 **3 个是本插件自有**（没有上游可比，跟着插件自身迭代）：

| skill | 上游版本 |
| --- | --- |
| `novel-outline` | 2.0.0 |
| `novel-characters` | 2.0.0 |
| `novel-art` | 2.0.0 |
| `novel-script` | 2.0.0 |
| `novel-staging` | 1.0.1 |
| `novel-storyboard` | 2.0.0 |
| `character-refs` | 2.1.0 |
| `novel-style` | —（本插件自有） |
| `novel-video` | —（本插件自有） |
| `skill-dryrun-debugger` | —（本插件自有） |

**当前状态：7 个副本自 `8af10e0` 起已经分叉**——插件在其之上加了画布投影层（每个 skill 新增 `canvas.json` + `scripts/plan.mjs`，并改写了 `SKILL.md` / `README`），另有 `entityId` / `expectedId` 稳定业务 ID 等改造。下文 §3 列出的 11 处**流程门**改动仍未实施（`approvals` / `askId` / `strict` 在 7 个脚本里都还是 0 处），计划在 "期 1" 落地。

---

## 2. 立场：明确是 fork，接受分叉（Q-L）

上游 `shuohao-skills/AGENTS.md` 第 6 行：

> skill 必须自包含、可单独拷走：不依赖任何第三方 skill（包括官方 skill）。

本 fork **会打破这一条**（严格模式下要求 `askId` 是插件的 `ask_user_question` callId，离开插件就无法生成合法值）。

**这是有意为之**，理由：

- 目标是把 shuohao 作为插件的主 skill，而不是"插件碰巧能跑的一个外部 skill"
- 严格的拍板凭据能真正防住"AI 跳过拍板直接往下写"
- 代价（自包含性）由 `--no-strict` 逃生阀部分抵消

**同时接受两个后果**：

1. 这些副本**不假设能回上游**。上游作者若愿意合并，按 §3 逐一提交即可。
2. 一旦有人改了副本内容，`syncBundledSkills()` 的内容哈希不再匹配，插件会判为"用户改过"→ **永不随插件升级**。这是既有机制，不是 bug。要恢复随包升级：删掉 `~/.dsh/skills/<name>/` 重启。

---

## 3. 相对上游的改动清单（11 处）

> 状态：**全部待实施**。插入点行号基于上游 `8af10e0`，改动后行号会漂，以「函数名 + 锚点」为准。

| # | skill | 文件 | 插入点（锚点） | 改动 | 自测影响 |
| --- | --- | --- | --- | --- | --- |
| 1 | novel-outline | `scripts/novel-outline.mjs` | `validateOutline()` 里 `stage === 'beats'` 返回前（`:497`） | 要求 `outline.approvals.beats = { askId, at }` | 186 条断言：涉及 validate 的补 `--no-strict` 或补夹具 |
| 2 | novel-outline | 同上 | `stage === 'skeleton'` 返回前（`:471`） | 要求 `outline.approvals.params`（Step 0 收参数已问过） | 同上 |
| 3 | novel-outline | `scripts/novel-outline.mjs` | `checkup` 子命令 | 体检模式：缺字段时要求 `approvals.checkup` | 同上 |
| 4 | novel-characters | `scripts/novel-characters.mjs` | `validate` 主函数返回前 | 要求 `cast.approvals.validated` | 337 条断言 |
| 5 | novel-art | `scripts/novel-art.mjs` | `validate` 主函数返回前 | 要求 `art.approvals.validated` | 151 条 |
| 6 | novel-script | `scripts/novel-script.mjs` | `validate` 主函数返回前 | 要求 `script.approvals.validated` | 154 条 |
| 7 | novel-script | 同上 | 无 outline 时的骨架分支 | 要求 `script.approvals.params` | 同上 |
| 8 | novel-staging | `scripts/novel-staging.mjs` | `validate` 主函数返回前 | 要求 `staging.approvals.validated` | 99 条 |
| 9 | novel-storyboard | `scripts/novel-storyboard.mjs` | `validateStoryboard()` 返回前（`:805`） | 要求 `board.approvals.validated` | 336 条 |
| 10 | character-refs | `scripts/character-refs.mjs` | `config` 子命令写入时 | 要求 `config.local.json` 里记 `askId` + `at`（初次配置三问） | 233 条 |
| 11 | character-refs | 同上 | `confirm` 子命令（`:462`） | `confirm` 必须带 `--ask-id`，写进 `views[*].versions[*].askId` | 同上 |

**统一实现形态**（每处一样）：

```js
// strict 默认 true；--no-strict 可关（给"单独拷走"的场合留退路）
const strict = flags.strict !== false
if (strict) {
  const ap = doc?.approvals?.[stageKey]
  if (!ap || !String(ap.askId || '').trim() || !Number.isInteger(ap.at)) {
    p(`「${stageKey}」没有拍板凭据：${jsonPath} 缺 approvals.${stageKey}.askId/at。`
      + ` 先用 ask_user_question 拿答复，再 node <脚本> approve <file> --stage ${stageKey} --ask-id <callId>`)
  }
}
```

配套新增一个子命令 `approve`（11 处共用同一形态）：

```bash
node {baseDir}/scripts/<skill>.mjs approve <json> --stage <key> --ask-id <插件 callId>
```

---

## 4. 上游升级怎么办

```bash
# 1. 看上游改了什么
cd ~/Workspace/shuohao-skills && git log --oneline <old>..<new> -- skills/

# 2. 按 §3 的锚点重新应用（不要整体覆盖，会丢掉 fork 改动）

# 3. 更新本文件的 "fork 时上游" 提交号

# 4. 跑各 skill 自测
cd <插件>/skills/<name> && node scripts/selftest.mjs
```

**不自动同步**：上游改动不会自动流进来。

---

## 5. 本目录下的不变量

| 项 | 要求 |
| --- | --- |
| `config.local.json` | **不得进包**（本机私有配置，含 ComfyUI 地址与模型文件名）。已在 `.gitignore` 里 |
| 样例数据 | `examples/` 与 `references/test-fixtures/` 随 skill 走，不改 |
| `gates.json` | **管线各 skill 的 `gates` 与 `note` 必须一致**（`reason` 逐份写、不参与比对；`smoke-skill-gates` §[8] 校验）。`novel-video` 也带一份，声明 `h3.contract=minimax-h3-i2va` |
| 自测 | 每个 skill 的 `scripts/selftest.mjs` 必须全过（当前 249/337/151/154/99/336/233） |
