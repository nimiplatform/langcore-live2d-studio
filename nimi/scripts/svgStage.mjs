import { unzipSync } from 'fflate';
import { exportCubismPackage } from '../../src/export/cubismExport.ts';
import { Live2DPhysicsEngine } from '../../src/engine/physics.ts';
import { createDefaultParams } from '../../src/types/live2d.ts';
import { parseCharacterPack } from '../../src/characters/parsePack.ts';
import { parseRigManifest } from '../../src/characters/parseRig.ts';
import { portableCharacter } from '../src/forge/nonDestructiveMerge.ts';
import { canvas2d } from '../src/svgPoc/svgLayers.ts';
import { withStage, SEAM_POSES } from '../src/forge/stageQaRenderer.ts';

const bytes = async (file) => new Uint8Array(await file.arrayBuffer());
export const noStorage = {
  async readAsset(path) {
    throw Error('Unexpected missing candidate texture: ' + path);
  },
};
export async function save(name, value) {
  const blob =
    value instanceof HTMLCanvasElement
      ? await new Promise((resolve) => value.toBlob(resolve))
      : new Blob([value]);
  const reader = new FileReader();
  const url = await new Promise((resolve, reject) => {
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
  await window.saveFile(name, url.split(',')[1]);
}
export const json = (file, value) => save(file, JSON.stringify(value, null, 2));
export function check(condition, message) {
  if (!condition) throw Error(message);
}

export async function readArchive(file) {
  const archive = unzipSync(await bytes(file));
  const read = (path) => JSON.parse(new TextDecoder().decode(archive[path]));
  const pack = parseCharacterPack(read('pack.json'), 'pack.json');
  const rig = parseRigManifest(read('rig.json'), pack.id);
  const data = portableCharacter(pack, rig, pack.id);
  const textures = new Map(rig.parts.map((p) => [p.id, archive[p.src.slice(2)]]));
  return { data, textures, avatar: archive['avatar.png'] };
}

const motion = {
  neutral: {},
  left: { ParamAngleX: -30 },
  right: { ParamAngleX: 30 },
  up: { ParamAngleY: 30 },
  down: { ParamAngleY: -30 },
  armsLeft: SEAM_POSES[5].overrides,
  armsRight: SEAM_POSES[6].overrides,
  closed: { ParamEyeLOpen: 0, ParamEyeROpen: 0 },
  gazeLeft: { ParamEyeBallX: -1, ParamEyeBallY: 0.55 },
  gazeRight: { ParamEyeBallX: 1, ParamEyeBallY: -0.6 },
  mouth: { ParamMouthOpenY: 1 },
  wink: { ParamEyeLOpen: 0, ParamEyeROpen: 1 },
};

function physicsSamples() {
  const physics = new Live2DPhysicsEngine();
  const config = {
    enabled: true,
    hairStiffness: 1,
    hairDamping: 0.72,
    eyeJellyIntensity: 1.15,
    clothIntensity: 1.15,
    earBounce: 1.1,
    bustIntensity: 1,
    bustSoftness: 1,
    breathEnabled: true,
    breathSpeed: 1,
    breathAmp: 1,
    autoBlink: false,
    blinkInterval: 3.4,
    ledPulse: true,
  };
  return Array.from({ length: 240 }, (_, i) => {
    const t = i / 60;
    const input = {
      ...createDefaultParams(),
      ParamAngleX: 30 * Math.sin(t * Math.PI),
      ParamAngleY: 15 * Math.sin((t * Math.PI) / 2),
      ParamBodyAngleX: 10 * Math.sin(3 * t),
      ParamBodyAngleZ: 6 * Math.sin(4 * t),
      ParamArmL: 0.7 * Math.sin(3 * t),
      ParamArmR: 0.7 * Math.cos(3 * t),
      ParamEyeBallX: Math.sin(4 * t),
      ParamMouthOpenY: Math.max(0, Math.sin(7 * t)),
      ParamEyeLOpen: Math.min(1, Math.abs(t - 1) * 8),
      ParamEyeROpen: Math.min(1, Math.abs(t - 1) * 8),
    };
    return { ...physics.update(1 / 60, input, config, false) };
  });
}

export async function animate(candidate, zipPath) {
  return withStage(noStorage, candidate.data, candidate.textures, async (stage) => {
    for (const [label, pose] of Object.entries(motion)) {
      stage.draw(pose);
      await save('motion/' + label + '.png', stage.canvas);
    }
    const samples = physicsSamples();
    if (window.saveFrame) {
      const frame = canvas2d(864, 1152);
      for (let i = 0; i < samples.length; i += 2) {
        stage.draw(samples[i], 0.92);
        frame.fillStyle = '#eef1fa';
        frame.fillRect(0, 0, 864, 1152);
        frame.drawImage(stage.canvas, 0, 0);
        await window.saveFrame(frame.canvas.toDataURL().split(',')[1]);
      }
    }
    const sways = samples.map((s) => s.ParamSkirtSway);
    const lo = sways.indexOf(Math.min(...sways)),
      hi = sways.indexOf(Math.max(...sways));
    for (const [id, i] of [
      ['skirtMin', lo],
      ['skirtMax', hi],
    ]) {
      stage.draw(samples[i]);
      await save('motion/' + id + '.png', stage.canvas);
    }
    await json('motion/parameters.json', {
      motion,
      engine: 'Live2DPhysicsEngine',
      hz: 60,
      lo,
      hi,
      sways,
      minFrame: samples[lo],
      maxFrame: samples[hi],
    });
    const result = await exportCubismPackage({
      manifest: stage.manifest,
      characterName: candidate.data.rig.modelName,
      locale: 'en',
    });
    await save(zipPath, result.blob);
    console.log('Cubism PSD layers', result.layerCount);
  });
}

// A zero leak with no visible pixels is inconclusive. Test both eyes at
// neutral and at both gaze captures in addition to the diagonal stress test.
export async function clipChecks(candidate, gazeSweep = false) {
  const { data, textures } = candidate;
  const results = [];
  await withStage(noStorage, data, textures, async (stage) => {
    const gl = stage.canvas.getContext('webgl2');
    const checks = gazeSweep
      ? ['neutral', 'gazeLeft', 'gazeRight'].flatMap((key) =>
          ['eye_R_sclera', 'eye_L_sclera'].map((id) => [id, motion[key], key]),
        )
      : [
          ['eye_R_sclera', { ParamEyeBallX: 1, ParamEyeBallY: -1 }],
          ['eye_L_sclera', { ParamEyeBallX: -1, ParamEyeBallY: -1 }],
          ['mouth_cavity', { ParamMouthOpenY: 1 }],
        ];
    for (const [mask, pose, frame] of checks) {
      const children = data.rig.parts.filter((p) => p.clipBy === mask).map((p) => p.id);
      function draw(ids) {
        stage.renderer.updatePartState(
          Object.fromEntries(
            data.rig.parts.map((p) => [p.id, { visible: ids.includes(p.id), opacity: p.opacity }]),
          ),
        );
        stage.draw(pose);
        const rgba = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
        gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
        return rgba;
      }
      const base = draw([mask]);
      function probe(ids) {
        const hidden = draw(ids),
          clipped = draw([mask, ...ids]);
        let noMask = 0,
          outside = 0,
          inside = 0;
        for (let i = 0; i < base.length; i += 4) {
          if (hidden[i + 3]) noMask++;
          if (clipped[i] === base[i] && clipped[i + 1] === base[i + 1] && clipped[i + 2] === base[i + 2])
            continue;
          if (base[i + 3]) inside++;
          else outside++;
        }
        return {
          changedInside: inside,
          changedOutside: outside,
          visibleWithoutMask: noMask,
        };
      }
      const perChild = children.map((id) => ({ id, ...probe([id]) }));
      results.push({ mask, pose, ...(frame ? { frame } : {}), children, perChild, ...probe(children) });
      await save('qa/clip-' + mask + (frame ? '-' + frame : '') + '.png', stage.canvas);
    }
  });
  await json(gazeSweep ? 'qa/gaze.json' : 'qa/stencil.json', results);
  return results;
}
