# style.json 结构（schemaVersion 3）

项目画风是**一部剧一份**的共享层。它由 `scripts/style-new.mjs` 生成或手写，`scripts/style-plan.mjs` 校验并投影到画布。

```json
{
  "schemaVersion": 3,
  "profile": {
    "id": "qing-garden-photo",
    "label": { "zh": "清代园景 · 写实剧照", "en": "Qing garden, photographic" },
    "medium": "photo",
    "render": "Photographic rendering: true-to-life colour and white balance, …",
    "world": "18th-century Qing-era Chinese aristocratic garden household: grey brick walls, …",
    "palette": "muted ink-blue, celadon, apricot and grey-green; …",
    "light": "soft directional daylight from the upper left with a cool fill, …",
    "neg": {
      "defect": "text, watermark, logo, extra fingers, malformed hands, …",
      "medium": "illustration, anime, cel-shading, 3D render, CGI, …"
    },
    "rules": { "sceneUsesMediumNeg": true },
    "notes": "角色侧只用 render + palette + light，不拼 world；场景侧拼 world + render + palette。",
    "version": 3
  }
}
```

## 顶层

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `schemaVersion` | 是 | 固定 `3` |
| `profile` | 是 | 画风本体；画布节点的 `source.path` 指向它 |

## profile

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | 稳定英文 id；`--from` 派生时自动加 `-copy<N>` |
| `label` | 是 | `{zh, en}`，画布和报告上显示的名字 |
| `medium` | 是 | `photo` / `drawn` / `3d`。**只读字段**：它决定 character-refs 写不写皮肤层、负面词要不要禁插画 |
| `render` | 是 | **介质与质感**，英文。角色和场景都用这一段。禁止写建筑/地面/房间（那会让人像糊上环境） |
| `world` | 是 | **世界与年代**，英文。只给场景用：地点、建筑、植被、材质 |
| `palette` | 是 | 色板，英文。角色和场景都用 |
| `light` | 是 | 光照，英文。角色和场景都用；单场景允许覆盖（夜戏/雨戏） |
| `neg.defect` | 是 | **画面缺陷**（水印、手、过曝）。角色与场景都合并 |
| `neg.medium` | 视规则 | **介质相关**（插画、动画、3D、塑料皮肤）。只在 `rules.sceneUsesMediumNeg=true` 时给场景用 |
| `rules.sceneUsesMediumNeg` | 否 | 默认 `true`。novel-art 的规则是「画风未定时不要禁画风词」，所以只有项目锁死介质时才给场景合并 medium 负面词 |
| `notes` | 否 | 使用说明，画布上只读显示 |
| `version` | 是 | 整数；`--from` 派生自动 +1 |

## 为什么负面词要拆两段

`novel-art` 的 `scene-pass.md` 第 6 条写死：**反向词里绝不能禁画风词**（`photorealistic` / `3d render` / `anime`），因为出图时选的画风可能就是它。而角色侧必须禁——否则 `photo` 档会出成插画。

拆成 `defect` + `medium` 之后：
- 角色端（character-refs）：两段都合并进 `look.neg`；
- 场景端（novel-art）：只合并 `defect`；`medium` 段仅在项目明确锁定介质时合并（`sceneUsesMediumNeg=true`），并在提示词里同时锁死介质描述。

## 三端投影

| 消费方 | 取哪几段 | 落到哪 |
| --- | --- | --- |
| character-refs | `render + palette + light`，`neg.defect + neg.medium` | `asset.outfits.<id>.look`（`restyle --from-style`） |
| novel-art | `world + render + palette`，`neg.defect (+ neg.medium)` | `art.json` 每条的 `image.prompt` 前缀与 `image.negativePrompt`（`style-join.mjs`） |
| storyboard / video | `render + palette` | 视频提示词的风格段 |

**角色端永远不拼 `world`**——那是场景的空间描述，拼进人像会让画面长出屋子和墙。

## 校验

```bash
node scripts/style-plan.mjs --style style.json --check
```

硬错：字段缺失、`medium` 非法、`render` 里要的风格被 `neg.medium` 禁掉。
软警告：措辞与介质不一致、`render` 混进建筑/地面词、`label.zh` 为空。

## 复用

- 跨项目：`node scripts/style-new.mjs --from 老项目/style.json --out style.json`（version+1，内容原样继承）。
- 视觉复用：把定稿样片入库成资产库的 `style` 类型（图片），出图时当 `ref_nodes` 用。
