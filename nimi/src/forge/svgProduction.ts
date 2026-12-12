import { convertContract } from '../svgPoc/convertContract.ts';
import { separateGroups } from '../svgPoc/expressionPages.ts';
import { rasterize } from '../svgPoc/svgLayers.ts';
import { checkSvgStructure, type SvgCandidate } from './svgReview.ts';
import { safeEyeGaze, type SvgTraits } from './svgPlan.ts';
import type { Bytes, Workspace } from './workspaceStore.ts';

export async function prepareSvg(
  bytes: Bytes,
  workspace: Pick<Workspace, 'id' | 'name'>,
  traits: SvgTraits,
): Promise<SvgCandidate> {
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const { root, report, candidate, original } = await convertContract(xml, workspace.id, traits);
  if (!candidate)
    throw Object.assign(new Error('Missing anchors: ' + report.missing.join(', ')), {
      reasonCode: 'svg-no-rig',
    });
  const checks = checkSvgStructure(report);
  const ctx = original.getContext('2d')!;
  if (
    [
      [0, 0],
      [original.width - 1, 0],
      [0, original.height - 1],
      [original.width - 1, original.height - 1],
    ].some(([x, y]) => ctx.getImageData(x, y, 1, 1).data[3])
  ) {
    checks.structure.push('background');
    if (checks.expressions === 'separated') {
      checks.expressions = 'incomplete';
      checks.separated = [];
    }
  }
  if (checks.expressions === 'separated' && !checks.structure.length) {
    // The isolated cuts already contain all original strokes. Only the neutral
    // avatar needs to be rendered without the visible replacements.
    const neutral = root.cloneNode(true) as Element;
    const groups = separateGroups(neutral);
    checks.separated = groups.filter((g) => !g.wasHidden).map((g) => g.id);
    const result = await rasterize(neutral, 864, 1152, 2);
    const blob = await new Promise<Blob>((resolve, reject) =>
      result.canvas.toBlob(
        (png) => (png ? resolve(png) : reject(new Error('Neutral preview encoding failed.'))),
        'image/png',
      ),
    );
    candidate.avatar = new Uint8Array(await blob.arrayBuffer());
  }
  const { data } = candidate;
  const gaze = safeEyeGaze(new Map(Object.entries(report.tightBoxes)));
  if (gaze) data.pack.render.eyeGaze = gaze;
  data.pack.id = workspace.id;
  data.rig = { ...data.rig, modelName: workspace.name };
  for (const [lang, copy] of Object.entries(data.pack.i18n)) {
    copy.name = workspace.name;
    copy.studioTitle = workspace.name;
    copy.tagline = lang === 'zh-CN' ? '矢量动画' : 'Vector animation';
  }
  return { candidate, checks };
}
