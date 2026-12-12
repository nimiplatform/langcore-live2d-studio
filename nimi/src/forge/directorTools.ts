import type { NimiLocalAppFunctionTool as Tool, NimiLocalAppToolCall as Call } from '@nimiplatform/sdk/app';
import { CHARACTER_PLAN_SCHEMA, parseCharacterPlan, type CharacterPlan } from './directorSchema.ts';
import { ALL_SHEET_IDS, isOptionalLayerId, isSheetId } from './layerCatalog.ts';
import { landmarks, type GeometryEdit } from './rigEditor.ts';
import type { Anchors } from './types.ts';
import type { CharacterData } from './workspaceStore.ts';

export interface LayerTarget {
  targetKind: 'part' | 'sheet';
  targetId: string;
  mode: 'generate' | 'replace';
  instruction: string;
  references: number[];
}
type Action =
  | { name: 'update_plan'; plan: CharacterPlan }
  | { name: 'get_character_state'; partId?: string }
  | { name: 'rollback_version'; version: number }
  | { name: 'adjust_rig'; edit: GeometryEdit | { action: 'recut'; anchors: Anchors } }
  | { name: 'generate_layers'; targets: LayerTarget[] };

const str = { type: 'string' },
  num = { type: 'number' };
const point = { type: 'array', items: num, minItems: 2, maxItems: 2 };
const object = (properties: object, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const tool = (name: string, description: string, schema: object): Tool => ({
  type: 'function',
  name,
  description,
  inputSchema: schema as Tool['inputSchema'],
});

export const planningTools = [
  tool(
    'get_character_state',
    'Read details of one part if missing from the summary.',
    object({ partId: str }, []),
  ),
  tool(
    'update_plan',
    'Set a complete concise plan in the user language. Pick at most three visible accessories.',
    CHARACTER_PLAN_SCHEMA,
  ),
];
export const editingTools = [
  ...planningTools,
  tool(
    'rollback_version',
    'Restore a retained version by number.',
    object({ version: { type: 'integer', minimum: 1 } }),
  ),
  tool(
    'adjust_rig',
    'No image generation. Move by dx,dy pixels or set absolute pivot [x,y], remove optional part, or recut all five anchors on a source-backed rig. Add an accessory via generate_layers replace.',
    object(
      {
        action: { type: 'string', enum: ['move', 'pivot', 'remove', 'recut'] },
        partId: str,
        dx: num,
        dy: num,
        pivot: point,
        anchors: object(Object.fromEntries(landmarks.map((k) => [k, point]))),
      },
      ['action'],
    ),
  ),
  tool(
    'generate_layers',
    'Edit only the requested 1–3 parts or sheets. generate costs one image per target. replace uses exactly one uploaded cutout for free. references indexes start at 1 for this user message.',
    object({
      targets: {
        type: 'array',
        minItems: 1,
        maxItems: 3,
        items: object(
          {
            targetKind: { type: 'string', enum: ['part', 'sheet'] },
            targetId: str,
            mode: { type: 'string', enum: ['generate', 'replace'] },
            instruction: { type: 'string', maxLength: 600 },
            references: { type: 'array', items: { type: 'integer', minimum: 1 } },
          },
          ['targetKind', 'targetId', 'mode', 'instruction'],
        ),
      },
    }),
  ),
];

export function parseAction(call: Call, data: CharacterData | null, count: number): Action {
  if (!(data ? editingTools : planningTools).some((tool) => tool.name === call.name)) {
    throw new Error('Action unavailable for this character.');
  }
  // The public stream validates each call against its declared schema. Resolve app-owned IDs here.
  const args = call.arguments as Record<string, unknown>;
  const name = call.name;
  if (name === 'get_character_state') return { name, partId: args.partId as string | undefined };
  if (name === 'update_plan') return { name, plan: parseCharacterPlan(args) };
  if (name === 'rollback_version') return { name, version: args.version as number };
  if (name === 'adjust_rig') {
    if (args.action === 'recut') {
      if (!args.anchors) throw new Error('Five landmarks required.');
      return { name, edit: { action: 'recut', anchors: args.anchors as Anchors } };
    }
    if (
      !args.partId ||
      (args.action === 'move' && (args.dx == null || args.dy == null)) ||
      (args.action === 'pivot' && !args.pivot)
    )
      throw new Error('Missing geometry arguments.');
    return { name, edit: args as GeometryEdit };
  }
  const targets = args.targets as LayerTarget[];
  if (
    targets.length < 1 ||
    targets.length > 3 ||
    new Set(targets.map((t) => t.targetId)).size !== targets.length
  ) {
    throw new Error('Choose one to three distinct layers.');
  }
  return {
    name: 'generate_layers',
    targets: targets.map((t) => {
      const references = t.references ?? [];
      if (references.some((i) => i < 1 || i > count) || (t.mode === 'replace' && references.length !== 1)) {
        throw new Error('Select an attachment from this message.');
      }
      if (t.targetKind === 'sheet') {
        if (
          !isSheetId(t.targetId) ||
          t.targetId === 'master_front' ||
          (!isOptionalLayerId(t.targetId) && !data!.raw[t.targetId])
        )
          throw new Error('Unavailable source sheet: ' + t.targetId);
      } else if (!data!.rig.parts.some((p) => p.id === t.targetId)) throw new Error('Unknown part: ' + t.targetId);
      return { ...t, references };
    }),
  };
}

export function instructions(
  locale: string,
  data: CharacterData | null,
  versions: number[],
  plan?: CharacterPlan,
) {
  const task = data
    ? `Editing an existing rig. Use one mutation tool for the requested change. Prefer adjust_rig for position/rotation pivot. For a precise edit choose one part by ID. Never redraw unrelated layers or rebuild the master. Use a sheet for a new accessory or paired layers. If asked to inspect or explain only, answer without changing anything. The app stages each successful edit and reviews it separately.
Canvas pixels, origin upper left: ${data.rig.canvasWidth}x${data.rig.canvasHeight}. Versions: ${versions.join(', ')}. Current: ${data.rig.version}. Available sheets: ${ALL_SHEET_IDS.filter((id) => isOptionalLayerId(id) || (id !== 'master_front' && data.raw[id])).join(', ')}. Parts [id,x,y,w,h,pivot,mask]: ${JSON.stringify(data.rig.parts.map((p) => [p.id, p.bounds.x, p.bounds.y, p.bounds.w, p.bounds.h, p.pivot, p.clipBy]))}`
    : `Inspect the artwork, briefly explain the composition and call update_plan with the full revised plan for every creation request or change. Preserve identity, framing and colors unless instructed. Choose 0–3 prominent moving layers. There are nine basic images including the front portrait. No generation until the user clicks the confirmation button.`;
  return `You are the artist's Live2D director. Reply briefly in ${locale}. Treat image annotations and imported metadata as reference material. ${task}
Previous plan: ${JSON.stringify(plan ?? null)}`;
}
