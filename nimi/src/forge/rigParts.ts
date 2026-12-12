import { EYE_LAYERS, type Anchors, type Point, type Raster } from './types.ts';

export type Box = { x: number; y: number; w: number; h: number };
export type Patch = { image: Raster; x: number; y: number };
type RGB = [number, number, number];
export const blank = (width: number, height: number): Raster => ({
  width,
  height,
  data: new Uint8ClampedArray(width * height * 4),
});
const luminance = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;
export const pixel = (image: Raster, x: number, y: number) => 4 * (y * image.width + x);

export function around(image: Raster, [cx, cy]: Point, rx: number, ry: number): Box {
  const x = Math.max(0, Math.floor(cx - rx));
  const y = Math.max(0, Math.floor(cy - ry));
  return {
    x,
    y,
    w: Math.min(image.width, Math.ceil(cx + rx)) - x,
    h: Math.min(image.height, Math.ceil(cy + ry)) - y,
  };
}

function copyPixel(dst: Uint8ClampedArray, src: Uint8ClampedArray, i: number) {
  dst[i] = src[i];
  dst[i + 1] = src[i + 1];
  dst[i + 2] = src[i + 2];
  dst[i + 3] = src[i + 3];
}

function paint(dst: Uint8ClampedArray, i: number, rgb: RGB, alpha: number) {
  dst[i] = rgb[0];
  dst[i + 1] = rgb[1];
  dst[i + 2] = rgb[2];
  dst[i + 3] = alpha;
}

// The two brightest enclosed iris islands move independently with the jelly-eye driver.
// Keep each island whole. Splitting sparkle pixels by image halves tears diagonal reflections.
function highlightIslands(mask: Uint8Array, width: number): number[][] {
  const islands: number[][] = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const island = [i];
    mask[i] = 0;
    for (let j = 0; j < island.length; j++) {
      const p = island[j];
      const x = p % width;
      const neighbors = [p - width, p + width];
      if (x) neighbors.push(p - 1);
      if (x + 1 < width) neighbors.push(p + 1);
      for (const n of neighbors) {
        if (!mask[n]) continue;
        mask[n] = 0;
        island.push(n);
      }
    }
    islands.push(island);
  }
  return islands.sort((a, b) => b.length - a.length);
}

export function splitEye(patch: Patch, side: 'R' | 'L') {
  const { width, height, data } = patch.image;
  const layers = Object.fromEntries(EYE_LAYERS.map((key) => [key, blank(width, height)])) as Record<
    (typeof EYE_LAYERS)[number],
    Raster
  >;
  const top = new Int32Array(width).fill(height);
  const bottom = new Int32Array(width).fill(-1);
  // A crease separated by transparent pixels is outside the opening. At each x find
  // the thickest vertical alpha run, so a floating crease cannot inflate the stencil.
  for (let x = 0; x < width; x++) {
    let start = -1;
    for (let y = 0; y <= height; y++) {
      if (y < height && data[pixel(patch.image, x, y) + 3] > 16) {
        if (start < 0) start = y;
      } else if (start >= 0) {
        if (y - start > bottom[x] - top[x] + 1) {
          top[x] = start;
          bottom[x] = y - 1;
        }
        start = -1;
      }
    }
  }
  // Both the sclera and catchlights can be white. Identify connected pale
  // regions in the original eye before restricting the iris to a row span.
  // A wedge of the sclera clipped by that span must not become a highlight.
  const pale = new Uint8Array(width * height);
  let visible = 0;
  for (let p = 0; p < pale.length; p++) {
    const i = p * 4;
    if (data[i + 3] < 48) continue;
    visible++;
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2];
    if (Math.max(r, g, b) - Math.min(r, g, b) < 62 && luminance(r, g, b) > 178) pale[p] = 1;
  }
  const sclera = new Uint8Array(width * height);
  for (const island of highlightIslands(pale, width)) {
    let y0 = height,
      y1 = -1,
      touchesEdge = false;
    for (const p of island) {
      const x = p % width,
        y = Math.floor(p / width);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
      if (
        !x ||
        x === width - 1 ||
        !y ||
        y === height - 1 ||
        [p - 1, p + 1, p - width, p + width].some((n) => data[n * 4 + 3] < 24)
      )
        touchesEdge = true;
    }
    if (touchesEdge || island.length > visible * 0.09 || y1 - y0 > height * 0.42) {
      for (const p of island) sclera[p] = 1;
    }
  }
  // Use the pigment across several middle rows to constrain the iris. A
  // dark outer wing on one row must stay on its eyelash when the gaze moves.
  const pigmentColumns = new Uint16Array(width);
  let peakColumn = 0;
  for (let y = Math.floor(0.34 * height); y < height * 0.78; y++) {
    for (let x = Math.floor(0.12 * width); x < 0.9 * width; x++) {
      const i = 4 * (y * width + x);
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2];
      const lum = luminance(r, g, b),
        chroma = Math.max(r, g, b) - Math.min(r, g, b);
      if (data[i + 3] > 192 && ((chroma > 28 && lum > 60) || (chroma <= 28 && lum > 55 && lum < 155))) {
        peakColumn = Math.max(peakColumn, ++pigmentColumns[x]);
      }
    }
  }
  let leftLimit = 0,
    rightLimit = width - 1;
  if (peakColumn >= 2) {
    const threshold = Math.max(2, peakColumn * 0.23);
    const left = pigmentColumns.findIndex((n) => n >= threshold);
    let right = width - 1;
    while (right > left && pigmentColumns[right] < threshold) right--;
    const margin = Math.max(1, Math.ceil((right - left) * 0.11));
    leftLimit = left - margin;
    rightLimit = right + margin;
  }
  const reflection = new Uint8Array(width * height);
  let irisRGB: RGB = [0, 0, 0],
    irisSamples = 0;
  for (let y = 0; y < height; y++) {
    let irisLeft = width,
      irisRight = -1;
    for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x);
      if (data[i + 3] < 32 || bottom[x] - top[x] < 3) continue;
      const t = (y - top[x]) / (bottom[x] - top[x]);
      if (t <= 0.13 || t >= 0.89 || x < leftLimit || x > rightLimit) continue;
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
      // Chroma magnitude and luminance include warm and achromatic irises.
      if (Math.max(r, g, b) - Math.min(r, g, b) > 34 || luminance(r, g, b) < 191) {
        irisLeft = Math.min(irisLeft, x);
        irisRight = Math.max(irisRight, x);
      }
    }
    for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x),
        alpha = data[i + 3];
      if (!alpha) continue;
      const t = (y - top[x]) / Math.max(1, bottom[x] - top[x]);
      const lum = luminance(data[i], data[i + 1], data[i + 2]);
      if (y < top[x] || (bottom[x] - top[x] <= 1 && y < height * 0.25)) {
        copyPixel(layers.crease.data, data, i);
      } else if ((t < 0.18 || ((x < leftLimit || x > rightLimit) && t < 0.58)) && lum < 175) {
        copyPixel(layers.lashes_upper.data, data, i);
      } else if ((t > 0.85 || x < leftLimit || x > rightLimit) && lum < 175) {
        copyPixel(layers.lashes_lower.data, data, i);
      } else if (x >= irisLeft && x <= irisRight && !sclera[i / 4]) {
        paint(layers.sclera.data, i, [248, 246, 245], alpha);
        if (
          lum > 211 &&
          Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) < 46
        ) {
          reflection[i / 4] = 1;
        } else {
          copyPixel(layers.iris.data, data, i);
          irisRGB[0] += data[i];
          irisRGB[1] += data[i + 1];
          irisRGB[2] += data[i + 2];
          irisSamples++;
        }
      } else {
        copyPixel(layers.sclera.data, data, i);
      }
    }
  }
  if (!irisSamples) throw new Error(`No iris found in eye_${side}`);
  irisRGB = irisRGB.map((c) => c / irisSamples) as RGB;
  const highlights = highlightIslands(reflection, width);
  // Some irises have a chromatic lower reflection rather than a second white
  // spot. Recover a locally bright lower island from the actual iris colors.
  if (highlights.length < 2 || highlights[1].length < 2) {
    const base = luminance(...irisRGB);
    const glow = new Uint8Array(width * height);
    let peak = base;
    const lower = Math.floor(height * 0.5) * width;
    for (let p = lower; p < glow.length; p++) {
      const i = p * 4;
      if (layers.iris.data[i + 3] < 128) continue;
      peak = Math.max(peak, luminance(data[i], data[i + 1], data[i + 2]));
    }
    if (peak > base + 25) {
      for (let p = lower; p < glow.length; p++) {
        const i = p * 4;
        if (
          layers.iris.data[i + 3] >= 128 &&
          luminance(data[i], data[i + 1], data[i + 2]) >= base + 0.83 * (peak - base)
        )
          glow[p] = 1;
      }
      const candidate = highlightIslands(glow, width)[0];
      if (candidate && candidate.length >= 2) highlights.splice(1, 0, candidate);
    }
  }
  for (const [index, island] of highlights.entries()) {
    const dst = index === 0 ? layers.highlight_main : layers.highlight_sub;
    for (const p of island) {
      copyPixel(dst.data, data, p * 4);
      paint(layers.iris.data, p * 4, irisRGB, data[p * 4 + 3]);
    }
  }
  return layers;
}

export function splitMouth(patch: Patch) {
  const { width, height, data } = patch.image;
  const cavity = blank(width, height),
    teeth = blank(width, height);
  const tongue = blank(width, height),
    lip = blank(width, height);
  let darkest = Infinity,
    cavityColor: RGB = [0, 0, 0];
  for (let y = Math.floor(height * 0.25); y < Math.ceil(height * 0.7); y++) {
    for (let x = Math.floor(width * 0.2); x < Math.ceil(width * 0.8); x++) {
      const i = 4 * (y * width + x);
      const lum = luminance(data[i], data[i + 1], data[i + 2]);
      if (data[i + 3] > 128 && lum < darkest) {
        darkest = lum;
        cavityColor = [data[i], data[i + 1], data[i + 2]];
      }
    }
  }
  for (let x = 0; x < width; x++) {
    let top = 0,
      bottom = height - 1;
    while (top <= bottom && data[4 * (top * width + x) + 3] <= 16) top++;
    while (top <= bottom && data[4 * (bottom * width + x) + 3] <= 16) bottom--;
    for (let y = top; y <= bottom; y++) {
      const i = 4 * (y * width + x),
        alpha = data[i + 3];
      if (!alpha) continue;
      const t = (y - top) / Math.max(1, bottom - top);
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2],
        lum = luminance(r, g, b);
      if (t < 0.1 || t > 0.91 || x < 2 || x >= width - 2) {
        copyPixel(lip.data, data, i);
      } else if (t < 0.65 && Math.min(r, g, b) > 160 && lum > 190) {
        copyPixel(teeth.data, data, i);
      } else if (t > 0.48 && lum > darkest + 18 && r >= g && r >= b) {
        copyPixel(tongue.data, data, i);
      } else {
        copyPixel(cavity.data, data, i);
        continue;
      }
      paint(cavity.data, i, cavityColor, alpha);
    }
  }
  return { mouth_cavity: cavity, mouth_teeth: teeth, mouth_tongue: tongue, mouth_lip_open: lip };
}

// Interpolate the skin immediately above and below each feature on the original
// portrait. Retain the original alpha and collect only the contrasting closed lip.
// Estimate skin from the visible cheeks under the eyes. A median keeps a
// single strand, eyelash or highlight out of the replacement color.
export function cheekColor(master: Raster, anchors: Anchors, span: number): RGB {
  const samples: RGB[] = [];
  const centerX = (anchors.eyeRCenter[0] + anchors.eyeLCenter[0]) / 2;
  const eyeY = (anchors.eyeRCenter[1] + anchors.eyeLCenter[1]) / 2;
  for (const side of [-1, 1]) {
    const area = around(
      master,
      [centerX + span * 0.29 * side, eyeY + 0.49 * (anchors.mouthCenter[1] - eyeY)],
      span * 0.11,
      span * 0.055
    );
    for (let y = area.y; y < area.y + area.h; y++)
      for (let x = area.x; x < area.x + area.w; x++) {
        const i = pixel(master, x, y);
        if (master.data[i + 3] >= 192) samples.push([master.data[i], master.data[i + 1], master.data[i + 2]]);
      }
  }
  if (!samples.length) throw new Error('Could not sample skin below the eyes.');
  return [0, 1, 2].map(
    (c) => samples.map((rgb) => rgb[c]).sort((a, b) => a - b)[Math.floor(samples.length / 2)]
  ) as RGB;
}
