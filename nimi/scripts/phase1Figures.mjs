// Contact sheets from the actual captured PNGs. Crops below are in logical pixels.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dir = process.argv[2];
const read = (file) => JSON.parse(readFileSync(resolve(dir, file), 'utf8'));
const browser = await chromium.launch({ channel: 'chrome' });
const turns = ['TURN_LEFT', 'NEUTRAL', 'TURN_RIGHT'];
const files = [
  ...['reference', 'baked-stack-1x', 'baked-neutral', 'dynamic-neutral'].map((f) => 'static/' + f),
  ...[
    'neutral',
    'up',
    'down',
    'left',
    'right',
    'armsLeft',
    'armsRight',
    'mouth',
    'wink',
    'closed',
    'gazeLeft',
    'gazeRight',
    'skirtMin',
    'skirtMax',
  ].map((f) => 'motion/' + f),
  ...['v2', 'v4', 'svg'].flatMap((k) =>
    turns.flatMap((t) => ['qa/' + k + '-pair-' + t, 'qa/' + k + '-full-' + t]),
  ),
  ...['landmarks', 'NEUTRAL', 'TURN_LEFT', 'TURN_RIGHT', 'LEAN_LEFT', 'LEAN_RIGHT'].map((f) => 'jpeg/' + f),
  'qa/replace-repair',
  'qa/replace-intact',
  'qa/scarf-poses',
  'qa/collar_high-poses',
];
try {
  const page = await browser.newPage({ offline: true });
  await page.setContent('<input type=file multiple>');
  await page.locator('input').setInputFiles(files.map((f) => resolve(dir, f + '.png')));
  await page.exposeFunction('writeFigure', (name, data) =>
    writeFileSync(resolve(dir, name + '.png'), Buffer.from(data, 'base64')),
  );
  await page.evaluate(
    async ({ files, turns, neck, gaps, deltas, physics }) => {
      const pictures = {};
      const sources = [...document.querySelector('input').files];
      for (const [i, key] of files.entries()) pictures[key] = await createImageBitmap(sources[i]);
      let ctx;
      const ink = '#17233d',
        muted = '#54647b',
        blue = '#3b54bb';
      function text(msg, x, y, size = 22, color = ink, weight = 550) {
        ctx.font = weight + ' ' + size + 'px "PingFang SC", "Helvetica Neue", sans-serif';
        ctx.fillStyle = color;
        ctx.fillText(msg, x, y);
      }
      function board(w, h, number, title, subtitle) {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        ctx = c.getContext('2d');
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, w, h);
        text(number, 32, 58, 36, blue, 700);
        text(title, 110, 58, 36, ink, 650);
        text(subtitle, 32, 101, 20, muted, 450);
      }
      const save = (name) => window.writeFigure(name, ctx.canvas.toDataURL().split(',')[1]);
      function tile(source, x, y, w, h, crop, crisp = false) {
        const img = pictures[source];
        ctx.fillStyle = '#edf1f8';
        ctx.fillRect(x, y, w, h);
        ctx.imageSmoothingEnabled = !crisp;
        ctx.imageSmoothingQuality = 'high';
        const [sx, sy, sw, sh] = crop ?? [0, 0, img.width, img.height];
        const r = Math.min(w / sw, h / sh);
        ctx.drawImage(img, sx, sy, sw, sh, x + (w - sw * r) / 2, y + (h - sh * r) / 2, sw * r, sh * r);
      }
      const titles = ['左转  −30°', '中性  0°', '右转  +30°'];
      board(
        1544,
        1060,
        '01',
        '从整图到原生舞台',
        '同一画布和取景。上排显示整人，下面放大眼眉和刘海。各列误差均相对随附的 864 × 1152 参考图。',
      );
      const staticNames = ['reference', 'baked-stack-1x', 'baked-neutral', 'dynamic-neutral'];
      const captions = ['原 SVG 参考光栅', '按原顺序复叠', 'WebGL2  ·  原画阴影', 'WebGL2  ·  动态阴影'];
      for (const [i, id] of staticNames.entries()) {
        const x = 32 + i * 372;
        text(captions[i], x, 150, 24);
        tile('static/' + id, x, 174, 360, 480);
        tile('static/' + id, x, 670, 360, 252, [332, 138, 200, 140]);
        const d = deltas.find((m) => m.a === 'reference' && m.b === id);
        text(d ? 'RGBA MAE  ' + d.maeRGBA.toFixed(4) : '基准图', x, 966, 22, blue);
        text(d ? '差异像素  ' + d.pct.toFixed(2) + '%' : '逻辑画布  864 × 1152', x, 1007, 20, muted);
      }
      await save('static/comparison');
      board(
        1564,
        1288,
        '02',
        '动作、表情与裙摆',
        '原生 WebGL2 实拍。上排为整人，下两排为局部放大。闭眼和开口使用合成测试图层，裙摆取自原生物理引擎。',
      );
      for (const [i, name] of ['neutral', 'armsLeft', 'armsRight', 'skirtMin', 'skirtMax'].entries()) {
        const x = 32 + 302 * i;
        const sway = (i === 3 ? physics.minFrame : physics.maxFrame).ParamSkirtSway;
        text(['中性', '躯干左倾 · 摆臂', '躯干右倾 · 摆臂'][i] ?? '裙摆  ' + sway.toFixed(2), x, 152, 22);
        tile('motion/' + name, x, 170, 292, 390);
      }
      const faces = [
        'left',
        'neutral',
        'right',
        'up',
        'down',
        'gazeLeft',
        'gazeRight',
        'closed',
        'wink',
        'mouth',
      ];
      const labels = [
        ...titles,
        '抬头  +30°',
        '低头  −30°',
        '视线左移',
        '视线右移',
        '双眼闭合',
        '单眼闭合',
        '张嘴  1.0',
      ];
      for (const [i, name] of faces.entries()) {
        const x = 32 + (i % 5) * 302,
          y = 612 + Math.floor(i / 5) * 340;
        text(labels[i], x, y, 21);
        tile('motion/' + name, x, y + 16, 292, 286, [278, 60, 307, 301]);
      }
      await save('motion/poses');
      board(
        1440,
        897,
        '03',
        '下颌与颈部的运动边界',
        '同一裁切框。短红线标记固定屏幕列 x = 404。下排仅渲染脸底与躯干，灰蓝色为空白。',
      );
      for (const [i, t] of turns.entries()) {
        const x = 32 + i * 464;
        const rec = neck.find((r) => r.label === t);
        text(titles[i], x, 153, 24);
        for (const [row, which] of ['full', 'pair'].entries()) {
          const y = 177 + row * 293;
          tile('qa/svg-' + which + '-' + t, x, y, 448, 280, [352, 251, 160, 100], true);
          ctx.fillStyle = '#db2857';
          ctx.fillRect(x + 146, y, 3, 28);
          ctx.fillRect(x + 146, y + 252, 3, 28);
        }
        text(
          rec.at404.overlap
            ? '该列重叠  ' + rec.at404.overlap + ' px'
            : '该列两层间隔  ' + rec.at404.gap + ' px',
          x,
          793,
          23,
          blue,
        );
        text('主体连接  ·  轮廓边缘空白 ' + rec.metric.edgeGapPixels + ' 像素', x, 838, 19, muted);
      }
      await save('motion/neck');
      board(
        1440,
        855,
        '04',
        '后发掩盖的断颈',
        '上排为完整中性帧，下排只保留相邻的两层。v2 的缺口在整图里被深色后发填满。',
      );
      for (const [i, k] of ['v2', 'v4', 'svg'].entries()) {
        const x = 32 + i * 464;
        text(['历史 v2  ·  断颈', '历史 v4  ·  已连接', 'SVG  ·  已连接'][i], x, 154, 23);
        for (const [row, which] of ['full', 'pair'].entries()) {
          tile(
            'qa/' + k + '-' + which + '-NEUTRAL',
            x,
            176 + row * 292,
            448,
            280,
            [352, k === 'svg' ? 251 : 220, 160, 100],
            true,
          );
        }
        text(
          '源纹理空白 ' + gaps[i].gapPixels + ' 像素，其中边缘 ' + gaps[i].edgeGapPixels,
          x,
          804,
          20,
          muted,
        );
      }
      await save('qa/neck-comparison');
      board(
        1464,
        1010,
        '05',
        '复杂场景的定位压力测试',
        '红色为自动定位，青色为人工参考点。右侧用手工描出的五块可见区域做运动测试，未补画遮挡区域。',
      );
      tile('jpeg/landmarks', 32, 146, 576, 768);
      text('整幅 JPEG 去背景后定位', 32, 955, 22, muted);
      for (const [i, t] of ['NEUTRAL', 'TURN_LEFT', 'TURN_RIGHT', 'LEAN_LEFT'].entries()) {
        const x = 628 + (i % 2) * 406,
          y = 146 + 415 * Math.floor(i / 2);
        tile('jpeg/' + t, x, y, 390, 356, [247, 207, 390, 385]);
        text(['人工轮廓 · 中性', '左转  −30°', '右转  +30°', '举手侧 · 躯干左倾'][i], x, y + 392, 21);
      }
      await save('jpeg/study');
      board(
        1480,
        729,
        '06',
        '局部替换与服装豁免',
        '每列取自发布前的内存候选。上排为中性，下排为复合转头。高领和围巾只豁免皮肤接缝。',
      );
      for (const [i, k] of [
        'replace-repair',
        'replace-intact',
        'collar_high-poses',
        'scarf-poses',
      ].entries()) {
        const x = 32 + i * 357;
        text(['v2 脸底重切后补颈', 'v4 躯干保持原样', '合成高领', '合成围巾'][i], x, 155, 22);
        tile('qa/' + k, x, 177, 344, 242, [152, 116, 128, 90]);
        tile('qa/' + k, x, 433, 344, 242, [583, 116, 128, 90]);
      }
      await save('qa/replacement');
    },
    {
      files,
      turns,
      neck: read('qa/svg-neck.json'),
      physics: read('motion/parameters.json'),
      gaps: ['v2', 'v4', 'svg'].map((k) => read('qa/' + k + '-source.json').metric),
      deltas: read('static/differences.json'),
    },
  );
} finally {
  await browser.close();
}
