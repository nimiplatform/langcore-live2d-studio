import type { CharacterData, Rig } from './workspaceStore.ts';

type Anchors = Pick<Rig, 'eyeRCenter' | 'eyeLCenter' | 'neckPivot'>;
export type NeckCover = 'high-collar' | 'scarf';

// Deliberate markers only. Free text such as "no scarf" must not disable a check.
export function neckCover(
  plan?: CharacterData['plan'],
  parts: CharacterData['rig']['parts'] = [],
): NeckCover | undefined {
  const marker = plan?.outfitSummary.match(/\[neck:(scarf|high-collar)\]/)?.[1];
  if (marker === 'scarf' || marker === 'high-collar') return marker;
  for (const p of parts) {
    if (!p.visible || p.opacity < 0.5) continue;
    if (/^(?:collar_)?scarf(?:_|$)/.test(p.id)) return 'scarf';
    if (/^(?:high_collar|collar_high|turtleneck)(?:_|$)/.test(p.id)) return 'high-collar';
  }
}

export interface AlphaMask {
  width: number;
  height: number;
  alpha: Uint8Array;
}

export interface NeckColumn {
  x: number;
  jaw: number;
  edge: number;
  gap: number;
}

export interface SeamMetric {
  pair: [string, string];
  status: 'connected' | 'gap' | 'exempt' | 'unmeasurable' | 'not_applicable';
  reason?: string;
  samples: number;
  contacts: number;
  overlapPixels: number;
  gapPixels: number;
  maxGapPx: number;
  minGapPx?: number;
  longestContact?: number;
  interiorBreak?: number;
  minOverlapPx?: number;
  edgeGapPixels?: number;
  minCoreOverlapPx?: number;
  startX?: number;
  endX?: number;
}

export interface SeamReport {
  poses: { pose: string; pairs: SeamMetric[] }[];
}

const eyeSpan = (a: Anchors) =>
  Math.hypot(a.eyeLCenter[0] - a.eyeRCenter[0], a.eyeLCenter[1] - a.eyeRCenter[1]);
const solid = (m: AlphaMask, x: number, y: number) => m.alpha[y * m.width + x] >= 128;

// Follow the solid neck from below. A detached island hidden behind the chin
// must not qualify as contact with the torso. Recompute the center after pose deformation.
export function neckColumns(face: AlphaMask, body: AlphaMask, a: Anchors): NeckColumn[] {
  const { width, height } = face;
  const span = eyeSpan(a);
  let bottom = height - 1;
  while (bottom >= 0 && !face.alpha.subarray(bottom * width, (bottom + 1) * width).some((v) => v >= 128))
    bottom--;
  if (bottom < 0) return [];
  // The lowest pixel of a tilted flat jaw is a corner, sometimes outside
  // the neck entirely. Use the center of a lower-face cross section instead.
  const section = Math.max(0, bottom - Math.round(span * 0.4));
  const chin = face.alpha.subarray(section * width, (section + 1) * width);
  const startX = chin.findIndex((v) => v >= 128);
  if (startX < 0) return [];
  let endX = width - 1;
  while (chin[endX] < 128) endX--;
  const cx = Math.round((startX + endX) / 2);
  // Start at the base of the neck, below possible floating islands. The
  // chin may move horizontally by a large fraction of the neck width.
  let row = Math.max(0, Math.round(a.neckPivot[1] - span * 0.1));
  const end = Math.min(height - 1, row + Math.ceil(span * 0.5));
  let left = cx,
    right = cx;
  for (; row <= end; row++) {
    if (!solid(body, cx, row)) continue;
    left = right = cx;
    // Exclude the antialiased outer contour from the measurement band.
    while (left > 0 && body.alpha[row * width + left - 1] >= 232) left--;
    while (right < width - 1 && body.alpha[row * width + right + 1] >= 232) right++;
    if (right - left + 1 >= 0.18 * span) break;
  }
  if (row > end) return [];
  // A short neck can flare into the shoulders at the pivot. Follow the
  // connected center upwards. The upper half of this band must be narrower
  // on both sides throughout, not just on a single damaged scanline.
  // Keep the entire cross-section above the jaw if the rig has a low
  // pivot. Continue following solid pixels from the original base below.
  const shaftEnd = Math.min(bottom, row);
  const chinRow = Math.max(0, shaftEnd - Math.ceil(span * 0.15));
  let lo = cx,
    hi = cx;
  for (let y = row - 1; y >= chinRow; y--) {
    if (!solid(body, cx, y)) break;
    if (2 * y > shaftEnd + chinRow) continue;
    for (let x = left; x < lo; x++) if (solid(body, x, y)) lo = x;
    for (let x = right; x > hi; x--) if (solid(body, x, y)) hi = x;
    if (y === chinRow && lo > left && hi < right && hi - lo + 1 >= 0.18 * span) {
      left = lo;
      right = hi;
    }
  }
  // Keep the original lower scan origin to reject detached islands.
  const radius = Math.round(span * 0.48);
  const mid = Math.round((left + right) / 2);
  const result: NeckColumn[] = [];
  for (let x = Math.max(left, mid - radius); x <= Math.min(right, mid + radius); x++) {
    let jaw = bottom;
    while (jaw >= 0 && !solid(face, x, jaw)) jaw--;
    if (jaw < 0) continue;
    let edge = row;
    while (edge > 0 && solid(body, x, edge - 1)) edge--;
    let gap = 0;
    for (let y = jaw + 1; y < edge; y++) if (!solid(body, x, y)) gap++;
    result.push({ x, jaw, edge, gap });
  }
  return result;
}

function metric(pair: SeamMetric['pair']): SeamMetric {
  return {
    pair,
    status: 'unmeasurable',
    samples: 0,
    contacts: 0,
    overlapPixels: 0,
    gapPixels: 0,
    maxGapPx: 0,
  };
}

export function measureNeck(columns: NeckColumn[], cover?: NeckCover): SeamMetric {
  const m = metric(['face_base', 'body_inner']);
  if (cover) return { ...m, status: 'exempt', reason: cover };
  if (!columns.length) return m;
  m.startX = columns[0].x;
  m.endX = columns.at(-1)!.x;
  m.samples = columns.length;
  // A slanted silhouette leaves an open wedge at the outermost columns.
  // Exclude only a narrow run open to the side, never an interior slit.
  function wedge(lines: NeckColumn[]) {
    const edge = lines.findIndex((c) => !c.gap);
    if (edge <= 0 || edge > Math.ceil(lines.length * 0.1)) return 0;
    for (let i = 1; i < edge; i++) if (lines[i].gap >= lines[i - 1].gap) return 0;
    return edge;
  }
  const left = wedge(columns);
  const right = columns.length - wedge([...columns].reverse());
  let run = 0,
    longest = 0,
    thinRun = 0,
    thinLongest = 0;
  m.edgeGapPixels = 0;
  for (const [i, { jaw, edge, gap }] of columns.entries()) {
    const overlap = Math.max(0, jaw - edge + 1);
    m.minOverlapPx = Math.min(m.minOverlapPx ?? overlap, overlap);
    m.contacts += Number(gap === 0);
    m.overlapPixels += overlap;
    m.maxGapPx = Math.max(m.maxGapPx, gap);
    m.gapPixels += gap;
    if (i < left || i >= right) {
      m.edgeGapPixels += gap;
      continue;
    }
    m.minCoreOverlapPx = Math.min(m.minCoreOverlapPx ?? overlap, overlap);
    run = gap >= 2 ? run + 1 : 0;
    longest = Math.max(longest, run);
    thinRun = gap ? thinRun + 1 : 0;
    thinLongest = Math.max(thinLongest, thinRun);
  }
  // Ignore isolated antialiasing specks, but keep them in the measurements.
  m.status = longest >= 2 || thinLongest >= 4 || m.contacts === 0 ? 'gap' : 'connected';
  return m;
}

// Evaluate the attachment, not the free ends of a sleeve or skirt. Scan
// across the shoulder horizontally and across cuffs/waist vertically.
function measureJoint(
  pair: SeamMetric['pair'],
  upper: AlphaMask,
  lower: AlphaMask,
  axis: 'L' | 'R' | 'cuff' | 'waist',
  span: number,
  shoulderY?: number,
): SeamMetric {
  const m = metric(pair);
  const { width, height } = lower;
  const firstRow = (mask: AlphaMask) => Math.floor(mask.alpha.findIndex((v) => v >= 128) / width);
  let top = firstRow(lower);
  const upperTop = firstRow(upper);
  if (top < 0 || upperTop < 0) return m;
  // A low-set sleeve begins below the bare upper arm. Start the same
  // contact test at the later root, regardless of which part is exposed.
  if (axis === 'cuff' && upperTop > top) {
    [upper, lower] = [lower, upper];
    top = upperTop;
  }
  const horizontal = axis === 'L' || axis === 'R';
  // In a raised-arm illustration the highest pixel can be a fingertip.
  const shoulder =
    horizontal && shoulderY !== undefined ? Math.max(top, Math.round(shoulderY - span * 0.5)) : top;
  const end = Math.min(height, shoulder + Math.round(span * (horizontal ? 1.25 : 0.85)));
  const waist = axis === 'waist';
  let minX = width,
    maxX = -1;
  if (waist) {
    // A flared hem can reach well outside the torso. Locate the root
    // near the top, but retain the full vertical search for real gaps.
    const bandEnd = Math.min(end, top + Math.ceil(span * 0.25));
    for (let y = top; y < bandEnd; y++) {
      for (let x = 0; x < width; x++)
        if (solid(lower, x, y)) {
          minX = Math.min(x, minX);
          maxX = Math.max(x, maxX);
        }
    }
  }
  const lo = horizontal ? shoulder : waist ? Math.round(minX * 0.75 + maxX * 0.25) : 0;
  const hi = horizontal ? end : waist ? Math.round(maxX * 0.75 + minX * 0.25) : width;
  let previousContact = -1,
    run = 0;
  m.longestContact = m.interiorBreak = 0;
  for (let line = lo; line < hi; line++) {
    let first = -1,
      last = -1,
      overlap = 0;
    for (let i = horizontal ? 0 : Math.max(0, top - Math.ceil(span)); i < (horizontal ? width : end); i++) {
      const x = horizontal ? (axis === 'R' ? width - 1 - i : i) : line;
      const y = horizontal ? line : i;
      const near = solid(upper, x, y),
        far = solid(lower, x, y);
      // Only a continuation of the shirt across the waistband counts.
      // Legs painted on the same body texture can also intersect the skirt.
      if (waist && first >= 0 && (!near || last < i - 1)) break;
      if (far && first < 0) first = i;
      if (waist && i === first && last !== i - 1) break;
      if (near) last = i;
      if (near && far) overlap++;
    }
    if (first < 0 || last < 0) continue;
    const gap = Math.max(0, first - last - 1);
    m.samples++;
    m.overlapPixels += overlap;
    if (overlap > 0 || first === last + 1) {
      m.contacts++;
      if (previousContact >= 0) m.interiorBreak = Math.max(m.interiorBreak, line - previousContact - 1);
      run = line === previousContact + 1 ? run + 1 : 1;
      m.longestContact = Math.max(m.longestContact, run);
      previousContact = line;
    }
    m.minGapPx = Math.min(m.minGapPx ?? gap, gap);
    m.maxGapPx = Math.max(m.maxGapPx, gap);
    m.gapPixels += gap;
  }
  const minimum = Math.max(2, Math.round(span * 0.05));
  const connected =
    m.longestContact >= minimum && m.interiorBreak < minimum && (!waist || m.contacts >= 0.9 * (hi - lo));
  m.status = connected ? 'connected' : 'gap';
  return m;
}

export function seamPairs(ids: Set<string>): [string, string][] {
  const pairs: [string, string][] = [];
  const torso = ids.has('shirt') ? 'shirt' : 'body_inner';
  if (ids.has('face_base') && ids.has('body_inner')) pairs.push(['face_base', 'body_inner']);
  for (const side of ['R', 'L']) {
    const arm = 'arm_' + side,
      sleeve = 'sleeve_' + side;
    if (ids.has(arm) && ids.has(sleeve)) pairs.push([sleeve, arm]);
    const shoulder = ids.has(sleeve) ? sleeve : arm;
    if (ids.has(shoulder) && ids.has(torso)) pairs.push([torso, shoulder]);
  }
  if (ids.has(torso) && ids.has('skirt_pleated')) pairs.push([torso, 'skirt_pleated']);
  if (!ids.has('skirt_pleated') && ids.has('body_inner')) {
    for (const side of ['R', 'L']) if (ids.has('leg_' + side)) pairs.push(['body_inner', 'leg_' + side]);
  }
  return pairs;
}

// Absence is a statement about topology, never an observed contact.
export function absentSeams(ids: Set<string>): SeamMetric[] {
  const missing: SeamMetric[] = [];
  for (const side of ['R', 'L']) {
    if (ids.has('arm_' + side) && !ids.has('sleeve_' + side))
      missing.push({
        ...metric(['sleeve_' + side, 'arm_' + side]),
        status: 'not_applicable',
        reason: 'no-independent-sleeve',
      });
  }
  const torso = ids.has('shirt') ? 'shirt' : 'body_inner';
  if (ids.has(torso) && !ids.has('skirt_pleated'))
    missing.push({ ...metric([torso, 'skirt_pleated']), status: 'not_applicable', reason: 'no-skirt' });
  return missing;
}

export function seamOutcome(status: SeamMetric['status']) {
  switch (status) {
    case 'connected':
      return 'passed';
    case 'gap':
    case 'unmeasurable':
      return 'failed';
    case 'exempt':
      return 'exempted';
    case 'not_applicable':
      return status;
  }
}

export function measurePair(
  pair: [string, string],
  first: AlphaMask,
  second: AlphaMask,
  anchors: Anchors & Partial<Pick<Rig, 'parts'>>,
  cover?: NeckCover,
): SeamMetric {
  if (pair[0] === 'face_base') return measureNeck(cover ? [] : neckColumns(first, second, anchors), cover);
  const axis =
    pair[1] === 'skirt_pleated' || pair[1].startsWith('leg_')
      ? 'waist'
      : pair[0].startsWith('sleeve_')
        ? 'cuff'
        : pair[1].endsWith('_L')
          ? 'L'
          : 'R';
  const pivot = anchors.parts?.find((p) => p.id === pair[1])?.pivot;
  return measureJoint(pair, first, second, axis, eyeSpan(anchors), pivot?.[1]);
}
