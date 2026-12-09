// Grows the pictures the build ships (src/built.ts) into public/pregen/: the
// morphology map's whole-diagram tiles and the puzzle's region pictures.
//
// Runs a Vite dev server and headless Chrome on /?map&pregen (src/pregen.ts);
// the page grows each missing picture on the GPU and posts it back here. File
// names carry a hash of what grows them, so only changed pictures regrow and a
// normal build spends a few seconds here. Files no longer needed are removed.
//
// Part of `npm run build`. PREGEN=0 skips it; CHROME=<path> picks the browser.
// Without Chrome it warns and the build goes on (the app grows them instead).

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'public', 'pregen');
const TIMEOUT_MIN = 90;
const CHROMES = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].filter(Boolean);

const say = (msg) => console.log(`pregen: ${msg}`);

if (process.env.PREGEN === '0') {
  say('skipped (PREGEN=0)');
  process.exit(0);
}
const chrome = CHROMES.find((p) => existsSync(p));
if (!chrome) {
  say('no Chrome found (set CHROME=<path>); the build ships without pregrown pictures');
  process.exit(0);
}

const body = (req) =>
  new Promise((res, rej) => {
    const parts = [];
    req.on('data', (d) => parts.push(d));
    req.on('end', () => res(Buffer.concat(parts)));
    req.on('error', rej);
  });

/** Lists every file under dir, as paths relative to it. */
async function list(dir, base = dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await list(p, base)));
    else out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}

let finish;
const finished = new Promise((res) => (finish = res));
let wrote = 0;

const server = await createServer({
  root: ROOT,
  logLevel: 'warn',
  server: { port: 0, host: '127.0.0.1', strictPort: false },
  plugins: [
    {
      name: 'pregen-writer',
      configureServer(s) {
        s.middlewares.use(async (req, res, next) => {
          if (req.method !== 'POST' || !req.url?.startsWith('/__pregen/')) return next();
          const what = req.url.slice('/__pregen/'.length);
          const data = await body(req);
          if (what.startsWith('file/')) {
            const rel = what.slice('file/'.length);
            if (!/^(map|puzzle)\/[\w.-]+\.webp$/.test(rel)) {
              res.statusCode = 400;
              return res.end();
            }
            await mkdir(path.dirname(path.join(OUT, rel)), { recursive: true });
            await writeFile(path.join(OUT, rel), data);
            wrote++;
          } else if (what === 'log') say(data.toString());
          else if (what === 'done') finish({ ok: true, keep: JSON.parse(data.toString()) });
          else if (what === 'fail') finish({ ok: false, error: data.toString() });
          res.end();
        });
      },
    },
  ],
});
await server.listen();
const url = `${server.resolvedUrls.local[0]}?map&pregen`;

const profile = mkdtempSync(path.join(tmpdir(), 'snowflakes-pregen-'));
const browser = spawn(
  chrome,
  [
    '--headless=new',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--enable-unsafe-webgpu',
    '--ignore-gpu-blocklist',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--window-size=1280,800',
    url,
  ],
  { stdio: 'ignore' },
);
browser.on('exit', (code) => finish({ ok: false, error: `Chrome exited (${code})` }));
const timer = setTimeout(() => finish({ ok: false, error: `no result after ${TIMEOUT_MIN} min` }), TIMEOUT_MIN * 60_000);

const result = await finished;
clearTimeout(timer);
browser.removeAllListeners('exit');
if (browser.exitCode === null) {
  const exited = new Promise((res) => browser.once('exit', res));
  browser.kill();
  await Promise.race([exited, new Promise((res) => setTimeout(res, 5000))]);
}
await server.close();
try {
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
} catch {
  /* the OS clears its temp folder; not worth failing the build */
}

if (!result.ok) {
  console.error(`pregen: failed: ${result.error}`);
  process.exit(1);
}
const keep = new Set(result.keep);
const stale = (await list(OUT)).filter((f) => !keep.has(f));
for (const f of stale) await rm(path.join(OUT, f));
say(`${keep.size} pictures, ${wrote} grown, ${stale.length} stale removed`);
process.exit(0);
