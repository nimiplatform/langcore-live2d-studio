import { REQUIRED_PARTS, type Anchors, type Point } from './types.ts';
import { isOptionalLayerId } from './layerCatalog.ts';
import { hasSources, sheetFor } from './nonDestructiveMerge.ts';
import type { CharacterData, Rig } from './workspaceStore.ts';

export const landmarks = ['headPivot', 'neckPivot', 'eyeLCenter', 'eyeRCenter', 'mouthCenter'] as const;
export function anchorsOf(rig: Rig): Anchors {
  return Object.fromEntries(landmarks.map((k) => [k, [...rig[k]]])) as Anchors;
}
export type GeometryEdit =
  | { action: 'move'; partId: string; dx: number; dy: number }
  | { action: 'pivot'; partId: string; pivot: Point }
  | { action: 'remove'; partId: string };

export function editGeometry(data: CharacterData, edit: GeometryEdit): CharacterData {
  const { rig } = data;
  const part = rig.parts.find((p) => p.id === edit.partId);
  if (!part) throw new Error('Unknown part: ' + edit.partId);
  const { x, y, w, h } = part.bounds;
  if (edit.action === 'remove') {
    if (rig.parts.some((p) => p.clipBy === part.id)) throw new Error('Part is a clipBy mask: ' + part.id);
    const sheet = sheetFor(part.id);
    if (
      REQUIRED_PARTS.includes(part.id) ||
      data.pack.props.some((p) => p.id === part.id) ||
      !(isOptionalLayerId(sheet) || part.group === 'accessory' || part.id.endsWith('_starry'))
    ) {
      throw new Error('This is not a removable optional part: ' + part.id);
    }
    const partSources = { ...data.partSources };
    delete partSources[part.id];
    return { ...data, partSources, rig: { ...rig, parts: rig.parts.filter((p) => p !== part) } };
  }
  const dx = edit.action === 'move' ? edit.dx : 0;
  const dy = edit.action === 'move' ? edit.dy : 0;
  const pivot: Point = edit.action === 'move' ? [part.pivot[0] + dx, part.pivot[1] + dy] : edit.pivot;
  if (
    !Array.isArray(pivot) ||
    pivot.length !== 2 ||
    ![dx, dy, ...pivot].every(Number.isFinite) ||
    x + dx >= rig.canvasWidth ||
    x + dx + w <= 0 ||
    y + dy >= rig.canvasHeight ||
    y + dy + h <= 0
  ) {
    throw new Error('Invalid coordinates or part outside canvas.');
  }
  const changed = { ...part, bounds: { x: x + dx, y: y + dy, w, h }, pivot };
  return { ...data, rig: { ...rig, parts: rig.parts.map((p) => (p === part ? changed : p)) } };
}

export function checkRecut(data: CharacterData, anchors: Anchors) {
  if (!hasSources(data)) throw new Error('Recutting needs the master and original sheets.');
  checkLandmarks(data, anchors);
}

export function checkLandmarks(data: CharacterData, anchors: Anchors) {
  for (const key of landmarks) {
    const pt = anchors[key];
    if (
      !Array.isArray(pt) ||
      pt.length !== 2 ||
      !pt.every(Number.isFinite) ||
      pt[0] < 0 ||
      pt[0] >= data.rig.canvasWidth ||
      pt[1] < 0 ||
      pt[1] >= data.rig.canvasHeight
    ) {
      throw new Error('Landmark outside canvas: ' + key);
    }
  }
  if (anchors.eyeLCenter[0] <= anchors.eyeRCenter[0]) throw new Error('Check left and right eye landmarks.');
}

export function adjustSvgLandmarks(data: CharacterData, anchors: Anchors): CharacterData {
  if (!data.svgSource) throw new Error('Select a vector character.');
  checkLandmarks(data, anchors);
  const rig = data.rig;
  const parts = rig.parts.map((p) => {
    const key = p.id.startsWith('eye_R_')
      ? 'eyeRCenter'
      : p.id.startsWith('eye_L_')
        ? 'eyeLCenter'
        : p.id.startsWith('mouth_')
          ? 'mouthCenter'
          : ['face_base', 'back_hair'].includes(p.id)
            ? 'headPivot'
            : ['body_inner', 'jacket_torso'].includes(p.id)
              ? 'neckPivot'
              : null;
    if (!key) return p;
    // Translate the existing local pivot to preserve a separately edited offset.
    const shift = (axis: 0 | 1) => p.pivot[axis] + (anchors[key][axis] - rig[key][axis]);
    const pivot: Point = [shift(0), shift(1)];
    return { ...p, pivot };
  });
  return { ...data, rig: { ...rig, ...anchors, parts } };
}
