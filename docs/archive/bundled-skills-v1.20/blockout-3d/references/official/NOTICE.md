# Vendored 官方 references（只读）

本目录内容来自 Topview 3D Builder 官方仓库，**逐字复制、未做改写**：

- 上游：<https://github.com/topviewai/topview-3d-builder>
- 版本：`topview-3d-builder` 0.1.8（CLI `topview-3d-cli==0.1.8`）
- 路径：`skills/topview-3d-cli/references/`
- 收录日期：2026-11-20
- 许可：代码 / schema / 文档 Apache-2.0（见上游 `LICENSE`）；内置角色 / 姿势 CC-BY-4.0，成片需署名 "© Topview, CC BY 4.0" 或替换为自有资产（本目录未收录任何资产文件）

## 收录清单

| 文件 | 用途 |
|---|---|
| `layout.md` | 空间关系 / 支撑 / 朝向 / 间距 |
| `add-character.md` | 选内置角色、先摆位后选姿势 |
| `add-prop.md` | 道具原语与导入模型 |
| `asset-selection.md` | 资产检索规则 |
| `pose.md` | 121 个静态姿势与选择规则 |
| `camera.md` | 机位、鸟瞰检视、故事覆盖 |
| `checks.md` | 数值检查与渲染检查纪律 |
| `edit.md` | 批量改场、关键帧、fcurve 语法 |
| `doctor-browser.md` | 安装、浏览器、沙箱限制 |

## 未收录（有意的）

- `SKILL.md`：它的阶段边界（逐阶段问"要不要继续"）与 Stage 10 外呼生成与本插件的门 / 本地生成冲突。
- `generate.md` / `video-prompt.md`：生成交接与提示词写法分别归片型 skill 与 `h3-prompt-writing`。
- `state-intent.md`：BOM 流程本插件不强制。

## 路径提示

官方正文里的相对引用（如 `references/checks.md`）在本目录下即同目录的 `checks.md`；本文不改写正文，避免与上游 diff 冲突。

## 升级方式

整目录替换，不要手改；替换后跑 `node scripts/smoke-skill-contract.mjs` 确认契约断言仍通过。上游若改动 `edit.md` 的 fcurve 语法或 `checks.md` 的判定词，需同步 `skills/blockout-3d/SKILL.md` 的 §4 / §5。
