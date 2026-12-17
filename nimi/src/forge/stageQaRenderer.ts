import { parseRigManifest } from '../../../src/characters/parseRig.ts';
import type { CharacterId } from '../../../src/characters/types.ts';
import { Live2DWebGLRenderer } from '../../../src/engine/webglRenderer.ts';
import { createDefaultParams, type ParamValues, type RenderOptions } from '../../../src/types/live2d.ts';
import type { Bytes, CharacterData } from './workspaceStore.ts';
import type { NimiStudioAdapter } from '../adapterTypes.ts';
import type { Candidate } from './nonDestructiveMerge.ts';
import { absentSeams, measurePair, neckCover, seamPairs, type AlphaMask, type SeamReport } from './seamQa.ts';
import { svgClips, type ClipReading } from './svgReview.ts';
import { clipFor } from '../svgPoc/svgContract.ts';

const TILE_W = 432;
const TILE_H = 576;
const SHEET_W = TILE_W * 2; // 864
const SHEET_H = TILE_H * 2; // 1152

export interface StageQaPoseSpec {
  readonly label: string;
  readonly overrides: Partial<ParamValues>;
}

export const STAGE_QA_POSES: readonly StageQaPoseSpec[] = [
  {
    label: 'NEUTRAL',
    overrides: {
      ParamAngleX: 0,
      ParamAngleY: 0,
      ParamAngleZ: 0,
      ParamBodyAngleX: 0,
      ParamEyeLOpen: 1,
      ParamEyeROpen: 1,
      ParamMouthOpenY: 0,
      ParamMouthForm: 0.25,
      ParamBreath: 0.5,
    },
  },
  {
    label: 'HEAD_TURN (-25/+12/-10)',
    overrides: {
      ParamAngleX: -25,
      ParamAngleY: 12,
      ParamAngleZ: -10,
      ParamBodyAngleX: -8,
      ParamHairBack1: 0.35,
      ParamHairBack2: 0.45,
      ParamHairSide1: 0.25,
      ParamHairSide2: 0.32,
      ParamSkirtSway: 0.28,
      ParamRibbonSway: 0.25,
      ParamCatEarBounce: 0.2,
      ParamAhoge: 0.25,
    },
  },
  {
    label: 'EYES_CLOSED (0/0)',
    overrides: {
      ParamEyeLOpen: 0,
      ParamEyeROpen: 0,
      ParamEyeLSmile: 0.4,
      ParamEyeRSmile: 0.4,
      ParamMouthOpenY: 0,
      ParamMouthForm: 0.35,
    },
  },
  {
    label: 'MOUTH_OPEN (1.0)',
    overrides: {
      ParamEyeLOpen: 1,
      ParamEyeROpen: 1,
      ParamMouthOpenY: 1.0,
      ParamMouthForm: 0.25,
    },
  },
];

function drawCheckerTile(ctx: CanvasRenderingContext2D, x0: number, y0: number, w: number, h: number) {
  const cell = 16;
  for (let y = 0; y < h; y += cell) {
    for (let x = 0; x < w; x += cell) {
      ctx.fillStyle = ((x / cell + y / cell) & 1) === 0 ? '#E6EAEF' : '#D4D9E2';
      ctx.fillRect(x0 + x, y0 + y, Math.min(cell, w - x), Math.min(cell, h - y));
    }
  }
}

function drawPoseBanner(ctx: CanvasRenderingContext2D, x0: number, y0: number, label: string) {
  ctx.save();
  ctx.font = 'bold 14px ui-monospace, SFMono-Regular, Menlo, monospace';
  const metrics = ctx.measureText(label);
  const boxW = Math.ceil(metrics.width) + 18;
  const boxH = 26;
  ctx.fillStyle = 'rgba(18, 22, 30, 0.9)';
  ctx.fillRect(x0 + 8, y0 + 8, boxW, boxH);
  ctx.fillStyle = '#FFFFFF';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x0 + 17, y0 + 21);
  ctx.restore();
}

export const SEAM_POSES: readonly StageQaPoseSpec[] = [
  STAGE_QA_POSES[0],
  { label: 'TURN_LEFT', overrides: { ParamAngleX: -30 } },
  { label: 'TURN_RIGHT', overrides: { ParamAngleX: 30 } },
  { label: 'UP', overrides: { ParamAngleY: 30 } },
  { label: 'DOWN', overrides: { ParamAngleY: -30 } },
  {
    label: 'LEAN_LEFT',
    overrides: {
      ParamBodyAngleX: -10,
      ParamBodyAngleZ: -6,
      ParamArmL: 0.8,
      ParamArmR: -0.8,
      ParamSkirtSway: -1,
    },
  },
  {
    label: 'LEAN_RIGHT',
    overrides: {
      ParamBodyAngleX: 10,
      ParamBodyAngleZ: 6,
      ParamArmL: -0.8,
      ParamArmR: 0.8,
      ParamSkirtSway: 1,
    },
  },
];

type Reader = Pick<NimiStudioAdapter, 'readAsset'>;
export type Stage = {
  canvas: HTMLCanvasElement;
  renderer: Live2DWebGLRenderer;
  manifest: ReturnType<typeof parseRigManifest>;
  draw: (pose: Partial<ParamValues>, zoom?: number) => void;
};

// Load the whole rig once, preserving the renderer's shared pivots even when
// isolating a single part. The manifest and its visibility are private to this pass.
export async function withStage<T>(
  adapter: Reader | null,
  data: CharacterData,
  textures: ReadonlyMap<string, Bytes>,
  inspect: (stage: Stage) => Promise<T>,
) {
  const canvas = document.createElement('canvas');
  canvas.width = data.rig.canvasWidth;
  canvas.height = data.rig.canvasHeight;
  const urls: string[] = [];
  let renderer: Live2DWebGLRenderer | undefined;
  try {
    const parts = [];
    for (const part of data.rig.parts) {
      const bytes = textures.get(part.id) ?? (await adapter?.readAsset(data.assets[part.id]));
      if (!bytes) throw new Error('Missing stage texture: ' + part.id);
      const src = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
      urls.push(src);
      parts.push({ ...part, src });
    }
    const manifest = parseRigManifest({ ...data.rig, parts }, data.pack.id as CharacterId, {
      maxParts: 128,
      maxCanvasDim: 4096,
    });
    renderer = new Live2DWebGLRenderer(canvas);
    await renderer.loadRig(manifest, data.pack.render);
    const gl = canvas.getContext('webgl2')!;
    const options: RenderOptions = {
      showMeshWireframe: false,
      showPivots: false,
      showBounds: false,
      backgroundStyle: 'transparent',
      zoom: 1,
      panX: 0,
      panY: 0,
    };
    const draw = (pose: Partial<ParamValues>, zoom = 1) => {
      renderer!.render({ ...createDefaultParams(), ...pose }, { ...options, zoom });
      if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw new Error('Stage QA render failed.');
    };
    return await inspect({ canvas, renderer, manifest, draw });
  } finally {
    renderer?.dispose();
    canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
    canvas.width = canvas.height = 0;
    for (const url of urls) URL.revokeObjectURL(url);
  }
}

async function preview({ canvas, draw }: Stage, neutral: boolean) {
  if (neutral) {
    draw(STAGE_QA_POSES[0].overrides);
    return canvasPng(canvas);
  }
  canvas.width = TILE_W;
  canvas.height = TILE_H;
  const sheet = document.createElement('canvas');
  sheet.width = SHEET_W;
  sheet.height = SHEET_H;
  const ctx = sheet.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable for stage QA contact sheet.');
  STAGE_QA_POSES.forEach(({ overrides, label }, index) => {
    const x = (index % 2) * TILE_W,
      y = Math.floor(index / 2) * TILE_H;
    draw(overrides, 0.9);
    drawCheckerTile(ctx, x, y, TILE_W, TILE_H);
    ctx.drawImage(canvas, x + 15, y + 40, TILE_W - 30, TILE_H - 40);
    drawPoseBanner(ctx, x, y, label);
  });
  ctx.fillStyle = '#4B5563';
  ctx.fillRect(TILE_W - 1, 0, 2, SHEET_H);
  ctx.fillRect(0, TILE_H - 1, SHEET_W, 2);
  return canvasPng(sheet);
}

export function renderVersion(
  adapter: Reader,
  data: CharacterData,
  neutral = false,
  textures = new Map<string, Bytes>(),
) {
  return withStage(adapter, data, textures, (stage) => preview(stage, neutral));
}

export function poseMasks(stage: Stage, data: CharacterData, pose: Partial<ParamValues>, ids: string[]) {
  const { renderer, canvas, draw } = stage;
  const { width, height } = canvas;
  const gl = canvas.getContext('webgl2')!;
  const rgba = new Uint8Array(width * height * 4);
  const masks = new Map<string, AlphaMask>();
  const states = Object.fromEntries(
    data.rig.parts.map((p) => [p.id, { visible: false, opacity: p.opacity }]),
  );
  try {
    for (const id of ids) {
      // Interleaved SVG paint runs can put the cuff and its sleeve on
      // different z levels. Keep their numerical continuations together.
      const members = data.rig.parts.filter(
        (p) => p.visible && (p.id === id || p.id.replace(/_\d+$/, '') === id),
      );
      for (const p of members) states[p.id].visible = true;
      renderer.updatePartState(states);
      draw(pose);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw new Error('Unable to read stage masks.');
      const alpha = new Uint8Array(width * height);
      for (let y = 0; y < height; y++) {
        const row = (height - y - 1) * width;
        for (let x = 0; x < width; x++) alpha[row + x] = rgba[4 * (y * width + x) + 3];
      }
      masks.set(id, { width, height, alpha });
      for (const p of members) states[p.id].visible = false;
    }
  } finally {
    for (const p of data.rig.parts) states[p.id].visible = p.visible;
    renderer.updatePartState(states);
  }
  return masks;
}

export function inspectSeams(stage: Stage, data: CharacterData): SeamReport {
  const visible = new Set(data.rig.parts.filter((p) => p.visible).map((p) => p.id));
  const pairs = seamPairs(visible);
  const missing = absentSeams(visible);
  const ids = [...new Set(pairs.flat())];
  const cover = neckCover(data.plan, data.rig.parts);
  const poses = SEAM_POSES.map(({ label, overrides }) => {
    const masks = poseMasks(stage, data, overrides, ids);
    return {
      pose: label,
      pairs: pairs
        .map((pair) => measurePair(pair, masks.get(pair[0])!, masks.get(pair[1])!, data.rig, cover))
        .concat(missing),
    };
  });
  return { poses };
}

// Compare the actual stencil result with a mask-only draw, and draw each
// child without its parent. Use both extreme diagonals and a neutral control.
export function inspectClips(stage: Stage, data: CharacterData): ClipReading[] {
  const gl = stage.canvas.getContext('webgl2')!;
  const { width, height } = stage.canvas;
  const base = new Uint8Array(width * height * 4);
  const layer = new Uint8Array(base.length);
  const draw = (ids: string[], pose: Partial<ParamValues>, pixels: Uint8Array) => {
    stage.renderer.updatePartState(
      Object.fromEntries(
        data.rig.parts.map((p) => [p.id, { visible: p.visible && ids.includes(p.id), opacity: p.opacity }]),
      ),
    );
    stage.draw(pose);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR)
      throw new Error('Unable to read stencil pixels.');
  };
  try {
    const result: ClipReading[] = [];
    for (const mask of ['eye_R_sclera', 'eye_L_sclera', 'mouth_cavity']) {
      const children = data.rig.parts.filter(
        (p) => svgClips.includes(p.id) && clipFor(p.id) === mask && p.clipBy === mask,
      );
      const poses: Partial<ParamValues>[] =
        mask === 'mouth_cavity'
          ? [{ ParamMouthOpenY: 1 }]
          : [
              {},
              ...[-1, 1].flatMap((ParamEyeBallX) =>
                [-1, 1].map((ParamEyeBallY) => ({ ParamEyeBallX, ParamEyeBallY })),
              ),
            ];
      const readings = children.map(({ id }) => ({
        id,
        mask,
        changedInside: Infinity,
        changedOutside: 0,
        visibleWithoutMask: 0,
      }));
      for (const pose of poses) {
        draw([mask], pose, base);
        for (const r of readings) {
          draw([r.id], pose, layer);
          for (let i = 3; i < layer.length; i += 4) if (layer[i]) r.visibleWithoutMask++;
          draw([mask, r.id], pose, layer);
          let inside = 0;
          for (let i = 0; i < base.length; i += 4) {
            if (
              base[i] === layer[i] &&
              base[i + 1] === layer[i + 1] &&
              base[i + 2] === layer[i + 2] &&
              base[i + 3] === layer[i + 3]
            )
              continue;
            if (base[i + 3]) inside++;
            else r.changedOutside++;
          }
          r.changedInside = Math.min(inside, r.changedInside);
        }
      }
      result.push(...readings);
    }
    return result;
  } finally {
    stage.renderer.updatePartState(
      Object.fromEntries(data.rig.parts.map((p) => [p.id, { visible: p.visible, opacity: p.opacity }])),
    );
  }
}

export function inspectCandidate(adapter: Reader, candidate: Candidate) {
  return withStage(adapter, candidate.data, candidate.textures, async (stage) => {
    const seams = inspectSeams(stage, candidate.data);
    const clips = candidate.data.svgSource ? inspectClips(stage, candidate.data) : [];
    return { seams, clips, preview: await preview(stage, false) };
  });
}

export async function canvasPng(canvas: HTMLCanvasElement) {
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (value) => (value ? resolve(value) : reject(new Error('Stage PNG encoding failed.'))),
      'image/png',
    ),
  );
  return new Uint8Array(await blob.arrayBuffer());
}
