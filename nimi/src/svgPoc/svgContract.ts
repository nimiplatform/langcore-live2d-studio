import type { Box } from '../forge/rigParts.ts';
import type { Anchors, Point } from '../forge/types.ts';

export const sides = ['R', 'L'] as const;
export const eyeParts = ['sclera', 'iris', 'highlight_main', 'lashes_upper', 'lashes_lower'];
export const openMouth = ['mouth_cavity', 'mouth_teeth', 'mouth_tongue', 'mouth_lip_open'];
export const alternatives = ['eye_R_closed', 'eye_L_closed', ...openMouth];
export const requiredPaint = [
  'arm_R',
  'arm_L',
  'body_inner',
  'face_base',
  ...sides.flatMap((side) => eyeParts.map((part) => 'eye_' + side + '_' + part)),
  'brow_R',
  'brow_L',
  'nose',
  'mouth_closed',
  ...alternatives,
  'hair_bangs',
];
export const containers = ['eye_R', 'eye_L', 'mouth_open'];
export const optionalPaint = [
  'back_hair',
  'hair_side_R',
  'hair_side_L',
  'blush',
  'skirt_pleated',
  'ahoge',
  'bodice_main',
  'waist_ribbon',
  'ribbon_R',
  'ribbon_L',
  'twintail_R',
  'twintail_L',
  'strap_R',
  'strap_L',
  'collar_high',
  'collar_scarf',
  'leg_R',
  'leg_L',
  'sleeve_R',
  'sleeve_L',
  'collar_main',
  'jacket_torso',
  'headdress_main',
  'cat_ear_R',
  'cat_ear_L',
  'ear_R',
  'ear_L',
  'eye_R_highlight_sub',
  'eye_L_highlight_sub',
];
const legal = [...requiredPaint, ...containers, ...optionalPaint];
const canonical = new Map(legal.map((id) => [id.toLowerCase(), id]));

// Expectations describe visible reference features only. They never choose
// group ownership, edit a path or affect joint measurements.
export type ReferenceTraits = {
  bottom?: 'pants' | 'skirt' | 'other';
  absent?: string[];
  cover?: 'high-collar' | 'scarf' | 'visible';
};

export function checkOptionalParts(declared: string[], painted: Set<string>, traits: ReferenceTraits) {
  const present = optionalPaint.filter((id) => painted.has(id));
  const empty = optionalPaint.filter((id) => declared.includes(id) && !painted.has(id));
  const absent = new Set(traits.absent);
  if (traits.bottom === 'pants') absent.add('skirt_pleated');
  if (traits.cover === 'visible') {
    absent.add('collar_high');
    absent.add('collar_scarf');
  }
  const expected = [];
  if (traits.bottom === 'skirt') expected.push('skirt_pleated');
  if (traits.cover === 'high-collar') expected.push('collar_high');
  if (traits.cover === 'scarf') expected.push('collar_scarf');
  return {
    present,
    empty,
    unexpected: present.filter((id) => absent.has(id)),
    missingExpected: expected.filter((id) => !painted.has(id)),
    reference: traits,
  };
}

// A name alias is a separate event even if a later position check also changes its side.
export function semanticId(name: string) {
  const key = name
    .trim()
    .toLowerCase()
    .replace(/[- ]+/g, '_')
    .replace(
      /^(left|right)_(arm|leg|sleeve|hair_side|cat_ear|ear|brow|eye|twintail|ribbon|strap)(_|$)/,
      (_, side, stem, end) => stem + (side === 'left' ? '_l' : '_r') + end,
    );
  return canonical.get(key);
}

export function paintOwner(element: Element) {
  const parents: string[] = [];
  let group: Element | null = null;
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (node.localName !== 'g') continue;
    const id = semanticId(node.id);
    if (!id) continue;
    if (containers.includes(id)) parents.push(id);
    else if (!group) group = node;
  }
  return { group, parents };
}

export const center = (b: Box): Point => [b.x + b.w / 2, b.y + b.h / 2];
export type Boxes = Map<string, Box>;
export function union(a: Box | undefined, b: Box): Box {
  if (!a) return b;
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

// Only exchange a complete, demonstrably reversed pair. Singletons are never mirrored.
export function checkSides(boxes: Boxes) {
  const swaps = new Map<string, string>();
  const warnings: string[] = [];
  const face = boxes.get('face_base');
  if (!face) return { swaps, warnings: ['no-face-axis'] };
  const axis = center(face)[0];
  for (const [id, b] of boxes) {
    if (!/_R(?:_|$)/.test(id)) continue;
    const twin = id.replace(/_R(?=_|$)/, '_L');
    const t = boxes.get(twin);
    if (!t) {
      if (requiredPaint.includes(twin)) warnings.push('missing side ' + twin);
      continue;
    }
    const rx = center(b)[0],
      lx = center(t)[0];
    if (rx > axis && lx < axis) {
      swaps.set(id, twin);
      swaps.set(twin, id);
    } else if (rx >= axis || lx <= axis) warnings.push('ambiguous pair ' + id + '/' + twin);
  }
  for (const id of boxes.keys()) {
    if (requiredPaint.includes(id) && /_L(?:_|$)/.test(id) && !boxes.has(id.replace(/_L(?=_|$)/, '_R')))
      warnings.push('unpaired ' + id);
  }
  return { swaps, warnings };
}

export function clipFor(id: string) {
  const eye = /^eye_([RL])_(iris|highlight_.+)$/.exec(id);
  if (eye) return 'eye_' + eye[1] + '_sclera';
  if (id === 'mouth_teeth' || id === 'mouth_tongue') return 'mouth_cavity';
}

// Logical units from tight visible geometry, never a reference image's landmark coordinates.
export function deriveAnchors(boxes: Boxes): Anchors | undefined {
  const r = boxes.get('eye_R_iris') ?? boxes.get('eye_R_sclera');
  const l = boxes.get('eye_L_iris') ?? boxes.get('eye_L_sclera');
  const face = boxes.get('face_base'),
    mouth = boxes.get('mouth_closed'),
    torso = boxes.get('body_inner');
  if (!face || !mouth || !torso || !r || !l) return;
  const eyeRCenter = center(r),
    eyeLCenter = center(l);
  const span = eyeLCenter[0] - eyeRCenter[0];
  if (span <= 0) return;
  const mid = (eyeRCenter[0] + eyeLCenter[0]) / 2;
  const chin = face.y + face.h;
  return {
    eyeRCenter,
    eyeLCenter,
    mouthCenter: center(mouth),
    headPivot: [center(face)[0], chin - 0.23 * face.h],
    neckPivot: [
      Math.max(torso.x, Math.min(torso.x + torso.w, mid)),
      Math.min(torso.y + torso.h, chin + span * 0.19),
    ],
  };
}

export function pivotForPart(id: string, b: Box, boxes: Boxes, a: Anchors): Point {
  if (id.startsWith('eye_R_')) return a.eyeRCenter;
  if (id.startsWith('eye_L_')) return a.eyeLCenter;
  if (id.startsWith('mouth_')) return a.mouthCenter;
  if (id === 'face_base' || id === 'back_hair') return a.headPivot;
  if (id === 'body_inner' || id === 'jacket_torso') return a.neckPivot;
  const limb = /^(?:arm|sleeve)_([RL])$/.exec(id);
  if (limb) {
    const side = limb[1],
      root = boxes.get('sleeve_' + side) ?? boxes.get('arm_' + side)!;
    const torso = boxes.get('body_inner')!;
    const inside =
      side === 'R'
        ? Math.max(root.x, Math.min(torso.x, root.x + root.w))
        : Math.min(root.x + root.w, Math.max(torso.x + torso.w, root.x));
    const x = inside * 0.65 + (side === 'R' ? root.x + root.w : root.x) * 0.35;
    return [x, root.y + Math.min(root.h * 0.12, boxes.get('face_base')!.h * 0.12)];
  }
  if (id.startsWith('cat_ear_')) return [center(b)[0], b.y + b.h * 0.85];
  if (id === 'ahoge') return [center(b)[0], b.y + b.h];
  if (/^(hair_|leg_|skirt_|twintail_|ribbon_|strap_|waist_ribbon)/.test(id)) return [center(b)[0], b.y];
  return center(b);
}

// Registered means the substitution is in the correct feature band. The
// thresholds are proportional to each character's actual eye and lip shapes.
export function alignment(boxes: Boxes) {
  return ['eye_R_closed', 'eye_L_closed', 'mouth_open'].map((id) => {
    const isMouth = id === 'mouth_open';
    const base = boxes.get(isMouth ? 'mouth_closed' : id.replace('closed', 'sclera'));
    const alt = boxes.get(isMouth ? 'mouth_cavity' : id);
    if (!base || !alt) return { id, aligned: false, reason: 'missing' };
    const dx = center(alt)[0] - center(base)[0];
    const dy = (isMouth ? alt.y : center(alt)[1]) - center(base)[1];
    const xLimit = base.w * 0.25;
    const yLimit = isMouth ? base.w * 0.3 : base.h * 0.45;
    const widthRatio = alt.w / base.w;
    return {
      id,
      dx,
      dy,
      xLimit,
      yLimit,
      widthRatio,
      aligned: Math.abs(dx) <= xLimit && Math.abs(dy) <= yLimit && widthRatio >= 0.55 && widthRatio <= 1.6,
    };
  });
}

// Expression overlays have their own visibility rule. A missing hidden attribute
// must not also be diagnosed as the open-eye base being painted out of order.
export function paintOrderIssues(cuts: readonly { id: string; hidden: boolean }[]) {
  const order = [
    ['back_hair', 'twintail_R', 'twintail_L'],
    ['leg_R', 'leg_L'],
    ['arm_R', 'arm_L'],
    ['sleeve_R', 'sleeve_L'],
    ['skirt_pleated'],
    ['body_inner'],
    [
      'jacket_torso',
      'bodice_main',
      'collar_main',
      'collar_high',
      'collar_scarf',
      'strap_R',
      'strap_L',
      'waist_ribbon',
      'ribbon_R',
      'ribbon_L',
    ],
    ['face_base'],
    ['cat_ear_L', 'cat_ear_R', 'headdress_main'],
    ['eye_R', 'eye_L'],
    ['brow_L', 'brow_R', 'nose', 'blush', 'mouth_closed'],
    ['hair_side_R', 'hair_side_L'],
    ['hair_bangs', 'ahoge'],
  ];
  const rank = (id: string) =>
    order.findIndex((ids) => ids.includes(/^eye_[RL]_/.test(id) ? id.slice(0, 5) : id));
  const orderIssues: string[] = [];
  let previous = '';
  for (const { id, hidden } of cuts) {
    if (hidden || alternatives.includes(id) || rank(id) < 0) continue;
    if (rank(id) < rank(previous)) orderIssues.push(previous + ' before ' + id);
    previous = id;
  }
  return orderIssues;
}
