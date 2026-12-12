export interface Raster {
  width: number;
  height: number;
  data: Uint8ClampedArray<ArrayBuffer>;
}

export type Point = [number, number];
export type Anchors = Record<'headPivot' | 'neckPivot' | 'eyeLCenter' | 'eyeRCenter' | 'mouthCenter', Point>;

export const EYE_LAYERS = [
  'sclera',
  'iris',
  'highlight_main',
  'highlight_sub',
  'lashes_upper',
  'lashes_lower',
  'crease',
] as const;

export const REQUIRED_PARTS = [
  'body_inner',
  'neck_shadow',
  'face_base',
  'back_hair',
  'arm_R',
  'arm_L',
  'hair_bangs',
  'hair_side_R',
  'hair_side_L',
  'ear_R',
  'ear_L',
  'nose',
  'brow_R',
  'brow_L',
  ...EYE_LAYERS.flatMap((layer) => [`eye_R_${layer}`, `eye_L_${layer}`]),
  'mouth_cavity',
  'mouth_teeth',
  'mouth_tongue',
  'mouth_lip_open',
  'eye_R_closed',
  'eye_L_closed',
  'mouth_closed',
  'mouth_pout',
] as const;

export const OPTIONAL_STARRY_PARTS = ['eye_R_starry', 'eye_L_starry'] as const;
