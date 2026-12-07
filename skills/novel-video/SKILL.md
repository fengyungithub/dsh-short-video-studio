---
name: novel-video
description: 把分镜段编排成可执行的视频生成计划：按 cut 边界拆 H3 chunk、重写每个 chunk 的 H3 prompt 与 Picture 对齐、生成 video-plan.json；视频产物仍用画布 video 节点，按 ⑦ 视频 分组，并用 meta.segmentKey 关联分镜段。
---

# novel-video

## 定位

`novel-storyboard` 管“怎么拍”，`novel-video` 管“怎么渲”。

本 skill **不写分镜**，也**不直接发明视频节点 kind**；它负责：

- 读 `storyboard.json`
- 按 cut 边界拆 chunk
- 重写每个 chunk 的 H3 prompt
- 生成 `video-plan.json`
- 指导/编排 `comfy_generate_video`、自检、拼接

## Step 0 前置（缺一不可）

1. **采纳门声明**：`canvas_set_state({ gatesFromSkill: 'novel-video' })`。首次生成会被拒一次（引导先问用户），用户确认后 `canvas_set_state({ gatesConfirmed: true })`。
   不采纳 = H3 契约按形状兜底成 `minimax-h3-ref2va` 六段式，而分镜产出的是 I2VA 三段式——**自己的提示词会被自己的门拒掉**（实测）。
2. **把画幅落到项目**：`storyboard.json` 的 `aspectRatio` 只是分镜合同，生成工具读的是项目设置。开局 `canvas_set_state({ aspectRatio: board.aspectRatio })`。
   不写这一步，9:16 分镜会按项目默认 16:9 静默出横屏（实测 480×832 vs 832×480 由这一步决定）。
3. **关键帧必须已出**：每个 cut 一个 `kf-<段号>-<切序>` 节点。缺帧时用
   `canvas_generate_keyframe({ segment_node_id, cut_index })`（与画布详情页按钮**同一实现**，TUI/飞书也走它）。
   帧没出就不要调 `comfy_generate_video`：`refs` 解析不到会直接 `ref-unresolved`，不会静默降级。

## Step 1 plan

```bash
node scripts/plan.mjs <storyboard.json> \
  --out <输出目录>/video-plan.json \
  --tier balanced
```

输出：

```jsonc
{
  "schemaVersion": 1,
  "skill": "novel-video",
  "tier": "balanced",
  "maxFrames": 277,
  "segments": [
    {
      "segmentKey": "storyboard:episodes[0].segments[0]",
      "segmentId": "E01-01",
      "duration": 15,
      "chunks": [
        {
          "planId": "E01-01-1",
          "start": 0,
          "seconds": 10.125,
          "length": 243,
          "cutIndexes": [0,1,2],
          "pictureRefs": ["...cut0.png", "...cut1.png", "...cut2.png"],
          "prompt": "chunk 专用 H3 prompt"
        }
      ]
    }
  ]
}
```

## 档位

- 项目配置 `mode` 优先；
- **生成档位由项目配置决定**（`video.tier`，默认 `balanced`），`--tier` 只是这个脚本做帧网格规划时的本地参数，**不会传给生成工具**；
- 它与项目 `video.tier` 不一致时，以项目配置为准（脚本算多了/算少了帧数会被工具侧容量门拦）。

maxFrames：

- fast：303
- balanced / quality：277（保守网格）

## Step 2 生成 chunk

对每个 chunk：

1. 用 `chunk.refs`（形如 `kf-E01-01-0` 的**帧节点 id**）直接当参考；不再把 `pictureRefs` 物化成节点。
   `refs` 由 `keyframeRef(segmentId, cutIndex)` 确定性生成，与插件侧 `keyframeNodeId()` 同一规则；
   `pictureRefs` 只用于导出/兼容。若某帧还没出图（refs 指向的节点不存在），先回 Step 1 出帧，不要临时拼路径。
2. 调：

```js
comfy_generate_video({
  type: 'r2v',
  prompt: chunk.prompt,
  ref_nodes: chunk.refs,
  length: chunk.length,
  shot_id: chunk.planId,
  title: `${chunk.planId} 片段`,
  group: '⑦ 视频',
})
```

3. 视频节点 meta 写入：

```jsonc
{
  "role": "video-clip",
  "segmentKey": "...",
  "segmentId": "E01-01",
  "planId": "E01-01-1",
  "chunkIndex": 0,
  "chunkStart": 0,
  "chunkLength": 243
}
```

## Step 3 自检

每个 clip：

- `extract_frame({ video_node: clip.nodeId, frame_index: 0 | 中 | -1 })` 抽首/中/末帧；
- 看图核对人物/构图/动作/字幕/音频；
- `canvas_record_check({ video_node: clip.nodeId, verdict: 'pass', frames: [...], checks: {...} })`。

未过：改 prompt / 换参考图 / 重渲本 chunk，**不要直接拼**。

## Step 4 拼接

- 段内 chunk → `E01-01 成片`；
- 集内段成片 → `E01 集成片`；
- 只用 `video_concat` 做硬切。

## 版本规则

- 同一 chunk 覆盖当前 clip；
- 失败/重试旧版本进回收站/历史，不并行多个当前节点；
- 重渲后 clip 批准失效。

## 不做

- 不写分镜；
- 不改 cut 结构；
- 不把视频塞进 segment.data；
- 不新增 video kind。
