// Assemble comparison boards from native captures. No model or app access is involved.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const [dir, reference, ...others] = process.argv.slice(2);
const read = (file) => JSON.parse(readFileSync(resolve(dir, file), 'utf8'));
const report = read('qa/contract.json'),
  summary = read('summary.json');
const images = { reference: resolve(reference) };
if (!summary.control) images.original = resolve(dir, 'static/original-2x.png');
const json = {};
const collect = (prefix, folder) => {
  for (const file of readdirSync(folder))
    if (file.endsWith('.png')) images[prefix + file.slice(0, -4)] = resolve(folder, file);
};
if (summary.rendered) {
  collect('m/', join(dir, 'motion'));
  collect('q/', join(dir, 'qa'));

  json.seams = read('qa/seams.json').poses;
  json.neck = read('qa/neck.json');
  for (const p of json.seams) p.pairs = p.pairs.filter((m) => m.status !== 'not_applicable');
}
const comparisonFrames = ['neutral', 'left', 'right', 'closed', 'mouth', 'armsLeft', 'skirtMax'];
for (const entry of others) {
  const [name, root] = entry.split('=');
  for (const k of comparisonFrames) images[name + '/' + k] = resolve(root, 'motion/' + k + '.png');
}
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ offline: true });
  await page.setContent('<input type=file multiple>');
  await page.locator('input').setInputFiles(Object.values(images));
  await page.exposeFunction('deliver', (key, bytes) =>
    writeFileSync(join(dir, key + '.png'), Buffer.from(bytes, 'base64')),
  );
  await page.evaluate(
    async ({ keys, report, summary, others, json, comparisonFrames }) => {
      const files = [...document.querySelector('input').files];
      const bank = {};
      for (const [i, k] of keys.entries()) bank[k] = await createImageBitmap(files[i]);
      const ink = '#182337',
        muted = '#56667d',
        accent = '#364fb7';
      let c;
      function type(s, x, y, w = 21, col = ink, weight = 530) {
        c.fillStyle = col;
        c.font = weight + ' ' + w + 'px "PingFang SC", "Helvetica Neue", sans-serif';
        c.fillText(s, x, y);
      }
      function board(w, h, title, note) {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        c = canvas.getContext('2d');
        c.fillStyle = '#fff';
        c.fillRect(0, 0, w, h);
        type(summary.label.toUpperCase(), 30, 48, 25, accent, 680);
        type(title, 240, 49, 32, ink, 670);
        type(note, 30, 91, 19, muted, 450);
      }
      const done = (name) => window.deliver(name, c.canvas.toDataURL().split(',')[1]);
      function tile(id, x, y, w, h, box) {
        const img = bank[id];
        if (!img) throw Error('No capture ' + id);
        c.fillStyle = '#eff3f9';
        c.fillRect(x, y, w, h);
        const [a, b, sw, sh] = box ?? [0, 0, img.width, img.height];
        const r = Math.min(w / sw, h / sh);
        c.imageSmoothingQuality = 'high';
        c.drawImage(img, a, b, sw, sh, x + (w - sw * r) / 2, y + (h - sh * r) / 2, sw * r, sh * r);
      }
      if (!summary.control) {
        const split = summary.mode === 'separated-expressions';
        board(
          1512,
          887,
          '参考图与矢量结果',
          split
            ? '中间为自动分离原生表情后的中性页。右侧使用同一份表情图形，未重画或调整位置。'
            : '左侧是实际输入，中间为浏览器直接光栅化的 SVG。右侧使用原生 Studio WebGL2 默认姿态。',
        );
        for (const [i, id] of ['reference', 'original', 'm/neutral'].entries()) {
          const x = 30 + i * 488;
          type(['输入参考图', split ? '分离表情后的 SVG' : '原始 SVG', 'WebGL2 中性帧'][i], x, 141, 24);
          if (bank[id]) tile(id, x, 164, 476, 634);
          else type('未能自动绑定', x, 238);
        }
        type(
          '严格命中  ' + report.strictLeaves + ' / ' + report.totalLeaves + ' 个绘制叶节点',
          30,
          845,
          21,
          accent,
        );
        type(
          split
            ? '自动设为隐藏  ' + summary.displayCorrections.length + ' 组'
            : '手工改映射  ' + report.manualMappings,
          518,
          845,
          21,
          accent,
        );
        type('自动输出  ' + (summary.parts ?? 0) + ' 层', 1006, 845, 21, accent);
        await done('identity');
      }
      if (!summary.rendered) return;
      const f = report.tightBoxes.face_base;
      const faceSize = Math.max(f.w, f.h) * 1.44;
      const face = [f.x + f.w / 2 - faceSize / 2, f.y + f.h / 2 - faceSize / 2, faceSize, faceSize];
      board(
        1530,
        1325,
        '原生动作与表情',
        '上排为原画布全景。下两排在相同窗口放大面部，闭眼和张嘴按角色包实际提供的图层显示。',
      );
      const skirt = !!report.tightBoxes.skirt_pleated;
      const full = ['neutral', 'armsLeft', 'armsRight', 'skirtMin', 'skirtMax'];
      for (const [i, id] of full.entries()) {
        const x = 30 + 296 * i;
        type(
          [
            '中性',
            '左倾 · 摆臂',
            '右倾 · 摆臂',
            skirt ? '裙摆 · 最小' : '物理帧一',
            skirt ? '裙摆 · 最大' : '物理帧二',
          ][i],
          x,
          140,
        );
        tile('m/' + id, x, 160, 286, 382);
      }
      for (const [i, id] of [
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
      ].entries()) {
        const x = 30 + 296 * (i % 5),
          y = 603 + Math.floor(i / 5) * 354;
        type(
          [
            '左转 −30°',
            '中性',
            '右转 +30°',
            '抬头 +30°',
            '低头 −30°',
            '视线向左',
            '视线向右',
            '双眼闭合',
            '单眼闭合',
            '张嘴 1.0',
          ][i],
          x,
          y,
        );
        tile('m/' + id, x, y + 18, 286, 286, face);
      }
      await done('poses');
      board(
        1450,
        870,
        '下颌与颈部',
        '上排为完整帧，下排隔离脸底和躯干。浅灰蓝表示透明区域。读数含向侧面开口的外轮廓空白。',
      );
      const crop = [f.x + f.w / 2 - f.w * 0.55, f.y + f.h - f.w * 0.34, f.w * 1.1, f.w * 0.68];
      for (const [i, t] of ['TURN_LEFT', 'NEUTRAL', 'TURN_RIGHT'].entries()) {
        const x = 30 + 467 * i,
          { metric: m } = json.neck.find((j) => j.label === t);
        type(['左转 −30°', '中性', '右转 +30°'][i], x, 144, 22);
        tile('m/' + ['left', 'neutral', 'right'][i], x, 161, 455, 284, crop);
        tile('q/neck-' + t.toLowerCase(), x, 458, 455, 284, crop);
        if (m.status === 'exempt') {
          type('颈部有衣物遮挡，皮肤连接免检', x, 787, 21, accent);
          continue;
        }
        type(
          (m.status === 'connected' ? '连接' : '需复查') + '   ' + m.contacts + ' / ' + m.samples + ' 列接触',
          x,
          787,
          21,
          accent,
        );
        type('空白 ' + m.gapPixels + ' px    其中侧缘 ' + (m.edgeGapPixels ?? 0) + ' px', x, 825, 18, muted);
      }
      await done('neck');
      const pairs = json.seams[0].pairs.slice(1);
      if (pairs.length) {
        const w = Math.max(1480, pairs.length * 300 + 50),
          col = (w - 50) / pairs.length;
        board(
          w,
          1004,
          '肩部与服装连接',
          '每格只显示对应部件对。由上到下为中性、左倾和右倾，数字为接触测线数 / 总测线数。',
        );
        for (const [r, idx] of [0, 5, 6].entries()) {
          const pose = json.seams[idx];
          for (const [i, metric] of pose.pairs.slice(1).entries()) {
            const x = 30 + i * col,
              y = 160 + r * 278;
            const [u, d] = metric.pair;
            const a = report.tightBoxes[u],
              b = report.tightBoxes[d];
            const side = d.endsWith('_L') ? '左' : '右';
            const cuff = u.startsWith('sleeve'),
              waist = d === 'skirt_pleated' || d.startsWith('leg_');
            // The lower tip of a draped sleeve can reach the ankles.
            // Show the measured upper-arm attachment instead of that tip.
            const cy = waist ? b.y + f.h * 0.1 : cuff ? Math.max(a.y, b.y) + 0.18 * f.h : b.y + 0.26 * f.h;
            const cx = waist
              ? b.x + b.w / 2
              : cuff
                ? d.endsWith('_L')
                  ? Math.max(a.x, b.x) + 0.25 * f.w
                  : Math.min(a.x + a.w, b.x + b.w) - 0.25 * f.w
                : d.endsWith('_L')
                  ? (a.x + a.w + b.x) / 2
                  : (b.x + b.w + a.x) / 2;
            const sw = waist ? f.w * 1.95 : f.w * 1.32,
              sh = (sw * 230) / (col - 12);
            type(
              (waist ? (d.startsWith('leg_') ? side + '腿根' : '裙腰') : side + (cuff ? '袖臂' : '肩')) +
                '    ' +
                metric.contacts +
                ' / ' +
                metric.samples,
              x,
              y - 15,
              20,
              metric.status === 'gap' ? '#b33151' : ink,
            );
            tile('q/' + u + '-' + d + '-' + pose.pose.toLowerCase(), x, y, col - 12, 230, [
              cx - sw / 2,
              cy - sh / 2,
              sw,
              sh,
            ]);
          }
        }
        await done('joints');
      }
      if (others.length) {
        const sets = [...others, 'm'];
        board(
          270 + comparisonFrames.length * 250,
          134 + 315 * sets.length,
          '同机实拍对照',
          '各行按相同姿态和 864 × 1152 逻辑画布取样。不同画风、构图和动作幅度均按原包保留。',
        );
        for (const [i, k] of comparisonFrames.entries()) {
          const x = 245 + i * 250;
          type(['中性', '左转 −30°', '右转 +30°', '闭眼', '张嘴', '倾斜摆臂', '裙摆物理帧'][i], x, 130);
          for (const [j, s] of sets.entries()) {
            const y = 150 + 315 * j;
            if (!i) type(s === 'm' ? summary.label : s, 30, y + 118, 22, accent, 620);
            tile(s + '/' + k, x, y, 235, 299);
          }
        }
        await done('comparison');
      }
    },
    {
      keys: Object.keys(images),
      report,
      summary,
      json,
      others: others.map((o) => o.split('=')[0]),
      comparisonFrames,
    },
  );
} finally {
  await browser.close();
}
