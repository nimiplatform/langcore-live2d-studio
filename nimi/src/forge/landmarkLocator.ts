import type { Anchors, Point, Raster } from './types.ts';
import { findComponents } from './imageNormalize.ts';
import { blank } from './rigParts.ts';
import { rasterCanvas } from './browserRigKit.ts';
import { resolveMediaPipeAssetPaths } from '../../../src/engine/mediapipeAssets.ts';

// Some illustrated faces do not trigger the face detector. Estimate a head width from
// the upper silhouette, so the fallback also follows off-center or padded portraits.
// Paired wedges of sclera on either side of each iris give a better fallback
// than the top silhouette when ears or ornaments extend above the crown.
export function illustratedEyes(
  image: Raster,
  cx: number,
  eyeY: number,
  span: number,
): [Point, Point] | undefined {
  const mask = blank(image.width, image.height);
  for (
    let y = Math.max(0, Math.floor(eyeY - span * 0.65));
    y < Math.min(image.height, eyeY + span * 0.85);
    y++
  ) {
    for (let x = Math.max(0, Math.floor(cx - span)); x < Math.min(image.width, cx + span); x++) {
      const i = 4 * (y * image.width + x);
      const r = image.data[i],
        g = image.data[i + 1],
        b = image.data[i + 2];
      const min = Math.min(r, g, b);
      if (image.data[i + 3] >= 192 && min >= 223 && Math.max(r, g, b) - min <= 24) mask.data[i + 3] = 255;
    }
  }
  const whites = findComponents(mask).components.filter(
    (c) => c.h >= span * 0.08 && c.h <= span * 0.32 && c.n >= 5,
  );
  const centers: Point[] = [];
  for (const sign of [-1, 1]) {
    const target = cx + (sign * span) / 2;
    const parts = whites.filter((c) => Math.abs(c.cx - target) < span * 0.4);
    let best = 0;
    let center: Point | undefined;
    for (const a of parts)
      for (const b of parts) {
        const width = b.cx - a.cx;
        if (width < span * 0.2 || width > span * 0.5 || Math.abs(a.cy - b.cy) > span * 0.08) continue;
        const score = Math.min(a.n, b.n);
        if (score > best) {
          best = score;
          center = [(a.cx + b.cx) / 2, (a.cy + b.cy) / 2 - span * 0.065];
        }
      }
    if (!center) return;
    centers.push(center);
  }
  const [r, l] = centers;
  if (Math.abs(r[1] - l[1]) > span * 0.1 || Math.abs(l[0] - r[0] - span) > span * 0.25) return;
  return [r, l];
}

export function silhouetteAnchors(image: Raster): Anchors {
  let top = image.height,
    bottom = -1;
  for (let i = 3; i < image.data.length; i += 4) {
    if (image.data[i] < 128) continue;
    const y = Math.floor((i >> 2) / image.width);
    top = Math.min(top, y);
    bottom = y;
  }
  if (bottom < top) throw new Error('The reference portrait is empty.');
  const row = Math.round(top + (bottom - top) * 0.14);
  let left = image.width,
    right = -1;
  for (let x = 0; x < image.width; x++) {
    if (image.data[(row * image.width + x) * 4 + 3] < 128) continue;
    left = Math.min(left, x);
    right = x;
  }
  if (right <= left) throw new Error('Could not locate the head in the reference portrait.');
  const width = right - left,
    cx = (left + right) / 2;
  const eyeY = top + width * 0.66;
  const eyes = illustratedEyes(image, cx, eyeY, width * 0.34);
  if (eyes) {
    const [r, l] = eyes;
    const span = l[0] - r[0],
      mx = (l[0] + r[0]) / 2,
      my = (l[1] + r[1]) / 2;
    return {
      eyeRCenter: r,
      eyeLCenter: l,
      headPivot: [mx, my + 0.59 * span],
      neckPivot: [mx, my + 1.32 * span],
      mouthCenter: [mx, my + 0.71 * span],
    };
  }
  return {
    headPivot: [cx, top + width * 0.87],
    neckPivot: [cx, top + width * 1.11],
    eyeRCenter: [cx - width * 0.17, eyeY],
    eyeLCenter: [cx + width * 0.17, eyeY],
    mouthCenter: [cx, top + width * 0.91],
  };
}

export async function locateLandmarks(image: Raster) {
  const { FaceLandmarker, FilesetResolver } = await import('@mediapipe/tasks-vision');
  const { wasmBase, modelPath } = resolveMediaPipeAssetPaths();
  const fileset = await FilesetResolver.forVisionTasks(wasmBase);
  const detector = await FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: modelPath, delegate: 'CPU' },
    runningMode: 'IMAGE',
    numFaces: 1,
  });
  try {
    const landmarks = detector.detect(rasterCanvas(image)).faceLandmarks[0];
    if (!landmarks) return { anchors: silhouetteAnchors(image), method: 'silhouette' as const };
    function midpoint(a: number, b: number): Point {
      return [
        ((landmarks[a].x + landmarks[b].x) / 2) * image.width,
        ((landmarks[a].y + landmarks[b].y) / 2) * image.height,
      ];
    }
    const chin = midpoint(152, 152),
      nose = midpoint(1, 1);
    const anchors: Anchors = {
      eyeRCenter: midpoint(33, 133),
      eyeLCenter: midpoint(263, 362),
      mouthCenter: midpoint(13, 14),
      headPivot: midpoint(1, 152),
      neckPivot: [chin[0], chin[1] + (chin[1] - nose[1]) * 0.36],
    };
    return { anchors, method: 'mediapipe' as const };
  } finally {
    detector.close();
  }
}
