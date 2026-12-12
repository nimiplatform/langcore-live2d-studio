import { decodeInputImageToPng, transformLayer } from '../src/forge/imageNormalize.ts';
import {
  encodePng,
  inspectRawPngAlpha,
  matteLayer,
  normalizeCanvas,
  rasterCanvas,
} from '../src/forge/browserRigKit.ts';
import { locateLandmarks } from '../src/forge/landmarkLocator.ts';
import { LayerMisalignedError, prepareDerivedSheet } from '../src/forge/rigAssembler.ts';
import { inspectSeams, SEAM_POSES, withStage } from '../src/forge/stageQaRenderer.ts';
import { neckCover } from '../src/forge/seamQa.ts';
import { canvas2d, crop2x } from '../src/svgPoc/svgLayers.ts';

// Test-only manual tracings of visible regions in langcore_live2d_studio_demo.jpg.
// Coordinates are in a 900×1080 crop of the scene at 3000 px height, origin (780,474).
// Hidden surfaces are unknown, so these masks deliberately have no invented underpainting.
const regions = {
  arm_R:
    'M316 459Q290 481 297 540L279 542L285 619L190 741L134 797L106 826L108 854L140 880L151 877L171 819L223 817L238 713L331 633L355 477Z',
  arm_L:
    'M567 448Q608 450 643 489L668 475L712 528L751 544L766 486L747 448L724 460L705 407L670 406L710 369L774 377L798 402L820 491Q959 713 766 906Q725 872 737 679L641 596L612 575L559 533Z',
  skirt_pleated:
    'M340 661L510 666L570 758L619 828L701 985L606 1044L470 1028L446 992L346 1006L306 851L215 805L272 725Z',
  body_inner:
    'M426 370L487 369L490 410L529 440L588 449L566 552L519 657L516 690Q436 710 330 682L320 600L314 456L392 444L422 413Z',
  face_base:
    'M374 155Q354 124 394 42Q427 41 472 100Q522 39 563 56L588 114L635 143L629 244L597 274Q621 327 555 380L525 351Q479 386 455 394Q421 379 384 346L355 360Q300 337 311 283L346 231L354 175Z',
};
const faceContour =
  'M378 245L423 170L522 195L546 299Q542 334 516 357Q480 386 455 394Q421 379 395 354Q370 323 378 245Z';

export async function complexJpeg(file, save, json, reader) {
  const bitmap = await createImageBitmap(file);
  const input = await decodeInputImageToPng(file);
  const { image, report } = await inspectRawPngAlpha(input.bytes, { regionClass: 'full_body' });
  const matte = matteLayer({ image, report });
  const master = normalizeCanvas(matte.image);
  const located = await locateLandmarks(master);
  const s = (864 * bitmap.height) / bitmap.width / 3000;
  const offset = (1152 - 3000 * s) / 2;
  const coord = (x, y) => [(x + 780) * s, (y + 474) * s + offset];
  const manual = {
    eyeRCenter: coord(418, 292),
    eyeLCenter: coord(507, 296),
    headPivot: coord(461, 348),
    mouthCenter: coord(458, 354),
    neckPivot: coord(455, 412),
  };
  const delta = Object.fromEntries(
    Object.entries(manual).map(([key, [x, y]]) => {
      const [ax, ay] = located.anchors[key];
      return [key, Math.hypot(ax - x, ay - y)];
    }),
  );
  const view = rasterCanvas(master);
  const ctx = view.getContext('2d');
  for (const [set, color] of [
    [located.anchors, '#ff315c'],
    [manual, '#00ffff'],
  ]) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    for (const [x, y] of Object.values(set)) {
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  await save('jpeg/landmarks.png', view);
  await save('jpeg/normalized.png', await encodePng(master));

  const region = (d) => {
    const ctx = canvas2d(1728, 2304);
    ctx.scale(2 * s, 2 * s);
    ctx.translate(780, 474 + offset / s);
    ctx.clip(new Path2D(d));
    ctx.drawImage(bitmap, -780, -474, 864 / s, 3000);
    return ctx;
  };
  const cut = canvas2d(864, 1152);
  cut.drawImage(region(faceContour).canvas, 0, 0, 864, 1152);
  const face = cut.getImageData(0, 0, 864, 1152);
  const calibration = [0, 6, 12].map((shift) => {
    try {
      const result = prepareDerivedSheet('face_base', transformLayer(face, 1, 0, shift), manual, master);
      return { shift, ...result.alignmentReport };
    } catch (error) {
      if (!(error instanceof LayerMisalignedError)) throw error;
      return { shift, ...error.alignmentReport };
    }
  });
  const parts = [],
    textures = new Map();
  for (const [id, d] of Object.entries(regions)) {
    const { bounds, png } = await crop2x(region(d));
    const pivot =
      id === 'face_base'
        ? manual.headPivot
        : id === 'arm_R'
          ? coord(328, 470)
          : id === 'arm_L'
            ? coord(573, 480)
            : id === 'skirt_pleated'
              ? coord(426, 679)
              : manual.neckPivot;
    parts.push({
      id,
      bounds,
      pivot,
      zIndex: parts.length,
      group: id === 'face_base' ? 'head' : 'body',
      src: './parts/' + id + '.png',
      meshCols: 12,
      meshRows: 12,
      visible: true,
      opacity: 1,
    });
    textures.set(id, png);
  }
  const data = {
    pack: { id: 'manual-jpeg-study', render: { bangsShadow: { alpha: 0, offsetY: 11 } } },
    rig: {
      schema: 2,
      modelName: 'Visible regions only',
      canvasWidth: 864,
      canvasHeight: 1152,
      ...manual,
      parts,
    },
  };
  await withStage(reader, data, textures, async (stage) => {
    const seams = inspectSeams(stage, data);
    await json('jpeg/seams.json', seams);
    const covered = { ...data, plan: { outfitSummary: '[neck:high-collar]' } };
    await json('jpeg/marked.json', { cover: neckCover(covered.plan), ...inspectSeams(stage, covered) });
    for (const { label, overrides } of SEAM_POSES) {
      stage.draw(overrides);
      await save('jpeg/' + label + '.png', stage.canvas);
    }
  });
  const result = {
    file: file.name,
    bytes: file.size,
    original: [bitmap.width, bitmap.height],
    decoded: [input.width, input.height],
    sourceFormat: input.sourceFormat,
    reencoded: input.reencoded,
    inspection: report,
    matte: matte.appMatteMode,
    located,
    manual,
    distancePx: delta,
    calibration,
    note: 'Manual test masks, visible upper figure only. No inferred hidden pixels. Not automatic segmentation.',
    regions,
    faceContour,
  };
  console.log('JPEG', located.method, 'anchor errors', JSON.stringify(delta));
  await json('jpeg/results.json', result);
  bitmap.close();
}
