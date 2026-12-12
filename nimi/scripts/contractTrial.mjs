// Local post-processing only. The input is an SVG already exported by Nimi Lab.
import { build } from 'vite';
import { verifyPsd } from './verifyPsd.mjs';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { optionalPaint } from '../src/svgPoc/svgContract.ts';

const [file, out, label] = process.argv.slice(2);
const test = file === '--self-test';
const traitArg = process.argv.find((a) => a.startsWith('--traits='));
const traits = traitArg ? JSON.parse(await readFile(traitArg.slice(9), 'utf8')) : {};
if (
  !traits ||
  typeof traits !== 'object' ||
  Array.isArray(traits) ||
  Object.keys(traits).some((k) => !['bottom', 'absent', 'cover'].includes(k)) ||
  ('bottom' in traits && !['pants', 'skirt', 'other'].includes(traits.bottom)) ||
  ('cover' in traits && !['visible', 'scarf', 'high-collar'].includes(traits.cover)) ||
  ('absent' in traits &&
    (!Array.isArray(traits.absent) || traits.absent.some((k) => !optionalPaint.includes(k))))
)
  throw Error(
    'Invalid reference traits. Only observable garment tags and absent optional group names are allowed.',
  );
if (!test && (!out || !/^[a-zA-Z0-9_-]+$/.test(label ?? ''))) {
  throw Error('Use node scripts/contractTrial.mjs <file.svg|control.zip> <output> <label> [--video]');
}
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const built = await build({
  configFile: false,
  logLevel: 'error',
  publicDir: false,
  build: {
    target: 'es2022',
    minify: false,
    write: false,
    lib: { entry: 'scripts/contractBrowser.mjs', formats: ['iife'], name: 'SvgTrial' },
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
const script = [built]
  .flat()
  .flatMap((r) => r.output)
  .find((o) => o.isEntry).code;
const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-background-networking'] });
let video;
try {
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' });
  const blocked = [];
  page.on('request', (req) => {
    if (/^https?:/.test(req.url())) blocked.push(new URL(req.url()).origin);
  });
  page.on('console', (msg) => {
    if (msg.type() !== 'warning') console.log(msg.text().slice(0, 240));
  });
  await page.setContent('<input type="file">');
  await page.addScriptTag({ content: script });
  if (test) {
    console.log(await page.evaluate(() => window.SvgTrial.selfTest()));
  } else {
    for (const dir of ['qa', 'static', 'motion', 'export']) await mkdir(join(out, dir), { recursive: true });
    await page.exposeFunction('saveFile', async (name, content) => {
      if (!/^(qa|static|motion|export)\/[\w.-]+\.(png|zip|json|svg)$/.test(name))
        throw Error('Unexpected output name');
      await writeFile(join(out, name), Buffer.from(content, 'base64'));
    });
    if (process.argv.includes('--video')) {
      await page.exposeFunction('saveFrame', async (data) => {
        if (!video)
          video = spawn(
            'ffmpeg',
            [
              '-loglevel',
              'error',
              '-y',
              '-f',
              'image2pipe',
              '-framerate',
              '30',
              '-i',
              '-',
              '-vcodec',
              'libx264',
              '-crf',
              '16',
              '-pix_fmt',
              'yuv420p',
              '-movflags',
              '+faststart',
              join(out, 'motion', 'live.mp4'),
            ],
            { stdio: ['pipe', 'ignore', 'inherit'] },
          );
        if (!video.stdin.write(Buffer.from(data, 'base64'))) await once(video.stdin, 'drain');
      });
    }
    await page.locator('input').setInputFiles(file);
    const meta = {
      label,
      chrome: browser.version(),
      sourceSha256: createHash('sha256')
        .update(await readFile(file))
        .digest('hex'),
      blocked,
    };
    try {
      const result = await page.evaluate(
        ([label, separate, traits, gazeOnly, collarOnly, studio]) => {
          const file = document.querySelector('input').files[0];
          if (studio) return window.SvgTrial.studio(file, label, traits);
          if (collarOnly) return window.SvgTrial.collar(file);
          return gazeOnly ? window.SvgTrial.gaze(file) : window.SvgTrial.run(file, label, separate, traits);
        },
        [
          label,
          process.argv.includes('--separate'),
          traits,
          process.argv.includes('--gaze'),
          process.argv.includes('--collar'),
          process.argv.includes('--studio'),
        ],
      );
      await writeFile(join(out, 'summary.json'), JSON.stringify({ ...meta, ...result }, null, 2) + '\n');
      if (result.rendered && !result.control) verifyPsd(out);
      console.log(JSON.stringify(result));
    } catch (e) {
      await writeFile(join(out, 'failure.json'), JSON.stringify({ ...meta, error: e.message }, null, 2));
      throw e;
    }
    if (blocked.length) throw Error('Unexpected network request');
  }
} finally {
  if (video) {
    video.stdin.end();
    const [code] = await once(video, 'close');
    if (code) process.exitCode = code;
  }
  await browser.close();
}
