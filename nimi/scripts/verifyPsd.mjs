// Independent binary and pixel checks. No PSD exporter code is used here.
import { PNG } from 'pngjs';
import { unzipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

export function verifyPsd(
  dir,
  characterZip = 'character.zip',
  cubismZip = 'cubism.zip',
  psdName = 'character.psd',
) {
  const read = (f) => readFileSync(join(dir, f));
  const output = (f, v) => writeFileSync(join(dir, f), JSON.stringify(v, null, 2) + '\n');
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const json = (bytes) => JSON.parse(new TextDecoder().decode(bytes));
  const png = (bytes) => PNG.sync.read(Buffer.from(bytes));
  const studio = unzipSync(read(join('export', characterZip)));
  const cubism = unzipSync(read(join('export', cubismZip)));
  const rig = json(studio['rig.json']),
    table = json(cubism['parts.json']);
  const psd = Buffer.from(cubism[table.psd]);

  if (existsSync(join(dir, 'studio/reexport.zip'))) {
    const reloaded = unzipSync(read('studio/reexport.zip'));
    assert.deepEqual(Object.keys(reloaded).sort(), Object.keys(studio).sort());
    assert.deepEqual(json(reloaded['rig.json']), rig);
    const source = json(studio['pack.json']),
      reopened = json(reloaded['pack.json']);
    assert.notEqual(source.id, reopened.id);
    assert.deepEqual({ ...source, id: reopened.id }, reopened);
    const textures = {};
    for (const name of Object.keys(studio).filter((k) => k.endsWith('.png'))) {
      textures[name] = hash(studio[name]);
      assert.equal(hash(reloaded[name]), textures[name]);
    }
    output('studio/roundtrip.json', {
      packChangedKeys: ['id'],
      newId: true,
      sameRig: true,
      partCount: rig.parts.length,
      textures,
    });
  }
  assert.equal(psd.toString('ascii', 0, 4), '8BPS');
  assert.equal(psd.readUInt16BE(4), 1);
  assert.equal(psd.readUInt16BE(12), 4);
  assert.equal(psd.readUInt16BE(22), 8);
  assert.equal(psd.readUInt16BE(24), 3);
  const canvas = { width: psd.readUInt32BE(18), height: psd.readUInt32BE(14) };
  assert.deepEqual(canvas, { width: 1728, height: 2304 });
  assert.deepEqual(canvas, table.canvas);
  assert.equal(table.scale, 2);
  assert.deepEqual([rig.canvasWidth, rig.canvasHeight], [864, 1152]);
  for (const [key, pair] of Object.entries(table.anchors))
    assert.deepEqual(
      pair,
      rig[key].map((v) => Math.round(20 * v) / 10),
    );
  let pos = 26;
  const u16 = () => psd.readUInt16BE((pos += 2) - 2);
  const u32 = () => psd.readUInt32BE((pos += 4) - 4);
  const int32 = () => psd.readInt32BE((pos += 4) - 4);
  function skipBlock() {
    const n = u32();
    pos += n;
  }
  skipBlock(); // color mode data
  skipBlock(); // image resources
  const maskEnd = u32() + pos,
    infoEnd = u32() + pos;
  assert.ok(infoEnd < maskEnd && maskEnd < psd.length);
  const count = Math.abs(psd.readInt16BE(pos));
  pos += 2;
  assert.equal(count, rig.parts.length);
  assert.equal(count, table.parts.length);
  const layers = [];
  for (let i = 0; i < count; i++) {
    const y = int32(),
      x = int32(),
      h = int32() - y,
      w = int32() - x;
    const channels = Array.from({ length: u16() }, () => ({ id: u16(), size: u32() }));
    assert.deepEqual(
      channels.map((c) => c.id),
      [65535, 0, 1, 2],
    );
    assert.equal(psd.toString('ascii', pos, pos + 8), '8BIMnorm');
    pos += 12;
    const end = u32() + pos;
    skipBlock();
    skipBlock();
    const name = psd.toString('ascii', pos + 1, pos + 1 + psd[pos]);
    pos = end;
    const meta = rig.parts[i],
      exported = table.parts[i];
    const bounds = { x, y, w, h };
    assert.equal(name, meta.id);
    assert.equal(name, exported.id);
    assert.equal(i, exported.order);
    assert.ok(!i || meta.zIndex > rig.parts[i - 1].zIndex);
    assert.deepEqual(bounds, exported.bounds);
    for (const k of ['x', 'y', 'w', 'h']) assert.equal(bounds[k], meta.bounds[k] * 2);
    assert.deepEqual(
      exported.pivot,
      meta.pivot.map((v) => v * 2),
    );
    assert.equal(exported.clipBy, meta.clipBy ?? null);
    layers.push({
      name,
      bounds,
      channels,
      zIndex: meta.zIndex,
      pivot: exported.pivot,
      clipBy: exported.clipBy,
    });
  }
  assert.equal(new Set(layers.map((l) => l.name)).size, count);
  for (const layer of layers) {
    const { w, h } = layer.bounds;
    const raw = Buffer.alloc(w * h * 4);
    for (const { id, size } of layer.channels) {
      const end = pos + size;
      assert.equal(u16(), 1);
      const rowSizes = Array.from({ length: h }, u16);
      const channel = id === 65535 ? 3 : id;
      for (const [y, n] of rowSizes.entries()) {
        const last = pos + n;
        let x = 0;
        while (pos < last) {
          const control = psd.readInt8(pos++);
          if (control === -128) continue;
          const len = Math.abs(control) + 1;
          const value = control < 0 ? psd[pos++] : 0;
          for (let j = 0; j < len; j++) raw[4 * (y * w + x++) + channel] = control < 0 ? value : psd[pos++];
        }
        assert.equal(x, w);
        assert.equal(pos, last);
      }
      assert.equal(pos, end);
    }
    const original = png(studio['parts/' + layer.name + '.png']);
    assert.deepEqual([original.width, original.height], [w, h]);
    layer.rgbaSha256 = hash(raw);
    layer.matches = layer.rgbaSha256 === hash(original.data);
    assert.ok(layer.matches, 'Pixel mismatch ' + layer.name);
  }
  assert.ok(pos === infoEnd || pos === infoEnd - 1);
  const desktop = join(dir, 'studio/studio-cubism.zip');
  const desktopPsd = existsSync(desktop)
    ? Object.entries(unzipSync(readFileSync(desktop))).find(([k]) => k.endsWith('.psd'))[1]
    : null;
  if (desktopPsd) assert.equal(hash(desktopPsd), hash(psd));
  writeFileSync(join(dir, 'export', psdName), psd);
  output('export/parts.json', table);
  output('export/psd-check.json', {
    canvas,
    scale: table.scale,
    count,
    matchingRGBA: layers.filter((l) => l.matches).length,
    masks: layers.filter((l) => l.clipBy).length,
    anchors: table.anchors,
    psdSha256: hash(psd),
    desktopPsdSha256: desktopPsd && hash(desktopPsd),
    layers,
  });
  console.log('Binary PSD verified:', canvas, count, 'identical RGBA layers. SHA-256', hash(psd));

  return rig;
}
