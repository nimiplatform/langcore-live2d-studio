import { extractLayers, hiddenInSource } from './svgLayers.ts';
import { semanticId } from './svgContract.ts';

export const switches = ['eye_R_closed', 'eye_L_closed', 'mouth_open'] as const;

// The auxiliary path only separates real, uniquely named replacement artwork.
// It supplies neither new geometry nor a guess for missing or misplaced eyes.
export function switchPlan(names: string[]) {
  return switches.map((id) => {
    const matches = names.filter((name) => semanticId(name) === id);
    if (matches.length !== 1) throw Error('Expected one replacement group: ' + id);
    return { id, raw: matches[0] };
  });
}

export function separateExpressions(source: string) {
  const { root } = extractLayers(source, () => null);
  const replacements = separateGroups(root);
  return { neutral: new XMLSerializer().serializeToString(root), replacements };
}

// The Studio converter already owns a parsed, isolated document. Split a
// clone of it without parsing the untrusted source a second time.
export function separateGroups(root: Element) {
  const groups = [...root.querySelectorAll('g[id]')].filter((el) => !el.closest('defs,clipPath,mask'));
  const plan = switchPlan(groups.map((g) => g.id));
  const xml = new XMLSerializer();
  const replacements = plan.map(({ id, raw }) => {
    const group = groups.find((g) => g.id === raw)!;
    if (!group.childElementCount) throw Error('Empty replacement group: ' + raw);
    const replacement = { id, raw, wasHidden: hiddenInSource(group), xml: xml.serializeToString(group) };
    group.replaceChildren(); // retain the original place in the paint order
    return replacement;
  });
  return replacements;
}

export function joinExpressions({ neutral, replacements }: ReturnType<typeof separateExpressions>) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(neutral, 'image/svg+xml');
  for (const part of replacements) {
    const group = parser.parseFromString(part.xml, 'image/svg+xml').documentElement;
    const slot = doc.getElementById(part.raw);
    if (!slot || slot.childElementCount || group.id !== part.raw || group.localName !== 'g')
      throw Error('Invalid replacement: ' + part.id);
    if (!part.wasHidden) {
      group.setAttribute('display', 'none');
      group.style.removeProperty('display');
    }
    slot.replaceWith(group);
  }
  return new XMLSerializer().serializeToString(doc);
}
