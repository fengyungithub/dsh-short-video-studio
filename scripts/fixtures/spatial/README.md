# Spatial blockout fixtures (P1 prototype)

验证「同一套 3D 几何 + 每镜世界坐标相机 → RenderMesh 出图」，不是再生成 2D 卡。

## 文件
- `greybox.obj`：10×10 房间灰盒；北墙 z=-5 带方窗洞（x -0.9..0.9, y 1.2..2.8）；矮短墙 z=-3；左侧台阶；双面（正反 winding）。
- `plan-diagram.py`：画相机表平面图（世界 x,z），与 `spatial-blockout-render.mjs` 的相机一致。

## 用法
```bash
# 1) 渲染 4 个相机（需要本地 ComfyUI；会上传 OBJ 到 input/3d）
node scripts/spatial-blockout-render.mjs --out /tmp/blockout-render

# 2) 画相机表平面图
python3 scripts/fixtures/spatial/plan-diagram.py /tmp/blockout-render/plan-diagram.png
```

## 结果/限制
- `RenderMesh` 出的是灰盒静帧参考；不是最终画面，也不是视频控制条件。
- 控制条件（H3 Fun-ControlNet / Wan Fun / VACE / Uni3C）需要额外权重/patch，当前本地未装。
- 3D 文件上传走 ComfyUI `/upload/image`（`type=input`、`subfolder=3d`）；`Load3DAdvanced.viewport_state={}` 在 API 模式下可用。
