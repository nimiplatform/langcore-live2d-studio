// Independent binary and pixel checks. No PSD exporter code is used here.
import { PNG } from 'pngjs';
import { verifyPsd } from './verifyPsd.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const dir = process.argv[2];
const read = (f) => readFileSync(join(dir, f));
const output = (f, v) => writeFileSync(join(dir, f), JSON.stringify(v, null, 2) + '\n');
const json = (bytes) => JSON.parse(new TextDecoder().decode(bytes));
const png = (bytes) => PNG.sync.read(Buffer.from(bytes));
const rig = verifyPsd(dir, 'sunburst-svg.zip', 'sunburst-svg-cubism.zip', 'sunburst-svg.psd');
const assignment = json(read('qa/baked-map.json'));
const leaves = assignment.layers.flatMap((l) => l.paint.map((p) => p.leaf));
assert.deepEqual(
  [...new Set(leaves)],
  Array.from({ length: 186 }, (_, i) => i),
);
assert.deepEqual(json(read('qa/dynamic-map.json')).skipped, [122]);
const byId = Object.fromEntries(rig.parts.map((p) => [p.id, p]));
assert.ok(byId.skirt_pleated.zIndex < byId.body_inner.zIndex && byId.body_inner.zIndex < byId.shirt.zIndex);
for (const p of rig.parts) {
  const side = p.id.match(/_(R|L)(_|$)/)?.[1];
  if (side) assert.equal(p.bounds.x + p.bounds.w / 2 < rig.canvasWidth / 2, side === 'R', p.id);
}

function compare(a, b, roi) {
  const A = png(read('static/' + a + '.png')),
    B = png(read('static/' + b + '.png'));
  assert.equal(A.width, B.width);
  assert.equal(A.height, B.height);
  const [x0, y0, w, h] = roi ?? [0, 0, A.width, A.height];
  let sum = 0,
    different = 0,
    over8 = 0,
    peak = 0,
    alphaDelta = 0,
    visible = 0;
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const p = (y * A.width + x) * 4;
      let max = 0;
      for (let c = 0; c < 4; c++) {
        const d = Math.abs(A.data[p + c] - B.data[p + c]);
        sum += d;
        max = Math.max(max, d);
      }
      if (A.data[p + 3] !== B.data[p + 3]) alphaDelta++;
      if (A.data[p + 3] || B.data[p + 3]) visible++;
      if (max) different++;
      if (max > 8) over8++;
      peak = Math.max(peak, max);
    }
  }
  const pixels = w * h;
  return {
    a,
    b,
    roi,
    pixels,
    maeRGBA: sum / (4 * pixels),
    different,
    pct: (different * 100) / pixels,
    over8,
    over8Pct: (over8 * 100) / pixels,
    peak,
    alphaDelta,
    visible,
  };
}
const comparisons = [
  ['reference', 'original-1x'],
  ['reference', 'baked-stack-1x'],
  ['reference', 'baked-neutral'],
  ['reference', 'dynamic-neutral'],
  ['original-1x', 'baked-stack-1x'],
  ['original-2x', 'baked-stack-2x'],
  ['original-2x', 'dynamic-stack-2x'],
  ['baked-stack-1x', 'baked-neutral'],
  ['dynamic-stack-1x', 'dynamic-neutral'],
  ['baked-stack-1x', 'baked-breath0'],
  ['baked-neutral', 'baked-breath0'],
  ['baked-stack-2x', 'baked-neutral-2x'],
  ['dynamic-stack-2x', 'dynamic-neutral-2x'],
  ['baked-neutral', 'dynamic-neutral'],
  ['baked-neutral', 'dynamic-neutral', [340, 120, 185, 110]],
].map((args) => compare(...args));
output('static/differences.json', comparisons);
console.table(
  comparisons.map(({ a, b, roi, maeRGBA, pct, over8Pct }) => ({ a, b, face: !!roi, maeRGBA, pct, over8Pct })),
);

const fields = [
  'sample',
  'pose',
  'upper',
  'lower',
  'status',
  'reason',
  'samples',
  'contacts',
  'overlapPixels',
  'gapPixels',
  'edgeGapPixels',
  'minGapPx',
  'maxGapPx',
  'minOverlapPx',
  'minCoreOverlapPx',
  'longestContact',
  'interiorBreak',
  'startX',
  'endX',
];
const csv = [fields.join(',')];
for (const name of [
  'v2',
  'v4',
  'svg',
  'svg-dynamic',
  'collar_high',
  'scarf',
  'replace-repair',
  'replace-intact',
  'jpeg',
  'jpeg-marked',
]) {
  const report = name.startsWith('jpeg')
    ? json(read(name === 'jpeg' ? 'jpeg/seams.json' : 'jpeg/marked.json'))
    : name.startsWith('replace')
      ? json(read('qa/' + name + '.json')).seams
      : json(read('qa/' + name + '-seams.json'));
  for (const { pose, pairs } of report.poses) {
    for (const metric of pairs) {
      const row = { sample: name, pose, upper: metric.pair[0], lower: metric.pair[1], ...metric };
      csv.push(fields.map((k) => row[k] ?? '').join(','));
    }
  }
}
writeFileSync(join(dir, 'qa/seam-matrix.csv'), csv.join('\n') + '\n');
