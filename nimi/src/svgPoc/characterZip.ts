import { writeZip } from '../../../src/export/zipWriter.ts';
import type { Candidate } from '../forge/nonDestructiveMerge.ts';

export function characterZip({ data, textures, avatar }: Candidate) {
  if (!avatar) throw new Error('Missing PoC avatar');
  const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value, null, 2));
  return writeZip([
    { path: 'pack.json', data: json(data.pack) },
    { path: 'rig.json', data: json(data.rig) },
    { path: 'avatar.png', data: avatar },
    ...data.rig.parts.map((p) => ({ path: p.src.slice(2), data: textures.get(p.id)! })),
  ]);
}
