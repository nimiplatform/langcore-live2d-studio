import { alternatives, clipFor } from '../svgPoc/svgContract.ts';
import type { convertContract } from '../svgPoc/convertContract.ts';
import type { SeamReport } from './seamQa.ts';
import type { Bytes } from './workspaceStore.ts';
import type { Candidate } from './nonDestructiveMerge.ts';

type Report = Awaited<ReturnType<typeof convertContract>>['report'];
export const svgClips = [
  'eye_R_iris',
  'eye_R_highlight_main',
  'eye_L_iris',
  'eye_L_highlight_main',
  'mouth_teeth',
  'mouth_tongue',
];
export type ClipReading = {
  id: string;
  mask: string;
  changedInside: number;
  changedOutside: number;
  visibleWithoutMask: number;
};
export type SvgInspection = { preview: Bytes; seams: SeamReport; clips: ClipReading[] };
export type SvgChecks = {
  layers: number;
  leaves: number;
  strictLeaves: number;
  opacityHits: number;
  expressions: 'native' | 'separated' | 'incomplete';
  separated: string[];
  missing: string[];
  misaligned: string[];
  semantics: string[];
  structure: string[];
};
export interface SvgReview extends SvgChecks {
  passed: number;
  exempted: number;
  notApplicable: number;
  gaps: string[];
  unmeasured: string[];
  masks: string[];
  leaks: number;
  clips: ClipReading[];
  elapsedMs: number;
  decision: 'automatic' | 'pending' | 'manual';
}
export type SvgCandidate = { candidate: Candidate; checks: SvgChecks };
export type SvgPending = { candidate: Candidate; review: SvgReview; preview: Bytes };

export function checkSvgStructure(report: Report): SvgChecks {
  const missing = [
    ...new Set([
      ...report.missing,
      ...report.empty,
      ...report.emptyGroups,
      ...report.groups.filter((g) => !g.count || !g.hasPixels).map((g) => g.id),
    ]),
  ];
  const misaligned = report.registered.filter((r) => !r.aligned && !('reason' in r)).map((r) => r.id);
  const { optional } = report;
  const semantics = [...optional.unexpected, ...optional.missingExpected];
  // A model's label alone must not authorize skipping exposed-skin QA.
  for (const id of ['collar_high', 'collar_scarf']) {
    if (
      optional.present.includes(id) &&
      optional.reference.cover !== (id === 'collar_high' ? 'high-collar' : 'scarf')
    ) {
      if (!semantics.includes(id)) semantics.push(id);
    }
  }
  const structure = [
    ...report.duplicateGroups,
    ...report.orderIssues,
    ...report.warnings,
    ...report.aliases.map((a) => a.raw),
    ...report.sideCorrections.map((a) => a.from),
  ];
  if (report.unknown) structure.push('unmapped');
  if (report.parentErrors) structure.push('nesting');
  if (report.layers.some((l) => l.hidden && !alternatives.includes(l.source))) structure.push('hidden-layer');
  const opacityHits = report.nativeOpacity.filter((g) => g.hit).length;
  const visible = report.nativeOpacity
    .filter((g) => !report.groups.find((p) => p.id === g.id)?.hidden)
    .map((g) => g.id);
  // Never reinterpret deliberately painted or styled overlays as an
  // omitted visibility declaration.
  for (const g of report.groups.filter((g) => visible.includes(g.id))) {
    if (
      g.hideAttributes.some(
        (a) =>
          a.opacity !== null ||
          a.display !== null ||
          a.visibility !== null ||
          /(?:^|;)\s*(?:display|opacity|visibility)\s*:/i.test(a.style ?? ''),
      )
    )
      structure.push(g.id);
  }
  const validPaint =
    report.hiddenPaint.every((p) => p.found && p.nonempty) &&
    report.registered.every((p) => p.aligned) &&
    report.groups.every((g) => g.exact && g.count === 1 && g.hasPixels);
  const separate =
    !report.hiddenPass &&
    visible.length > 0 &&
    validPaint &&
    !structure.length &&
    !semantics.length &&
    !missing.length;
  return {
    layers: report.layers.length,
    leaves: report.totalLeaves,
    strictLeaves: report.strictLeaves,
    opacityHits,
    expressions: report.hiddenPass && validPaint ? 'native' : separate ? 'separated' : 'incomplete',
    separated: separate ? visible : [],
    missing,
    misaligned,
    semantics,
    structure,
  };
}

// A pass needs measured contacts and positive in-mask controls. An absent,
// unmeasurable or completely clipped child is not proof of zero leakage.
export function assessSvg(checks: SvgChecks, inspection: SvgInspection, elapsedMs: number): SvgReview {
  const { seams, clips } = inspection;
  const gaps: string[] = [],
    unmeasured: string[] = [];
  let passed = 0,
    exempted = 0,
    notApplicable = 0;
  if (seams.poses.length !== 7 || new Set(seams.poses.map((p) => p.pose)).size !== 7)
    unmeasured.push('poses');
  for (const pose of seams.poses) {
    if (
      !pose.pairs.some((p) => p.pair[0] === 'face_base') ||
      !['L', 'R'].every((side) => pose.pairs.some((p) => p.pair[1] === 'arm_' + side))
    )
      unmeasured.push(pose.pose);
    for (const item of pose.pairs) {
      const label = item.pair.join(' + ');
      switch (item.status) {
        case 'connected':
          if (item.samples > 0 && item.contacts > 0) passed++;
          else unmeasured.push(label);
          break;
        case 'exempt':
          if (item.pair[0] === 'face_base') exempted++;
          else unmeasured.push(label);
          break;
        case 'not_applicable':
          notApplicable++;
          break;
        case 'gap':
          gaps.push(label);
          break;
        case 'unmeasurable':
          unmeasured.push(label);
          break;
      }
    }
  }
  const masks = svgClips.filter((id) => {
    const found = clips.filter((c) => c.id === id);
    return (
      found.length !== 1 ||
      found[0].mask !== clipFor(id) ||
      !(found[0].changedInside > 0) ||
      found[0].changedOutside !== 0 ||
      found[0].visibleWithoutMask !== 0
    );
  });
  const leaks = clips.reduce((sum, c) => sum + c.changedOutside + c.visibleWithoutMask, 0);
  const ready =
    passed > 0 &&
    !gaps.length &&
    !unmeasured.length &&
    !masks.length &&
    !leaks &&
    checks.strictLeaves === checks.leaves &&
    checks.expressions !== 'incomplete' &&
    !checks.missing.length &&
    !checks.misaligned.length &&
    !checks.structure.length &&
    !checks.semantics.length;
  return {
    ...checks,
    passed,
    exempted,
    notApplicable,
    gaps,
    unmeasured,
    masks,
    clips,
    leaks,
    elapsedMs,
    decision: ready ? 'automatic' : 'pending',
  };
}
