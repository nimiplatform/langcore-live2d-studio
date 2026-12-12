import { measureNeck, neckColumns, type AlphaMask, type NeckCover, type SeamMetric } from './seamQa.ts';
import { blank, pixel, type Box } from './rigParts.ts';
import type { Rig } from './workspaceStore.ts';
import type { Raster } from './types.ts';

interface Texture {
  image: Raster;
  bounds: Box;
}

export interface NeckRepair {
  before: SeamMetric;
  addedPixels: number;
  softenedCutPixels: number;
  repeatedCutPixels: number;
}

// Sample in rig space, but never rescale the user's original pixels for writing.
export function textureMask({ image, bounds: b }: Texture, width: number, height: number): AlphaMask {
  const alpha = new Uint8Array(width * height);
  for (let y = Math.max(0, Math.ceil(b.y - 0.5)); y < Math.min(height, b.y + b.h - 0.5); y++) {
    const sy = Math.floor(((y + 0.5 - b.y) * image.height) / b.h);
    for (let x = Math.max(0, Math.ceil(b.x - 0.5)); x < Math.min(width, b.x + b.w - 0.5); x++) {
      const sx = Math.floor(((x + 0.5 - b.x) * image.width) / b.w);
      alpha[y * width + x] = image.data[pixel(image, sx, sy) + 3];
    }
  }
  return { width, height, alpha };
}

export function repairNeck(
  face: Texture,
  body: Texture,
  rig: Rig,
  sheetBody: boolean,
  cover?: NeckCover,
): { patch?: Texture; report: NeckRepair } {
  const mask = (t: Texture) => textureMask(t, rig.canvasWidth, rig.canvasHeight);
  const columns = cover ? [] : neckColumns(mask(face), mask(body), rig);
  const before = measureNeck(columns, cover);
  const report = { before, addedPixels: 0, softenedCutPixels: 0, repeatedCutPixels: 0 };
  if (before.status !== 'gap') return { report };

  // Do not bridge wholesale framing errors. Dynamic QA will reject disconnections.
  const span = Math.hypot(rig.eyeLCenter[0] - rig.eyeRCenter[0], rig.eyeLCenter[1] - rig.eyeRCenter[1]);
  if (before.maxGapPx > span * 0.36) return { report };
  const { bounds: b, image: old } = body;
  const sx = old.width / b.w,
    sy = old.height / b.h;
  const missing = columns.filter((c) => c.gap > 0);
  const overlap = Math.round(span * 0.24);
  const top = Math.max(0, Math.min(...missing.map((c) => c.jaw)) - overlap);
  const pad = Math.max(0, Math.ceil((b.y - top) * sy));
  const image = blank(old.width, old.height + pad);
  image.data.set(old.data, pad * old.width * 4);
  const rgba = new Uint32Array(image.data.buffer);
  for (const { x, jaw, edge } of missing) {
    const end = Math.round((edge - b.y) * sy);
    const start = Math.max(-pad, Math.round((jaw - overlap - b.y) * sy));
    for (
      let u = Math.max(0, Math.round((x - b.x) * sx));
      u < Math.min(old.width, Math.round((x + 1 - b.x) * sx));
      u++
    ) {
      const sample = pixel(old, u, Math.min(old.height - 1, end + Math.round(2 * sy)));
      if (old.data[sample + 3] < 128) continue;
      const fill = old.data.subarray(sample, sample + 4);
      const cut = pixel(image, u, end + pad);
      // Older generated necks can have an island of repeated cut-edge ink
      // behind the chin. On a turn it becomes a set of dark vertical stripes.
      // Require byte-identical copies contiguous up from the jaw, separated
      // from the actual cut by the measured gap. Never infer this on user art.
      if (sheetBody) {
        let atJaw = Math.round((jaw + 1 - b.y) * sy) - 1;
        // Antialiased contours can end between rows. Start at the first
        // painted texel behind the jaw, within the same overlap band.
        while (atJaw > start && image.data[pixel(image, u, atJaw + pad) + 3] < 128) atJaw--;
        const jawPixel = pixel(image, u, atJaw + pad);
        const ink = rgba[jawPixel / 4];
        if (image.data[jawPixel + 3] >= 128 && (ink === rgba[cut / 4] || ink === rgba[cut / 4 + old.width])) {
          let first = atJaw;
          while (first > start && rgba[pixel(image, u, first - 1 + pad) / 4] === ink) first--;
          if (atJaw - first + 1 >= 3 * sy) {
            for (let v = first; v <= atJaw; v++) image.data.set(fill, pixel(image, u, v + pad));
            report.repeatedCutPixels += atJaw - first + 1;
          }
        }
      }
      for (let v = start; v < end; v++) {
        const i = pixel(image, u, v + pad);
        if (image.data[i + 3] >= 128) continue;
        image.data.set(fill, i);
        report.addedPixels++;
      }
      // A generated sheet's former antialiased cut can draw a dark second
      // jaw. Only blend that single texel row. Never retouch an edited torso.
      if (sheetBody && image.data[cut + 3] >= 128 && image.data[cut + 3] < fill[3]) {
        image.data.set(fill, cut);
        report.softenedCutPixels++;
      }
    }
  }
  if (!report.addedPixels) return { report };
  return { report, patch: { image, bounds: { ...b, y: b.y - pad / sy, h: b.h + pad / sy } } };
}
