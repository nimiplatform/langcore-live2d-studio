// Frozen study prompts. Nimi Lab accepts at most 2000 characters on this route.
const prompts = {
  v1: `Live2D editable SVG contract v1. 仅绘制参考图中的单个主角。无论原图是坐姿、举手或复杂场景，都重构为正面、居中、站立的及膝立绘，头部端正，睁眼闭嘴微笑，双手自然下垂，双臂略离躯干呈放松 A-pose，耳尖和双手留安全边距。去掉所有背景、景物、动物、道具、文字和地面。忠实保留人物身份、原画五官和瞳色、发型发色、耳朵、花饰与头饰、服饰结构、纹样和配色。精致日系动漫矢量插画，清晰细腻的轮廓、柔和渐变和层次丰富的高光阴影。

必须输出单份透明 SVG，viewBox="0 0 864 1152" width="864" height="1152"，只用静态矢量图形和本地 defs。所有部件在这一页的原位自然叠合。以下是动画引擎读取的分组契约，必须严格使用 <g id="...">，名称大小写完全一致。每个部件一个唯一组，所有相关形状、线稿和着色都在该组内，不能用路径 id 代替组。严禁一个 path 混写左右袖口、眼线、侧发或其他不同部件。

Viewer's left = _R (x < 432，画面左侧，角色右侧)。Viewer's right = _L (x > 432，画面右侧，角色左侧)。所有成对部件都遵循此约定。按以下顺序由后到前绘制各组：
back_hair
leg_R, leg_L（若可见）
arm_R, arm_L（含手）
sleeve_R, sleeve_L（有袖时独立分层）
skirt_pleated（裙或服装下摆，含完整裙腰）
body_inner（完整颈部和穿衣躯干，覆盖裙腰）
collar_main, jacket_torso（按实际服装）
face_base（完整无五官脸底，仅保留柔和的原画刘海投影）
cat_ear_R, cat_ear_L（有猫耳时），headdress_main（若有其他头饰）
eye_R 内嵌五个子组 eye_R_sclera, eye_R_iris, eye_R_highlight_main, eye_R_lashes_upper, eye_R_lashes_lower
eye_L 内嵌五个子组 eye_L_sclera, eye_L_iris, eye_L_highlight_main, eye_L_lashes_upper, eye_L_lashes_lower
brow_R, brow_L, nose, blush, mouth_closed
三个隐藏替换组（见下）
hair_side_R, hair_side_L, hair_bangs

隐藏替换组必须真正绘制有效路径，默认不显示。<g id="eye_R_closed" display="none"> 和 <g id="eye_L_closed" display="none"> 分别在对应睁眼正中央画闭眼睫毛弧线。<g id="mouth_open" display="none"> 在闭嘴同一位置向下张开，内部必须有四个独立有色图形子组 mouth_cavity, mouth_teeth, mouth_tongue, mouth_lip_open。正常画面只能看到睁眼与闭嘴。

为运动画出遮挡后的完整形状，颈顶在下颌后方全宽延伸至少脸高的 25%，支持 ±30° 转头。裙腰向上深入衣摆后。双臂与袖子根部都要深入躯干肩部内侧充分搭接，袖口压住手臂，不留缝。返回前逐项核对组名、左右、三个隐藏组及遮挡。`,
  v2: `Live2D editable SVG contract v2. 仅绘制参考图中的单个主角。无论原图是坐姿、举手或复杂场景，都重构为正面、居中、站立的及膝立绘，头部端正，睁眼闭嘴微笑，双手自然下垂，双臂略离躯干呈放松 A-pose，耳尖和双手与宽袖两侧留足运动边距，所有手指可见。去掉所有背景、景物、动物、道具、文字和地面。忠实保留人物身份、原画五官和瞳色、发型发色、耳朵、花饰与头饰、服饰结构、纹样和配色。精致日系矢量插画，匹配原图的脸部比例与发色明暗，勿幼化或加大眼睛。保留原画的暗部、反光、厚涂色块和褶皱层次，使用柔和多色渐变。

必须输出单份透明 SVG，viewBox="0 0 864 1152" width="864" height="1152"，只用静态矢量图形和本地 defs。所有部件在这一页的原位自然叠合。以下是动画引擎读取的分组契约，必须严格使用 <g id="...">，名称大小写完全一致。每个部件一个唯一组，所有相关形状、线稿和着色都在该组内，不能用路径 id 代替组。严禁一个 path 混写左右袖口、眼线、侧发或其他不同部件。

Viewer's left = _R (x < 432，画面左侧，角色右侧)。Viewer's right = _L (x > 432，画面右侧，角色左侧)。所有成对部件都遵循此约定。按以下顺序由后到前绘制各组：
back_hair
leg_R, leg_L（若可见）
arm_R, arm_L（含手）
sleeve_R, sleeve_L（有袖时独立分层）
skirt_pleated（裙或服装下摆，含完整裙腰）
body_inner（完整颈部和穿衣躯干，覆盖裙腰）
collar_main, jacket_torso（按实际服装）
face_base（完整无五官脸底，仅保留柔和的原画刘海投影）
cat_ear_R, cat_ear_L（有猫耳时），headdress_main（若有其他头饰）
eye_R 内嵌五个子组 eye_R_sclera, eye_R_iris, eye_R_highlight_main, eye_R_lashes_upper, eye_R_lashes_lower
eye_L 内嵌五个子组 eye_L_sclera, eye_L_iris, eye_L_highlight_main, eye_L_lashes_upper, eye_L_lashes_lower
brow_R, brow_L, nose, blush, mouth_closed
三个隐藏替换组（严格复制下方 XML 开始标签）
hair_side_R, hair_side_L, hair_bangs

CRITICAL SVG SOURCE REQUIREMENT. The neutral SVG must render correctly when opened directly in a browser. Keep these exact XML opening tags including BOTH attributes. Do not omit or strip them:
<g id="eye_R_closed" display="none" visibility="hidden">
<g id="eye_L_closed" display="none" visibility="hidden">
<g id="mouth_open" display="none" visibility="hidden">
这是三个独立的同级替换组，每组都画完后闭合。两个闭眼组分别以对应睁眼中心为基准画真实的闭眼睫毛弧线。mouth_open 在闭嘴同一中心向下张开，内含四个有色图形子组 mouth_cavity, mouth_teeth, mouth_tongue, mouth_lip_open。三个替换组必须在 SVG 源码中存在，但默认完全不可见。不得在睁眼瞳孔上看到闭眼线，不可露出牙齿或舌头。

运动遮挡：body_inner 颈部上端是实心且略宽的圆头柱，整段颈宽均向下颌后方延伸至少脸高的 25%，直至耳根附近，颈侧不要中途内收形成缺角。裙腰上缘向上深入上衣后方至少半个眼距。每个 sleeve 和 arm 都从同一肩关节起画，袖根是圆滑凸弧，向身侧衣料内伸入至少 0.5 个眼距，藏在肩线以下。不要让袖根尖角突到肩线外。宽袖从肩部一直连到手腕，不能在肩片与袖身之间断开。最后核对三个替换组均保留 display="none" 和 visibility="hidden"。`,
} as const;

// Single-variable visibility control. Preserve the v2 composition and drawing instructions.
const frozen = {
  ...prompts,
  'v2-opacity': prompts.v2
    .replace('contract v2.', 'contract v2-opacity.')
    .replace('including BOTH attributes', 'including zero group opacity')
    .replaceAll('display="none" visibility="hidden"', 'opacity="0"')
    .replace('display="none" 和 visibility="hidden"', 'opacity="0"'),
  v3: `Live2D editable SVG contract v3. 只画参考图中唯一主角。去掉原场景、背景、道具、动物、文字和地面，坐姿或举手改为正面站姿。透明页面，居中全身立绘，发尖到鞋底与两侧手指都留运动边距。头正、睁眼、闭嘴浅笑，肩膀放松，双臂略离身体向下呈 A-pose，手指自然伸展。保留原图发色明暗、瞳色、肤色、五官、头饰、服饰结构、面料、花纹和不对称层次。细致矢量线稿与柔和渐变，保留厚涂暗部与反光。

比例保真锁：以原图瞳距为尺，严格匹配嘴高处可见脸宽/瞳距、眼线到腰线距离/瞳距、肩宽/腰宽和原始头身比。保持下颌瘦削度和发量，纤细 V 脸不可拉宽下脸、圆润化脸颊、放大眼睛或加厚头发。Q 版保留原本二至三头身大头短肢，禁止擅自拉成七头身。非 Q 版不要幼化。仅改变姿态，不改变体型。

单份 SVG，xmlns="http://www.w3.org/2000/svg" viewBox="0 0 864 1152" width="864" height="1152"。用静态 path、基本图形、局部渐变和 clipPath。每个部件独立且唯一的 <g id="...">，名称严格区分大小写。线、填色、光影放在所属部件内，全部原位重叠，不能用 path id 替代组。严禁同一 path 混写两眼、两臂、左右袖口、左右头发或不同部件。Viewer's left = _R（画面左 x<432，角色右），Viewer's right = _L（画面右 x>432，角色左）。单侧配件只保留原来的那一侧。

以下按从后到前的遮挡顺序列出组名。「必」每项都要画。「选」只在角色确有此结构时画，没有必须直接省略，不得创造假部件或留空组，不画未列名的独立部件。
选 back_hair（短发可无或极短），twintail_R, twintail_L
选 leg_R, leg_L（含鞋袜，裤装含各自裤腿）
必 arm_R, arm_L（完整手臂和手）
选 sleeve_R, sleeve_L（无袖或极短袖直接归手臂，省略袖组）
选 skirt_pleated（仅裙装，长裤或短裤绝不画裙或此组，裤腰画在 body_inner）
必 body_inner（完整颈部和穿衣躯干，衔接下装）
选 bodice_main, jacket_torso, collar_main, strap_R, strap_L, waist_ribbon, ribbon_R, ribbon_L。实际遮颈的高领用 collar_high，围巾用 collar_scarf，两者都只在真实存在时画
选 ear_R, ear_L
必 face_base（无五官的完整脸底，含柔和原画刘海投影）
选 cat_ear_R, cat_ear_L, headdress_main
必 eye_R 内嵌五个独立组 eye_R_sclera, eye_R_iris, eye_R_highlight_main, eye_R_lashes_upper, eye_R_lashes_lower
必 eye_L 内嵌五个独立组 eye_L_sclera, eye_L_iris, eye_L_highlight_main, eye_L_lashes_upper, eye_L_lashes_lower
必 brow_R, brow_L, nose, mouth_closed
选 blush
必 三个真实有色替换组，复制下列开始标签，每组画完后闭合，绝对保留组级 opacity="0"：
<g id="eye_R_closed" opacity="0">
<g id="eye_L_closed" opacity="0">
<g id="mouth_open" opacity="0">
两闭眼睫毛弧线分别对齐睁眼中心。张嘴沿闭嘴中心向下张开，内嵌四组 mouth_cavity, mouth_teeth, mouth_tongue, mouth_lip_open。默认看不见三个替换组。
选 hair_side_R, hair_side_L（无鬓发或长侧发必须省略）
必 hair_bangs
选 ahoge

颈部全宽向颌后延伸至少脸高的 25%，颈顶略宽，支持 ±30° 转头。裙腰或裤腿根部向上深入躯干后方。臂和袖同一肩关节，肩袖根部画圆滑凸弧，向衣料内搭接至少半个瞳距，藏于肩线下。长袖从肩部连到腕部，袖口压住手臂。检查左右、组名、比例与三个 opacity="0" 后交付。`,
} as const;

// Paired measurement control. Keep drawing, naming and overlap rules frozen.
export const SVG_PROMPTS = {
  ...frozen,
  'v3.1': frozen.v3
    .replace('contract v3.', 'contract v3.1.')
    .replace(
      '仅改变姿态，不改变体型。',
      '仅改变姿态，不改变体型。对照原图量两侧袖根顶部之间的肩宽（不计披肩与飘带）和同一腰带中线处的衣料外宽，保持两者之比。不要为 A 姿势收窄肩膀或放宽腰。叠好侧发后复核嘴高处露出的脸宽，不要靠发束遮颊改变脸型。',
    ),
} as const;
