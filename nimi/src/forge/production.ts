import { parseCharacterPack } from '../../../src/characters/parsePack.ts';
import { parseRigManifest } from '../../../src/characters/parseRig.ts';
import type { NimiStudioAdapter } from '../adapterTypes.ts';
import {
  decodePng,
  encodePng,
  HEIGHT,
  inspectRawPngAlpha,
  matteLayer,
  normalizeCanvas,
  pngDimensions,
  WIDTH,
  type AlphaOptions,
} from './browserRigKit.ts';
import { denoiseAndTrim, resampleRaster } from './imageNormalize.ts';
import { isOptionalLayerId, LAYER_SPECS, type DerivedSheetId, type SheetId } from './layerCatalog.ts';
import { locateLandmarks } from './landmarkLocator.ts';
import {
  assembleRig,
  cutSheets,
  prepareDerivedSheet,
  type AlignmentReports,
  type SheetAlignmentReport,
} from './rigAssembler.ts';
import { repairNeck } from './neckRepair.ts';
import { neckCover } from './seamQa.ts';
import { anchorsOf, checkRecut } from './rigEditor.ts';
import { mergeParts, portableCharacter, sheetFor, type Candidate } from './nonDestructiveMerge.ts';
import type { Bytes, CharacterData, SourceMap, Workspace } from './workspaceStore.ts';
import type { Anchors, Raster } from './types.ts';

const browser = { decodePng, encodePng, normalizeCanvas, locateLandmarks };

export class Production {
  readonly adapter: NimiStudioAdapter;
  readonly io: typeof browser;
  constructor(adapter: NimiStudioAdapter, io = browser) {
    this.adapter = adapter;
    this.io = io;
  }

  async svg(path: string, workspace: Workspace, traits: import('./svgPlan.ts').SvgTraits) {
    const { prepareSvg } = await import('./svgProduction.ts');
    return prepareSvg(await this.adapter.readAsset(path), workspace, traits);
  }

  async sheet(
    id: SheetId,
    path: string,
    anchors?: Anchors,
    master?: Raster,
  ): Promise<{ image: Raster; alignmentReport?: SheetAlignmentReport }> {
    const bytes = await this.adapter.readAsset(path);
    const { width, height } = pngDimensions(bytes);
    const input = await inspectRawPngAlpha(
      bytes,
      inspectionOptions(id, width, height, anchors),
      this.io.decodePng,
    );
    const image = this.io.normalizeCanvas(matteLayer(input).image);
    return id === 'master_front' ? { image } : prepareDerivedSheet(id, image, anchors!, master);
  }

  async first(
    w: Workspace,
    raw: SourceMap,
    sheets: Partial<Record<SheetId, Raster>>,
    anchors: Anchors,
    alignment: AlignmentReports,
  ): Promise<Candidate> {
    const built = assembleRig(
      w.id,
      w.name,
      sheets.master_front!,
      sheets,
      anchors,
      Object.keys(sheets).filter(isOptionalLayerId),
      !!neckCover(w.plan),
    );
    const pack = parseCharacterPack(built.pack, 'pack.json');
    const data = portableCharacter(pack, parseRigManifest(built.rig, pack.id), w.id);
    data.raw = raw;
    data.diagnostics = { alignment, parts: built.partDiagnostics };
    if (w.plan) data.plan = w.plan;
    const textures = new Map<string, Bytes>();
    for (const part of built.parts) {
      textures.set(part.id, await this.io.encodePng(part.image));
      const source = sheetFor(part.id);
      if (source) data.partSources[part.id] = source;
    }
    if (built.partDiagnostics.mouth_closed.warning) data.partSources.mouth_closed = 'expr_alt';
    return { data, textures, avatar: await this.io.encodePng(sheets.master_front!) };
  }

  async replacePart(candidate: Candidate, id: string, bytes: Bytes, generated: boolean) {
    const { data } = candidate;
    const part = data.rig.parts.find((p) => p.id === id);
    if (!part) throw new Error('Unknown part: ' + id);
    const image = await this.io.decodePng(bytes);
    // A user-supplied cutout fills the existing rectangle. Generated art is on the full canvas.
    if (generated || (image.width === data.rig.canvasWidth && image.height === data.rig.canvasHeight)) {
      const { canvasWidth, canvasHeight } = data.rig;
      const full =
        image.width === canvasWidth && image.height === canvasHeight
          ? image
          : resampleRaster(image, canvasWidth, canvasHeight);
      if (generated && !full.data.some((v, i) => i % 4 === 3 && !v))
        throw new Error('Expected a transparent part.');
      const { patch } = denoiseAndTrim({ image: full, x: 0, y: 0 }, id);
      const bounds = { x: patch.x, y: patch.y, w: patch.image.width, h: patch.image.height };
      candidate.data = mergeParts(data, [{ ...part, bounds }]);
      candidate.textures.set(id, await this.io.encodePng(patch.image));
    } else {
      if (!image.data.some((v, i) => i % 4 === 3 && v > 0)) throw new Error('Empty texture.');
      candidate.data = mergeParts(data, [part]);
      candidate.textures.set(id, bytes);
    }
    if (data.diagnostics) {
      const { [id]: removed, ...parts } = data.diagnostics.parts;
      const alignment = { ...data.diagnostics.alignment };
      const source = data.partSources[id];
      if (source && source !== 'master_front' && !Object.values(candidate.data.partSources).includes(source))
        delete alignment[source];
      candidate.data.diagnostics = { alignment, parts };
    }
  }

  // Reuse the original garment boundaries only for layers still sourced
  // from these sheets. Reference layers must not become edits themselves.
  private async clothing(data: CharacterData, anchors: Anchors) {
    const layers: Partial<Record<DerivedSheetId, Raster>> = {};
    for (const id of ['arms', 'opt_skirt_pleated'] as const) {
      const path = data.raw[id];
      if (path && LAYER_SPECS[id].outputParts.every((p) => data.partSources[p] === id)) {
        layers[id] = (await this.sheet(id, path, anchors)).image;
      }
    }
    return layers;
  }

  async recut(candidate: Candidate, anchors: Anchors) {
    const { data } = candidate;
    checkRecut(data, anchors);
    const { image: master } = await this.sheet('master_front', data.raw.master_front!);
    const alignment = { ...data.diagnostics?.alignment };
    const cuts: Partial<Record<DerivedSheetId, Raster>> = {};
    for (const id of ['expr_open', 'expr_alt', 'body_inner', 'face_base'] as const) {
      const prepared = await this.sheet(id, data.raw[id]!, anchors, master);
      cuts[id] = prepared.image;
      alignment[id] = prepared.alignmentReport;
    }
    const result = cutSheets(
      cuts,
      anchors,
      [],
      master,
      true,
      await this.clothing(data, anchors),
      neckCover(data.plan, data.rig.parts) ? 'covered' : 'extend',
    );
    const changed = result.metas.filter((p) => data.partSources[p.id]);
    const merged = mergeParts(data, changed);
    merged.partSources = data.partSources;
    merged.diagnostics = { alignment, parts: { ...data.diagnostics?.parts } };
    for (const p of changed) merged.diagnostics.parts[p.id] = result.partDiagnostics[p.id];
    merged.rig = { ...merged.rig, ...anchors };
    for (const part of result.parts) {
      if (data.partSources[part.id]) candidate.textures.set(part.id, await this.io.encodePng(part.image));
    }
    candidate.data = merged;
  }

  private async texture({ data, textures }: Candidate, id: string) {
    const part = data.rig.parts.find((p) => p.id === id);
    if (!part) throw new Error('Missing reference part: ' + id);
    const bytes = textures.get(id) ?? (await this.adapter.readAsset(data.assets[id]));
    return { image: await this.io.decodePng(bytes), bounds: part.bounds };
  }

  private async reference(candidate: Candidate, id: string): Promise<Raster> {
    const { image, bounds } = await this.texture(candidate, id);
    const canvas = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
    const cut = resampleRaster(image, Math.round(bounds.w), Math.round(bounds.h));
    const x = Math.round(bounds.x),
      y = Math.round(bounds.y);
    const start = Math.max(0, -x),
      end = Math.min(cut.width, WIDTH - x);
    for (let v = Math.max(0, -y); v < Math.min(cut.height, HEIGHT - y); v++) {
      canvas.set(
        cut.data.subarray(4 * (v * cut.width + start), 4 * (v * cut.width + end)),
        4 * ((y + v) * WIDTH + x + start),
      );
    }
    return { width: WIDTH, height: HEIGHT, data: canvas };
  }

  async replaceSheet(candidate: Candidate, id: DerivedSheetId, path: string) {
    const { data } = candidate;
    const anchors = anchorsOf(data.rig);
    const master = data.raw.master_front
      ? (await this.sheet('master_front', data.raw.master_front)).image
      : undefined;
    const prepared = await this.sheet(id, path, anchors, master);
    const sheets: Partial<Record<DerivedSheetId, Raster>> = { [id]: prepared.image };
    const dependency =
      id === 'body_inner' ? 'face_base' : id === 'face_base' || id === 'opt_ribbons' ? 'body_inner' : null;
    // A face cut needs no regenerated torso or neck shadow. Inspect the actual
    // adjacent texture after merging, including edits made earlier in this batch.
    if (dependency && id !== 'face_base') sheets[dependency] = await this.reference(candidate, dependency);
    const cover = neckCover(data.plan, data.rig.parts);
    const cuts = cutSheets(
      sheets,
      anchors,
      isOptionalLayerId(id) ? [id] : [],
      id === 'expr_alt' && data.partSources.mouth_closed === 'expr_alt' ? master : undefined,
      false,
      id === 'body_inner' ? await this.clothing(data, anchors) : undefined,
      cover ? 'covered' : 'preserve',
    );
    const changed = cuts.metas.filter(
      (p) => p.id !== dependency && (p.id !== 'neck_shadow' || data.partSources.neck_shadow === id),
    );
    if (!changed.length) throw new Error('No visible parts: ' + id);
    const merged = mergeParts(data, changed, id);
    merged.raw = { ...data.raw, [id]: path };
    merged.diagnostics = {
      alignment: { ...data.diagnostics?.alignment, [id]: prepared.alignmentReport },
      parts: { ...data.diagnostics?.parts },
    };
    const textures = new Map(candidate.textures);
    for (const p of changed) {
      const { image } = cuts.parts.find((part) => part.id === p.id)!;
      textures.set(p.id, await this.io.encodePng(image));
      merged.diagnostics.parts[p.id] = cuts.partDiagnostics[p.id];
    }

    if (id === 'face_base' || id === 'body_inner') {
      const next = { ...candidate, data: merged, textures };
      const { patch, report } = repairNeck(
        await this.texture(next, 'face_base'),
        await this.texture(next, 'body_inner'),
        merged.rig,
        merged.partSources.body_inner === 'body_inner',
        cover,
      );
      merged.diagnostics.neckRepair = report;
      if (patch) {
        // Keep authored pivot, mesh, z-order and source (including an absent source).
        merged.rig = {
          ...merged.rig,
          parts: merged.rig.parts.map((p) => (p.id === 'body_inner' ? { ...p, bounds: patch.bounds } : p)),
        };
        textures.set('body_inner', await this.io.encodePng(patch.image));
      }
    }
    candidate.textures = textures;
    candidate.data = merged;
    return prepared.alignmentReport;
  }
}
function inspectionOptions(sheet: SheetId, width: number, height: number, anchors?: Anchors): AlphaOptions {
  const spec = LAYER_SPECS[sheet];
  if (spec.regionClass !== 'expr') return { regionClass: spec.regionClass };
  if (!anchors) throw new Error('Expression layers require master landmarks.');
  const [left, right] = [anchors.eyeRCenter, anchors.eyeLCenter].sort((a, b) => a[0] - b[0]);
  const span = Math.hypot(left[0] - right[0], left[1] - right[1]);
  const scale = Math.min(WIDTH / width, HEIGHT / height);
  const x = left[0] - 1.15 * span;
  const y = Math.min(left[1], right[1]) - 0.85 * span;
  return {
    regionClass: 'expr',
    targetRoiNorm: {
      x: (x - (WIDTH - width * scale) / 2) / (width * scale),
      y: (y - (HEIGHT - height * scale) / 2) / (height * scale),
      w: (right[0] + 1.15 * span - x) / (width * scale),
      h: (anchors.mouthCenter[1] + 0.48 * span - y) / (height * scale),
    },
  };
}
