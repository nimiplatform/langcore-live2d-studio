import type { AlphaOptions } from './browserRigKit.ts';

export const CORE_SHEETS = [
  'master_front',
  'body_inner',
  'face_base',
  'back_hair',
  'arms',
  'hair_bangs',
  'hair_sides',
  'expr_open',
  'expr_alt',
] as const;

export type CoreSheetId = (typeof CORE_SHEETS)[number];
export type CoreDerivedSheetId = Exclude<CoreSheetId, 'master_front'>;

export const OPTIONAL_LAYER_IDS = [
  'opt_jacket_torso',
  'opt_skirt_pleated',
  'opt_cat_ears',
  'opt_twintails',
  'opt_ahoge',
  'opt_headdress',
  'opt_ribbons',
] as const;

export type OptionalLayerId = (typeof OPTIONAL_LAYER_IDS)[number];
export type SheetId = CoreSheetId | OptionalLayerId;
export type DerivedSheetId = Exclude<SheetId, 'master_front'>;

export const ALL_SHEET_IDS: readonly SheetId[] = [...CORE_SHEETS, ...OPTIONAL_LAYER_IDS];

export interface LayerSpec {
  readonly id: SheetId;
  readonly optional: boolean;
  readonly regionClass: AlphaOptions['regionClass'];
  readonly splitMode: 'master' | 'direct' | 'symmetric' | 'expr_open' | 'expr_alt' | 'ribbons';
  readonly outputParts: readonly string[];
}

export const LAYER_SPECS: Record<SheetId, LayerSpec> = {
  master_front: {
    id: 'master_front',
    optional: false,
    regionClass: 'full_body',
    splitMode: 'master',
    outputParts: ['mouth_closed'],
  },
  body_inner: {
    id: 'body_inner',
    optional: false,
    regionClass: 'full_body',
    splitMode: 'direct',
    outputParts: ['body_inner', 'neck_shadow'],
  },
  face_base: {
    id: 'face_base',
    optional: false,
    regionClass: 'full_body',
    splitMode: 'direct',
    outputParts: ['face_base'],
  },
  back_hair: {
    id: 'back_hair',
    optional: false,
    regionClass: 'hair',
    splitMode: 'direct',
    outputParts: ['back_hair'],
  },
  arms: {
    id: 'arms',
    optional: false,
    regionClass: 'full_body',
    splitMode: 'symmetric',
    outputParts: ['arm_R', 'arm_L'],
  },
  hair_bangs: {
    id: 'hair_bangs',
    optional: false,
    regionClass: 'hair',
    splitMode: 'direct',
    outputParts: ['hair_bangs'],
  },
  hair_sides: {
    id: 'hair_sides',
    optional: false,
    regionClass: 'hair',
    splitMode: 'symmetric',
    outputParts: ['hair_side_R', 'hair_side_L'],
  },
  expr_open: {
    id: 'expr_open',
    optional: false,
    regionClass: 'expr',
    splitMode: 'expr_open',
    outputParts: [
      'ear_R', 'ear_L', 'nose', 'brow_R', 'brow_L',
      'eye_R_sclera', 'eye_L_sclera', 'eye_R_iris', 'eye_L_iris',
      'eye_R_highlight_sub', 'eye_L_highlight_sub',
      'eye_R_highlight_main', 'eye_L_highlight_main',
      'eye_R_lashes_lower', 'eye_L_lashes_lower',
      'eye_R_lashes_upper', 'eye_L_lashes_upper',
      'eye_R_crease', 'eye_L_crease',
      'mouth_cavity', 'mouth_tongue', 'mouth_teeth', 'mouth_lip_open',
    ],
  },
  expr_alt: {
    id: 'expr_alt',
    optional: false,
    regionClass: 'expr',
    splitMode: 'expr_alt',
    outputParts: ['eye_R_closed', 'eye_L_closed', 'mouth_pout'],
  },
  opt_jacket_torso: {
    id: 'opt_jacket_torso',
    optional: true,
    regionClass: 'full_body',
    splitMode: 'direct',
    outputParts: ['jacket_torso'],
  },
  opt_skirt_pleated: {
    id: 'opt_skirt_pleated',
    optional: true,
    regionClass: 'full_body',
    splitMode: 'direct',
    outputParts: ['skirt_pleated'],
  },
  opt_cat_ears: {
    id: 'opt_cat_ears',
    optional: true,
    regionClass: 'accessory',
    splitMode: 'symmetric',
    outputParts: ['cat_ear_R', 'cat_ear_L'],
  },
  opt_twintails: {
    id: 'opt_twintails',
    optional: true,
    regionClass: 'hair',
    splitMode: 'symmetric',
    outputParts: ['twintail_R', 'twintail_L'],
  },
  opt_ahoge: {
    id: 'opt_ahoge',
    optional: true,
    regionClass: 'accessory',
    splitMode: 'direct',
    outputParts: ['ahoge'],
  },
  opt_headdress: {
    id: 'opt_headdress',
    optional: true,
    regionClass: 'accessory',
    splitMode: 'direct',
    outputParts: ['maid_headdress'],
  },
  opt_ribbons: {
    id: 'opt_ribbons',
    optional: true,
    regionClass: 'accessory',
    splitMode: 'ribbons',
    outputParts: ['waist_ribbon', 'ribbon_R'],
  },
};

export interface PartDescriptor {
  readonly group: 'hair' | 'head' | 'face' | 'accessory' | 'body';
  readonly zIndex: number;
  readonly meshCols: number;
  readonly meshRows: number;
  readonly clipBy?: string;
}

/**
 * Deterministic, collision-free non-negative zIndex ordering matching webglRenderer.ts PartRoles.
 */
export const PART_DESCRIPTORS: Record<string, PartDescriptor> = {
  back_hair: { group: 'hair', zIndex: 0, meshCols: 16, meshRows: 14 },
  twintail_R: { group: 'hair', zIndex: 1, meshCols: 10, meshRows: 14 },
  twintail_L: { group: 'hair', zIndex: 2, meshCols: 10, meshRows: 14 },
  ribbon_R: { group: 'accessory', zIndex: 3, meshCols: 6, meshRows: 12 },
  arm_R: { group: 'body', zIndex: 4, meshCols: 10, meshRows: 14 },
  arm_L: { group: 'body', zIndex: 5, meshCols: 10, meshRows: 14 },
  body_inner: { group: 'body', zIndex: 6, meshCols: 16, meshRows: 36 },
  neck_shadow: { group: 'body', zIndex: 7, meshCols: 6, meshRows: 4, clipBy: 'body_inner' },
  skirt_pleated: { group: 'body', zIndex: 8, meshCols: 16, meshRows: 14 },
  jacket_torso: { group: 'body', zIndex: 9, meshCols: 14, meshRows: 12 },
  waist_ribbon: { group: 'accessory', zIndex: 10, meshCols: 6, meshRows: 12 },
  cat_ear_R: { group: 'accessory', zIndex: 11, meshCols: 6, meshRows: 6 },
  cat_ear_L: { group: 'accessory', zIndex: 12, meshCols: 6, meshRows: 6 },
  ear_R: { group: 'head', zIndex: 13, meshCols: 4, meshRows: 4 },
  ear_L: { group: 'head', zIndex: 14, meshCols: 4, meshRows: 4 },
  face_base: { group: 'head', zIndex: 15, meshCols: 14, meshRows: 14 },
  nose: { group: 'face', zIndex: 16, meshCols: 2, meshRows: 2 },
  eye_R_sclera: { group: 'face', zIndex: 17, meshCols: 8, meshRows: 4 },
  eye_L_sclera: { group: 'face', zIndex: 18, meshCols: 8, meshRows: 4 },
  eye_R_iris: { group: 'face', zIndex: 19, meshCols: 6, meshRows: 6, clipBy: 'eye_R_sclera' },
  eye_L_iris: { group: 'face', zIndex: 20, meshCols: 6, meshRows: 6, clipBy: 'eye_L_sclera' },
  eye_R_highlight_sub: { group: 'face', zIndex: 21, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera' },
  eye_L_highlight_sub: { group: 'face', zIndex: 22, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera' },
  eye_R_highlight_main: { group: 'face', zIndex: 23, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera' },
  eye_L_highlight_main: { group: 'face', zIndex: 24, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera' },
  eye_R_starry: { group: 'face', zIndex: 25, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera' },
  eye_L_starry: { group: 'face', zIndex: 26, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera' },
  eye_R_lashes_lower: { group: 'face', zIndex: 27, meshCols: 6, meshRows: 2 },
  eye_L_lashes_lower: { group: 'face', zIndex: 28, meshCols: 6, meshRows: 2 },
  eye_R_lashes_upper: { group: 'face', zIndex: 29, meshCols: 8, meshRows: 4 },
  eye_L_lashes_upper: { group: 'face', zIndex: 30, meshCols: 8, meshRows: 4 },
  eye_R_crease: { group: 'face', zIndex: 31, meshCols: 6, meshRows: 2 },
  eye_L_crease: { group: 'face', zIndex: 32, meshCols: 6, meshRows: 2 },
  eye_R_closed: { group: 'face', zIndex: 33, meshCols: 8, meshRows: 4 },
  eye_L_closed: { group: 'face', zIndex: 34, meshCols: 8, meshRows: 4 },
  mouth_cavity: { group: 'face', zIndex: 35, meshCols: 8, meshRows: 6 },
  mouth_tongue: { group: 'face', zIndex: 36, meshCols: 6, meshRows: 4, clipBy: 'mouth_cavity' },
  mouth_teeth: { group: 'face', zIndex: 37, meshCols: 6, meshRows: 2, clipBy: 'mouth_cavity' },
  mouth_lip_open: { group: 'face', zIndex: 38, meshCols: 8, meshRows: 6 },
  mouth_pout: { group: 'face', zIndex: 39, meshCols: 8, meshRows: 6 },
  mouth_closed: { group: 'face', zIndex: 40, meshCols: 8, meshRows: 4 },
  brow_R: { group: 'face', zIndex: 41, meshCols: 8, meshRows: 2 },
  brow_L: { group: 'face', zIndex: 42, meshCols: 8, meshRows: 2 },
  hair_side_R: { group: 'hair', zIndex: 43, meshCols: 10, meshRows: 14 },
  hair_side_L: { group: 'hair', zIndex: 44, meshCols: 10, meshRows: 14 },
  hair_bangs: { group: 'hair', zIndex: 45, meshCols: 14, meshRows: 12 },
  maid_headdress: { group: 'accessory', zIndex: 46, meshCols: 8, meshRows: 6 },
  ahoge: { group: 'hair', zIndex: 47, meshCols: 6, meshRows: 6 },
};

export function isOptionalLayerId(value: unknown): value is OptionalLayerId {
  return typeof value === 'string' && (OPTIONAL_LAYER_IDS as readonly string[]).includes(value);
}

export function isSheetId(value: unknown): value is SheetId {
  return typeof value === 'string' && (ALL_SHEET_IDS as readonly string[]).includes(value);
}

export function activeSheetsForPlan(optionalIds: readonly OptionalLayerId[]): SheetId[] {
  return [...CORE_SHEETS, ...optionalIds];
}
