import { parseCharacterPack } from '../../../src/characters/parsePack.ts';
import { parseRigManifest } from '../../../src/characters/parseRig.ts';
import { PART_DESCRIPTORS } from '../forge/layerCatalog.ts';
import { portableCharacter, validateRig } from '../forge/nonDestructiveMerge.ts';
import type { Anchors, Point } from '../forge/types.ts';
import type { Box } from '../forge/rigParts.ts';
import type { Bytes } from '../forge/workspaceStore.ts';
import { crop2x, extractLayers, rasterize } from './svgLayers.ts';

// This hand-authored assignment is valid for exactly one input. Indices are
// zero-based painted leaves, excluding both clip paths in defs.
export const SUNBURST_SHA256 = 'bf4336fb1d61d38f2f2306b6d6becacb3ef5785ceac4b72a92b90cd1f5872b9c';

export function sunburstOwner(i: number, dynamicShadow: boolean) {
  if (i < 23) return 'back_hair';
  if (i === 27) return ['leg_R', 'leg_R', 'leg_L', 'leg_L']; // line 120
  if (i < 30) return (i < 27 ? i % 2 : 1 - (i % 2)) ? 'leg_R' : 'leg_L';
  if (i < 37) return 'arm_R';
  if (i < 44) return 'arm_L';
  if (i < 61) return 'skirt_pleated';
  if (i < 64) return 'body_inner'; // the actual neck, drawn before both sleeves
  if (i < 72) return i % 2 ? 'sleeve_L' : 'sleeve_R';
  if (i === 72) return [...Array(4).fill('sleeve_R'), ...Array(4).fill('sleeve_L')] as string[]; // line 184
  if (i < 92) return 'shirt';
  if (i < 95) return 'collar_ribbed';
  if (i < 104) return 'cat_ear_R';
  if (i < 113) return 'cat_ear_L';
  if (i < 117) return 'hair_side_R';
  if (i < 121) return 'hair_side_L';
  if (i === 122 && dynamicShadow) return null; // line 251, baked forehead shadow only
  if (i < 123) return 'face_base';
  if (i < 125) return 'blush';
  if (i < 127) return i === 125 ? 'brow_R' : 'brow_L';
  if (i < 129) return 'nose';
  if (i < 153) {
    const eye = i < 141 ? 'eye_R_' : 'eye_L_';
    const k = (i - 129) % 12;
    if (k < 2) return eye + 'sclera';
    if (k < 6) return eye + 'iris';
    if (k === 6) return eye + 'highlight_main';
    if (k < 9) return eye + 'highlight_sub';
    if (k === 9) return eye + 'lashes_upper';
    // Lines 275 and 289 each combine lower lashes and the crease above the eye.
    if (k === 10) return [eye + 'lashes_lower', eye + 'lashes_lower', eye + 'crease'];
    return eye + 'lashes_lower';
  }
  if (i < 156) return 'mouth_closed';
  if (i < 186) return 'hair_bangs';
  throw new Error('Unassigned Sunburst leaf ' + i);
}

const anchors: Anchors = {
  eyeRCenter: [391, 225.5],
  eyeLCenter: [474, 225.5],
  mouthCenter: [433.5, 285],
  headPivot: [432, 274],
  neckPivot: [432, 338],
};

function pivotFor(id: string, b: Box): Point {
  if (/^(arm|sleeve)_R/.test(id)) return [335, 384];
  if (/^(arm|sleeve)_L/.test(id)) return [528, 384];
  if (id.startsWith('leg_')) return [id.startsWith('leg_R') ? 353 : 505, 994];
  if (id.startsWith('eye_R_')) return anchors.eyeRCenter;
  if (id.startsWith('eye_L_')) return anchors.eyeLCenter;
  if (id.startsWith('mouth_')) return anchors.mouthCenter;
  if (id === 'hair_side_R') return [344, 234];
  if (id === 'hair_side_L') return [520, 234];
  if (id === 'cat_ear_R') return [329, 124];
  if (id === 'cat_ear_L') return [521, 124];
  if (id === 'face_base' || id === 'back_hair') return anchors.headPivot;
  if (id === 'hair_bangs') return [432, 76];
  if (id === 'body_inner' || id === 'shirt') return anchors.neckPivot;
  if (id === 'skirt_pleated') return [432, 610];
  return [b.x + b.w / 2, b.y + b.h / 2];
}

// PoC geometry for motion and stencil checks only. These six layers have no source paint.
const opening = 'M417 282 Q433 286 450 282 C447 305 420 305 417 282Z';
export const expressionStubs: Record<string, string> = {
  eye_R_closed:
    '<path d="M365 223 Q385 244 409 224 M365 223 L362 219" stroke="#291822" stroke-width="3.4" stroke-linecap="round" fill="none"/>',
  eye_L_closed:
    '<path d="M500 223 Q480 244 456 224 M500 223 L503 219" stroke="#291822" stroke-width="3.4" stroke-linecap="round" fill="none"/>',
  mouth_cavity: `<path d="${opening}" fill="#672940"/>`,
  mouth_teeth: '<path d="M415 280H452V287 Q434 291 415 287Z" fill="#fff6f1"/>',
  mouth_tongue: '<ellipse cx="434" cy="300" rx="16" ry="8" fill="#ee8591"/>',
  mouth_lip_open: `<path d="${opening}" fill="none" stroke="#622b33" stroke-width="1.5"/>`,
};

export async function convertSunburst(source: string, dynamicShadow: boolean, avatar: Bytes) {
  const scene = extractLayers(source, (_, i) => sunburstOwner(i, dynamicShadow));
  const { width, height } = scene;
  if (width !== 864 || height !== 1152 || scene.count !== 186) throw new Error('Sunburst geometry changed.');
  const textures = new Map<string, Bytes>();
  const parts = [];
  const paint = scene.layers.map((l) => ({ id: l.id, zIndex: l.zIndex, svg: scene.isolate(l) }));
  for (const [id, shape] of Object.entries(expressionStubs)) {
    const svg = new DOMParser().parseFromString(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${shape}</svg>`,
      'image/svg+xml',
    ).documentElement;
    paint.push({ id, svg, zIndex: paint.at(-1)!.zIndex + 1 });
  }

  for (const { id, svg, zIndex } of paint) {
    const { bounds, png } = await crop2x(await rasterize(svg, width, height, 2));
    const base = PART_DESCRIPTORS[id.replace(/_\d+$/, '')];
    textures.set(id, png);
    parts.push({
      id,
      src: './parts/' + id + '.png',
      bounds,
      zIndex,
      pivot: pivotFor(id, bounds),
      group: base?.group ?? (id === 'blush' ? 'face' : 'body'),
      meshCols: base?.meshCols ?? 10,
      meshRows: base?.meshRows ?? 12,
      ...(base?.clipBy && { clipBy: base.clipBy }),
    });
  }
  const name = dynamicShadow ? 'Sunburst SVG · Dynamic PoC' : 'Sunburst SVG · PoC';
  const copy = {
    name,
    studioTitle: name,
    tagline: 'SVG motion study',
    featureHint: 'Blink and mouth shapes use synthetic test artwork.',
    keywords: 'Sunburst SVG PoC',
  };
  const pack = parseCharacterPack(
    {
      schema: 1,
      id: dynamicShadow ? 'sunburst-svg-dynamic' : 'sunburst-svg',
      order: 100,
      accent: '#7665bd',
      assetBase: '.',
      rig: 'rig.json',
      avatar: { candidates: ['./avatar.png'], badgeStyle: 'portrait' },
      render: { bangsShadow: { alpha: dynamicShadow ? 0.2 : 0, offsetY: 11 } },
      i18n: {
        en: copy,
        'zh-CN': { ...copy, tagline: 'SVG 动作试验', featureHint: '闭眼和张嘴使用合成测试图层。' },
      },
    },
    'pack.json',
  );
  const manifest = parseRigManifest(
    {
      schema: 2,
      modelName: name,
      version: '1.0.0',
      canvasWidth: width,
      canvasHeight: height,
      ...anchors,
      parts,
    },
    pack.id,
  );
  const data = portableCharacter(pack, manifest, pack.id);
  validateRig(data.rig, data.pack.props);
  return { candidate: { data, textures, avatar }, layers: scene.layers, skipped: scene.skipped };
}
