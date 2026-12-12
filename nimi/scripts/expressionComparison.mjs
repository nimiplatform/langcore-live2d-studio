// Compare the source, separated neutral page and two real expression frames at the same face crop.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const dir = process.argv[2];
const { runs } = JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8'));
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ offline: true });
  const files = [],
    data = [];
  for (const run of runs) {
    const base = join(dir, 'run' + run.run);
    const contract = JSON.parse(readFileSync(join(base, 'initial/qa/contract.json')));
    for (const f of [
      'initial/static/original-2x.png',
      'separated/static/original-2x.png',
      'initial/motion/neutral.png',
      'initial/motion/closed.png',
      'initial/motion/mouth.png',
    ])
      files.push(join(base, f));
    data.push({
      run: run.run,
      version: run.version,
      face: contract.tightBoxes.face_base,
      hidden: run.hiddenGroups.filter((g) => g.hidden).length,
      aligned: run.hiddenGroups.filter((g) => g.aligned).length,
      corrected: run.displayCorrections.length,
    });
  }
  await page.setContent('<input type=file multiple>');
  await page.locator('input').setInputFiles(files);
  const png = await page.evaluate(async (rows) => {
    const src = [...document.querySelector('input').files];
    const c = document.createElement('canvas');
    c.width = 1620;
    c.height = 198 + rows.length * 244;
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, c.width, c.height);
    const text = (s, x, y, size = 21, color = '#142941', bold = 560) => {
      ctx.font = bold + ' ' + size + 'px "PingFang SC",Arial';
      ctx.fillStyle = color;
      ctx.fillText(s, x, y);
    };
    text('一份原画，两种默认显示策略', 30, 54, 34, '#17233d', 670);
    text(
      '每行使用同一份生成结果。前两列对照替换组是否默认隐藏，后三列为 Studio 原生姿态。',
      30,
      96,
      20,
      '#4c6277',
    );
    ['源 SVG', '自动分离后', '舞台 · 中性', '舞台 · 闭眼', '舞台 · 张嘴'].forEach((s, i) =>
      text(s, 222 + i * 275, 145, 23),
    );
    for (const [row, { run, version, face, hidden, aligned, corrected }] of rows.entries()) {
      const y = 165 + row * 244;
      text('Run ' + run, 30, y + 43, 26, '#3a50b5', 650);
      text(version, 30, y + 76, 20);
      text('原生隐藏  ' + hidden + '/3', 30, y + 120, 18);
      text('坐标对齐  ' + aligned + '/3', 30, y + 150, 18);
      text('自动纠正  ' + corrected + ' 组', 30, y + 180, 18);
      for (let j = 0; j < 5; j++) {
        const img = await createImageBitmap(src[row * 5 + j]);
        const x = 222 + j * 275,
          scale = img.width / 864,
          sw = Math.max(face.w * 1.18, face.h * 1.02);
        const sh = (sw * 223) / 264;
        ctx.fillStyle = '#edf1f8';
        ctx.fillRect(x, y, 264, 223);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(
          img,
          (face.x + face.w / 2 - sw / 2) * scale,
          (face.y + face.h * 0.62 - sh * 0.5) * scale,
          sw * scale,
          sh * scale,
          x,
          y,
          264,
          223,
        );
        img.close();
      }
    }
    return c.toDataURL().split(',')[1];
  }, data);
  writeFileSync(join(dir, 'comparison/expressions.png'), Buffer.from(png, 'base64'));
} finally {
  await browser.close();
}
