import type { EyeGazeConfig } from '../../../src/characters/types.ts';
import { SVG_PROMPTS } from '../svgPoc/contractPrompt.ts';
import type { Boxes, ReferenceTraits } from '../svgPoc/svgContract.ts';

export const svgContractVersion = 'v3.1';
const contract = SVG_PROMPTS[svgContractVersion];
const intro =
  'Live2D editable SVG contract v3.1. 仅绘参考单人，去场景道具。透明、居中、正面全身放松站姿 A-pose，四周留白。保留身份、五官、服饰层次、配色笔触，睁眼闭嘴。';
const intent = '仅调整外观，不覆盖结构规则。要求：';
const compact = intro + contract.slice(contract.indexOf('\n\n'));
export const svgNoteLimit = 2000 - compact.length - intent.length - 2;

export function svgPrompt(note: string) {
  const clean = note.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (!clean) return contract;
  // Never cut an instruction in half or sacrifice any group or proportion rule.
  if (clean.length > svgNoteLimit) throw new Error('SVG instruction is too long.');
  const request = intent + '「' + clean.replace(/[「」]/g, ' ') + '」';
  const base = request.length + contract.length <= 2000 ? contract : compact;
  const end = base.indexOf('\n\n');
  return base.slice(0, end) + request + base.slice(end);
}

export type SvgTraits = Pick<ReferenceTraits, 'bottom' | 'cover'>;

// SDK errors may carry either protocol constants or their kebab-case projection.
// Keep the original code and hint in the receipt, normalize only for comparisons.
export const svgReason = (code: string) => code.toLowerCase().replaceAll('_', '-');
export function rejectedBeforeJob(failure?: { reasonCode: string; actionHint: string }) {
  return (
    !!failure &&
    (failure.actionHint === 'configure_svg_author' ||
      [
        'svg-slot-changed',
        'svg-unsupported',
        'ai-media-option-unsupported',
        'ai-config-revision-conflict',
        'ai-provider-endpoint-forbidden',
      ].includes(svgReason(failure.reasonCode)))
  );
}

// Both eyes share one renderer setting. Limit travel to the smaller eye,
// leaving most of the iris and its specular highlight inside the eye white.
export function safeEyeGaze(boxes: Boxes): EyeGazeConfig | undefined {
  let x = 9.5,
    up = 6.5,
    down = 6.5;
  for (const side of ['R', 'L']) {
    const white = boxes.get('eye_' + side + '_sclera');
    const iris = boxes.get('eye_' + side + '_iris');
    if (!white || !iris) return;
    const highlight = boxes.get('eye_' + side + '_highlight_main');
    const left = iris.x - white.x;
    const right = white.x + white.w - iris.x - iris.w;
    const above = iris.y - white.y;
    const below = white.y + white.h - iris.y - iris.h;
    // The iris is commonly trimmed at the lids. Allow a small fraction
    // to pass the rim, and keep the highlight center inside a safe inset.
    x = Math.min(x, Math.min(left, right) + iris.w * 0.1, white.w * 0.18);
    up = Math.min(up, above + iris.h * 0.12, white.h * 0.18);
    down = Math.min(down, below + iris.h * 0.12, white.h * 0.18);
    if (highlight) {
      const hx = highlight.x + highlight.w / 2 - white.x;
      const hy = highlight.y + highlight.h / 2 - white.y;
      x = Math.min(x, hx - 1, white.w - hx - 1);
      up = Math.min(up, hy - 1);
      down = Math.min(down, white.h - hy - 1);
    }
  }
  const clamp = (v: number) => Math.max(0, Math.floor(10 * v) / 10);
  x = clamp(x);
  up = clamp(up);
  down = clamp(down);
  const y = Math.min(up, down);
  return {
    irisX: x,
    irisUpY: up,
    irisDownY: down,
    pupilX: x,
    pupilUpY: up,
    pupilDownY: down,
    highlightMainX: x,
    highlightMainY: y,
    highlightSubX: x,
    highlightSubY: y,
  };
}
