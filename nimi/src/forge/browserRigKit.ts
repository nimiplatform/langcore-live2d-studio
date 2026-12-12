import type { Raster } from './types.ts';

export const WIDTH = 864;
export const HEIGHT = 1152;
export interface Rect { x: number; y: number; w: number; h: number }
export interface AlphaOptions {
  regionClass: 'full_body' | 'hair' | 'accessory' | 'eye' | 'mouth' | 'expr';
  targetRoiNorm?: Rect;
}

function canvas(width: number, height: number) {
  const element = document.createElement('canvas');
  element.width = width;
  element.height = height;
  const context = element.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('The 2D canvas is unavailable.');
  return context;
}

export async function decodePng(bytes: Uint8Array<ArrayBuffer>): Promise<Raster> {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }), { imageOrientation: 'none' });
  try {
    const context = canvas(bitmap.width, bitmap.height);
    context.drawImage(bitmap, 0, 0);
    return context.getImageData(0, 0, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

export function rasterCanvas(image: Raster) {
  const context = canvas(image.width, image.height);
  context.putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
  return context.canvas;
}

export async function encodePng(image: Raster) {
  const blob = await new Promise<Blob>((resolve, reject) => {
    rasterCanvas(image).toBlob((value) => value ? resolve(value) : reject(new Error('PNG encoding failed.')), 'image/png');
  });
  return new Uint8Array(await blob.arrayBuffer());
}

export function fitToStage(width: number, height: number) {
  const scale = Math.min(WIDTH / width, HEIGHT / height);
  return { scale, x: (WIDTH - width * scale) / 2, y: (HEIGHT - height * scale) / 2 };
}

export function normalizeCanvas(image: Raster): Raster {
  const { scale, x, y } = fitToStage(image.width, image.height);
  const context = canvas(WIDTH, HEIGHT);
  context.imageSmoothingQuality = 'high';
  context.drawImage(rasterCanvas(image), x, y, image.width * scale, image.height * scale);
  return context.getImageData(0, 0, WIDTH, HEIGHT);
}

const signature = [137, 80, 78, 71, 13, 10, 26, 10];
export function pngDimensions(bytes: Uint8Array) {
  if (bytes.byteLength < 33 || !signature.every((value, i) => bytes[i] === value) ||
      String.fromCharCode(...bytes.subarray(12, 16)) !== 'IHDR') {
    throw new Error('Expected original PNG bytes.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function visitBorder(width: number, height: number, visit: (pixel: number) => void) {
  for (let x = 0; x < width; x++) visit(x);
  for (let y = 1; y < height; y++) visit(y * width + width - 1);
  if (height > 1) for (let x = width - 2; x >= 0; x--) visit((height - 1) * width + x);
  if (width > 1) for (let y = height - 2; y > 0; y--) visit(y * width);
}

export function detectFakeCheckerboard(image: Raster) {
  let neutral = 0, light = 0, transitions = 0, total = 0, previous = -1;
  visitBorder(image.width, image.height, (p) => {
    total++;
    const i = p * 4;
    const [r, g, b, a] = image.data.subarray(i, i + 4);
    const lo = Math.min(r, g, b);
    if (a < 250 || lo < 150 || Math.max(r, g, b) - lo > 12) { previous = -1; return; }
    neutral++;
    const tone = Number(lo >= 244);
    light += tone;
    if (previous !== -1 && previous !== tone) transitions++;
    previous = tone;
  });
  return neutral >= total * 0.9 && light >= total * 0.2 && neutral - light >= total * 0.2 && transitions >= 8;
}

export async function inspectRawPngAlpha(
  bytes: Uint8Array<ArrayBuffer>, options: AlphaOptions, decode = decodePng,
) {
  const { width, height } = pngDimensions(bytes);
  const image = await decode(bytes);
  if (image.width !== width || image.height !== height) throw new Error('Original PNG dimensions changed during decode.');
  const tiny = ['eye', 'mouth', 'expr'].includes(options.regionClass);
  if (tiny && !options.targetRoiNorm) throw new Error('A facial layer requires a target region.');
  const { x, y, w, h } = options.targetRoiNorm ?? { x: 0, y: 0, w: 1, h: 1 };
  let transparent = 0, foreground = 0, roiForeground = 0, clearBorder = 0;
  visitBorder(width, height, (p) => { if (image.data[p * 4 + 3] === 0) clearBorder++; });
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const alpha = image.data[(row * width + col) * 4 + 3];
      if (alpha === 0) transparent++;
      if (alpha < 200) continue;
      foreground++;
      if (row >= y * height && row < (y + h) * height && col >= x * width && col < (x + w) * width) roiForeground++;
    }
  }
  const pixels = width * height;
  const fakeCheckerboard = detectFakeCheckerboard(image);
  let rawHasValidForeground: boolean;
  if (tiny) {
    rawHasValidForeground = foreground >= pixels * 0.0002 && roiForeground >= 64;
  } else if (options.regionClass === 'accessory') {
    rawHasValidForeground = foreground >= Math.max(120, pixels * 0.0003);
  } else if (options.regionClass === 'hair') {
    rawHasValidForeground = foreground >= pixels * 0.002;
  } else {
    rawHasValidForeground = foreground >= pixels * 0.005;
  }
  const report = Object.freeze({
    rawWidth: width,
    rawHeight: height,
    transparentPixels: transparent,
    foregroundPixels: foreground,
    roiForegroundPixels: roiForeground,
    rawHasNativeAlpha: transparent >= pixels * 0.01 && clearBorder > 0 && !fakeCheckerboard,
    rawHasValidForeground,
    fakeCheckerboard,
  });
  return { image, report };
}

function rgbDistance(data: Raster['data'], index: number, color: number[]) {
  return Math.max(Math.abs(data[index] - color[0]), Math.abs(data[index + 1] - color[1]), Math.abs(data[index + 2] - color[2]));
}

function cornerBackdrop(image: Raster) {
  const last = image.width * image.height - 1;
  const corners = [0, image.width - 1, last, last - image.width + 1].map((p) => Array.from(image.data.subarray(p * 4, p * 4 + 3)));
  return corners.sort((a, b) => corners.filter(c => c.every((v, i) => Math.abs(v - b[i]) <= 24)).length -
    corners.filter(c => c.every((v, i) => Math.abs(v - a[i]) <= 24)).length)[0];
}

// Remove only edge-connected background. A matching color enclosed by ink remains part of the garment.
export function floodFillBackdropKey(image: Raster, color = cornerBackdrop(image)): Raster {
  const { width, height } = image;
  const data = image.data.slice();
  const queue = new Uint32Array(width * height);
  const visited = new Uint8Array(queue.length);
  let head = 0, end = 0;
  function enqueue(p: number) {
    if (visited[p]) return;
    visited[p] = 1;
    if (rgbDistance(data, p * 4, color) > 28 && data[p * 4 + 3] > 0) return;
    data[p * 4 + 3] = 0;
    queue[end++] = p;
  }
  visitBorder(width, height, enqueue);
  while (head < end) {
    const p = queue[head++];
    if (p % width > 0) enqueue(p - 1);
    if (p % width < width - 1) enqueue(p + 1);
    if (p >= width) enqueue(p - width);
    if (p < queue.length - width) enqueue(p + width);
  }
  return { width, height, data };
}

export function chromaKeyGreen(image: Raster, color = cornerBackdrop(image)): Raster {
  const result = floodFillBackdropKey(image, color);
  const { width, height, data } = result;
  const edge = new Uint8Array(width * height);
  for (let p = 0; p < edge.length; p++) {
    if (!data[p * 4 + 3]) continue;
    const adjacent = (p % width > 0 && !data[(p - 1) * 4 + 3]) || (p % width < width - 1 && !data[(p + 1) * 4 + 3]) ||
      (p >= width && !data[(p - width) * 4 + 3]) || (p < edge.length - width && !data[(p + width) * 4 + 3]);
    if (adjacent) edge[p] = 1;
  }
  for (let p = 0; p < edge.length; p++) {
    if (!edge[p]) continue;
    const i = p * 4, neutral = Math.max(data[i], data[i + 2]);
    const spill = Math.max(0, data[i + 1] - neutral);
    data[i + 3] *= 1 - spill / Math.max(1, color[1]);
    data[i + 1] -= spill;
  }
  return result;
}

export function matteLayer(input: Awaited<ReturnType<typeof inspectRawPngAlpha>>) {
  const { image, report } = input;
  if (report.fakeCheckerboard) throw new Error('The layer contains a painted checkerboard.');
  if (!report.rawHasValidForeground) throw new Error('The layer has insufficient foreground in its target region.');
  if (report.rawHasNativeAlpha) return { image, appMatteMode: 'none' as const };
  const color = cornerBackdrop(image);
  const green = color[1] > 145 && color[1] - Math.max(color[0], color[2]) > 85;
  const keyed = green ? chromaKeyGreen(image, color) : floodFillBackdropKey(image, color);
  if (!keyed.data.some((v, i) => i % 4 === 3 && v >= 200)) throw new Error('The background covers the whole layer.');
  return { image: keyed, appMatteMode: green ? 'chroma-green' as const : 'flood-fill' as const };
}
