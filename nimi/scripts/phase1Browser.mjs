import { animate, clipChecks, noStorage, readArchive, save, json, check } from './svgStage.mjs';
import { coveredQa, memoryQa } from './phase1Checks.mjs';
import { complexJpeg } from './complexJpeg.mjs';
import { characterZip } from '../src/svgPoc/characterZip.ts';
import { convertSunburst, expressionStubs } from '../src/svgPoc/sunburst.ts';
import { canvas2d, rasterize } from '../src/svgPoc/svgLayers.ts';
import {
  withStage,
  inspectSeams,
  poseMasks,
  SEAM_POSES,
  STAGE_QA_POSES,
} from '../src/forge/stageQaRenderer.ts';
import { measureNeck, neckColumns } from '../src/forge/seamQa.ts';
import { textureMask } from '../src/forge/neckRepair.ts';
import { decodePng } from '../src/forge/browserRigKit.ts';

async function compose({ data, textures }) {
  const out = canvas2d(data.rig.canvasWidth * 2, data.rig.canvasHeight * 2);
  for (const p of data.rig.parts) {
    if (Object.hasOwn(expressionStubs, p.id)) continue;
    const bitmap = await createImageBitmap(new Blob([textures.get(p.id)]));
    check(bitmap.width === p.bounds.w * 2 && bitmap.height === p.bounds.h * 2, p.id + ' scale');
    out.drawImage(bitmap, p.bounds.x * 2, p.bounds.y * 2);
    bitmap.close();
  }
  return out.canvas;
}

function isolate(stage, data, ids) {
  stage.renderer.updatePartState(
    Object.fromEntries(
      data.rig.parts.map((p) => [
        p.id,
        { visible: ids ? ids.includes(p.id.replace(/_\d+$/, '')) : p.visible, opacity: p.opacity },
      ]),
    ),
  );
}

async function jointFrames(stage, data, report) {
  const sheet = canvas2d(1504, 1010);
  sheet.fillStyle = '#fff';
  sheet.fillRect(0, 0, 1504, 1010);
  sheet.fillStyle = '#3b54bb';
  sheet.font = 'bold 34px "PingFang SC", sans-serif';
  sheet.fillText('07', 30, 53);
  sheet.fillStyle = '#17233d';
  sheet.fillText('袖口、肩部与裙腰的独立渲染', 110, 53);
  sheet.font = '20px "PingFang SC", sans-serif';
  sheet.fillText(
    '从上到下为中性、躯干左倾和右倾。每格仅显示该处的相邻部件，数字为连接线数与采样线数。',
    30,
    94,
  );
  const columns = [
    ['角色右袖口', 281, 512],
    ['角色右肩', 330, 403],
    ['角色左袖口', 580, 512],
    ['角色左肩', 533, 403],
    ['裙腰', 432, 620],
  ];
  for (const [r, index] of [0, 5, 6].entries()) {
    for (const [c, [caption, cx, cy]] of columns.entries()) {
      const metric = report.poses[index].pairs[c + 1];
      isolate(stage, data, metric.pair);
      stage.draw(SEAM_POSES[index].overrides);
      const x = 30 + c * 291,
        y = 155 + r * 283;
      sheet.fillStyle = '#17233d';
      sheet.fillText(caption + '   ' + metric.contacts + ' / ' + metric.samples, x, y - 14);
      sheet.fillStyle = '#edf1f8';
      sheet.fillRect(x, y, 280, 230);
      sheet.drawImage(stage.canvas, cx - 120, cy - 99, 240, 198, x, y, 280, 230);
    }
  }
  isolate(stage, data, null);
  await save('qa/joints.png', sheet.canvas);
}

function columnAt(x, face, neck) {
  const col = (mask, y) => mask.alpha[y * mask.width + x] >= 128;
  let jaw = face.height - 1;
  while (jaw >= 0 && !col(face, jaw)) jaw--;
  let top = 0;
  while (top < neck.height && !col(neck, top)) top++;
  let overlap = 0,
    gap = 0;
  for (let y = top; y <= jaw; y++) if (col(face, y) && col(neck, y)) overlap++;
  for (let y = jaw + 1; y < top; y++) gap++;
  return { x, jaw, top, overlap, gap };
}

async function inspectNeck(name, stage, data, poses) {
  const details = [];
  for (const { label, overrides } of poses) {
    const masks = poseMasks(stage, data, overrides, ['face_base', 'body_inner', 'back_hair']);
    const face = masks.get('face_base'),
      neck = masks.get('body_inner'),
      hair = masks.get('back_hair');
    const columns = neckColumns(face, neck, data.rig);
    let covered = 0,
      minHairAlpha = 255;
    for (const c of columns)
      for (let y = c.jaw + 1; y < c.edge; y++) {
        const i = y * neck.width + c.x;
        if (neck.alpha[i] >= 128) continue;
        minHairAlpha = Math.min(minHairAlpha, hair.alpha[i]);
        if (hair.alpha[i] >= 253) covered++;
      }
    details.push({
      label,
      metric: measureNeck(columns),
      minHairAlpha: covered ? minHairAlpha : null,
      covered,
      at404: columnAt(404, face, neck),
      columns,
    });
    isolate(stage, data, ['face_base', 'body_inner']);
    stage.draw(overrides);
    await save('qa/' + name + '-pair-' + label + '.png', stage.canvas);
    isolate(stage, data, null);
    stage.draw(overrides);
    await save('qa/' + name + '-full-' + label + '.png', stage.canvas);
  }
  await json('qa/' + name + '-neck.json', details);
  return details;
}

async function archiveQa(name, candidate) {
  const { data, textures } = candidate;
  const mask = async (id) =>
    textureMask(
      {
        image: await decodePng(textures.get(id)),
        bounds: data.rig.parts.find((p) => p.id === id).bounds,
      },
      data.rig.canvasWidth,
      data.rig.canvasHeight,
    );
  const face = await mask('face_base'),
    body = await mask('body_inner');
  const original = neckColumns(face, body, data.rig);
  const hair = await mask('back_hair');
  const missing = original.flatMap((c) => {
    const alphas = [];
    for (let y = c.jaw + 1; y < c.edge; y++) {
      const p = y * body.width + c.x;
      if (body.alpha[p] < 128) alphas.push(hair.alpha[p]);
    }
    return alphas;
  });
  const minHairAlpha = missing.length ? Math.min(...missing) : null;
  if (name === 'v2') check(missing.length === 524 && minHairAlpha >= 253, 'v2 source alpha control failed');
  await json('qa/' + name + '-source.json', {
    metric: measureNeck(original),
    minHairAlpha,
    at404: columnAt(404, face, body),
    columns: original,
  });
  return withStage(noStorage, data, textures, async (stage) => {
    const report = inspectSeams(stage, data);
    await json('qa/' + name + '-seams.json', report);
    if (name === 'svg') await jointFrames(stage, data, report);
    const neck = await inspectNeck(name, stage, data, SEAM_POSES.slice(0, 3));
    console.log(name, JSON.stringify(neck[0].metric), 'min back hair alpha', neck[0].minHairAlpha);
    return report;
  });
}

export async function run([svg, reference, v2, v4, jpeg]) {
  const gl = document.createElement('canvas').getContext('webgl2');
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
  console.log('WebGL2', gpu);
  await complexJpeg(jpeg, save, json, noStorage);
  const two = await readArchive(v2),
    four = await readArchive(v4);
  const bad = (report) =>
    report.poses.flatMap((p) =>
      p.pairs
        .filter((m) => !['connected', 'exempt', 'not_applicable'].includes(m.status))
        .map((m) => [p.pose, m.pair.join('/'), m.status]),
    );
  const negative = await archiveQa('v2', two);
  const positive = await archiveQa('v4', four);
  console.log('v2 findings', JSON.stringify(bad(negative)));
  console.log('v4 findings', JSON.stringify(bad(positive)));
  const source = await svg.text();
  const root = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement;
  // The first cubic of the neck moves monotonically through x=404.
  const neck = root.querySelector('#neck > path');
  let from = 0,
    to = 20;
  for (let n = 0; n < 24; n++) {
    const t = (from + to) / 2;
    if (neck.getPointAtLength(t).x < 404) from = t;
    else to = t;
  }
  const y0 = neck.getPointAtLength(0).y,
    y1 = neck.getPointAtLength(to).y;
  await json('qa/vector-x404.json', { x: 404, y0, y1, fillHeight: y1 - y0, strokeWidth: 1.4 });
  const original = (await rasterize(root, 864, 1152, 2)).canvas;
  await save('static/reference.png', reference);
  await save('static/original-2x.png', original);
  await save('static/original-1x.png', (await rasterize(root, 864, 1152, 1)).canvas);
  for (const mode of ['baked', 'dynamic']) {
    const converted = await convertSunburst(
      source,
      mode === 'dynamic',
      new Uint8Array(await reference.arrayBuffer()),
    );
    const { candidate, layers, skipped } = converted;
    const zip = characterZip(candidate);
    await save('export/' + candidate.data.pack.id + '.zip', zip);
    const reopened = await readArchive(zip);
    await json('qa/' + mode + '-map.json', { layers, skipped, stubs: Object.keys(expressionStubs) });
    const composite = await compose(reopened);
    await save('static/' + mode + '-stack-2x.png', composite);
    const stack = canvas2d(864, 1152);
    stack.drawImage(composite, 0, 0, 864, 1152);
    await save('static/' + mode + '-stack-1x.png', stack.canvas);
    await withStage(noStorage, reopened.data, reopened.textures, async (stage) => {
      if (mode === 'dynamic') await json('qa/svg-dynamic-seams.json', inspectSeams(stage, reopened.data));
      stage.draw({});
      await save('static/' + mode + '-neutral.png', stage.canvas);
      stage.draw({ ParamBreath: 0 });
      await save('static/' + mode + '-breath0.png', stage.canvas);
      stage.canvas.width *= 2;
      stage.canvas.height *= 2;
      stage.draw({});
      await save('static/' + mode + '-neutral-2x.png', stage.canvas);
    });
    if (mode === 'baked') {
      const result = await archiveQa('svg', reopened);
      console.log('SVG findings', JSON.stringify(bad(result)));
      await animate(reopened, 'export/sunburst-svg-cubism.zip');
      const clips = await clipChecks(reopened);
      check(
        clips.every((r) => r.changedInside && !r.changedOutside && !r.visibleWithoutMask),
        'stencil leak',
      );
    }
  }
  await coveredQa(two, noStorage, save, json);
  const repaired = await memoryQa(two, four, save, json);
  await withStage(noStorage, repaired.data, repaired.textures, async (stage) => {
    await inspectNeck('repaired', stage, repaired.data, [
      ...SEAM_POSES.slice(0, 3),
      { ...STAGE_QA_POSES[1], label: 'COMBINED' },
    ]);
  });
  check(negative.poses[0].pairs[0].status === 'gap', 'Missed historical jaw gap.');
  check(!bad(positive).length, 'v4 failed: ' + JSON.stringify(bad(positive)));
  return { gpu, webgl: gl.getParameter(gl.VERSION) };
}
