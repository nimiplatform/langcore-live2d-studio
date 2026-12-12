import { pixel } from './rigParts.ts';
import type { Raster } from './types.ts';

// The torso is a working copy. Leave an overlap under moving pieces and never
// stretch the print, change the arm/skirt textures or edit the source sheets.
export function fitGarment(
  body: Raster,
  arms: Raster | undefined,
  skirt: Raster | undefined,
  center: number,
  span: number,
  neckY: number,
) {
  const cx = Math.round(center);
  const start = Math.max(0, Math.ceil(neckY));
  const overlap = Math.max(2, Math.round(span * 0.1));
  for (const side of [-1, 1]) {
    // Distances from the midline let both sides use the same edge convention.
    const end = side < 0 ? cx : body.width - 1 - cx;
    const alpha = (r: Raster, d: number, y: number) => r.data[pixel(r, cx + side * d, y) + 3];
    function edge(r: Raster, y: number) {
      let d = end;
      while (d > 0 && alpha(r, d, y) < 128) d--;
      return d;
    }
    function trim(y: number, at: number) {
      for (let d = Math.ceil(at); d <= end; d++) body.data[pixel(body, cx + side * d, y) + 3] = 0;
    }

    if (arms) {
      // A repeated sleeve tracks almost the entire outer edge of the moving
      // arm for many rows. Ordinary shoulder overlap is much narrower.
      const rows: number[] = [];
      let matching = 0;
      for (let y = start; y < Math.min(body.height, start + 3 * span); y++) {
        const outer = edge(arms, y);
        if (outer < span * 0.8) continue;
        let inner = outer;
        while (inner > 0 && alpha(arms, inner - 1, y) >= 128) inner--;
        if (inner < span * 0.6 || outer - inner < 2 * overlap) continue;
        const torso = edge(body, y);
        if (torso < inner + overlap) continue;
        if (Math.abs(torso - outer) < overlap) matching++;
        rows[y] = inner + overlap;
      }
      if (matching > span * 0.5) rows.forEach((cut, y) => trim(y, cut));
    }

    if (skirt) {
      // Use the first solid waistband row, not the single highest corner.
      // Limit the cut to a narrow protruding tab near the top of the skirt.
      let top = start;
      while (top < body.height && (alpha(skirt, 0, top) < 128 || edge(skirt, top) < span * 0.55)) top++;
      if (top === body.height) continue;
      const waist = edge(skirt, top);
      const excess = edge(body, top) - waist;
      if (excess <= 2 || excess > span * 0.24) continue;
      for (let y = Math.max(start, top - 2 * overlap); y < Math.min(body.height, top + span * 0.6); y++) {
        const width = y < top ? waist : edge(skirt, y);
        if (width < waist - overlap || width > waist + span * 0.25) break;
        const cut = width - 1 + Math.max(0, top - y) * (excess + 2) / (2 * overlap);
        if (edge(body, y) - cut < span * 0.3) trim(y, cut);
      }
    }
  }
}
