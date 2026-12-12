import { encodePng, pngDimensions, rasterCanvas, WIDTH, HEIGHT } from './browserRigKit.ts';
import { blank, pixel, type Box, type Patch } from './rigParts.ts';
import type { Raster } from './types.ts';

export const MAX_INPUT_EDGE = 2048;
export const SUPPORTED_INPUT_MIMES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type SupportedInputMime = (typeof SUPPORTED_INPUT_MIMES)[number];

export interface Component {
  label: number;
  x: number;
  y: number;
  w: number;
  h: number;
  n: number;
  cx: number;
  cy: number;
}

export interface DenoiseTrimResult {
  patch: Patch;
  tightBox: Box;
  removedComponents: number;
  removedPixels: number;
}

export interface SymmetricSplitResult {
  right: Raster;
  left: Raster;
  warning?: 'single-connected-component-fallback';
}

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];

export function detectImageFormat(bytes: Uint8Array): SupportedInputMime | null {
  if (bytes.byteLength >= 8 && PNG_SIG.every((v, i) => bytes[i] === v)) return 'image/png';
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

export function pngHasExifChunk(bytes: Uint8Array): boolean {
  if (detectImageFormat(bytes) !== 'image/png') return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  while (offset + 12 <= bytes.byteLength) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    if (type === 'eXIf') return true;
    if (type === 'IEND') break;
    offset += 12 + length;
  }
  return false;
}

export function computeScaledSize(width: number, height: number, maxEdge: number) {
  if (width <= 0 || height <= 0) throw new Error('Image dimensions must be positive.');
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height, scaled: false };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scaled: true,
  };
}

function makeCanvas(width: number, height: number) {
  const element = document.createElement('canvas');
  element.width = width;
  element.height = height;
  const context = element.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('The 2D canvas is unavailable.');
  return context;
}

/**
 * Decodes a user-selected PNG, JPEG, or WebP file, applies EXIF orientation,
 * clamps the longest edge to 2048px, and returns lossless PNG bytes.
 */
export async function decodeInputImageToPng(
  file: Blob,
  maxEdge = MAX_INPUT_EDGE,
): Promise<{
  bytes: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
  sourceFormat: SupportedInputMime;
  reencoded: boolean;
}> {
  const raw = new Uint8Array(await file.arrayBuffer());
  const format = detectImageFormat(raw);
  if (!format) {
    throw new Error('Unsupported image format. Please choose a PNG, JPG, or WebP file.');
  }
  const bitmap = await createImageBitmap(new Blob([raw], { type: format }), { imageOrientation: 'from-image' });
  try {
    const target = computeScaledSize(bitmap.width, bitmap.height, maxEdge);
    if (format === 'image/png' && !target.scaled && !pngHasExifChunk(raw)) {
      const dims = pngDimensions(raw);
      if (dims.width === bitmap.width && dims.height === bitmap.height) {
        return {
          bytes: raw,
          width: bitmap.width,
          height: bitmap.height,
          sourceFormat: format,
          reencoded: false,
        };
      }
    }
    const ctx = makeCanvas(target.width, target.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, target.width, target.height);
    const blob = await new Promise<Blob>((resolve, reject) => {
      ctx.canvas.toBlob((value) => (value ? resolve(value) : reject(new Error('PNG encoding failed.'))), 'image/png');
    });
    const encoded = new Uint8Array(await blob.arrayBuffer());
    return {
      bytes: encoded,
      width: target.width,
      height: target.height,
      sourceFormat: format,
      reencoded: true,
    };
  } finally {
    bitmap.close();
  }
}

export async function renderPreviewPng(image: Raster, maxEdge = 768): Promise<Uint8Array<ArrayBuffer>> {
  const target = computeScaledSize(image.width, image.height, maxEdge);
  if (!target.scaled) return encodePng(image);
  const ctx = makeCanvas(target.width, target.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(rasterCanvas(image), 0, 0, target.width, target.height);
  const blob = await new Promise<Blob>((resolve, reject) => {
    ctx.canvas.toBlob((value) => (value ? resolve(value) : reject(new Error('Preview PNG encoding failed.'))), 'image/png');
  });
  return new Uint8Array(await blob.arrayBuffer());
}

/** Pure-JS bilinear raster resample usable in both browser and Node tests. */
export function resampleRaster(image: Raster, targetW: number, targetH: number): Raster {
  if (image.width === targetW && image.height === targetH) {
    return { width: targetW, height: targetH, data: image.data.slice() };
  }
  const out = blank(targetW, targetH);
  const sx = image.width / targetW;
  const sy = image.height / targetH;
  const src = image.data;
  const dst = out.data;
  for (let y = 0; y < targetH; y++) {
    const fy = (y + 0.5) * sy - 0.5;
    const y0 = Math.max(0, Math.min(image.height - 1, Math.floor(fy)));
    const y1 = Math.max(0, Math.min(image.height - 1, y0 + 1));
    const ty = Math.max(0, Math.min(1, fy - y0));
    for (let x = 0; x < targetW; x++) {
      const fx = (x + 0.5) * sx - 0.5;
      const x0 = Math.max(0, Math.min(image.width - 1, Math.floor(fx)));
      const x1 = Math.max(0, Math.min(image.width - 1, x0 + 1));
      const tx = Math.max(0, Math.min(1, fx - x0));

      const i00 = (y0 * image.width + x0) * 4;
      const i10 = (y0 * image.width + x1) * 4;
      const i01 = (y1 * image.width + x0) * 4;
      const i11 = (y1 * image.width + x1) * 4;
      const w00 = (1 - tx) * (1 - ty);
      const w10 = tx * (1 - ty);
      const w01 = (1 - tx) * ty;
      const w11 = tx * ty;

      // Premultiplied alpha interpolation prevents dark fringes around transparent edges.
      const a00 = src[i00 + 3] * w00;
      const a10 = src[i10 + 3] * w10;
      const a01 = src[i01 + 3] * w01;
      const a11 = src[i11 + 3] * w11;
      const a = a00 + a10 + a01 + a11;
      const o = (y * targetW + x) * 4;
      if (a <= 0.5) {
        dst[o + 3] = 0;
        continue;
      }
      dst[o] = Math.round((src[i00] * a00 + src[i10] * a10 + src[i01] * a01 + src[i11] * a11) / a);
      dst[o + 1] = Math.round((src[i00 + 1] * a00 + src[i10 + 1] * a10 + src[i01 + 1] * a01 + src[i11 + 1] * a11) / a);
      dst[o + 2] = Math.round((src[i00 + 2] * a00 + src[i10 + 2] * a10 + src[i01 + 2] * a01 + src[i11 + 2] * a11) / a);
      dst[o + 3] = Math.min(255, Math.round(a));
    }
  }
  return out;
}

/**
 * Applies a small affine scale+translate on the canonical canvas.
 * Used exclusively for tightly-bounded micro-alignment of expression sheets.
 */
export function transformLayer(image: Raster, scale: number, dx: number, dy: number): Raster {
  const { width, height, data: src } = image;
  const out = blank(width, height);
  const dst = out.data;

  // Exact integer shift preserves single-pixel lash lineart without resampling blur.
  if (scale === 1 && Number.isInteger(dx) && Number.isInteger(dy)) {
    for (let y = 0; y < height; y++) {
      const sy = y - dy;
      if (sy < 0 || sy >= height) continue;
      for (let x = 0; x < width; x++) {
        const sx = x - dx;
        if (sx < 0 || sx >= width) continue;
        const si = (sy * width + sx) * 4;
        if (!src[si + 3]) continue;
        const di = (y * width + x) * 4;
        dst[di] = src[si];
        dst[di + 1] = src[si + 1];
        dst[di + 2] = src[si + 2];
        dst[di + 3] = src[si + 3];
      }
    }
    return out;
  }

  for (let y = 0; y < height; y++) {
    const sy = (y - dy) / scale;
    if (sy < -0.5 || sy > height - 0.5) continue;
    const y0 = Math.max(0, Math.min(height - 1, Math.floor(sy)));
    const y1 = Math.max(0, Math.min(height - 1, y0 + 1));
    const ty = Math.max(0, Math.min(1, sy - y0));
    for (let x = 0; x < width; x++) {
      const sx = (x - dx) / scale;
      if (sx < -0.5 || sx > width - 0.5) continue;
      const x0 = Math.max(0, Math.min(width - 1, Math.floor(sx)));
      const x1 = Math.max(0, Math.min(width - 1, x0 + 1));
      const tx = Math.max(0, Math.min(1, sx - x0));

      const i00 = (y0 * width + x0) * 4;
      const i10 = (y0 * width + x1) * 4;
      const i01 = (y1 * width + x0) * 4;
      const i11 = (y1 * width + x1) * 4;
      const a00 = src[i00 + 3] * (1 - tx) * (1 - ty);
      const a10 = src[i10 + 3] * tx * (1 - ty);
      const a01 = src[i01 + 3] * (1 - tx) * ty;
      const a11 = src[i11 + 3] * tx * ty;
      const a = a00 + a10 + a01 + a11;
      if (a <= 0.5) continue;
      const di = (y * width + x) * 4;
      dst[di] = Math.round((src[i00] * a00 + src[i10] * a10 + src[i01] * a01 + src[i11] * a11) / a);
      dst[di + 1] = Math.round((src[i00 + 1] * a00 + src[i10 + 1] * a10 + src[i01 + 1] * a01 + src[i11 + 1] * a11) / a);
      dst[di + 2] = Math.round((src[i00 + 2] * a00 + src[i10 + 2] * a10 + src[i01 + 2] * a01 + src[i11 + 2] * a11) / a);
      dst[di + 3] = Math.min(255, Math.round(a));
    }
  }
  return out;
}

/** 8-connected components on pixels with alpha >= alphaThreshold. */
export function findComponents(image: Raster, alphaThreshold = 16): { components: Component[]; ids: Int32Array } {
  const { width, height, data } = image;
  const total = width * height;
  const ids = new Int32Array(total);
  const queue = new Int32Array(total);
  const components: Component[] = [];
  let label = 0;

  for (let seed = 0; seed < total; seed++) {
    if (ids[seed] || data[seed * 4 + 3] < alphaThreshold) continue;
    label++;
    let head = 0;
    let end = 1;
    let x0 = width;
    let y0 = height;
    let x1 = -1;
    let y1 = -1;
    let sx = 0;
    let sy = 0;
    queue[0] = seed;
    ids[seed] = label;

    while (head < end) {
      const p = queue[head++];
      const x = p % width;
      const y = (p - x) / width;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      sx += x;
      sy += y;
      const yMin = y > 0 ? y - 1 : 0;
      const yMax = y + 1 < height ? y + 1 : height - 1;
      const xMin = x > 0 ? x - 1 : 0;
      const xMax = x + 1 < width ? x + 1 : width - 1;
      for (let yy = yMin; yy <= yMax; yy++) {
        const rowOffset = yy * width;
        for (let xx = xMin; xx <= xMax; xx++) {
          const idx = rowOffset + xx;
          if (!ids[idx] && data[idx * 4 + 3] >= alphaThreshold) {
            ids[idx] = label;
            queue[end++] = idx;
          }
        }
      }
    }

    components.push({
      label,
      x: x0,
      y: y0,
      w: x1 - x0 + 1,
      h: y1 - y0 + 1,
      n: end,
      cx: sx / end,
      cy: sy / end,
    });
  }

  return { components, ids };
}

function chebyshevBoxDistance(a: Box, b: Box): number {
  const dx = Math.max(0, a.x - (b.x + b.w - 1), b.x - (a.x + a.w - 1));
  const dy = Math.max(0, a.y - (b.y + b.h - 1), b.y - (a.y + a.h - 1));
  return Math.max(dx, dy);
}

function selectKeptLabels(components: readonly Component[]): Set<number> {
  if (!components.length) return new Set();
  let maxArea = 0;
  for (const c of components) {
    if (c.n > maxArea) maxArea = c.n;
  }
  const majorThreshold = Math.min(maxArea, Math.max(6, maxArea * 0.0005));
  const majors = components.filter((c) => c.n >= majorThreshold);
  const kept = new Set<number>();
  for (const m of majors) kept.add(m.label);
  for (const c of components) {
    if (kept.has(c.label) || c.n < 2) continue;
    let nearest = Infinity;
    for (const m of majors) {
      const dist = chebyshevBoxDistance(c, m);
      if (dist < nearest) nearest = dist;
      if (nearest <= 20) break;
    }
    if (nearest <= 20) kept.add(c.label);
  }
  return kept;
}

/**
 * Filters distant stray semi-transparent noise using 8-connected components,
 * preserves antialiased edge fringes adjacent to kept paint, and crops tightly with padding.
 */
export function denoiseAndTrim(
  patch: Patch,
  label: string,
  pad = 6,
  alphaThreshold = 16,
): DenoiseTrimResult {
  const { image } = patch;
  const { width, height, data } = image;

  const threshold = alphaThreshold;
  const { components, ids } = findComponents(image, threshold);
  if (!components.length) {
    throw new Error(`Missing visible pixels for ${label}`);
  }

  const keptLabels = selectKeptLabels(components);
  let removedComponents = 0;
  let removedPixels = 0;
  for (const c of components) {
    if (!keptLabels.has(c.label)) {
      removedComponents++;
      removedPixels += c.n;
    }
  }

  // Mark pixels belonging to kept components, plus soft anti-alias fringes within 2px.
  const total = width * height;
  const keptCore = new Uint8Array(total);
  for (let p = 0; p < total; p++) {
    if (ids[p] && keptLabels.has(ids[p])) keptCore[p] = 1;
  }

  let left = width;
  let right = -1;
  let top = height;
  let bottom = -1;
  const keepPixel = new Uint8Array(total);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const p = row + x;
      const a = data[p * 4 + 3];
      if (!a) continue;
      let keep = keptCore[p] === 1;
      if (!keep && a < threshold) {
        // Keep low-alpha anti-aliased edge pixels only if within 2px of a kept component.
        const y0 = y > 1 ? y - 2 : 0;
        const y1 = y + 2 < height ? y + 2 : height - 1;
        const x0 = x > 1 ? x - 2 : 0;
        const x1 = x + 2 < width ? x + 2 : width - 1;
        outer: for (let yy = y0; yy <= y1; yy++) {
          const rOff = yy * width;
          for (let xx = x0; xx <= x1; xx++) {
            if (keptCore[rOff + xx]) {
              keep = true;
              break outer;
            }
          }
        }
        if (!keep) removedPixels++;
      }
      if (!keep) continue;
      keepPixel[p] = 1;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }

  if (right < left) {
    throw new Error(`Missing visible pixels for ${label}`);
  }

  const tightBox: Box = {
    x: patch.x + left,
    y: patch.y + top,
    w: right - left + 1,
    h: bottom - top + 1,
  };

  const cropX0 = Math.max(0, left - pad);
  const cropY0 = Math.max(0, top - pad);
  const cropX1 = Math.min(width - 1, right + pad);
  const cropY1 = Math.min(height - 1, bottom + pad);
  const cropW = cropX1 - cropX0 + 1;
  const cropH = cropY1 - cropY0 + 1;
  const out = blank(cropW, cropH);

  for (let y = 0; y < cropH; y++) {
    const sy = cropY0 + y;
    for (let x = 0; x < cropW; x++) {
      const sx = cropX0 + x;
      const sp = sy * width + sx;
      if (!keepPixel[sp]) continue;
      const si = sp * 4;
      const di = (y * cropW + x) * 4;
      out.data[di] = data[si];
      out.data[di + 1] = data[si + 1];
      out.data[di + 2] = data[si + 2];
      out.data[di + 3] = data[si + 3];
    }
  }

  return {
    patch: { x: patch.x + cropX0, y: patch.y + cropY0, image: out },
    tightBox,
    removedComponents,
    removedPixels,
  };
}

/**
 * Splits a bilateral layer (arms, side hair, cat ears, twintails) into viewer-left (_R)
 * and viewer-right (_L) by whole connected-component centroid, avoiding vertical slicing
 * through curling locks or sleeves. Falls back to pixel split only when both sides merge
 * into one single component crossing midX.
 */
export function splitSymmetricByComponents(image: Raster, midX: number): SymmetricSplitResult {
  const { width, height, data } = image;
  const { components, ids } = findComponents(image, 16);
  const keptLabels = selectKeptLabels(components);
  const kept = components.filter((c) => keptLabels.has(c.label));

  const right = blank(width, height);
  const left = blank(width, height);

  if (!kept.length) {
    return { right, left };
  }

  const splitAtCenter = kept.length === 1 && kept[0].x < midX - 4 && kept[0].x + kept[0].w > midX + 4;
  const pixelSide = new Uint8Array(ids.length);
  for (let p = 0; p < ids.length; p++) {
    if (keptLabels.has(ids[p])) pixelSide[p] = components[ids[p] - 1].cx < midX ? 1 : 2;
  }

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const p = row + x;
      const i = p * 4;
      const a = data[i + 3];
      if (!a) continue;
      let sideCode = pixelSide[p];
      if (!sideCode && a < 16) {
        // Assign anti-aliased fringe pixel to its adjacent component's side.
        outer: for (let yy = Math.max(0, y - 2); yy <= Math.min(height - 1, y + 2); yy++) {
          const rOff = yy * width;
          for (let xx = Math.max(0, x - 2); xx <= Math.min(width - 1, x + 2); xx++) {
            if (pixelSide[rOff + xx]) {
              sideCode = pixelSide[rOff + xx];
              break outer;
            }
          }
        }
      }
      if (!sideCode) continue;
      const belongsRight = splitAtCenter ? x < midX : sideCode === 1;
      const dst = belongsRight ? right.data : left.data;
      dst[i] = data[i];
      dst[i + 1] = data[i + 1];
      dst[i + 2] = data[i + 2];
      dst[i + 3] = a;
    }
  }

  return splitAtCenter ? { right, left, warning: 'single-connected-component-fallback' } : { right, left };
}
