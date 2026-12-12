// Offline CLI. Run from nimi/ with a locally installed Playwright library.
import { build } from 'vite';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SUNBURST_SHA256 } from '../src/svgPoc/sunburst.ts';

const [input, jpeg, output] = process.argv.slice(2);
if (!output) throw Error('Usage: node scripts/phase1.mjs <sunburst input dir> <complex jpg> <output dir>');
const files = ['sunburst-vector.svg', 'sunburst-vector-full.png', 'sunburst-v2.zip', 'sunburst-v4.zip']
  .map((file) => resolve(input, file))
  .concat(resolve(jpeg));
const digests = await Promise.all(
  files.map(async (path) =>
    createHash('sha256')
      .update(await readFile(path))
      .digest('hex'),
  ),
);
if (digests[0] !== SUNBURST_SHA256) throw Error('The hand-authored Sunburst map requires its original SVG.');
if (digests[4] !== '23a1f8ad517ead95b5c8f52d10f2795e9a0b5e39aa82a3f72535574ae111c0f9')
  throw Error('The visible-region test tracings require the original langcore_live2d_studio_demo.jpg.');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const built = await build({
  configFile: false,
  logLevel: 'error',
  publicDir: false,
  build: {
    write: false,
    minify: false,
    target: 'es2022',
    lib: { entry: 'scripts/phase1Browser.mjs', formats: ['iife'], name: 'Phase1' },
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
const script = [built]
  .flat()
  .flatMap((o) => o.output)
  .find((chunk) => chunk.isEntry).code;
for (const dir of ['logs', 'static', 'motion', 'qa', 'export', 'jpeg'])
  await mkdir(join(output, dir), { recursive: true });
const dir = await mkdtemp(join(output, 'offline-'));
const blocked = [];
const video = process.argv.includes('--video')
  ? spawn(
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
        join(output, 'motion/studio-motion.mp4'),
      ],
      { stdio: ['pipe', 'ignore', 'inherit'] },
    )
  : null;
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--disable-background-networking', '--allow-file-access-from-files'],
});
try {
  const page = await browser.newPage({ serviceWorkers: 'block', acceptDownloads: false });
  if (video)
    await page.exposeFunction('saveFrame', async (base64) => {
      if (!video.stdin.write(Buffer.from(base64, 'base64'))) await once(video.stdin, 'drain');
    });
  page.on('pageerror', (e) => console.error(e));
  page.on('console', (m) => {
    if (m.type() !== 'warning') console.log(m.text().slice(0, 450));
  });
  await page.route(/^https?:/, async (route) => {
    blocked.push(new URL(route.request().url()).origin);
    await route.abort();
  });
  await page.routeWebSocket(/.*/, (socket) => {
    blocked.push(new URL(socket.url()).origin);
    socket.close();
  });
  await page.exposeFunction('saveFile', async (file, base64) => {
    if (!/^(static|motion|qa|export|jpeg|logs)\/[\w.-]+\.(png|zip|json)$/.test(file))
      throw Error('Bad output name');
    await writeFile(join(output, file), Buffer.from(base64, 'base64'));
  });
  const html = join(dir, 'index.html');
  await writeFile(
    html,
    `<!doctype html><base href="${pathToFileURL(resolve('../public'))}/"><input type=file multiple>`,
  );
  await page.goto(pathToFileURL(html).href);
  await page.locator('input').setInputFiles(files);
  await page.addScriptTag({ content: script });
  const result = await page.evaluate(() => window.Phase1.run([...document.querySelector('input').files]));
  await writeFile(
    join(output, 'logs/offline.json'),
    JSON.stringify(
      {
        chromium: browser.version(),
        inputs: files.map((path, i) => ({ path, sha256: digests[i] })),
        blockedNetworkOrigins: blocked,
        ...result,
      },
      null,
      2,
    ),
  );
  if (blocked.length) throw Error('Unexpected network attempts: ' + blocked);
} finally {
  if (video) {
    video.stdin.end();
    const [code] = await once(video, 'close');
    if (code) process.exitCode = code;
  }
  await browser.close();
  await rm(dir, { recursive: true });
}
