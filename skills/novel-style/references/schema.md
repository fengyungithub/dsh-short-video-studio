# style.json 结构（schemaVersion 4）

项目画风是**一部剧一份**的共享层。由 `scripts/style-new.mjs` 生成、`scripts/style-plan.mjs` 校验并投影、
`scripts/style-sample.mjs` 出样片提示词、`scripts/style-migrate.mjs` 从 v2/v3 迁移。

```json
{
  "schemaVersion": 4,
  "profile": {
    "id": "guofeng-cg3d",
    "label": { "zh": "国风 CG · 3D 电影", "en": "Chinese-style CG 3D cinematic" },
    "medium": "3d",
    "render": "Cinematic 3D CG rendering … physically-based materials … film-grade colour grading …",
    "person": { "skin": "Real skin texture: visible pores … faces clean and beautiful …" },
    "place": { "world": "An imperial-era Chinese palace-and-garden world built as a 3D environment …" },
    "palette": "jade green, imperial red, gold leaf and deep lacquer black; …",
    "neg": {
      "defect": "text, watermark, logo, extra fingers, …",
      "medium": "photograph, photorealistic still, flat 2D illustration, anime, …",
      "scene": "people, human figures, characters, crowds, silhouettes of people, hands"
    },
    "rules": { "sceneUsesMediumNeg": true },
    "notes": "角色端 = render + person.skin + palette；场景端 = place.world + render + palette。",
    "version": 1
  }
}
```

## 为什么按「主体」分组

| 字段 | 给谁 | 写错会怎样（实测） |
| --- | --- | --- |
| `render` | **三端共用** | 写进人物词 → 场景提示词描述皮肤，场景图里长出人；写进建筑词 → 角色头像糊上墙 |
| `person.skin` | 只给角色 | 漏写 → 人物皮肤像塑料 |
| `place.world` | 只给场景 | 漏写 → 场景没有地点信息，模型自己挑朝代 |
| `palette` | 三端共用 | — |

**光不进 style**：场景的光由 `art.json` 的 `lighting` 状态决定（换时段＝换提示词），
角色的光是固定的白底棚拍光（`character-refs` 自带）。v3 的全局 `light` 只有角色在借，
借来的却是「god rays through lattice」这种空间光，v4 已删除。

## 三端的取用口径

| 消费方 | 取哪几段 | 落到哪 |
| --- | --- | --- |
| character-refs | `render + person.skin + palette`；`neg.defect + neg.medium` | `asset.outfits.<id>.look` |
| novel-art（场景） | `place.world + render + palette`；`neg.defect + neg.scene (+ neg.medium)`；末尾追加空景守卫 | 每条场景 `image.prompt` 前缀 |
| novel-art（道具） | `render + palette`；`neg.defect + neg.scene (+ neg.medium)` | 每条道具 `image.prompt` 前缀 |
| storyboard / video | `render + palette`（**经关键帧参考图**，不拼文本） | 视频提示词的正文不写画风句；画风随关键帧参考图进入 |

**角色端永不拼 `place.world`；场景端永不拼 `person.skin`。**

## 负面词的三段

| 段 | 用途 | 为什么不合并 |
| --- | --- | --- |
| `neg.defect` | 画面缺陷（水印、手、过曝） | 与画风无关，三端都要 |
| `neg.medium` | 介质禁项（插画/照片/3D/塑料皮肤） | novel-art 规定「风格未定时不要禁画风词」，所以场景只在 `sceneUsesMediumNeg=true` 时合并 |
| `neg.scene` | 场景/道具专用（禁人、禁剪影、禁手） | 角色图里必须有人，不能合并进角色 |

## 校验

```bash
node scripts/style-plan.mjs --style style.json --check
```

硬错：schema 版本、必填字段、`medium` 非法、`render` 要的风格被 `neg.medium` 禁掉。
软警告：`render` 里出现人物词（该挪去 `person.skin`）或建筑词（该挪去 `place.world`）、`neg.scene` 为空、`label` 为空。

## 样片

```bash
node scripts/style-sample.mjs style.json --json
```

输出 `scene` 与 `character` 两段提示词。出两张图人审后再定稿——文字描述风格不可靠，看图才准。

## 迁移（v2/v3 → v4）

```bash
node scripts/style-migrate.mjs style.json --in-place
```

`renderChar → person.skin`、`world → place.world`、`light` 删除、`neg.scene` 补默认。

## 复用

- 跨项目：`node scripts/style-new.mjs --from 老项目/style.json --out style.json`（version+1）。
- 视觉复用：定稿样片入库成资产库的 `style` 类型（图片），出图时当 `ref_nodes` 用。
