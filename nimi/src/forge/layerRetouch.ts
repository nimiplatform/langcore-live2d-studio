import type { Raster, Point } from './types.ts';

export interface Retouch {
  action: 'retouch';
  partId: string;
  baseVersion: number;
  color: string;
  strength: number;
  center: Point;
  dx: number;
  dy: number;
}
export function defaultRetouch(partId: string, baseVersion: number): Retouch {
  return {
    action: 'retouch',
    partId,
    baseVersion,
    color: '#3475ca',
    strength: 0,
    center: [0.5, 0.5],
    dx: 0,
    dy: 0,
  };
}

export function layerPoint(bounds: { x: number; y: number; w: number; h: number }, [u, v]: Point): Point {
  const tenth = (n: number) => Math.round(n * 10) / 10;
  return [tenth(bounds.x + u * bounds.w), tenth(bounds.y + v * bounds.h)];
}

// Keep the layer rectangle and the surrounding artwork fixed. Interpolate
// premultiplied samples to keep transparent border colors out of the strokes.
export function retouchLayer(image: Raster, edit: Retouch): Raster {
  const { width: w, height: h, data: src } = image;
  const {
    color,
    strength,
    dx,
    dy,
    center: [u, v],
  } = edit;
  if (
    !/^#[a-f\d]{6}$/i.test(color) ||
    ![u, v, dx, dy, strength].every(Number.isFinite) ||
    u < 0 ||
    u > 1 ||
    v < 0 ||
    v > 1 ||
    strength < 0 ||
    strength > 100 ||
    Math.abs(dx) > 10 ||
    Math.abs(dy) > 10
  )
    throw Error('Invalid local edit.');
  const data = src.slice();
  if (dx || dy) {
    const side = Math.min(w, h);
    const radius = side * 0.42,
      cx = u * (w - 1),
      cy = v * (h - 1);
    for (let y = Math.max(1, Math.floor(cy - radius)); y <= Math.min(h - 2, cy + radius); y++) {
      for (let x = Math.max(1, Math.floor(cx - radius)); x <= Math.min(w - 2, cx + radius); x++) {
        const d2 = ((x - cx) ** 2 + (y - cy) ** 2) / (radius * radius);
        if (d2 >= 1) continue;
        const edge = Math.min(x, w - 1 - x, y, h - 1 - y);
        const scale = Math.min(side / 100, edge / 12) * (1 - d2) ** 2;
        const sx = x - dx * scale,
          sy = y - dy * scale;
        const left = Math.floor(sx),
          top = Math.floor(sy),
          a = sx - left,
          b = sy - top;
        const i = (top * w + left) * 4,
          j = i + 4 * w,
          k = (y * w + x) * 4;
        const tl = src[i + 3] * (1 - a) * (1 - b),
          tr = src[i + 7] * a * (1 - b),
          bl = src[j + 3] * (1 - a) * b,
          br = src[j + 7] * a * b;
        const alpha = tl + tr + bl + br;
        data[k + 3] = alpha;
        for (let c = 0; c < 3; c++)
          data[k + c] = alpha
            ? (tl * src[i + c] + tr * src[i + c + 4] + bl * src[j + c] + br * src[j + c + 4]) / alpha
            : 0;
      }
    }
  }
  if (strength) {
    const rgb = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3]) continue;
      // Map black -> selected midtone -> white, retaining original shading.
      const l = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
      for (let c = 0; c < 3; c++) {
        const tone = l <= 0.5 ? 2 * l * rgb[c] : rgb[c] + (255 - rgb[c]) * (2 * l - 1);
        data[i + c] += ((tone - data[i + c]) * strength) / 100;
      }
    }
  }
  return { width: w, height: h, data };
}
