# 场景语义 DSL 示例

`teahouse.json` 是 EXP-3D-01 那间茶馆后厨的 DSL 版本（13 props / 38 primitives / 3 cameras）。
它和手写蓝图（23 box + 8 cylinder）描述的是同一个场景，但只写关系、不写坐标。

用法：

```bash
npm run scene:dsl:selftest                       # 44 项编译规则自测
npm run scene:dsl -- --dsl examples/scene-dsl/teahouse.json            # 只编译
npm run scene:dsl -- --dsl examples/scene-dsl/teahouse.json --json      # 看 node batch changes
topview-3d-cli project init /tmp/scene && \
  npm run scene:dsl -- --dsl examples/scene-dsl/teahouse.json --apply --project /tmp/scene
```

契约见 `docs/scene-dsl.md`。

## 镜头表 → 相机

`teahouse.shots.md` 是七列镜头表示例（`space:` 词典 + 4 条 `CAM:`）；
`teahouse.withcams.json` 是它编译并合并进 DSL 的结果（相机 + 站位替身）。

```bash
npm run shot:plan -- --table examples/scene-dsl/teahouse.shots.md \
  --dsl examples/scene-dsl/teahouse.json --out /tmp/teahouse.withcams.json
npm run scene:dsl -- --dsl /tmp/teahouse.withcams.json --apply --project /tmp/scene
```

契约见 `docs/shot-plan.md`。
