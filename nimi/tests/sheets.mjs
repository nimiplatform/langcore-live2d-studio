// Synthetic PNG bytes with valid PNG signature & IHDR header (864x1152) encoding a tag byte in the payload.
export function fakePngBytes(width, height, tag) {
  const tagBytes = new TextEncoder().encode(tag);
  const out = new Uint8Array(36 + tagBytes.length);
  out.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  const view = new DataView(out.buffer);
  view.setUint32(8, 13);
  out.set([73, 72, 68, 82], 12); // IHDR
  view.setUint32(16, width);
  view.setUint32(20, height);
  out.set(tagBytes, 36);
  return out;
}

export function readTag(bytes) {
  return new TextDecoder().decode(bytes.subarray(36));
}

function raster(w = 864, h = 1152) {
  return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
}

function fillRect(img, x, y, w, h, rgba) {
  for (let py = Math.max(0, Math.round(y)); py < Math.min(img.height, Math.round(y + h)); py++) {
    for (let px = Math.max(0, Math.round(x)); px < Math.min(img.width, Math.round(x + w)); px++) {
      img.data.set(rgba, (py * img.width + px) * 4);
    }
  }
  return img;
}

export const ANCHORS = {
  eyeRCenter: [368, 248],
  eyeLCenter: [496, 248],
  mouthCenter: [432, 326],
  headPivot: [432, 290],
  neckPivot: [432, 392],
};

function drawEye(img, cx, cy) {
  fillRect(img, cx - 22, cy - 22, 44, 3, [60, 40, 35, 255]);
  fillRect(img, cx - 28, cy - 14, 56, 6, [30, 22, 20, 255]);
  fillRect(img, cx - 26, cy - 8, 52, 20, [248, 248, 248, 255]);
  fillRect(img, cx - 14, cy - 6, 28, 18, [185, 120, 40, 255]);
  fillRect(img, cx - 6, cy - 4, 6, 6, [255, 255, 255, 255]);
  fillRect(img, cx + 4, cy + 5, 4, 4, [252, 248, 240, 255]);
  fillRect(img, cx - 24, cy + 12, 48, 3, [40, 30, 28, 255]);
}

export function makeRasterForTag(tag) {
  const img = raster();
  const mx = 432;
  if (tag.startsWith('source') || tag.startsWith('master_front')) {
    fillRect(img, 230, 60, 404, 560, [110, 65, 45, 255]);
    fillRect(img, 160, 415, 110, 540, [155, 175, 140, 255]);
    fillRect(img, 594, 415, 110, 540, [155, 175, 140, 255]);
    fillRect(img, 310, 120, 244, 250, [248, 224, 206, 255]);
    fillRect(img, mx - 18, ANCHORS.mouthCenter[1] - 1, 36, 3, [120, 65, 65, 255]);
    fillRect(img, 280, 380, 304, 720, [235, 230, 215, 255]);
    return img;
  }
  if (tag.startsWith('body_inner')) {
    fillRect(img, mx - 35, 360, 70, 80, [242, 214, 196, 255]);
    fillRect(img, 290, 410, 284, 700, [235, 230, 215, 255]);
    return img;
  }
  if (tag.startsWith('face_base')) {
    return fillRect(img, 310, 120, 244, 250, [248, 224, 206, 255]);
  }
  if (tag.startsWith('back_hair')) {
    return fillRect(img, 222, 56, 420, 580, [110, 65, 45, 255]);
  }
  if (tag.startsWith('arms')) {
    fillRect(img, 160, 415, 110, 540, [155, 175, 140, 255]);
    fillRect(img, 594, 415, 110, 540, [155, 175, 140, 255]);
    return img;
  }
  if (tag.startsWith('hair_bangs')) {
    return fillRect(img, 290, 50, 284, 210, [115, 70, 48, 255]);
  }
  if (tag.startsWith('hair_sides')) {
    fillRect(img, 255, 180, 75, 340, [115, 70, 48, 255]);
    fillRect(img, 534, 180, 75, 440, [115, 70, 48, 255]);
    return img;
  }
  if (tag.startsWith('expr_open')) {
    fillRect(img, 288, 235, 24, 46, [242, 214, 196, 255]);
    fillRect(img, 552, 235, 24, 46, [242, 214, 196, 255]);
    fillRect(img, ANCHORS.eyeRCenter[0] - 28, ANCHORS.eyeRCenter[1] - 46, 56, 7, [90, 55, 40, 255]);
    fillRect(img, ANCHORS.eyeLCenter[0] - 28, ANCHORS.eyeLCenter[1] - 46, 56, 7, [90, 55, 40, 255]);
    drawEye(img, ANCHORS.eyeRCenter[0], ANCHORS.eyeRCenter[1]);
    drawEye(img, ANCHORS.eyeLCenter[0], ANCHORS.eyeLCenter[1]);
    fillRect(img, mx - 3, 282, 6, 10, [180, 145, 130, 255]);
    fillRect(img, mx - 22, ANCHORS.mouthCenter[1] - 12, 44, 24, [150, 70, 75, 255]);
    fillRect(img, mx - 18, ANCHORS.mouthCenter[1] - 8, 36, 16, [75, 25, 35, 255]);
    fillRect(img, mx - 14, ANCHORS.mouthCenter[1] - 7, 28, 5, [245, 245, 245, 255]);
    fillRect(img, mx - 12, ANCHORS.mouthCenter[1] + 2, 24, 6, [220, 120, 130, 255]);
    return img;
  }
  if (tag.startsWith('expr_alt')) {
    fillRect(img, ANCHORS.eyeRCenter[0] - 26, ANCHORS.eyeRCenter[1] - 3, 52, 8, [35, 24, 22, 255]);
    fillRect(img, ANCHORS.eyeLCenter[0] - 26, ANCHORS.eyeLCenter[1] - 3, 52, 8, [35, 24, 22, 255]);
    fillRect(img, mx - 10, ANCHORS.mouthCenter[1] - 8, 20, 16, [185, 95, 100, 255]);
    return img;
  }
  if (tag.startsWith('opt_jacket_torso')) {
    return fillRect(img, 275, 405, 314, 420, [155, 175, 140, 255]);
  }
  if (tag.startsWith('opt_cat_ears')) {
    fillRect(img, 285, 20, 75, 80, [110, 65, 45, 255]);
    fillRect(img, 504, 20, 75, 80, [110, 65, 45, 255]);
    return img;
  }
  return fillRect(img, 300, 300, 200, 200, [100, 100, 100, 255]);
}
