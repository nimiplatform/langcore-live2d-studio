import { parseCharacterPack } from '../../../src/characters/parsePack.ts';
import { parseRigManifest } from '../../../src/characters/parseRig.ts';
import { PART_DESCRIPTORS } from '../forge/layerCatalog.ts';
import { portableCharacter, validateRig, type Candidate } from '../forge/nonDestructiveMerge.ts';
import type { Bytes } from '../forge/workspaceStore.ts';
import type { Box } from '../forge/rigParts.ts';
import { alphaBounds2x, crop2x, extractLayers, hiddenInSource, rasterize } from './svgLayers.ts';
import {
  alignment,
  alternatives,
  center,
  checkSides,
  checkOptionalParts,
  clipFor,
  containers,
  deriveAnchors,
  openMouth,
  paintOwner,
  paintOrderIssues,
  pivotForPart,
  requiredPaint,
  semanticId,
  union,
  type Boxes,
  type ReferenceTraits,
} from './svgContract.ts';

export const parserVersion = '3.0';
const width = 864,
  height = 1152;

type Cut = {
  id: string;
  tight: Box;
  bounds: Box;
  png: Bytes;
  zIndex: number;
  hidden: boolean;
  leaves: number[];
};

export async function convertContract(source: string, label: string, reference: ReferenceTraits = {}) {
  const aliasGroups = new Map<Element, string>();
  const leaves: { raw: string; part: string; hidden: boolean; parents: string[] }[] = [];
  const scene = extractLayers(source, (el) => {
    const { group, parents } = paintOwner(el);
    const hidden = hiddenInSource(el);
    const raw = group?.id ?? '';
    const part = semanticId(raw) ?? (hidden ? 'unknown_hidden' : 'unknown_visible');
    leaves.push({ raw, part, hidden, parents });
    return part;
  });
  if (scene.layers.length > 128) throw Error('Studio part count limit');
  if (scene.width !== width || scene.height !== height) throw Error('Expected viewBox="0 0 864 1152".');
  const seen = new Map<string, Element[]>();
  const emptyGroups: string[] = [];
  for (const group of scene.root.querySelectorAll('g')) {
    if (group.closest('defs,clipPath,mask')) continue;
    if (!group.querySelector('path,ellipse,circle,rect,line,polygon,polyline'))
      emptyGroups.push(group.id || '(unnamed)');
    const id = semanticId(group.id);
    if (!id) continue;
    if (id !== group.id) aliasGroups.set(group, id);
    seen.set(id, [...(seen.get(id) ?? []), group]);
  }

  const empty: string[] = [],
    cuts: Cut[] = [];
  const boxes: Boxes = new Map();
  for (const layer of scene.layers) {
    const id = layer.paint[0].id;
    const indices = layer.paint.map((p) => p.leaf);
    const hidden = indices.every((i) => leaves[i].hidden);
    const svg = scene.isolate(layer, alternatives.includes(id));
    const ctx = await rasterize(svg, width, height, 2);
    const tight = alphaBounds2x(ctx);
    if (!tight) {
      empty.push(layer.id);
      continue;
    }
    const { bounds, png } = await crop2x(ctx, tight);
    boxes.set(id, union(boxes.get(id), tight));
    cuts.push({ id, tight, bounds, png, zIndex: layer.zIndex, hidden, leaves: indices });
    ctx.canvas.width = ctx.canvas.height = 0;
  }

  const { swaps, warnings } = checkSides(boxes);
  const nameOf = (id: string) => swaps.get(id) ?? id;
  const finalBoxes = new Map([...boxes].map(([id, b]) => [nameOf(id), b]));
  const anchors = deriveAnchors(finalBoxes);
  const unknown = leaves.filter((l) => !l.raw).length;
  const exact = leaves.filter((l) => l.raw === l.part).length;
  const strict = leaves.filter((l) => l.raw === l.part && !swaps.has(l.part)).length;
  const parentErrors = leaves.filter((l) => {
    const expected = openMouth.includes(l.part)
      ? 'mouth_open'
      : /^eye_[RL]_/.test(l.part) && !alternatives.includes(l.part)
        ? l.part.slice(0, 5)
        : undefined;
    return expected && !l.parents.includes(expected);
  }).length;
  const missing = requiredPaint.filter((id) => !finalBoxes.has(id));
  const optional = checkOptionalParts([...seen.keys()], new Set(finalBoxes.keys()), reference);
  const invalidOptionals = !!(
    emptyGroups.length ||
    optional.empty.length ||
    optional.unexpected.length ||
    optional.missingExpected.length
  );
  const groups = [...requiredPaint, ...containers].map((id) => {
    const nodes = seen.get(id) ?? [];
    return {
      id,
      count: nodes.length,
      exact: nodes.some((n) => n.id === id),
      hidden: nodes.length > 0 && nodes.every(hiddenInSource),
      hasPixels: boxes.has(id) || cuts.some((c) => c.leaves.some((i) => leaves[i].parents.includes(id))),
      hideAttributes: nodes.map((n) => ({
        display: n.getAttribute('display'),
        visibility: n.getAttribute('visibility'),
        opacity: n.getAttribute('opacity'),
        style: n.getAttribute('style'),
      })),
    };
  });
  const hiddenPaint = alternatives.map((id) => {
    const paint = leaves.filter((l) => nameOf(l.part) === id);
    return {
      id,
      found: paint.length > 0,
      hidden: paint.length > 0 && paint.every((l) => l.hidden),
      nonempty: finalBoxes.has(id),
    };
  });
  const registered = alignment(finalBoxes);
  const mouthGroup = groups.find((g) => g.id === 'mouth_open')!;
  const nativeOpacity = groups
    .filter((g) => ['eye_R_closed', 'eye_L_closed', 'mouth_open'].includes(g.id))
    .map((g) => ({
      id: g.id,
      hit: g.count === 1 && g.exact && g.hidden && g.hasPixels && g.hideAttributes[0].opacity?.trim() === '0',
    }));
  const hiddenPass =
    hiddenPaint.every((p) => p.hidden && p.nonempty) &&
    registered.every((r) => r.aligned) &&
    mouthGroup.hidden &&
    !leaves.some((l) => openMouth.includes(l.part) && !l.parents.includes('mouth_open'));
  const fallbacks = { FALLBACK_HEAD: 0, FALLBACK_BODY: 0 };
  const orderIssues = paintOrderIssues(cuts);
  const anchorFallbacks = sidesWithoutIris(finalBoxes);
  const report = {
    parserVersion,
    totalLeaves: leaves.length,
    exactIdLeaves: exact,
    strictLeaves: strict,
    strictRate: leaves.length ? strict / leaves.length : 0,
    manualMappings: 0,
    aliasCount: aliasGroups.size,
    aliases: [...aliasGroups].map(([node, id]) => ({ raw: node.id, id })),
    sideCorrections: [...swaps].map(([from, to]) => ({ from, to })),
    correctedLeaves: leaves.filter((l) => swaps.has(l.part)).length,
    spatialSplits: 0,
    unknown,
    fallbacks,
    missing,
    empty,
    emptyGroups,
    optional,
    nativeOpacity,
    groups,
    parentErrors,
    orderIssues,
    anchorFallbacks,
    duplicateGroups: [...seen.keys()].filter((id) => seen.get(id)!.length > 1),
    hiddenPaint,
    registered,
    hiddenPass,
    warnings,
    anchors,
    tightBoxes: Object.fromEntries(finalBoxes),
    strictContract: false,
    automaticPackage: false,
    layers: [] as { part: string; source: string; leaves: number[]; hidden: boolean; zIndex: number }[],
  };
  report.strictContract =
    strict === leaves.length &&
    !missing.length &&
    !invalidOptionals &&
    !empty.length &&
    !warnings.length &&
    !parentErrors &&
    hiddenPass &&
    !report.aliasCount &&
    groups.every((g) => g.exact && g.count === 1) &&
    !report.duplicateGroups.length &&
    !orderIssues.length;
  let candidate: Candidate | undefined;
  const original = await rasterize(scene.root, width, height, 2);
  if (!anchors) {
    report.warnings.push('insufficient feature boxes for anchors');
    return { report, candidate, original: original.canvas, root: scene.root };
  }

  const parts = [],
    textures = new Map<string, Bytes>(),
    runs = new Map<string, number>();
  for (const cut of cuts) {
    const id = nameOf(cut.id);
    const n = (runs.get(id) ?? 0) + 1;
    runs.set(id, n);
    const part = n === 1 ? id : id + '_' + n;
    const meta = PART_DESCRIPTORS[id];
    const group =
      meta?.group ??
      (id === 'blush'
        ? 'face'
        : id === 'headdress_main'
          ? 'accessory'
          : id === 'unknown_visible' && center(cut.tight)[1] < anchors.neckPivot[1]
            ? 'head'
            : 'body');
    if (id.startsWith('unknown_'))
      fallbacks[group === 'head' ? 'FALLBACK_HEAD' : 'FALLBACK_BODY'] += cut.leaves.length;
    const mask = clipFor(id);
    if (mask && !finalBoxes.has(mask)) report.warnings.push('missing mask ' + mask);
    const pivot = pivotForPart(id, cut.tight, finalBoxes, anchors);
    parts.push({
      id: part,
      group,
      src: './parts/' + part + '.png',
      bounds: cut.bounds,
      zIndex: cut.zIndex,
      pivot: pivot.map((v) => Math.round(v * 10) / 10),
      meshCols: meta?.meshCols ?? 10,
      meshRows: meta?.meshRows ?? 12,
      ...(mask && finalBoxes.has(mask) && { clipBy: mask }),
    });
    textures.set(part, cut.png);
    report.layers.push({ part, source: cut.id, leaves: cut.leaves, hidden: cut.hidden, zIndex: cut.zIndex });
  }
  const name = 'SVG ' + label;
  const copy = {
    name,
    studioTitle: name,
    tagline: 'Live2D SVG study',
    featureHint: 'Try the eye and mouth controls.',
    keywords: 'SVG',
  };
  const pack = parseCharacterPack(
    {
      id: 'svg-' + label,
      schema: 1,
      order: 100,
      accent: '#625aaa',
      assetBase: '.',
      rig: 'rig.json',
      avatar: { candidates: ['./avatar.png'], badgeStyle: 'portrait' },
      render: { bangsShadow: { alpha: 0, offsetY: 11 } },
      i18n: {
        en: copy,
        'zh-CN': { ...copy, tagline: '矢量动画试验', featureHint: '试试转头、眨眼和张嘴。' },
      },
    },
    'pack.json',
  );
  const manifest = parseRigManifest(
    {
      schema: 2,
      modelName: name,
      version: '1.0.0',
      canvasWidth: width,
      canvasHeight: height,
      ...anchors,
      parts,
    },
    pack.id,
  );
  const data = portableCharacter(pack, manifest, pack.id);
  validateRig(data.rig, data.pack.props);
  const blob = await new Promise<Blob>((resolve, reject) =>
    original.canvas.toBlob((b) => (b ? resolve(b) : reject(Error('Avatar encoding failed.')))),
  );
  candidate = { data, textures, avatar: new Uint8Array(await blob.arrayBuffer()) };
  report.automaticPackage =
    !missing.length &&
    !invalidOptionals &&
    !unknown &&
    !empty.length &&
    !report.duplicateGroups.length &&
    !warnings.length &&
    hiddenPass;
  return { report, candidate, original: original.canvas, root: scene.root };
}

function sidesWithoutIris(boxes: Boxes) {
  return ['eye_R', 'eye_L']
    .filter((id) => !boxes.has(id + '_iris') && boxes.has(id + '_sclera'))
    .map((id) => id + '_sclera');
}
