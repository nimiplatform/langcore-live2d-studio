import { encodePng } from '../forge/browserRigKit.ts';
import type { Box } from '../forge/rigParts.ts';
import type { Bytes } from '../forge/workspaceStore.ts';

export interface Paint {
  leaf: number;
  id: string;
  d?: string;
}

export interface Layer {
  id: string;
  zIndex: number;
  paint: Paint[];
}

// Only use on explicitly assigned, disjoint subpaths with absolute moves.
// Relative moves depend on the previous subpath and cannot be separated this way.
export function splitMoves(leaf: number, path: string, owners: readonly string[]): Paint[] {
  const moves = path.trim().split(/(?=M)/);
  if (path.includes('m') || moves.length !== owners.length || !moves.every((d) => d.startsWith('M'))) {
    throw new Error('Expected one absolute move per subpath assignment at leaf ' + leaf);
  }
  const parts: Paint[] = [];
  for (const [i, d] of moves.entries()) {
    const id = owners[i];
    const last = parts.at(-1);
    if (last?.id === id) last.d += d;
    else parts.push({ leaf, id, d });
  }
  return parts;
}

// A later return to the same semantic layer must not pull artwork through
// intervening paint. Give that run its own renderer-compatible suffix.
export function orderedLayers(paints: Paint[]): Layer[] {
  const layers: Layer[] = [];
  const counts = new Map<string, number>();
  for (const [zIndex, paint] of paints.entries()) {
    let last = layers.at(-1);
    if (last?.paint[0].id !== paint.id) {
      const n = (counts.get(paint.id) ?? 0) + 1;
      counts.set(paint.id, n);
      last = { id: n === 1 ? paint.id : paint.id + '_' + n, zIndex, paint: [] };
      layers.push(last);
    }
    last.paint.push(paint);
  }
  if (new Set(layers.map((l) => l.id)).size !== layers.length) throw new Error('Duplicate layer ID');
  return layers;
}

function leaves(svg: Element) {
  return [...svg.querySelectorAll('path,ellipse,circle,rect,line,polygon,polyline')].filter(
    (el) => !el.closest('defs,clipPath,mask,pattern,marker,symbol'),
  );
}

export type Assignment = (el: Element, leaf: number) => string | readonly string[] | null;

type HideProperty = 'display' | 'visibility' | 'opacity';

export function hiddenValue(name: HideProperty, raw: string) {
  const value = raw.trim().toLowerCase();
  if (name === 'opacity') return /^(?:0+(?:\.0*)?|\.0+)%?$/.test(value);
  if (name === 'visibility') return value === 'hidden' || value === 'collapse';
  return value === 'none';
}

function hiddenProperty(el: Element, name: HideProperty) {
  const value = (el as SVGElement).style.getPropertyValue(name) || el.getAttribute(name) || '';
  // Keep leaf shading and unrelated zero-opacity decorations untouched.
  return (name !== 'opacity' || el.localName === 'g') && hiddenValue(name, value);
}

const hideProperties: HideProperty[] = ['display', 'visibility', 'opacity'];

export function hiddenInSource(el: Element) {
  for (let node: Element | null = el; node; node = node.parentElement) {
    for (const name of hideProperties) if (hiddenProperty(node, name)) return true;
  }
  return false;
}

function revealAncestors(el: Element) {
  for (let node: Element | null = el; node; node = node.parentElement) {
    for (const name of hideProperties) {
      if (!hiddenProperty(node, name)) continue;
      node.removeAttribute(name);
      (node as SVGElement).style.removeProperty(name);
    }
  }
}

// Local static vector artwork only. The caller supplies the semantic mapping.
// Render as an isolated image, never insert an input document in the live DOM.
export function extractLayers(source: string, assign: Assignment) {
  if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(source)) throw Error('Unsupported SVG declarations.');
  const root = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement;
  if (
    root.localName !== 'svg' ||
    root.namespaceURI !== 'http://www.w3.org/2000/svg' ||
    root.querySelector(
      'parsererror,script,image,use,foreignObject,animate,animateTransform,animateMotion,set,feImage',
    )
  ) {
    throw new Error('Expected a self-contained static SVG with explicit geometry.');
  }
  for (const node of [root, ...root.querySelectorAll('*')]) {
    const css = node.localName === 'style' ? (node.textContent ?? '') : '';
    const external = /@import|url\(\s*['"]?(?!['"]?#)[^#\s'"]/i;
    if (
      external.test(css) ||
      [...node.attributes].some(
        (a) =>
          /^on/i.test(a.localName) ||
          (a.localName === 'href' && !a.value.trim().startsWith('#')) ||
          external.test(a.value),
      )
    )
      throw Error('SVG references must be static and local.');
  }
  const [x, y, width, height] = (root.getAttribute('viewBox') ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (x !== 0 || y !== 0 || ![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 2048)) {
    throw new Error('Expected a zero-origin logical SVG viewBox up to 2048 px per side.');
  }
  const skipped: number[] = [];
  const elements = leaves(root);
  const paints = elements.flatMap((el, leaf) => {
    const owner = assign(el, leaf);
    if (owner === null) {
      skipped.push(leaf);
      return [];
    }
    if (typeof owner === 'string') return [{ id: owner, leaf }];
    return splitMoves(leaf, el.getAttribute('d') ?? '', owner);
  });
  const layers = orderedLayers(paints);
  function isolate(layer: Layer, reveal = false) {
    const clone = root.cloneNode(true) as Element;
    const selected = new Map(layer.paint.map((p) => [p.leaf, p]));
    // Keep groups, transforms, CSS, clip paths and paint servers intact.
    for (const [i, node] of leaves(clone).entries()) {
      const paint = selected.get(i);
      if (!paint) node.remove();
      else {
        if (paint.d) node.setAttribute('d', paint.d);
        if (reveal) revealAncestors(node);
      }
    }
    return clone;
  }
  return { width, height, root, count: elements.length, skipped, layers, isolate };
}

export async function rasterize(svg: Element, width: number, height: number, scale: 1 | 2) {
  const ctx = canvas2d(width * scale, height * scale);
  const doc = svg.cloneNode(true) as Element;
  doc.setAttribute('width', String(width * scale));
  doc.setAttribute('height', String(height * scale));
  const url = URL.createObjectURL(
    new Blob([new XMLSerializer().serializeToString(doc)], { type: 'image/svg+xml' }),
  );
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    ctx.drawImage(image, 0, 0);
    return ctx;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function canvas2d(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas unavailable.');
  return ctx;
}

export function alphaBounds2x(ctx: CanvasRenderingContext2D): Box | undefined {
  const { width, height } = ctx.canvas;
  const { data } = ctx.getImageData(0, 0, width, height);
  let x0 = width,
    y0 = height,
    x1 = -1,
    y1 = -1;
  for (let i = 3; i < data.length; i += 4) {
    if (!data[i]) continue;
    const x = (i >> 2) % width,
      y = Math.floor((i >> 2) / width);
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  if (x1 < 0) return undefined;
  return { x: x0 / 2, y: y0 / 2, w: (x1 + 1 - x0) / 2, h: (y1 + 1 - y0) / 2 };
}

export async function crop2x(
  ctx: CanvasRenderingContext2D,
  tight = alphaBounds2x(ctx),
): Promise<{ bounds: Box; png: Bytes }> {
  if (!tight) throw new Error('Empty vector layer.');
  const { width, height } = ctx.canvas;
  // Align the crop outwards to whole rig units and leave a transparent edge for GL filtering.
  const x = Math.max(0, Math.floor(tight.x) - 1),
    y = Math.max(0, Math.floor(tight.y) - 1);
  const w = Math.min(width / 2, Math.ceil(tight.x + tight.w) + 1) - x;
  const h = Math.min(height / 2, Math.ceil(tight.y + tight.h) + 1) - y;
  return { bounds: { x, y, w, h }, png: await encodePng(ctx.getImageData(x * 2, y * 2, w * 2, h * 2)) };
}
