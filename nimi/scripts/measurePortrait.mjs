// Post-render review only. Compare each group to its first (reference) image.
// All coordinates are observations in an external report, never rig inputs.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
const folder = process.argv[2];
const { rows, columns = 3 } = JSON.parse(readFileSync(join(folder, 'readings.json'), 'utf8'));
if (!Number.isInteger(columns) || columns < 2 || rows.length % columns)
  throw Error('Use complete rows with one reference and at least one result.');
const metrics = rows.map(({ name, eyes: [lx, ly, rx, ry], cheek, hair, belt, shoulders, figure }) => {
  const distance = Math.hypot(rx - lx, ry - ly);
  const width = ([a, b]) => (b - a) / distance;
  const length = (belt[2] - (ly + ry) / 2) / distance;
  return {
    name,
    distance,
    cheek: width(cheek),
    hair: width(hair),
    shoulders: width(shoulders),
    belt: width(belt),
    eyeToBelt: length,
    beltAspect: width(belt) / length,
    shoulderToWaist: width(shoulders) / width(belt),
    // Crown (excluding ornaments), chin, sole. No estimate for seated or cropped art.
    heads: figure ? (figure[2] - figure[0]) / (figure[1] - figure[0]) : null,
  };
});
const deltas = metrics.flatMap((m, i) =>
  i % columns !== 0
    ? [
        {
          name: m.name,
          ...Object.fromEntries(
            ['cheek', 'hair', 'shoulders', 'belt', 'eyeToBelt', 'beltAspect', 'shoulderToWaist', 'heads'].map(
              (k) => {
                const ref = metrics[i - (i % columns)][k];
                return [k, m[k] === null || ref === null ? null : 100 * (m[k] / ref - 1)];
              },
            ),
          ),
        },
      ]
    : [],
);
writeFileSync(
  join(folder, 'measurements.json'),
  JSON.stringify({ units: 'inter-pupil distance', metrics, percentChanges: deltas }, null, 2),
);
console.table(deltas);
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const p = await browser.newPage({ offline: true });
  await p.setContent('<input type="file" multiple>');
  await p.locator('input').setInputFiles(rows.map((r) => resolve(folder, r.image)));
  const png = await p.evaluate(
    async ({ rows, metrics, columns }) => {
      const files = [...document.querySelector('input').files];
      const canvas = document.createElement('canvas');
      canvas.width = 60 + columns * 430;
      canvas.height = 190 + (rows.length / columns) * 874;
      const c = canvas.getContext('2d');
      c.fillStyle = 'white';
      c.fillRect(0, 0, canvas.width, canvas.height);
      const label = (s, x, y, size = 20, color = '#202d46') => {
        c.fillStyle = color;
        c.font = '600 ' + size + 'px "PingFang SC",Arial';
        c.fillText(s, x, y);
      };
      label('按相同瞳距比较人物比例', 34, 57, 36);
      label(
        '以双眼中点对齐，等比缩放。蓝线量嘴高处的可见脸宽，红线量腰线。瞳距为 1。',
        34,
        102,
        20,
        '#4c5b75',
      );
      for (const [i, r] of rows.entries()) {
        const img = await createImageBitmap(files[i]);
        const m = metrics[i],
          x = 35 + (i % columns) * 430,
          y = 184 + Math.floor(i / columns) * 874,
          w = 414,
          h = 672;
        const start = i - (i % columns);
        const group = metrics.slice(start, start + columns);
        const unit = Math.min(105, ...group.flatMap((v) => [(w - 34) / v.hair, (h - 207) / v.eyeToBelt]));
        const [l, t, b, u] = r.eyes,
          cx = (l + b) / 2,
          cy = (t + u) / 2,
          k = unit / m.distance;
        label(r.name, x, y - 20, 24, i % columns === 0 ? '#1c3658' : '#3b55ac');
        c.fillStyle = '#edf1f8';
        c.fillRect(x, y, w, h);
        c.save();
        c.beginPath();
        c.rect(x, y, w, h);
        c.clip();
        c.translate(x + w / 2, y + 173);
        c.scale(k, k);
        c.translate(-cx, -cy);
        c.imageSmoothingQuality = 'high';
        c.drawImage(img, 0, 0, img.width / r.scale, img.height / r.scale);
        function line([a, z, height], color) {
          c.strokeStyle = color;
          c.lineWidth = 1.45 / k;
          c.beginPath();
          c.moveTo(a, height);
          c.lineTo(z, height);
          c.moveTo(a, height - 5);
          c.lineTo(a, height + 5);
          c.moveTo(z, height - 5);
          c.lineTo(z, height + 5);
          c.stroke();
        }
        line(r.cheek, '#1266d8');
        line(r.belt, '#e52449');
        c.setLineDash([3, 4]);
        line([l, b, cy], '#f8fbff');
        c.restore();
        label('脸宽 ' + m.cheek.toFixed(2) + '    腰宽 ' + m.belt.toFixed(2), x, y + h + 38);
        label(
          '外发宽 ' + m.hair.toFixed(2) + '    眼线到腰 ' + m.eyeToBelt.toFixed(2),
          x,
          y + h + 71,
          19,
          '#4c5b75',
        );
        label(
          m.heads === null ? '头身比不可测' : m.heads.toFixed(2) + ' 头身',
          x,
          y + h + 103,
          19,
          '#4c5b75',
        );
      }
      label(
        '测点只用于成图比较，不参与拆解或绑定。发丝遮挡、细线和姿态差异会影响读数。每行以左图为参照。',
        34,
        canvas.height - 35,
        18,
        '#4c5b75',
      );
      return canvas.toDataURL().split(',')[1];
    },
    { rows, metrics, columns },
  );
  writeFileSync(join(folder, 'aligned.png'), Buffer.from(png, 'base64'));
} finally {
  await browser.close();
}
