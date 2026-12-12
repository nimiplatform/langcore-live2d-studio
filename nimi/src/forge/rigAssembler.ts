import {
  denoiseAndTrim,
  findComponents,
  splitSymmetricByComponents,
  transformLayer,
  type Component,
} from './imageNormalize.ts';
import { PART_DESCRIPTORS, type DerivedSheetId, type OptionalLayerId, type SheetId } from './layerCatalog.ts';
import { around, blank, cheekColor, pixel, splitEye, splitMouth, type Box, type Patch } from './rigParts.ts';
import { illustratedEyes } from './landmarkLocator.ts';
import { fitGarment } from './garmentFit.ts';
import { EYE_LAYERS, REQUIRED_PARTS, type Anchors, type Point, type Raster } from './types.ts';

export class LayerMisalignedError extends Error {
  readonly sheetId: SheetId;
  readonly alignmentReport: SheetAlignmentReport;

  constructor(sheetId: SheetId, message: string, metrics: Partial<SheetAlignmentReport> = {}) {
    super(message);
    this.name = 'LayerMisalignedError';
    this.sheetId = sheetId;
    this.alignmentReport = {
      method: sheetId === 'expr_open' || sheetId === 'expr_alt' ? 'paired-eyes-bounded' : 'canvas-lock-1to1',
      scaleRatio: 1, dxPx: 0, dyPx: 0, ...metrics, status: 'rejected', reason: message,
    };
  }
}

export interface SheetAlignmentReport {
  status: 'verified' | 'normalized' | 'uncertain' | 'rejected';
  reason: string;
  method: 'canvas-lock-1to1' | 'jaw-translation' | 'paired-eyes-bounded';
  scaleRatio: number;
  dxPx: number;
  dyPx: number;
  beforeDriftPx?: number;
  maxEyeResidualPx?: number;
  samples?: number;
  hits?: number;
  consensus?: number;
  maxContrast?: number;
  measuredDyPx?: number;
  limitPx?: number;
  outsideRatio?: number;
  faceWidthPx?: number;
  faceBottomPx?: number;
  maxWidthPx?: number;
  maxBottomPx?: number;
}

export type AlignmentReports = Partial<Record<DerivedSheetId, SheetAlignmentReport>>;

export interface PartDiagnostic {
  bounds: Box;
  tightBox: Box;
  removedComponents: number;
  removedPixels: number;
  warning?: string;
}

export interface AssembledRig {
  pack: {
    schema: 1;
    id: string;
    order: number;
    accent: string;
    assetBase: '.';
    rig: 'rig.json';
    avatar: { candidates: string[]; badgeStyle: 'portrait' };
    render: { bangsShadow: { alpha: number; offsetY: number } };
    i18n: Record<
      'en' | 'zh-CN' | 'zh-TW' | 'ja' | 'ko',
      { name: string; studioTitle: string; tagline: string; featureHint: string; keywords: string }
    >;
  };
  rig: {
    schema: 2;
    version: string;
    modelName: string;
    canvasWidth: number;
    canvasHeight: number;
    headPivot: Point;
    neckPivot: Point;
    eyeLCenter: Point;
    eyeRCenter: Point;
    mouthCenter: Point;
    parts: Array<{
      id: string;
      src: string;
      group: 'hair' | 'head' | 'face' | 'accessory' | 'body';
      bounds: Box;
      pivot: Point;
      zIndex: number;
      meshCols: number;
      meshRows: number;
      clipBy?: string;
    }>;
  };
  parts: Array<{ id: string; image: Raster }>;
  partDiagnostics: Record<string, PartDiagnostic>;
}

const spanOf = (a: Anchors) =>
  Math.hypot(a.eyeLCenter[0] - a.eyeRCenter[0], a.eyeLCenter[1] - a.eyeRCenter[1]);

function boundsOf(shapes: readonly Component[]): Box {
  if (!shapes.length) throw new Error('The sheet contains no visible cutouts.');
  let x = Infinity;
  let y = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const s of shapes) {
    if (s.x < x) x = s.x;
    if (s.y < y) y = s.y;
    if (s.x + s.w > right) right = s.x + s.w;
    if (s.y + s.h > bottom) bottom = s.y + s.h;
  }
  return { x, y, w: right - x, h: bottom - y };
}

// Fine antialiased tips can touch across distinct features. Classify the opaque
// cores first, then return the soft edge pixels to their nearest core.
function expressionComponents(image: Raster, closed: boolean) {
  if (closed) return findComponents(image, 12);
  const groups = findComponents(image, 128);
  const { width, height, data } = image;
  const { ids, components } = groups;
  for (let p = 0; p < ids.length; p++) {
    if (ids[p] || data[p * 4 + 3] < 12) continue;
    const x = p % width,
      y = Math.floor(p / width);
    let best = 0,
      dist = Infinity;
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -2; dx <= 2; dx++) {
        if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
        const q = p + dy * width + dx,
          d = dx * dx + dy * dy;
        if (data[q * 4 + 3] >= 128 && d < dist) {
          best = ids[q];
          dist = d;
        }
      }
    if (!best) continue;
    ids[p] = best;
    const c = components[best - 1];
    const right = Math.max(c.x + c.w, x + 1),
      bottom = Math.max(c.y + c.h, y + 1);
    c.x = Math.min(c.x, x);
    c.y = Math.min(c.y, y);
    c.w = right - c.x;
    c.h = bottom - c.y;
  }
  return groups;
}

function expressionEyes(
  image: Raster,
  groups: { components: Component[]; ids: Int32Array },
  a: Anchors,
  closed: boolean,
): [Component, Component] {
  const span = spanOf(a);
  const eyeX = (a.eyeRCenter[0] + a.eyeLCenter[0]) / 2;
  const eyeY = (a.eyeRCenter[1] + a.eyeLCenter[1]) / 2;
  const mouthOffset = (a.mouthCenter[1] - (a.eyeRCenter[1] + a.eyeLCenter[1]) / 2) / span;
  const features = groups.components
    .filter((s) => s.n >= 4)
    .sort((u, v) => v.n - u.n)
    .slice(0, 80);
  const candidates = features.filter((s) => s.w >= 3 && s.w / s.h > (closed ? 1.2 : 0.6));
  let best: [Component, Component] | undefined;
  let bestScore = -Infinity;
  for (const l of candidates) {
    for (const r of candidates) {
      const d = r.cx - l.cx;
      const w = (l.w + r.w) / 2;
      if (
        d < w * 0.9 ||
        d > w * 5.5 ||
        Math.abs(r.cy - l.cy) > d * 0.16 ||
        Math.max(l.w, r.w) > Math.min(l.w, r.w) * 2.4
      ) {
        continue;
      }
      const mx = (l.cx + r.cx) / 2;
      const my = (l.cy + r.cy) / 2 + d * mouthOffset;
      const lower = features.filter((s) => s !== l && s !== r && s.cy > Math.max(l.cy, r.cy) + w * 0.1);
      const mouthError = lower.length
        ? Math.min(2, ...lower.map((s) => Math.hypot(s.cx - mx, s.cy - my) / d))
        : 0.6;
      const score =
        Math.log(Math.min(l.n, r.n)) -
        2 * Math.abs(Math.log(l.n / r.n)) -
        (5 * Math.abs(l.cy - r.cy)) / d -
        3 * mouthError -
        (4 * Math.hypot(mx - eyeX, (l.cy + r.cy) / 2 - eyeY)) / span -
        3 * Math.abs(Math.log(d / span)) -
        Math.abs(Math.log(w / d / 0.45));
      if (score > bestScore) {
        bestScore = score;
        best = [l, r];
      }
    }
  }
  if (!best) {
    throw new Error(
      closed
        ? 'Two distinct closed eyelids are missing from expr_alt.'
        : 'Two distinct open eyes are missing from expr_open.',
    );
  }

  if (!closed) {
    // Use the same sclera landmarks on the sheet and portrait. A flared outer
    // lash can change the paint centroid while the iris stays exactly still.
    const [r, l] = best;
    const whites = illustratedEyes(image, (r.cx + l.cx) / 2, (r.cy + l.cy) / 2, l.cx - r.cx);
    if (
      whites &&
      whites.every(([x, y], i) => {
        const c = best![i];
        return x >= c.x && x < c.x + c.w && y >= c.y && y < c.y + c.h;
      })
    )
      return [
        { ...r, cx: whites[0][0], cy: whites[0][1] },
        { ...l, cx: whites[1][0], cy: whites[1][1] },
      ];
    return best;
  }

  // The outer lash tips skew the centroid away from the iris. Include the
  // matching detached lid crease in the measured eye, just as in the cutout.
  const [first, second] = best;
  const separation = second.cx - first.cx;
  const lidCenter = (lid: Component) => {
    const above = features.filter(
      (s) =>
        s !== lid &&
        s.cx >= lid.x &&
        s.cx < lid.x + lid.w &&
        s.cy < lid.cy &&
        lid.cy - s.cy < separation * 0.18 &&
        s.w > s.h * 2 &&
        s.w < lid.w,
    );
    // Each line contributes by its horizontal extent. A thick outer lash
    // must not outweigh the much thinner crease solely because of ink area.
    let x = lid.cx * lid.w,
      y = lid.cy * lid.w,
      width = lid.w;
    for (const crease of above) {
      x += crease.cx * crease.w;
      y += crease.cy * crease.w;
      width += crease.w;
    }
    return { ...lid, cx: x / width, cy: y / width };
  };
  return [lidCenter(first), lidCenter(second)];
}

// Match the opaque lower edge of the featureless cel to the ink line between
// chin and neck. Require the same offset across the jaw, not just one dark pixel.
function jawAlignment(face: Raster, master: Raster, box: Box, anchors: Anchors, span: number): SheetAlignmentReport {
  const mx = (anchors.eyeRCenter[0] + anchors.eyeLCenter[0]) / 2;
  const limit = Math.min(24, Math.floor(span * 0.32));
  const inset = Math.max(2, Math.round(span * 0.04));
  const above = Math.max(inset, Math.ceil(anchors.mouthCenter[1] + span * 0.12));
  const below = Math.min(master.height - 1 - inset, Math.round(anchors.neckPivot[1]));
  const offsets: number[] = [];
  let samples = 0, maxContrast = 0;
  // Measure beyond the correction budget to distinguish a missed contour from an unsafe move.
  const search = Math.max(limit + 2, Math.min(30, Math.ceil(span * 0.5)));
  const light = (i: number) => master.data[i] + master.data[i + 1] + master.data[i + 2];
  let lastX = -1;
  for (let k = -6; k <= 6; k++) {
    const x = Math.round(mx + k * span * 0.05);
    if (x === lastX || x < box.x || x >= box.x + box.w) continue;
    lastX = x;
    let edge = box.y + box.h - 1;
    while (edge >= above - search && edge >= 0 && face.data[pixel(face, x, edge) + 3] < 128) edge--;
    if (edge < above - search || edge < 0) continue;
    samples++;
    let contrast = 90, offset: number | undefined;
    for (let y = Math.max(above, edge - search); y <= Math.min(below, edge + search); y++) {
      const i = pixel(master, x, y);
      const u = i - inset * master.width * 4, d = i + inset * master.width * 4;
      if (Math.min(master.data[u + 3], master.data[i + 3], master.data[d + 3]) < 160) continue;
      const score = Math.min(light(u), light(d)) - light(i);
      maxContrast = Math.max(maxContrast, score);
      if (score > contrast) {
        contrast = score;
        offset = y - edge;
      }
    }
    if (offset !== undefined) offsets.push(offset);
  }
  const dy = offsets.sort((a, b) => a - b)[Math.floor(offsets.length / 2)];
  const consensus = offsets.filter((value) => Math.abs(value - dy) <= 2).length;
  const report: SheetAlignmentReport = {
    method: 'jaw-translation', status: 'uncertain', reason: 'insufficient-contour-contrast',
    scaleRatio: 1, dxPx: 0, dyPx: 0, samples, hits: offsets.length, consensus, maxContrast,
    ...(offsets.length ? { measuredDyPx: dy } : {}), limitPx: limit,
  };
  if (samples < 9) return { ...report, reason: 'insufficient-contour-samples' };
  if (offsets.length < 9) return report;
  if (consensus < 9) return { ...report, reason: 'inconsistent-contour-offsets' };
  if (Math.abs(dy) >= limit) return { ...report, reason: 'jaw-offset-at-or-beyond-limit' };
  if (Math.abs(dy) <= 1) return { ...report, status: 'verified', reason: 'jaw-within-tolerance' };
  if (box.y + dy < 0 || box.y + box.h + dy > face.height) return { ...report, reason: 'would-clip-face' };
  return { ...report, status: 'normalized', reason: 'jaw-contour-consensus', dyPx: dy };
}

// Structural sheets retain their native scale. Only expressions permit bounded resampling.
export function prepareDerivedSheet(
  sheet: DerivedSheetId,
  normalized: Raster,
  anchors: Anchors,
  master?: Raster,
): { image: Raster; alignmentReport: SheetAlignmentReport } {
  try {
    return alignSheet(sheet, normalized, anchors, master);
  } catch (error) {
    if (error instanceof LayerMisalignedError || !(error instanceof Error)) throw error;
    throw new LayerMisalignedError(sheet, error.message);
  }
}

function alignSheet(sheet: DerivedSheetId, normalized: Raster, anchors: Anchors, master?: Raster) {
  if (sheet !== 'expr_open' && sheet !== 'expr_alt') {
    // Verify at least minimal visible paint exists without modifying 1:1 coordinates.
    const { tightBox } = denoiseAndTrim({ x: 0, y: 0, image: normalized }, sheet, 0);
    const span = spanOf(anchors);
    let outsideRatio: number | undefined;
    // These are visible cutouts of the front portrait. Complete occluded edges
    // are expected, but a large exterior area means the model changed framing.
    if (master && (sheet === 'arms' || sheet === 'hair_sides' || sheet === 'hair_bangs')) {
      let painted = 0,
        outside = 0;
      for (let i = 3; i < normalized.data.length; i += 4) {
        if (normalized.data[i] < 128) continue;
        painted++;
        if (master.data[i] < 16) outside++;
      }
      if (painted) outsideRatio = outside / painted;
      if (outsideRatio !== undefined && outsideRatio > 0.2) {
        throw new LayerMisalignedError(sheet,
          `${sheet} extends outside the master silhouette by ${Math.round((100 * outside) / painted)}%.`,
          { outsideRatio },
        );
      }
    }
    if (
      sheet === 'face_base' &&
      (tightBox.w > span * 3 || tightBox.y + tightBox.h > anchors.neckPivot[1] + span * 0.2)
    ) {
      throw new LayerMisalignedError(sheet,
        'The face extends outside the head. Trace the original small face at the top of the master, ending at the chin.',
        { faceWidthPx: tightBox.w, faceBottomPx: tightBox.y + tightBox.h,
          maxWidthPx: span * 3, maxBottomPx: anchors.neckPivot[1] + span * 0.2 },
      );
    }
    if (['arms', 'hair_sides', 'opt_cat_ears', 'opt_twintails'].includes(sheet)) {
      const pair = splitSymmetricByComponents(
        normalized,
        (anchors.eyeRCenter[0] + anchors.eyeLCenter[0]) / 2,
      );
      if (!hasVisibleAlpha(pair.right, 16) || !hasVisibleAlpha(pair.left, 16))
        throw new Error(`Missing one side of ${sheet}.`);
    }
    const alignmentReport: SheetAlignmentReport = master && sheet === 'face_base'
      ? jawAlignment(normalized, master, tightBox, anchors, span)
      : {
          method: 'canvas-lock-1to1', scaleRatio: 1, dxPx: 0, dyPx: 0,
          ...(outsideRatio !== undefined ? { outsideRatio } : {}),
          status: outsideRatio === undefined ? 'uncertain' : 'verified',
          reason: outsideRatio !== undefined ? 'within-master-silhouette' :
            sheet === 'face_base' ? 'no-master-contour' : 'canvas-lock-only',
        };
    return {
      image: alignmentReport.dyPx ? transformLayer(normalized, 1, 0, alignmentReport.dyPx) : normalized,
      alignmentReport,
    };
  }

  const closed = sheet === 'expr_alt';
  const groups = expressionComponents(normalized, closed);
  const [r, l] = expressionEyes(normalized, groups, anchors, closed);
  const detectedSpan = Math.hypot(l.cx - r.cx, l.cy - r.cy);
  const targetSpan = spanOf(anchors);
  let scale = targetSpan / Math.max(1, detectedSpan);

  const detectedCenter: Point = [(r.cx + l.cx) / 2, (r.cy + l.cy) / 2];
  const targetCenter: Point = [
    (anchors.eyeRCenter[0] + anchors.eyeLCenter[0]) / 2,
    (anchors.eyeRCenter[1] + anchors.eyeLCenter[1]) / 2,
  ];
  const beforeDriftPx = Math.hypot(detectedCenter[0] - targetCenter[0], detectedCenter[1] - targetCenter[1]);

  // Fail-closed: refuse large scale/position drift so the director orchestrator redraws the layer.
  if (scale < 0.9 || scale > 1.1 || beforeDriftPx > 24) {
    throw new LayerMisalignedError(
      sheet,
      `${sheet} drifted beyond micro-alignment bounds (scale=${scale.toFixed(3)}, drift=${beforeDriftPx.toFixed(1)}px).`,
      { scaleRatio: scale, beforeDriftPx, limitPx: 24 },
    );
  }

  let dx = targetCenter[0] - scale * detectedCenter[0];
  let dy = targetCenter[1] - scale * detectedCenter[1];

  // Avoid resampling blur on crisp lashes when scale is effectively 1:1.
  const featureExtent = Math.max(normalized.width, normalized.height);
  if (Math.abs(scale - 1) * featureExtent < 1) {
    scale = 1;
    dx = Math.round(targetCenter[0] - detectedCenter[0]);
    dy = Math.round(targetCenter[1] - detectedCenter[1]);
  }

  const aligned =
    scale === 1 && dx === 0 && dy === 0 ? normalized : transformLayer(normalized, scale, dx, dy);

  const alignedGroups = expressionComponents(aligned, closed);
  const [ar, al] = expressionEyes(aligned, alignedGroups, anchors, closed);
  const maxEyeResidualPx = Math.max(
    Math.hypot(ar.cx - anchors.eyeRCenter[0], ar.cy - anchors.eyeRCenter[1]),
    Math.hypot(al.cx - anchors.eyeLCenter[0], al.cy - anchors.eyeLCenter[1]),
  );

  if (maxEyeResidualPx > 14) {
    throw new LayerMisalignedError(
      sheet,
      `${sheet} eye residual remained ${maxEyeResidualPx.toFixed(1)}px after micro-alignment.`,
      { scaleRatio: scale, dxPx: dx, dyPx: dy, beforeDriftPx, maxEyeResidualPx, limitPx: 14 },
    );
  }

  // Reject incomplete sheets while they can still receive a targeted redraw.
  const patches = expressionPatches(aligned, anchors, closed);
  if (!closed) {
    for (const key of ['ear_R', 'ear_L', 'brow_R', 'brow_L', 'nose']) {
      if (!patches.has(key)) throw new Error(`Missing visible ${key} on expr_open.`);
    }
  }
  return {
    image: aligned,
    alignmentReport: {
      method: 'paired-eyes-bounded',
      scaleRatio: scale,
      dxPx: dx,
      dyPx: dy,
      beforeDriftPx,
      maxEyeResidualPx,
      status: aligned === normalized ? 'verified' : 'normalized',
      reason: 'paired-eyes-within-tolerance',
    } satisfies SheetAlignmentReport,
  };
}

function featurePatches(
  image: Raster,
  groups: { components: Component[]; ids: Int32Array },
  classify: (shape: Component) => string | undefined,
): Map<string, Patch> {
  const lists = new Map<string, Component[]>();
  const names = new Map<number, string>();
  for (const shape of groups.components) {
    const name = classify(shape);
    if (!name) continue;
    const list = lists.get(name) ?? [];
    list.push(shape);
    lists.set(name, list);
    names.set(shape.label, name);
  }
  const patches = new Map<string, Patch>();
  for (const [name, shapes] of lists) {
    const box = boundsOf(shapes);
    patches.set(name, { x: box.x, y: box.y, image: blank(box.w, box.h) });
  }
  for (let p = 0; p < groups.ids.length; p++) {
    const name = names.get(groups.ids[p]);
    if (!name) continue;
    const part = patches.get(name)!;
    const x = (p % image.width) - part.x;
    const y = Math.floor(p / image.width) - part.y;
    part.image.data.set(image.data.subarray(p * 4, p * 4 + 4), pixel(part.image, x, y));
  }
  return patches;
}

function expressionPatches(image: Raster, a: Anchors, closed: boolean): Map<string, Patch> {
  const groups = expressionComponents(image, closed);
  const [r, l] = expressionEyes(image, groups, a, closed);
  const span = spanOf(a);
  const mx = (r.cx + l.cx) / 2;
  const my = (r.cy + l.cy) / 2;

  const central = groups.components.filter(
    (s) => Math.abs(s.cx - mx) < span * 0.48 && s.cy > my + span * 0.16 && s.n >= 3,
  );
  const lipScore = (s: Component) =>
    Math.hypot(s.cx - a.mouthCenter[0], s.cy - a.mouthCenter[1]) / span -
    0.12 * Math.log(Math.min(s.n, span * span));
  const mouth = central.sort((u, v) => lipScore(u) - lipScore(v))[0];
  if (!mouth) {
    throw new Error(`Missing visible mouth on ${closed ? 'expr_alt' : 'expr_open'}.`);
  }

  return featurePatches(image, groups, (s) => {
    if (s.n < 2) return undefined;
    const side = s.cx < mx ? 'R' : 'L';
    const eye = side === 'R' ? r : l;
    const ex = (s.cx - eye.cx) / span;
    const ey = (s.cy - eye.cy) / span;
    if (s.label === eye.label) return `eye_${side}`;
    if (Math.abs(s.cx - mx) < span * 0.48 && s.cy > my + span * 0.12) {
      return closed || s === mouth || s.cy >= mouth.y - span * 0.035 ? 'mouth' : 'nose';
    }
    if (closed && Math.abs(ex) < 0.25 && ey < -0.3 && s.w > 2 && s.h > 2 && s.n >= 8) {
      return `starry_${side}`;
    }
    if (!closed && Math.abs(s.cx - mx) > span * 0.72 && ey > -0.35 && ey < 0.7) {
      return `ear_${side}`;
    }
    if (!closed && Math.abs(ex) < 0.48 && ey < -0.18 && ey > -0.78 && s.w > s.h * 0.85) {
      return `brow_${side}`;
    }
    if (Math.abs(ex) < 0.46 && Math.abs(ey) < 0.35) {
      return `eye_${side}`;
    }
    return undefined;
  });
}

function closedLipOnPortrait(master: Raster, a: Anchors): { patch: Patch; center: Point } | null {
  const span = spanOf(a);
  const search = around(master, a.mouthCenter, span * 0.42, span * 0.34);
  const inset = Math.max(2, Math.round(span * 0.065));
  let skin: [number, number, number];
  try {
    skin = cheekColor(master, a, span);
  } catch {
    return null;
  }

  const contrast = (x: number, y: number) => {
    if (y - inset < 0 || y + inset >= master.height) return 0;
    const i = pixel(master, x, y);
    const u = i - inset * master.width * 4;
    const d = i + inset * master.width * 4;
    if (Math.min(master.data[i + 3], master.data[u + 3], master.data[d + 3]) < 160) return 0;
    let gradient = 0;
    for (let c = 0; c < 3; c++) {
      if (
        Math.abs(master.data[u + c] - skin[c]) > 62 ||
        Math.abs(master.data[d + c] - skin[c]) > 62 ||
        Math.abs(master.data[u + c] - master.data[d + c]) > 28
      ) {
        return 0;
      }
      gradient += (master.data[u + c] + master.data[d + c]) / 2 - master.data[i + c];
    }
    return gradient / 3;
  };

  let best = 0;
  let bestY = 0;
  let left = 0;
  let right = 0;
  for (let y = search.y; y < search.y + search.h; y++) {
    let x0 = master.width;
    let x1 = -1;
    let count = 0;
    let total = 0;
    for (let x = search.x; x < search.x + search.w; x++) {
      const c = contrast(x, y);
      if (c < 11) continue;
      count++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      total += Math.min(c, 90);
    }
    const width = x1 - x0 + 1;
    if (width < Math.max(3, span * 0.1) || width > span * 0.72 || count < width * 0.25) continue;
    const distance = Math.hypot((x0 + x1) / 2 - a.mouthCenter[0], y - a.mouthCenter[1]);
    const score = total / (1 + distance / span);
    if (score > best) {
      best = score;
      bestY = y;
      left = x0;
      right = x1;
    }
  }
  if (!best) return null;

  const x0 = Math.max(0, left - 2);
  const x1 = Math.min(master.width - 1, right + 2);
  const y0 = Math.max(0, bestY - inset);
  const y1 = Math.min(master.height - 1, bestY + inset);
  const image = blank(x1 - x0 + 1, y1 - y0 + 1);
  let painted = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const c = contrast(x, y);
      if (c <= 8) continue;
      const i = pixel(master, x, y);
      const j = pixel(image, x - x0, y - y0);
      image.data.set(master.data.subarray(i, i + 4), j);
      image.data[j + 3] = Math.round(image.data[j + 3] * Math.min(1, (c - 8) / 24));
      if (image.data[j + 3] > 0) painted++;
    }
  }
  if (!painted) return null;
  return {
    patch: { x: x0, y: y0, image },
    center: [(left + right) / 2, bestY],
  };
}

// Continue the actual neck across a missing strip and behind the moving jaw.
// The two cels may have been drawn with different chin contours.
function reinforceNeckAndBuildShadow(
  bodyRaw: Raster,
  faceBase: Raster,
  anchors: Anchors,
  extend: boolean,
): { body: Raster; shadow: Raster } {
  const { width, height } = bodyRaw;
  const body: Raster = { width, height, data: bodyRaw.data.slice() };
  const shadow = blank(width, height);
  const span = spanOf(anchors);
  const mx = (anchors.eyeLCenter[0] + anchors.eyeRCenter[0]) / 2;
  const neckY = Math.min(height - 1, Math.max(0, Math.round(anchors.neckPivot[1])));
  const chinY = Math.max(0, Math.round(anchors.neckPivot[1] - 0.19 * span));
  const overlap = Math.round(span * 0.24);
  const topExtendY = Math.max(0, chinY - overlap);
  const cx = Math.round(mx);
  // Look just inside the painted neck, away from the dark antialiased cut edge.
  let row = chinY;
  while (row < neckY && bodyRaw.data[pixel(bodyRaw, cx, row) + 3] < 232) row++;
  row = Math.min(neckY, row + 2);
  const extent = (direction: number) => {
    let x = cx;
    while (x >= 0 && x < width && Math.abs(x - cx) < span * 0.48 && bodyRaw.data[pixel(bodyRaw, x, row) + 3] >= 128) {
      x += direction;
    }
    return x - direction;
  };
  const left = extent(-1), right = extent(1);
  const xMin = Math.max(0, Math.min(left, Math.floor(mx - span * 0.36)));
  const xMax = Math.min(width - 1, Math.max(right, Math.ceil(mx + span * 0.36)));

  for (let x = xMin; x <= xMax; x++) {
    if (extend && x >= left && x <= right) {
      let jaw = neckY;
      while (jaw > chinY - span * 0.5 && jaw > 0 && faceBase.data[pixel(faceBase, x, jaw) + 3] < 128) jaw--;
      const top = Math.max(0, jaw - overlap);
      // Follow the curved upper edge column by column. A single horizontal
      // sample stripe would drag highlights up both sides of the neck.
      let edge = row;
      while (edge > top && bodyRaw.data[pixel(bodyRaw, x, edge - 1) + 3] >= 128) edge--;
      if (edge > top && faceBase.data[pixel(faceBase, x, jaw) + 3] >= 128) {
        const inside = Math.min(row, edge + 2);
        const sample = pixel(bodyRaw, x, inside);
        const color = bodyRaw.data.subarray(sample, sample + 4);
        for (let y = top; y < inside; y++) {
          body.data.set(color, pixel(body, x, y));
        }
      }
    }

    // Soft elliptical jaw cast shadow over opaque neck pixels (clipped by body_inner in WebGL).
    for (let y = topExtendY; y <= Math.min(height - 1, neckY + Math.round(span * 0.16)); y++) {
      const idx = pixel(body, x, y);
      if (body.data[idx + 3] < 48) continue;
      const dist = Math.hypot((x - mx) / (span * 0.36), (y - (chinY + span * 0.04)) / (span * 0.24));
      const t = Math.max(0, 1 - dist);
      if (t <= 0) continue;
      shadow.data[idx] = Math.round(body.data[idx] * 0.52);
      shadow.data[idx + 1] = Math.round(body.data[idx + 1] * 0.5);
      shadow.data[idx + 2] = Math.round(body.data[idx + 2] * 0.56);
      shadow.data[idx + 3] = Math.round(body.data[idx + 3] * t * 0.2);
    }
  }

  return { body, shadow };
}

function shoulderPivotForArm(patch: Patch, side: 'R' | 'L'): Point {
  const { image, x: ox, y: oy } = patch;
  const maxRow = Math.max(1, Math.min(image.height - 1, Math.ceil(image.height * 0.12)));
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  let innerX = side === 'R' ? -Infinity : Infinity;
  for (let y = 0; y <= maxRow; y++) {
    for (let x = 0; x < image.width; x++) {
      if (image.data[pixel(image, x, y) + 3] < 160) continue;
      sumX += x;
      sumY += y;
      count++;
      if (side === 'R') innerX = Math.max(innerX, x);
      else innerX = Math.min(innerX, x);
    }
  }
  if (!count) {
    return [ox + image.width * (side === 'R' ? 0.72 : 0.28), oy + image.height * 0.08];
  }
  const cx = sumX / count;
  const cy = sumY / count;
  // Blend slightly toward the inner shoulder edge so the arm rotates around the shoulder socket.
  const px = cx * 0.65 + innerX * 0.35;
  return [ox + px, oy + cy];
}

function hasVisibleAlpha(image: Raster, minAlpha = 1): boolean {
  for (let i = 3; i < image.data.length; i += 4) {
    if (image.data[i] >= minAlpha) return true;
  }
  return false;
}

function splitRibbonsFrontBack(ribbons: Raster, bodyInner: Raster): { front: Raster; rear: Raster } {
  const { width, height, data } = ribbons;
  const { components, ids } = findComponents(ribbons, 16);
  const front = blank(width, height);
  const rear = blank(width, height);
  const sideMap = new Map<number, 'front' | 'rear'>();

  for (const c of components) {
    if (c.n < 4) continue;
    // Sample whether this ribbon component overlaps the front torso silhouette.
    let overlap = 0;
    let checked = 0;
    const stepX = Math.max(1, Math.floor(c.w / 12));
    const stepY = Math.max(1, Math.floor(c.h / 12));
    for (let y = c.y; y < c.y + c.h; y += stepY) {
      for (let x = c.x; x < c.x + c.w; x += stepX) {
        const p = y * width + x;
        if (ids[p] !== c.label) continue;
        checked++;
        if (bodyInner.data[p * 4 + 3] >= 128) overlap++;
      }
    }
    sideMap.set(c.label, checked > 0 && overlap / checked >= 0.25 ? 'front' : 'rear');
  }

  for (let p = 0; p < ids.length; p++) {
    const bucket = sideMap.get(ids[p]);
    if (!bucket) continue;
    const i = p * 4;
    const dst = bucket === 'front' ? front.data : rear.data;
    dst[i] = data[i];
    dst[i + 1] = data[i + 1];
    dst[i + 2] = data[i + 2];
    dst[i + 3] = data[i + 3];
  }
  return { front, rear };
}

/**
 * Assembles the full Live2D character pack from 9 semantically decoupled core sheets
 * plus 0..3 optional dynamic physics layers. Trusts 1:1 canvas coordinates throughout.
 */
export function assembleRig(
  packId: string,
  name: string,
  master: Raster,
  sheets: Partial<Record<DerivedSheetId, Raster>>,
  anchors: Anchors,
  optionalIds: readonly OptionalLayerId[] = [],
  coveredNeck = false,
): AssembledRig {
  const requiredDerived: DerivedSheetId[] = [
    'body_inner',
    'face_base',
    'back_hair',
    'arms',
    'hair_bangs',
    'hair_sides',
    'expr_open',
    'expr_alt',
  ];
  for (const req of requiredDerived) {
    if (!sheets[req]) throw new Error(`Missing required layer sheet: ${req}`);
  }

  const { parts, metas, partDiagnostics, resolvedAnchors } = cutSheets(
    sheets, anchors, optionalIds, master, false, sheets, coveredNeck ? 'covered' : 'extend',
  );

  for (const requiredPart of REQUIRED_PARTS) {
    if (coveredNeck && requiredPart === 'neck_shadow') continue;
    if (!parts.some((p) => p.id === requiredPart)) {
      throw new Error(`The assembled character is missing required part: ${requiredPart}`);
    }
  }

  const copy = (tagline: string, featureHint: string) => ({
    name,
    studioTitle: name,
    tagline,
    featureHint,
    keywords: name,
  });

  const rig: AssembledRig['rig'] = {
    schema: 2,
    version: '1.0.0',
    modelName: name,
    canvasWidth: master.width,
    canvasHeight: master.height,
    ...resolvedAnchors,
    parts: metas,
  };

  const pack: AssembledRig['pack'] = {
    schema: 1,
    id: packId,
    order: 100,
    accent: '#797078',
    assetBase: '.',
    rig: 'rig.json',
    avatar: { candidates: ['./avatar.png'], badgeStyle: 'portrait' },
    render: { bangsShadow: { alpha: 0.18, offsetY: 5 } },
    i18n: {
      en: copy('Layered portrait', 'Move the head, blink, or open the mouth.'),
      'zh-CN': copy('分层立绘', '转头、眨眼或张嘴预览。'),
      'zh-TW': copy('分層立繪', '轉頭、眨眼或張嘴預覽。'),
      ja: copy('レイヤー立ち絵', '首振り・まばたき・口の開閉を試せます。'),
      ko: copy('레이어 초상화', '고개 돌리기, 눈 깜박임, 입 모양을 확인하세요.'),
    },
  };

  return { pack, rig, parts, partDiagnostics };
}

// The editor supplies only affected sheets and their immediate dependencies.
export function cutSheets(
  sheets: Partial<Record<DerivedSheetId, Raster>>,
  anchors: Anchors,
  optionalIds: readonly OptionalLayerId[],
  master?: Raster,
  manual = false,
  clothing = sheets,
  neck: 'extend' | 'preserve' | 'covered' = 'extend',
) {
  const span = spanOf(anchors);
  const mx = (anchors.eyeLCenter[0] + anchors.eyeRCenter[0]) / 2;
  const openPatches = sheets.expr_open && expressionPatches(sheets.expr_open, anchors, false);
  const altPatches = sheets.expr_alt && expressionPatches(sheets.expr_alt, anchors, true);

  const lipFromMaster = master && closedLipOnPortrait(master, anchors);
  const mouthCenter: Point = manual ? anchors.mouthCenter : lipFromMaster?.center ?? anchors.mouthCenter;
  const resolvedAnchors: Anchors = { ...anchors, mouthCenter };

  const parts: Array<{ id: string; image: Raster }> = [];
  const metas: AssembledRig['rig']['parts'] = [];
  const partDiagnostics: Record<string, PartDiagnostic> = {};

  function addPart(
    id: string,
    patch: Patch,
    pivot: Point | ((trimmed: Patch) => Point),
    options: { pad?: number; alphaThreshold?: number; warning?: string } = {},
  ) {
    const desc = PART_DESCRIPTORS[id];
    if (!desc) throw new Error(`Unknown part descriptor: ${id}`);
    const result = denoiseAndTrim(patch, id, options.pad ?? 6, options.alphaThreshold ?? 16);
    partDiagnostics[id] = {
      bounds: {
        x: result.patch.x,
        y: result.patch.y,
        w: result.patch.image.width,
        h: result.patch.image.height,
      },
      tightBox: result.tightBox,
      removedComponents: result.removedComponents,
      removedPixels: result.removedPixels,
      ...(options.warning ? { warning: options.warning } : {}),
    };

    parts.push({ id, image: result.patch.image });
    metas.push({
      id,
      src: `./parts/${id}.png`,
      ...desc,
      bounds: partDiagnostics[id].bounds,
      pivot: typeof pivot === 'function' ? pivot(result.patch) : pivot,
    });
  }

  const full = (image: Raster): Patch => ({ x: 0, y: 0, image });

  // 1. Direct 1:1 core layers (zero global rescaling)
  let torso = sheets.body_inner;
  if (sheets.body_inner && sheets.face_base) {
    const { body, shadow } = neck === 'covered'
      ? { body: { ...sheets.body_inner, data: sheets.body_inner.data.slice() }, shadow: undefined }
      : reinforceNeckAndBuildShadow(sheets.body_inner, sheets.face_base, resolvedAnchors, neck === 'extend');
    fitGarment(body, clothing.arms, clothing.opt_skirt_pleated, mx, span, resolvedAnchors.neckPivot[1]);
    torso = body;
    addPart('body_inner', full(body), resolvedAnchors.neckPivot, { pad: 6 });
    if (shadow && hasVisibleAlpha(shadow, 4)) addPart('neck_shadow', full(shadow), resolvedAnchors.neckPivot, {
      pad: 4,
      alphaThreshold: 4,
    });
  }

  if (sheets.face_base) addPart('face_base', full(sheets.face_base), resolvedAnchors.headPivot);

  if (sheets.back_hair) addPart('back_hair', full(sheets.back_hair), resolvedAnchors.headPivot, { pad: 6 });

  const top = ({ x, y, image }: Patch): Point => [x + image.width / 2, y];
  const bottom = ({ x, y, image }: Patch): Point => [x + image.width / 2, y + image.height];
  if (sheets.hair_bangs) addPart('hair_bangs', full(sheets.hair_bangs), top);

  // A pivot uses the same cropped image that goes to the renderer.
  function addPair(id: string, image: Raster, pivot: (part: Patch, side: 'R' | 'L') => Point) {
    const { right, left, warning } = splitSymmetricByComponents(image, mx);
    addPart(`${id}_R`, full(right), (part) => pivot(part, 'R'), { warning });
    addPart(`${id}_L`, full(left), (part) => pivot(part, 'L'), { warning });
  }

  if (sheets.arms) addPair('arm', sheets.arms, shoulderPivotForArm);
  if (sheets.hair_sides) addPair('hair_side', sheets.hair_sides, top);

  // 3. Expression layers (expr_open & expr_alt)
  const requireExpr = (map: Map<string, Patch>, key: string, sheetName: string) => {
    const found = map.get(key);
    if (!found) throw new Error(`Missing visible ${key} on ${sheetName}.`);
    return found;
  };

  for (const [side, center] of [
    ['R', resolvedAnchors.eyeRCenter],
    ['L', resolvedAnchors.eyeLCenter],
  ] as const) {
    if (openPatches) {
      const ear = requireExpr(openPatches, `ear_${side}`, 'expr_open');
      addPart(`ear_${side}`, ear, [ear.x + ear.image.width / 2, ear.y + ear.image.height / 2], { pad: 4 });

      const eye = requireExpr(openPatches, `eye_${side}`, 'expr_open');
      const eyeLayers = splitEye(eye, side);
      for (const layerKey of EYE_LAYERS) {
        addPart(`eye_${side}_${layerKey}`, { ...eye, image: eyeLayers[layerKey] }, center, {
          pad: 3,
        });
      }

      const brow = requireExpr(openPatches, `brow_${side}`, 'expr_open');
      addPart(`brow_${side}`, brow, [brow.x + brow.image.width / 2, brow.y + brow.image.height / 2], {
        pad: 3,
      });
    }
    if (altPatches) {
      const lid = requireExpr(altPatches, `eye_${side}`, 'expr_alt');
      addPart(`eye_${side}_closed`, lid, center, { pad: 4 });

      const star = altPatches.get(`starry_${side}`);
      if (star) {
        addPart(
          `eye_${side}_starry`,
          {
            ...star,
            x: Math.round(center[0] - star.image.width / 2),
            y: Math.round(center[1] - star.image.height / 2),
          },
          center,
          { pad: 3 },
        );
      }
    }
  }

  const alignMouthToAnchor = (p: Patch): Patch => {
    const from: Point = [p.x + (p.image.width - 1) / 2, p.y + (p.image.height - 1) / 2];
    const dx = Math.round(mouthCenter[0] - from[0]);
    const dy = Math.round(mouthCenter[1] - from[1]);
    // Only apply bounded micro-centering (<= 16px) so a cleanly placed mouth stays crisp.
    if (Math.hypot(dx, dy) > 16) return p;
    return { ...p, x: p.x + dx, y: p.y + dy };
  };

  if (openPatches) {
    const nose = requireExpr(openPatches, 'nose', 'expr_open');
    addPart('nose', nose, [nose.x + nose.image.width / 2, nose.y + nose.image.height / 2], { pad: 3 });

    const openMouth = alignMouthToAnchor(requireExpr(openPatches, 'mouth', 'expr_open'));
    const mouthLayers = splitMouth(openMouth);
    for (const id of ['mouth_cavity', 'mouth_tongue', 'mouth_teeth', 'mouth_lip_open'] as const) {
      addPart(id, { ...openMouth, image: mouthLayers[id] }, mouthCenter, {
        pad: 3,
      });
    }
  }

  if (altPatches) {
    const poutMouth = alignMouthToAnchor(requireExpr(altPatches, 'mouth', 'expr_alt'));
    addPart('mouth_pout', poutMouth, mouthCenter, { pad: 3 });

    if (lipFromMaster) {
      addPart('mouth_closed', manual ? alignMouthToAnchor(lipFromMaster.patch) : lipFromMaster.patch, mouthCenter, { pad: 3 });
    } else if (master) {
      addPart('mouth_closed', poutMouth, mouthCenter, { pad: 3, warning: 'fallback-from-expr-alt' });
    }
  }

  // 4. Optional dynamic physics layers (0..3)
  for (const optId of optionalIds) {
    const sheetImg = sheets[optId];
    if (!sheetImg) throw new Error(`Missing planned sheet: ${optId}`);

    switch (optId) {
      case 'opt_jacket_torso': {
        addPart('jacket_torso', full(sheetImg), [mx, resolvedAnchors.neckPivot[1] + 0.05 * span], { pad: 6 });
        break;
      }
      case 'opt_skirt_pleated':
        addPart('skirt_pleated', full(sheetImg), top);
        break;
      case 'opt_cat_ears':
        addPair('cat_ear', sheetImg, bottom);
        break;
      case 'opt_twintails':
        addPair('twintail', sheetImg, ({ x, y, image }, side) => [
          x + image.width * (side === 'R' ? 0.78 : 0.22),
          y + image.height * 0.08,
        ]);
        break;
      case 'opt_ahoge':
        addPart('ahoge', full(sheetImg), bottom);
        break;
      case 'opt_headdress':
        addPart('maid_headdress', full(sheetImg), bottom);
        break;
      case 'opt_ribbons': {
        const { front, rear } = splitRibbonsFrontBack(sheetImg, torso ?? sheetImg);
        if (hasVisibleAlpha(front, 16)) addPart('waist_ribbon', full(front), top);
        if (hasVisibleAlpha(rear, 16)) addPart('ribbon_R', full(rear), top);
        break;
      }
    }
  }

  metas.sort((a, b) => a.zIndex - b.zIndex);

  return { parts, metas, partDiagnostics, resolvedAnchors };
}
