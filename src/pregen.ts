// ?map&pregen: grows every picture the build ships (src/built.ts) and posts each
// to the dev server that scripts/pregen.mjs runs, which writes it to
// public/pregen/. Pictures already there are skipped, so only what changed
// grows; at the end the script removes files no longer on the list.

import { toWebp, builtImage } from './built';
import { BUILT_PX, DEFAULT_SEED, MAP_PRESETS, TILE_N, fullViewCodes, tileName } from './map';
import { REGIONS, THUMB_SEED, pathCodes, thumbHash } from './puzzle';
import type { Code } from './steer';

export interface PregenHost {
  /** As the map grows a tile: a square picture `px` wide. */
  growTile(seed: number, code: Code, n: number, px: number): Promise<ImageBitmap>;
  /** As the puzzle grows a region's picture. */
  growHidden(seed: number, codes: Code[]): Promise<Blob>;
}

const PUZZLE_PX = 512; // the region buttons are small; the puzzle's own are 1024 px PNGs

export async function runPregen(host: PregenHost) {
  const post = (what: string, body: BodyInit) => fetch(`/__pregen/${what}`, { method: 'POST', body });
  const log = (msg: string) => post('log', msg).catch(() => {});
  addEventListener('error', (e) => void log(`error: ${e.message}`));
  addEventListener('unhandledrejection', (e) => void log(`error: ${e.reason}`));

  const jobs = new Map<string, () => Promise<Blob>>();
  for (const [cols, rows] of MAP_PRESETS)
    for (const code of fullViewCodes(cols, rows))
      jobs.set(`map/${tileName(DEFAULT_SEED, code)}.webp`, async () => {
        const bmp = await host.growTile(DEFAULT_SEED, code, TILE_N, BUILT_PX);
        try {
          return await toWebp(bmp);
        } finally {
          bmp.close();
        }
      });
  const hash = thumbHash();
  for (const r of REGIONS)
    jobs.set(`puzzle/${hash}-${r.key}.webp`, async () => {
      const bmp = await createImageBitmap(await host.growHidden(THUMB_SEED, pathCodes([r.key])));
      try {
        return await toWebp(bmp, PUZZLE_PX);
      } finally {
        bmp.close();
      }
    });

  try {
    const todo: [string, () => Promise<Blob>][] = [];
    for (const job of jobs) if (!(await builtImage(job[0]))) todo.push(job);
    await log(`${jobs.size} pictures, ${todo.length} to grow`);
    const t0 = performance.now();
    let k = 0;
    for (const [path, make] of todo) {
      const res = await post(`file/${path}`, await make());
      if (!res.ok) throw new Error(`writing ${path}: ${res.status}`);
      k++;
      if (k % 10 === 0 || k === todo.length) {
        const left = ((performance.now() - t0) / k) * (todo.length - k);
        await log(`${k}/${todo.length}${k < todo.length ? `, about ${Math.ceil(left / 60000)} min left` : ''}`);
      }
    }
    await post('done', JSON.stringify([...jobs.keys()]));
  } catch (err) {
    await post('fail', String(err instanceof Error ? err.message : err));
  }
}
