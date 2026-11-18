# 本地示例（MiniMax-H3-Image 提示词）

下面是本插件口径下的完整样本，`scripts/check_prompt.mjs --self-test` 会拿它们回归：✅ 样本必须 0 error，❌ 样本必须被判出问题。区块引用（`> `）里是 prompt 原文；`mode=` 注解告诉检查器按哪种模式判。

规则来源：`references/t2i-en.txt`、`references/edit-en.txt`（官方原文）+ `references/plugin-integration.md`（本地差异）。

## 文生图

**✅ 好（mode=t2i）**

> A studio product photograph of a matte ceramic pour-over dripper and its matching carafe, arranged on a pale travertine plinth against a seamless warm off-white backdrop. The composition is a quiet vertical still life, with the carafe occupying the lower centre, the dripper seated on its rim, and a single folded linen cloth entering from the lower right. A small brass spoon lies on the plinth at the left of the carafe, angled toward the viewer, and a loose scatter of three coffee beans sits in the upper-left area for scale. The camera sits at counter height and slightly above the rim of the dripper, so both openings stay visible and the interior ribs of the rim read clearly. The ceramic has a soft satin glaze with fine visible grain, subtle throwing ridges around the belly, and a thin unglazed foot ring. The carafe glass is clear with a faint green edge, its surface clean and unmarked, showing a single vertical highlight down the left side. Soft diffused daylight comes from a large scrim above and slightly behind the set, wrapping the rims in a thin bright edge and leaving a long gentle shadow toward the lower right of the frame. The background stays evenly lit so the objects sit forward with generous empty space around them. The image contains no text, letters or numbers.

**❌ 差（mode=t2i）**

> Create a stunning masterpiece product shot of a ceramic coffee set, Aspect ratio: 16:9, ultra detailed, 8K. Negative prompt: blurry, extra limbs. Please make sure the light is nice.

## 角色卡

**✅ 好（mode=card）**

> A character reference sheet on a pure mid-grey background, showing one full-body character in three panels side by side. The sheet contains no text, letters or numbers, with no labels, no panel numbers and no watermark anywhere. The three panels share one scale, one ground line and one light direction. The left panel shows the character facing the viewer, the middle panel shows the same character in profile facing frame-left, and the right panel shows the same character from behind. The character is a lean young adult with short dark hair, a calm neutral expression, a charcoal canvas jacket with visible topstitching, a soft grey knit crew-neck beneath it, straight dark trousers with a faint sheen, and worn brown leather boots with scuffed toes. Hands hang relaxed at the sides, shoulders level, feet planted hip-width apart. The same body proportions, clothing details and hair silhouette repeat in every panel. Soft even studio light comes from a large source in front and slightly above, giving gentle shading on the jacket folds and a clean short shadow under each boot. The background stays flat and empty so the silhouette reads clearly against it.

## 参考图编辑

**✅ 好（mode=edit）**

> The red ceramic cup at the left of `<Picture 1>` is `<Subject 1>`. The lemon at the right of `<Picture 1>` is `<Subject 2>`. The target image shows `<Subject 1>` with a deep cobalt blue glaze under the same light as the source. `<Subject 1>` is partially preserved, its shape, rim thickness, handle, position and scale remain while its surface colour changes. `<Subject 2>` is fully preserved. The blue glaze follows the existing shading and specular highlight of `<Subject 1>`, with a slightly deeper tone in the shadowed lower half of the cup. The tabletop, the crumpled linen and the soft daylight entering from the upper left stay unchanged, and no other lettering is added anywhere in the frame.

**❌ 差（mode=edit）**

> Change the sky in the first image to a warm sunset, and keep the flying pig exactly as it is. Make it more dramatic and cinematic, 16:9.

## 要点提醒

- 好样本里**没有** `Aspect ratio:` 行、没有画幅字面量、没有质量词、没有指令动词——这三样都是检查器的 error。
- 卡类样本**不出现任何引号文字**，并显式写了「无文字」；单视图请从三视图裁（`image_crop(panel=0, panels=3)`），不要单独文生图。
- 编辑样本是**一整段**，只用 `<Picture N>` / `<Subject N>`，不用「第一张图」「image A」。
