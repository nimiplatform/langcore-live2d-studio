import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { exportCharacterZip, importCharacterZip } from '../src/characterArchive.ts';
import { readFileSync } from 'node:fs';

const copy = { name:'Portrait', studioTitle:'Portrait', tagline:'Layered portrait', featureHint:'Turn the head', keywords:'portrait' };
const pack = {schema:1, id:'fixture', order:0, accent:'#006666', assetBase:'.', rig:'rig.json', avatar:{candidates:['./avatar.png']},
  render:{bangsShadow:{alpha:0.1,offsetY:2}}, i18n:{ en:copy,'zh-CN':copy }};
const rig = {schema:2, modelName:'Portrait', canvasWidth:16, canvasHeight:16, headPivot:[8,7], neckPivot:[8,9],
  eyeLCenter:[10,5],eyeRCenter:[6,5],mouthCenter:[8,7],parts:[{id:'face_base',src:'./parts/face_base.png',group:'head',
    zIndex:1,pivot:[8,5],meshCols:2,meshRows:2,bounds:{x:0,y:0,w:16,h:16}}]};
const png = new Uint8Array(readFileSync(new URL('../../assets/app-icon.png',import.meta.url)));
test('ZIP carries upstream schema manifests, relative part paths and the original PNG bytes', async () => {
  const archive = await exportCharacterZip({signal:new AbortController().signal,
    readJson:async path=>path.endsWith('pack.json')?pack:path.endsWith('rig.json')?rig:null,readAsset:async()=>png}, 'fixture');
  const files=unzipSync(new Uint8Array(await archive.arrayBuffer()));
  assert.deepEqual(Object.keys(files).sort(), ['avatar.png','pack.json','parts/face_base.png','rig.json']);
  assert.deepEqual(files['parts/face_base.png'],png);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(files['rig.json'])),rig);
});
test('rejects an external part URL before writing any imported files', async () => {
  const invalid=structuredClone(rig);
  invalid.parts[0].src='https://example.org/part.png';
  const encoder=new TextEncoder();
  const data=zipSync({'pack.json':encoder.encode(JSON.stringify(pack)),'rig.json':encoder.encode(JSON.stringify(invalid))});
  let writes=0;
  await assert.rejects(importCharacterZip({writeJson:async()=>{writes++},writeAsset:async()=>{writes++}}, new File([data],'demo.zip')),/part path/);
  assert.equal(writes,0);
});
