import { isOptionalLayerId, OPTIONAL_LAYER_IDS, type OptionalLayerId } from './layerCatalog.ts';

export const FRAMING_MODES = ['bust', 'waist', 'thighs', 'full_body'] as const;
export type FramingMode = (typeof FRAMING_MODES)[number];

export interface OptionalLayerPlan {
  id: OptionalLayerId;
  visualDescription: string;
}

export interface CharacterPlan {
  framing: FramingMode;
  characterSummary: string;
  hairColorAndStyle: string;
  eyeColor: string;
  outfitSummary: string;
  hasStarryEyes: boolean;
  optionalLayers: OptionalLayerPlan[];
}

export const CHARACTER_PLAN_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'framing',
    'characterSummary',
    'hairColorAndStyle',
    'eyeColor',
    'outfitSummary',
    'hasStarryEyes',
    'optionalLayers',
  ],
  properties: {
    framing: { type: 'string', enum: [...FRAMING_MODES] },
    characterSummary: { type: 'string', maxLength: 240 },
    hairColorAndStyle: { type: 'string', maxLength: 120 },
    eyeColor: { type: 'string', maxLength: 60 },
    outfitSummary: { type: 'string', maxLength: 180 },
    hasStarryEyes: { type: 'boolean' },
    optionalLayers: {
      type: 'array',
      maxItems: 3,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'visualDescription'],
        properties: {
          id: { type: 'string', enum: [...OPTIONAL_LAYER_IDS] },
          visualDescription: { type: 'string', maxLength: 160 },
        },
      },
    },
  },
};

function asObject(value: unknown, label: string, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object.`);
  }
  if (Object.keys(value).length !== fields.length || fields.some(key => !Object.hasOwn(value, key))) {
    throw new Error(`${label} has missing or unexpected fields.`);
  }
  return value as Record<string, unknown>;
}

function requireText(value: unknown, field: string, maxLen: number): string {
  if (typeof value !== 'string') throw new Error(`${field} must be a string.`);
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${field} must be non-empty.`);
  if (Array.from(trimmed).length > maxLen) throw new Error(`${field} exceeds ${maxLen} characters.`);
  return trimmed;
}

function requireEnum<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new Error(`Invalid ${field}: ${String(value)}`);
  }
  return value as T;
}

export function parseCharacterPlan(raw: unknown): CharacterPlan {
  const obj = asObject(raw, 'CharacterPlan', ['framing', 'characterSummary', 'hairColorAndStyle', 'eyeColor', 'outfitSummary', 'hasStarryEyes', 'optionalLayers']);
  const framing = requireEnum(obj.framing, FRAMING_MODES, 'framing');
  const characterSummary = requireText(obj.characterSummary, 'characterSummary', 240);
  const hairColorAndStyle = requireText(obj.hairColorAndStyle, 'hairColorAndStyle', 120);
  const eyeColor = requireText(obj.eyeColor, 'eyeColor', 60);
  const outfitSummary = requireText(obj.outfitSummary, 'outfitSummary', 180);
  if (typeof obj.hasStarryEyes !== 'boolean') {
    throw new Error('hasStarryEyes must be a boolean.');
  }
  if (!Array.isArray(obj.optionalLayers)) {
    throw new Error('optionalLayers must be an array.');
  }
  if (obj.optionalLayers.length > 3) {
    throw new Error(`optionalLayers exceeds maximum of 3 (got ${obj.optionalLayers.length}).`);
  }
  const seen = new Set<OptionalLayerId>();
  const optionalLayers: OptionalLayerPlan[] = obj.optionalLayers.map((entry, idx) => {
    const item = asObject(entry, `optionalLayers[${idx}]`, ['id', 'visualDescription']);
    if (!isOptionalLayerId(item.id)) {
      throw new Error(`Unsupported optional layer id: ${String(item.id)}`);
    }
    if (seen.has(item.id)) {
      throw new Error(`Duplicate optional layer id: ${item.id}`);
    }
    seen.add(item.id);
    return {
      id: item.id,
      visualDescription: requireText(item.visualDescription, `optionalLayers[${idx}].visualDescription`, 160),
    };
  });

  return {
    framing,
    characterSummary,
    hairColorAndStyle,
    eyeColor,
    outfitSummary,
    hasStarryEyes: obj.hasStarryEyes,
    optionalLayers,
  };
}
