import { Production } from '../src/forge/production.ts';
import { decodePng, encodePng, rasterCanvas } from '../src/forge/browserRigKit.ts';
import { canvas2d, crop2x } from '../src/svgPoc/svgLayers.ts';
import { inspectCandidate } from '../src/forge/stageQaRenderer.ts';

const failures = (seams) =>
  seams.poses.flatMap(({ pose, pairs }) =>
    pairs.filter((p) => p.status === 'gap' || p.status === 'unmeasurable').map((m) => ({ pose, ...m })),
  );
function check(condition, label) {
  if (!condition) throw new Error(label);
}

export async function coveredQa(two, reader, save, json) {
  for (const id of ['collar_high', 'scarf']) {
    // Add real cloth across the exposed cut, keeping the known bad skin layers.
    const ctx = canvas2d(1728, 2304);
    ctx.scale(2, 2);
    ctx.strokeStyle = '#412849';
    ctx.lineWidth = 2;
    if (id === 'scarf') {
      ctx.fillStyle = '#a0214e';
      const tail = new Path2D('M448 295L474 295L514 383L483 399Z');
      ctx.fill(tail);
      ctx.stroke(tail);
      const wrap = new Path2D(
        'M378 259Q426 274 486 253Q504 270 488 284Q499 305 482 318Q431 348 382 317Q367 308 373 288Q361 274 378 259Z',
      );
      ctx.fillStyle = '#c94163';
      ctx.fill(wrap);
      ctx.stroke(wrap);
      ctx.strokeStyle = '#f89a96';
      ctx.lineWidth = 4;
      ctx.stroke(
        new Path2D('M373 282Q420 306 487 275M378 303Q426 326 487 298M475 356L495 345M483 373L502 364'),
      );
    } else {
      ctx.fillStyle = '#674f92';
      const collar = new Path2D('M389 254Q431 265 476 254L478 312Q443 345 386 312Z');
      ctx.fill(collar);
      ctx.stroke(collar);
      ctx.strokeStyle = '#9578bf';
      for (let x = 395; x < 476; x += 7) {
        const y = 311 + 14 * (1 - ((x - 432) / 42) ** 2);
        ctx.stroke(new Path2D(`M${x} 265v${y - 265}`));
      }
    }
    const { png, bounds } = await crop2x(ctx);
    const data = structuredClone(two.data);
    data.rig.parts.push({
      id,
      bounds,
      src: './parts/' + id + '.png',
      pivot: [432, 298],
      visible: true,
      group: 'body',
      zIndex: 13,
      meshCols: 6,
      meshRows: 6,
      opacity: 1,
    });
    const textures = new Map(two.textures).set(id, png);
    const { seams, preview } = await inspectCandidate(reader, { data, textures });
    await save('qa/' + id + '-poses.png', preview);
    await json('qa/' + id + '-seams.json', seams);
    check(
      !failures(seams).length && seams.poses.every((p) => p.pairs[0].status === 'exempt'),
      id + ' exemption',
    );
  }
}

export async function memoryQa(two, four, save, json) {
  const data = structuredClone(two.data);
  const reads = [];
  for (const part of data.rig.parts) data.assets[part.id] = part.src;
  const reader = {
    async readAsset(path) {
      reads.push(path);
      const id = path.split('/').at(-1).slice(0, -4);
      if (!four.textures.has(id)) throw Error('Unresolved stored asset: ' + path);
      return four.textures.get(id);
    },
  };
  const broken = { data, textures: new Map([['body_inner', two.textures.get('body_inner')]]) };
  const result = await inspectCandidate(reader, broken);
  const fallback = [...reads];
  check(
    failures(result.seams).length &&
      !fallback.includes('./parts/body_inner.png') &&
      fallback.length === data.rig.parts.length - 1,
    'candidate override or storage fallback failed',
  );
  await save('qa/candidate-before.png', result.preview);
  reads.length = 0;
  const original = await inspectCandidate(reader, {
    data: { ...four.data, assets: data.assets },
    textures: new Map(),
  });
  check(!failures(original.seams).length, 'stored v4 must still pass');
  await save('qa/candidate-stored.png', original.preview);
  await json('qa/candidate-memory.json', {
    fallback,
    override: 'body_inner',
    storedReads: reads.length,
    failed: failures(result.seams),
    storedFailures: failures(original.seams),
  });

  // Recreate the face sheet from the historical cutout. Start with a hand mark
  // on the *candidate* torso, with the stale original sheet deliberately absent.
  const canvas = canvas2d(864, 1152);
  const face = data.rig.parts.find((p) => p.id === 'face_base');
  canvas.drawImage(
    rasterCanvas(await decodePng(two.textures.get('face_base'))),
    face.bounds.x,
    face.bounds.y,
  );
  const sheet = await encodePng(canvas.getImageData(0, 0, 864, 1152));
  const production = new Production({
    async readAsset(path) {
      if (path === 'input') return sheet;
      throw Error('Unexpected raw dependency: ' + path);
    },
  });
  let repaired;
  for (const [name, ref] of [
    ['repair', two],
    ['intact', four],
  ]) {
    const base = structuredClone(ref.data);
    base.raw.body_inner = 'stale';
    base.partSources = { face_base: 'face_base', body_inner: 'body_inner', neck_shadow: 'body_inner' };
    const body = await decodePng(ref.textures.get('body_inner'));
    const mark = 4 * (body.width * 205 + 130);
    body.data.set([204, 20, 89, 255], mark);
    const png = await encodePng(body);
    const before = await decodePng(png);
    const edited = { data: base, textures: new Map(ref.textures).set('body_inner', png), avatar: ref.avatar };
    const metadata = (data) => data.rig.parts.find((p) => p.id === 'body_inner');
    await production.replaceSheet(edited, 'face_base', 'input');
    const after = await decodePng(edited.textures.get('body_inner'));
    const markAfter = mark + (after.height - body.height) * body.width * 4;
    const preserved = body.data.slice(mark, mark + 4).every((v, i) => after.data[markAfter + i] === v);
    const samePng = png === edited.textures.get('body_inner');
    const sameMeta = JSON.stringify(metadata(base)) === JSON.stringify(metadata(edited.data));
    const sourcesKept = JSON.stringify(base.partSources) === JSON.stringify(edited.data.partSources);
    const pad = after.height - body.height;
    const band = edited.data.diagnostics.neckRepair.before;
    const { x, y } = metadata(base).bounds;
    let changedOutside = 0;
    for (let v = 0; v < body.height; v++) {
      for (let u = 0; u < body.width; u++) {
        if (u + x >= band.startX && u + x <= band.endX && v + y <= base.rig.neckPivot[1]) continue;
        const i = 4 * (v * body.width + u);
        const j = i + pad * body.width * 4;
        for (let c = 0; c < 4; c++) if (before.data[i + c] !== after.data[j + c]) changedOutside++;
      }
    }
    const checked = await inspectCandidate(reader, edited);
    const report = {
      ...edited.data.diagnostics,
      preserved,
      samePng,
      sameMeta,
      sourcesKept,
      changedOutside,
      independentShadow: edited.textures.get('neck_shadow') === ref.textures.get('neck_shadow'),
      failures: failures(checked.seams),
      seams: checked.seams,
    };
    await json('qa/replace-' + name + '.json', report);
    await save('qa/replace-' + name + '.png', checked.preview);
    console.log(
      name,
      'added',
      report.neckRepair.addedPixels,
      'after',
      JSON.stringify(report.failures).slice(0, 330),
    );
    check(
      sourcesKept && preserved && report.independentShadow && !changedOutside,
      'edited adjacent data lost',
    );
    check(
      name === 'repair' ? report.neckRepair.addedPixels > 0 : samePng && sameMeta,
      'unexpected repair state',
    );
    check(!report.failures.length, 'seam failed after ' + name);
    if (name === 'repair') repaired = edited;
  }
  return repaired;
}
