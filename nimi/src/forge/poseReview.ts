import { readCharacterZip } from '../characterArchive.ts';
import { portableCharacter } from './nonDestructiveMerge.ts';
import { measureNeck, neckColumns, neckCover } from './seamQa.ts';
import { canvasPng, poseMasks, SEAM_POSES, STAGE_QA_POSES, withStage } from './stageQaRenderer.ts';

export type ReviewInput = { inputRef: string; file: Blob };
export type Finding = {
  inputRef: string;
  pose: string;
  angleX: number;
  region: string;
  check: 'neck';
  status: 'passed' | 'failed' | 'missing' | 'unmeasured' | 'exempt';
  reason: string;
  samples: number;
  gapPixels: number;
};

// A pose preview never implies that mouth or eye clipping was measured.
const captions = ['−30°', '+30°', 'Blink', 'Open mouth'];
const poses = [SEAM_POSES[1], SEAM_POSES[2], STAGE_QA_POSES[2], STAGE_QA_POSES[3]];
const W = 1460,
  ROW = 674,
  CARD = 258,
  PAD = 32;
const ink = '#202c43',
  muted = '#52647b';
const reasons = {
  passed: ['连续', 'Connected'],
  failed: ['断开', 'Gap'],
  unmeasured: ['无法测量', 'Unmeasured'],
  missing: ['缺少部件', 'Missing part'],
  exempt: ['领口遮挡，豁免', 'Covered, exempt'],
};

export async function reviewPoses(inputs: ReviewInput[], signal: AbortSignal, zh: boolean) {
  if (!inputs.length || inputs.length > 2 || new Set(inputs.map((i) => i.inputRef)).size !== inputs.length)
    throw Error('Choose one or two distinct inputs.');
  const sheet = document.createElement('canvas');
  sheet.width = W;
  sheet.height = 160 + inputs.length * ROW;
  const ctx = sheet.getContext('2d');
  if (!ctx) throw Error('A 2D canvas is required.');
  function label(value: string, x: number, y: number, size = 20, color = ink, weight = 500) {
    ctx!.font = weight + ' ' + size + 'px system-ui,sans-serif';
    ctx!.fillStyle = color;
    ctx!.fillText(value, x, y);
  }
  ctx.fillStyle = '#f3f6fa';
  ctx.fillRect(0, 0, W, sheet.height);
  label(zh ? '动作对照' : 'Pose comparison', PAD, 56, 34, ink, 720);
  label(
    zh
      ? '颈部按脸底和躯干独立测量，取色请看局部图。眼口仅预览，未测遮罩。'
      : 'Neck contact uses isolated layers. Inspect color visually. Eye and mouth masks were not tested.',
    PAD,
    97,
    21,
    muted,
  );
  const findings: Finding[] = [];
  const notes: string[] = [];
  for (const [row, input] of inputs.entries()) {
    signal.throwIfAborted();
    const { contents, checked } = await readCharacterZip(input.file, signal);
    const data = portableCharacter(checked.pack, checked.rig, checked.pack.id);
    const textures = new Map(data.rig.parts.map((p) => [p.id, new Uint8Array(contents[p.src.slice(2)])]));
    const parts = data.rig.parts;
    const ids = ['face_base', 'body_inner'];
    const missing = ids.filter((id) => !parts.some((p) => p.id === id && p.visible && p.opacity > 0));
    const cover = neckCover(undefined, parts);
    const y = 128 + row * ROW,
      tag = row === 0 ? 'A' : 'B';
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(18, y, W - 36, ROW - 20, 22);
    ctx.fill();
    label(
      tag + '   /   ' + (zh ? parts.length + ' 层' : parts.length + ' layers'),
      PAD + 14,
      y + 45,
      24,
      ink,
      700,
    );
    label(zh ? '颈部局部与独立图层' : 'Neck  /  isolated pair', 1110, y + 46, 22, ink, 640);
    const results: string[] = [];
    await withStage(null, data, textures, async (stage) => {
      const { canvas, draw, renderer } = stage;
      const { width, height } = canvas;
      const cx = data.rig.neckPivot[0],
        cy = data.rig.neckPivot[1];
      const span = Math.max(
        1,
        Math.hypot(
          data.rig.eyeLCenter[0] - data.rig.eyeRCenter[0],
          data.rig.eyeLCenter[1] - data.rig.eyeRCenter[1],
        ),
      );
      const scale = Math.min(CARD / width, 488 / height);
      for (const [i, { overrides }] of poses.entries()) {
        signal.throwIfAborted();
        const x = PAD + 9 + i * (CARD + 7);
        draw(overrides);
        ctx.fillStyle = '#f0f4f8';
        ctx.fillRect(x, y + 68, CARD, 488);
        ctx.drawImage(
          canvas,
          x + (CARD - width * scale) / 2,
          y + 312 - (height * scale) / 2,
          width * scale,
          height * scale,
        );
        label(zh && i > 1 ? (i === 2 ? '闭眼' : '张嘴') : captions[i], x + 12, y + 595, 21, ink, 600);
        if (i > 1) continue;
        const top = y + 83 + 273 * i;
        const neck = (col: number) => {
          const size = Math.min(Math.max(48, span * 1.8), width, height);
          const left = 1110 + col * 153;
          ctx.fillStyle = '#d8e3f0';
          ctx.fillRect(left, top, 148, 148);
          ctx.drawImage(
            canvas,
            Math.max(0, Math.min(width - size, cx - size / 2)),
            Math.max(0, Math.min(height - size, cy - size / 2)),
            size,
            size,
            left,
            top,
            148,
            148,
          );
        };
        neck(0);
        const masks = poseMasks(stage, data, overrides, ids);
        const columns = neckColumns(masks.get(ids[0])!, masks.get(ids[1])!, data.rig);
        const m = measureNeck(columns, cover);
        const status = missing.length
          ? 'missing'
          : m.status === 'connected'
            ? 'passed'
            : m.status === 'gap'
              ? 'failed'
              : m.status === 'exempt'
                ? 'exempt'
                : 'unmeasured';
        const reason =
          missing.join(', ') || m.reason || (status === 'unmeasured' ? 'No measurable contact band' : '');
        const finding: Finding = {
          inputRef: input.inputRef,
          pose: i ? 'turn-right' : 'turn-left',
          angleX: overrides.ParamAngleX!,
          region: 'row' + (row + 1) + '-col' + (i + 1),
          check: 'neck',
          status,
          reason,
          samples: m.samples,
          gapPixels: m.gapPixels,
        };
        findings.push(finding);
        const verdict = captions[i] + '  ' + reasons[status][zh ? 0 : 1];
        results.push(verdict);
        label(
          verdict,
          1110,
          top + 185,
          21,
          status === 'failed' ? '#b23c34' : status === 'passed' ? '#0d7261' : muted,
          650,
        );
        label(
          status === 'failed' || status === 'passed'
            ? (zh ? '核心搭接 ' : 'Core overlap ') + (m.minCoreOverlapPx ?? 0) + ' px'
            : reason,
          1110,
          top + 219,
          18,
          muted,
        );
        try {
          renderer.updatePartState(
            Object.fromEntries(
              parts.map((p) => [
                p.id,
                { visible: p.visible && ids.includes(p.id.replace(/_\d+$/, '')), opacity: p.opacity },
              ]),
            ),
          );
          draw(overrides);
          neck(1);
        } finally {
          renderer.updatePartState(
            Object.fromEntries(parts.map((p) => [p.id, { visible: p.visible, opacity: p.opacity }])),
          );
        }
      }
    });
    notes.push(tag + ' · ' + results.join(' / '));
  }
  signal.throwIfAborted();
  return {
    png: await canvasPng(sheet),
    result: {
      method: 'neck-contact.v1',
      summary:
        notes.join('\n') +
        (zh ? '\n取色请目视复核，眼口遮罩未测。' : '\nCheck color visually. Eye and mouth masks not tested.'),
      findings,
    },
  };
}
