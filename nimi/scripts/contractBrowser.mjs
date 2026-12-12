import { convertContract } from '../src/svgPoc/convertContract.ts';
import { prepareSvg } from '../src/forge/svgProduction.ts';
import { assessSvg } from '../src/forge/svgReview.ts';
import { inspectCandidate } from '../src/forge/stageQaRenderer.ts';
import { separateExpressions, joinExpressions } from '../src/svgPoc/expressionPages.ts';
import { characterZip } from '../src/svgPoc/characterZip.ts';
import { canvas2d, extractLayers, rasterize, hiddenInSource } from '../src/svgPoc/svgLayers.ts';
import { paintOwner, semanticId } from '../src/svgPoc/svgContract.ts';
import { textureMask } from '../src/forge/neckRepair.ts';
import { measureNeck, neckColumns, neckCover, seamOutcome } from '../src/forge/seamQa.ts';
import { withStage, inspectSeams, poseMasks, SEAM_POSES } from '../src/forge/stageQaRenderer.ts';
import { decodePng } from '../src/forge/browserRigKit.ts';
import { animate, check, clipChecks, json, noStorage, readArchive, save } from './svgStage.mjs';

export async function selfTest() {
  // Different positions and nesting from any production asset.
  const sample =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 60"><defs><clipPath id="trim"><rect x="1" y="1" width="65" height="50"/></clipPath></defs><g id="back-hair" fill="#3388aa"><rect x="2" y="4" width="17" height="12"/><g id="outer"><g id="nose"><circle cx="23" cy="14" r="5"/></g></g></g><g display="none" id="mouth_open" transform="translate(3 7)"><g id="mouth_teeth" style="display:none" clip-path="url(#trim)"><rect x="39" y="21" width="39" height="16" fill="red"/></g></g><g id="eye_R_closed" visibility="hidden"><path d="M5 35h10v5H5Z"/></g></svg>';
  const scene = extractLayers(sample, (el) => semanticId(paintOwner(el).group?.id));
  check(scene.count === 4, 'do not count defs or parent groups');
  check(
    scene.layers.map((l) => l.id).join(' ') === 'back_hair nose mouth_teeth eye_R_closed',
    'nearest group',
  );
  const pixel = async (svg, x, y) =>
    (await rasterize(svg, 80, 60, 2)).getImageData(x * 2, y * 2, 1, 1).data[3];
  const original = scene.root;
  const teeth = scene.isolate(scene.layers[2], true);
  check(
    (await pixel(teeth, 45, 35)) === 255 && (await pixel(teeth, 72, 35)) === 0,
    'nested reveal preserves transforms and clip',
  );
  check((await pixel(scene.isolate(scene.layers[3], true), 7, 36)) === 255, 'visibility attribute');
  check(
    hiddenInSource(original.querySelector('#mouth_teeth')) && (await pixel(original, 45, 35)) === 0,
    'source not mutated',
  );
  check((await pixel(scene.isolate(scene.layers[0]), 23, 14)) === 0, 'no duplicated child');
  const replacements = sample.replace(
    '</svg>',
    '<g id="eye_L_closed"><rect x="48" y="33" width="10" height="3"/></g></svg>',
  );
  const pages = separateExpressions(replacements);
  const restored = joinExpressions(pages);
  const parse = (value) => extractLayers(value, (el) => semanticId(paintOwner(el).group?.id));
  const split = parse(restored);
  check(
    split.root.querySelector('#eye_R_closed').getAttribute('visibility') === 'hidden' &&
      !split.root.querySelector('#eye_R_closed').hasAttribute('display'),
    'preserve native hiding',
  );
  check(
    (await pixel(parse(pages.neutral).root, 51, 34)) === 0 && (await pixel(split.root, 51, 34)) === 0,
    'visible replacement removed from neutral',
  );
  check(
    (await pixel(
      split.isolate(
        split.layers.find((l) => l.id === 'eye_L_closed'),
        true,
      ),
      51,
      34,
    )) === 255,
    'art preserved',
  );
  check(pages.replacements.filter((r) => !r.wasHidden).length === 1, 'account for corrections');
  const opacityPage = parse(
    replacements
      .replace('display="none" id="mouth_open"', 'opacity="0" id="mouth_open"')
      .replace('style="display:none"', 'opacity=".5"'),
  );
  const mouth = opacityPage.layers.find((l) => l.id === 'mouth_teeth');
  check((await pixel(opacityPage.root, 45, 35)) === 0, 'transparent group is absent from neutral');
  const alpha = await pixel(opacityPage.isolate(mouth, true), 45, 35);
  check(alpha >= 127 && alpha <= 128, 'reveal group while retaining local shading');
  const wrapped = await convertContract(replacements.replace('0 0 80 60', '0 0 864 1152'), 'test');
  check(
    wrapped.report.groups.find((g) => g.id === 'mouth_open').hasPixels,
    'container reflects child pixels',
  );
  check(!wrapped.candidate, 'an incomplete fixture must not get invented anchors');
  return 'PASS group nesting, hidden clone, CSS, group opacity, container pixels, transform, clipping, paint order and independent expression page round trip';
}

function compare(a, b) {
  const { width, height } = a;
  const read = (canvas) => canvas.getContext('2d').getImageData(0, 0, width, height).data;
  const A = read(a),
    B = read(b);
  let absolute = 0,
    pixels = 0,
    over8 = 0,
    peak = 0;
  for (let i = 0; i < A.length; i += 4) {
    let max = 0;
    for (let c = 0; c < 4; c++) {
      const d = Math.abs(A[i + c] - B[i + c]);
      absolute += d;
      max = Math.max(max, d);
    }
    if (max) pixels++;
    if (max > 8) over8++;
    peak = Math.max(max, peak);
  }
  return {
    width,
    height,
    mae: absolute / A.length,
    pixels,
    percent: (100 * pixels) / (width * height),
    over8,
    peak,
  };
}

async function sourceGeometry(candidate, report) {
  const mask = async (id) =>
    textureMask(
      {
        image: await decodePng(candidate.textures.get(id)),
        bounds: candidate.data.rig.parts.find((p) => p.id === id).bounds,
      },
      864,
      1152,
    );
  const columns = neckColumns(await mask('face_base'), await mask('body_inner'), candidate.data.rig);
  const neck = measureNeck(columns, neckCover(candidate.data.plan, candidate.data.rig.parts));
  const faceHeight = report.tightBoxes.face_base.h;
  return {
    neck,
    columns,
    faceHeight,
    minOverlapFraction: (neck.minOverlapPx ?? 0) / faceHeight,
    minCoreOverlapFraction: (neck.minCoreOverlapPx ?? 0) / faceHeight,
    quarterHeightMet:
      neck.status === 'exempt' ? null : columns.length > 0 && neck.minOverlapPx >= faceHeight / 4,
  };
}

function isolate(stage, data, pair) {
  stage.renderer.updatePartState(
    Object.fromEntries(
      data.rig.parts.map((p) => [
        p.id,
        { opacity: p.opacity, visible: pair ? pair.includes(p.id.replace(/_\d+$/, '')) : p.visible },
      ]),
    ),
  );
}

async function joints(candidate) {
  const { data, textures } = candidate;
  return withStage(noStorage, data, textures, async (stage) => {
    const seams = inspectSeams(stage, data);
    for (const pose of seams.poses) for (const m of pose.pairs) m.outcome = seamOutcome(m.status);
    await json('qa/seams.json', seams);
    const neck = [];
    for (const { label, overrides } of SEAM_POSES) {
      const ids = ['face_base', 'body_inner'];
      const masks = poseMasks(stage, data, overrides, ids);
      const columns = neckColumns(...ids.map((id) => masks.get(id)), data.rig);
      neck.push({ label, metric: measureNeck(columns, neckCover(data.plan, data.rig.parts)), columns });
      const key = label.toLowerCase();
      isolate(stage, data, ids);
      stage.draw(overrides);
      await save('qa/neck-' + key + '.png', stage.canvas);
      if (label === 'NEUTRAL' || label.startsWith('LEAN_')) {
        for (const { pair, status } of seams.poses[0].pairs.slice(1)) {
          if (status === 'not_applicable') continue;
          isolate(stage, data, pair);
          stage.draw(overrides);
          await save('qa/' + pair.join('-') + '-' + key + '.png', stage.canvas);
        }
      }
      isolate(stage, data, null);
    }
    await json('qa/neck.json', neck);
    const pairs = seams.poses.flatMap((p) => p.pairs);
    const counts = { passed: 0, failed: 0, exempted: 0, not_applicable: 0 };
    for (const item of pairs) counts[item.outcome]++;
    return {
      counts,
      total: counts.passed + counts.failed,
      connected: pairs.filter((q) => q.status === 'connected').length,
      findings: seams.poses.flatMap((p) =>
        p.pairs.filter((q) => q.outcome === 'failed').map((q) => ({ pose: p.pose, ...q })),
      ),
    };
  });
}

export async function gaze(file) {
  const candidate = await readArchive(file);
  return { gaze: await clipChecks(candidate, true) };
}

// Keep the declared exemption and a separate counterfactual for review.
// Measure only gaps between the chin and the attached torso. Opaque hair
// must never count as evidence of garment coverage.
export async function collar(file) {
  const { data, textures } = await readArchive(file);
  const cover = neckCover(data.plan, data.rig.parts);
  const garments = data.rig.parts
    .filter((p) => p.visible && (neckCover(undefined, [p]) || /^collar_main(?:_|$)/.test(p.id)))
    .map((p) => p.id.replace(/_\d+$/, ''));
  const pair = ['face_base', 'body_inner'];
  const poses = await withStage(noStorage, data, textures, async (stage) => {
    const rows = [];
    const { width, height } = stage.canvas;
    const gl = stage.canvas.getContext('webgl2');
    for (const { label, overrides } of SEAM_POSES) {
      const masks = poseMasks(stage, data, overrides, pair);
      const face = masks.get(pair[0]),
        body = masks.get(pair[1]);
      const columns = neckColumns(face, body, data.rig);
      const skin = measureNeck(columns);
      const gaps = [];
      for (const { x, jaw, edge } of columns) {
        for (let y = jaw + 1; y < edge; y++) if (body.alpha[y * width + x] < 128) gaps.push([x, y]);
      }
      check(gaps.length === skin.gapPixels, 'skin pixel accounting');
      function capture(ids) {
        isolate(stage, data, ids);
        stage.draw(overrides);
        const rgba = new Uint8Array(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
        check(gl.getError() === gl.NO_ERROR && !gl.isContextLost(), 'collar mask readback');
        return (x, y) => rgba[((height - y - 1) * width + x) * 4 + 3] >= 128;
      }
      // Two translucent edge pixels below 128 may cross 128 on composition.
      // Compare the same draw with and without garments to isolate their effect.
      const bare = capture(pair);
      const transparent = gaps.filter(([x, y]) => !bare(x, y));
      const visible = capture([...pair, ...garments]);
      await save('qa/collar-' + label.toLowerCase() + '.png', stage.canvas);
      const remaining = transparent.filter(([x, y]) => !visible(x, y));
      // A direct horizontal ray to the canvas edge is sufficient evidence
      // of a free contour. The converse does not establish a defect.
      const open = remaining.filter(([x, y]) => {
        for (const step of [-1, 1]) {
          let i = x;
          while (i >= 0 && i < width && !visible(i, y)) i += step;
          if (i < 0 || i >= width) return true;
        }
        return false;
      });
      const full = capture(null);
      rows.push({
        label,
        skin,
        coveredByBlending: gaps.length - transparent.length,
        coveredByGarment: transparent.length - remaining.length,
        notCoveredByGarment: remaining.length,
        openToSide: open.length,
        transparentInFull: remaining.filter(([x, y]) => !full(x, y)).length,
      });
    }
    return rows;
  });
  return { cover, garments, poses };
}

// Replay a delivered file through Studio's actual converter and in-memory gate.
export async function studio(file, label, traits) {
  const start = performance.now();
  const { candidate, checks } = await prepareSvg(
    new Uint8Array(await file.arrayBuffer()),
    { id: label, name: label },
    traits,
  );
  candidate.data.svgSource = file.name;
  const inspection = await inspectCandidate(noStorage, candidate);
  const review = assessSvg(checks, inspection, Math.round(performance.now() - start));
  await json('qa/studio.json', review);
  await json('qa/seams.json', inspection.seams);
  await save('qa/preview.png', inspection.preview);
  const zip = characterZip(candidate);
  await save('export/character.zip', zip);
  const reopened = await readArchive(zip);
  const stress = await clipChecks(reopened);
  await animate(reopened, 'export/cubism.zip');
  return { mode: 'studio', rendered: true, review, stress, eyeGaze: reopened.data.pack.render.eyeGaze };
}

export async function run(file, label, separate, traits) {
  const gl = document.createElement('canvas').getContext('webgl2');
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  if (file.name.endsWith('.zip')) {
    const candidate = await readArchive(file);
    const report = { tightBoxes: Object.fromEntries(candidate.data.rig.parts.map((p) => [p.id, p.bounds])) };
    await json('qa/contract.json', report);
    const seams = await joints(candidate);
    const clips = await clipChecks(candidate);
    await animate(candidate, 'export/cubism.zip');
    return { control: true, gpu, rendered: true, seams, clips, parts: candidate.data.rig.parts.length };
  }
  let source = await file.text();
  let changes = [];
  if (separate) {
    const pages = separateExpressions(source);
    await save('export/neutral.svg', pages.neutral);
    await json('export/expressions.json', pages.replacements);
    changes = pages.replacements.filter((r) => !r.wasHidden).map((r) => r.raw);
    source = joinExpressions(pages);
    await save('export/derived.svg', source);
  }
  const { report, candidate, original } = await convertContract(source, label, traits);
  await json('qa/contract.json', report);
  await save('static/original-2x.png', original);
  const summary = {
    mode: separate ? 'separated-expressions' : 'raw',
    displayCorrections: changes,
    gpu,
    parsed: true,
    manualMappings: 0,
    strictRate: report.strictRate,
    hiddenPass: report.hiddenPass,
    nativeOpacityHits: report.nativeOpacity.filter((q) => q.hit).length,
    optional: report.optional,
    emptyGroups: report.emptyGroups,
    unknown: report.unknown,
    sideCorrections: report.sideCorrections.length,
    aliases: report.aliasCount,
    missing: report.missing,
    strictContract: report.strictContract,
    automaticPackage: report.automaticPackage,
    rendered: false,
    ready: false,
  };
  if (!candidate) return summary;
  const zip = characterZip(candidate);
  await save('export/character.zip', zip);
  const reopened = await readArchive(zip);
  const { data, textures } = reopened;
  const stack = canvas2d(1728, 2304);
  for (const p of data.rig.parts) {
    const layer = report.layers.find((l) => l.part === p.id);
    const bitmap = await createImageBitmap(new Blob([textures.get(p.id)]));
    check(bitmap.width === p.bounds.w * 2 && bitmap.height === p.bounds.h * 2, p.id + ' scale');
    if (!layer.hidden) stack.drawImage(bitmap, p.bounds.x * 2, p.bounds.y * 2);
    bitmap.close();
  }
  await save('static/stack-2x.png', stack.canvas);
  summary.static = compare(original, stack.canvas);
  summary.parts = data.rig.parts.length;
  const geometry = await sourceGeometry(reopened, report);
  await json('qa/source.json', geometry);
  summary.minOverlapFraction = geometry.minOverlapFraction;
  summary.quarterHeightMet = geometry.quarterHeightMet;
  summary.seams = await joints(reopened);
  await animate(reopened, 'export/cubism.zip');
  summary.rendered = true;
  summary.clips = await clipChecks(reopened);
  summary.ready =
    report.automaticPackage &&
    !summary.seams.findings.length &&
    summary.clips.every((r) => r.changedInside > 0 && !r.changedOutside && !r.visibleWithoutMask);
  return summary;
}
