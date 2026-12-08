import './style.css';
import type { Backend, ViewParams } from './backend';
import { createWebGPU } from './webgpu';
import { createWebGL2 } from './webgl';
import { WeatherHud } from './hud';
import { initPlatform, mobile, native, nativeShare, savePNG } from './platform';
import {
  DETAILS,
  REFERENCE_N,
  cachedSpeed,
  detailName,
  estimateSeconds,
  loadSetting,
  measureGpu,
  pickLattice,
  saveSetting,
  windowArea,
  type DetailSetting,
} from './detail';
import {
  describeStage,
  randomSeed,
  recipeFromSeed,
  seedFromString,
  seedToString,
  type FlakeRecipe,
} from './params';

const HOLD_MS = 7000;
const FADE_MS = 900;
const MAX_IN_FLIGHT = 3;
// Part of a flake's definition: changing these changes every seed's shape.
const MAX_STEPS = 120_000;
const STALL_STEPS = 12_000;
const GRACE_STEPS = 800;

type Phase = 'growing' | 'holding' | 'fadeOut' | 'fadeIn';

// Public address of the web app, for share links from the native app (whose own
// URL is tauri://… or similar). Set VITE_PUBLIC_URL at build time.
const PUBLIC_URL: string | undefined = import.meta.env.VITE_PUBLIC_URL;

async function main() {
  await initPlatform();
  const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
  const info = document.querySelector<HTMLDivElement>('#info')!;
  const fail = (msg: string) => {
    document.querySelector<HTMLDivElement>('#error')!.textContent = msg;
  };

  const query = new URLSearchParams(location.search);
  const clampN = (v: number) => Math.min(2048, Math.max(256, Math.round(v / 16) * 16));
  // A flake is its seed plus its lattice size: "#0e38eee1" grows at REFERENCE_N,
  // "#0e38eee1/512" at 512.
  const parseHash = (): { seed: number; n: number } | null => {
    const [seedText, nText] = location.hash.slice(1).split('/');
    const seed = seedFromString(seedText ?? '');
    if (seed === null) return null;
    const n = Number(nText);
    return { seed, n: nText && n > 0 ? clampN(n) : REFERENCE_N };
  };
  const linked = parseHash();

  // Lattice for new flakes: ?n= overrides the Detail setting; "auto" is measured.
  const queryN = query.has('n') ? clampN(Number(query.get('n')) || REFERENCE_N) : null;
  let setting: DetailSetting = loadSetting();
  let autoN: number | null = null;
  const newFlakeN = () => queryN ?? (setting === 'auto' ? (autoN ?? REFERENCE_N) : setting);

  // WebGPU where available; WebGL2 elsewhere (or with ?gl=1). Start small when a
  // benchmark comes first: it measures per cell, at any size.
  const firstN = linked?.n ?? queryN ?? (setting === 'auto' ? DETAILS[0].n : setting);
  let picked: Backend | null = null;
  try {
    if (query.get('gl') !== '1') picked = await createWebGPU(canvas, firstN);
    picked ??= createWebGL2(canvas, firstN);
  } catch (err) {
    return fail(`${err instanceof Error ? err.message : err}`);
  }
  if (!picked) return fail('This browser supports neither WebGPU nor WebGL2 with float render targets.');
  const engine: Backend = picked;
  engine.onLost = (reason) => fail(`GPU context lost: ${reason}`);

  const measure = async (fresh: boolean) => {
    const speed = (!fresh && cachedSpeed(engine.name)) || (await measureGpu(engine));
    autoN = pickLattice(speed);
    const est = DETAILS.map((d) => `${d.n}: ${estimateSeconds(speed, d.n).toFixed(1)} s`).join(', ');
    console.info(
      `Snowflakes: ${speed.stepMs.toFixed(3)} ms/step + ${speed.cellNs.toFixed(3)} ns/cell; typical flake ${est}; auto → ${autoN}`,
    );
  };
  if (setting === 'auto') await measure(false);
  let stopRadius = 0;
  console.info(`Snowflakes: ${engine.name} backend, ${newFlakeN()}×${newFlakeN()} lattice for new flakes`);

  let recipe: FlakeRecipe;
  let phase: Phase = 'fadeIn';
  let phaseStart = performance.now();
  let auto = query.get('auto') !== '0';
  const sigmaOverride = query.has('sigma') ? Number(query.get('sigma')) : null;
  const ringOverride = query.has('ringw') ? Number(query.get('ringw')) : null;
  let stepsPerFrame = 64;
  // Frames submitted whose GPU work has not been confirmed finished. Fence results
  // can arrive a frame or two late (Android, emulators) even on an idle GPU, so a
  // few may be in flight; the budget only shrinks when that queue is full.
  let inFlight = 0;
  let paused = false; // while benchmarking
  let skipped = 0;
  let fade = 0;
  let time = 0;

  const hud = new WeatherHud(document.querySelector<HTMLDivElement>('#left')!);
  const backBtn = document.querySelector<HTMLButtonElement>('#back')!;
  // Our position in this tab's history of grown flakes (browser Back/Forward walks it).
  const historyIndex = () => (history.state as { i?: number } | null)?.i ?? 0;
  const syncBack = () => (backBtn.disabled = historyIndex() === 0);
  let pending: { seed: number; n: number } | null = null;

  const start = (seed: number, push: boolean, n = newFlakeN()) => {
    if (n !== engine.n) engine.resize(n);
    stopRadius = Math.floor(engine.maxRadius * 0.84);
    recipe = recipeFromSeed(seed);
    engine.reset(recipe.stages[0].params.rho);
    engine.setRecipe(
      recipe,
      recipe.look.ringsAt.map((f) => f * stopRadius),
      {
        limitR: stopRadius,
        grace: GRACE_STEPS,
        maxSteps: MAX_STEPS,
        stall: STALL_STEPS,
        sigma: sigmaOverride ?? undefined,
      },
    );
    hud.setRecipe(recipe);
    const url = `${location.pathname}${location.search}#${flakeId()}`;
    if (push) history.pushState({ i: historyIndex() + 1 }, '', url);
    else history.replaceState({ i: historyIndex() }, '', url);
    syncBack();
  };

  // The hash form of the current flake (seed, plus the lattice if not the reference).
  const flakeId = () => seedToString(recipe.seed) + (engine.n === REFERENCE_N ? '' : `/${engine.n}`);

  const next = () => {
    if (phase === 'fadeOut') return;
    phase = 'fadeOut';
    phaseStart = performance.now();
  };

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(canvas.clientWidth * dpr);
    canvas.height = Math.round(canvas.clientHeight * dpr);
  };
  new ResizeObserver(resize).observe(canvas);
  resize();

  // Controls.
  const autoBtn = document.querySelector<HTMLButtonElement>('#auto')!;
  const syncAuto = () => (autoBtn.textContent = auto ? 'Auto: on' : 'Auto: off');
  syncAuto();
  autoBtn.onclick = () => {
    auto = !auto;
    syncAuto();
  };
  // Detail: Auto → Low → Medium → High → Max → Auto. Regrows this flake at the new size.
  const detailBtn = document.querySelector<HTMLButtonElement>('#detail')!;
  const syncDetail = () => {
    const n = newFlakeN();
    detailBtn.textContent = `Detail: ${setting === 'auto' && queryN === null ? 'Auto' : detailName(n)}`;
    detailBtn.title = `Lattice ${n}×${n}${setting === 'auto' ? ' (measured for this GPU)' : ''}; finer is slower`;
  };
  syncDetail();
  detailBtn.onclick = async (e) => {
    e.stopPropagation();
    const order: DetailSetting[] = ['auto', ...DETAILS.map((d) => d.n)];
    setting = order[(order.indexOf(setting) + 1) % order.length];
    saveSetting(setting);
    if (setting === 'auto') {
      paused = true;
      detailBtn.disabled = true;
      await measure(true);
      detailBtn.disabled = false;
      paused = false;
    }
    syncDetail();
    pending = { seed: recipe.seed, n: newFlakeN() };
    if (paused || phase === 'fadeOut') return;
    next();
  };
  document.querySelector<HTMLButtonElement>('#next')!.onclick = next;
  canvas.addEventListener('click', next);
  backBtn.onclick = (e) => {
    e.stopPropagation();
    if (historyIndex() > 0) history.back();
  };
  window.addEventListener('keydown', (e) => {
    if (e.key === ' ' || e.key === 'n') next();
    else if (e.key === 'ArrowLeft' && historyIndex() > 0) history.back();
    else if (e.key === 'ArrowRight') history.forward();
  });
  // Back/Forward, or a hand-edited hash: regrow that seed (exactly the same flake).
  window.addEventListener('popstate', () => {
    const f = parseHash();
    if (f === null || (f.seed === recipe.seed && f.n === engine.n && phase !== 'fadeOut')) return;
    if (history.state === null) history.replaceState({ i: 0 }, '');
    syncBack();
    pending = f;
    if (phase === 'fadeOut') return;
    next();
  });


  const view = (): ViewParams => ({
    viewRadius: stopRadius * 1.08,
    massRef: 2.2,
    relief: 2.0,
    hue: recipe.hue,
    fade: fade * fade * (3 - 2 * fade),
    rotation: recipe.rotation,
    time,
    seed: recipe.seed,
    look: ringOverride === null ? recipe.look : { ...recipe.look, ringW: ringOverride },
    rings: engine.latestStats.rings.filter((s) => s > 0),
  });

  const saveBtn = document.querySelector<HTMLButtonElement>('#save')!;
  saveBtn.onclick = async (e) => {
    e.stopPropagation();
    saveBtn.disabled = true;
    try {
      const blob = await engine.exportPNG({ ...view(), fade: 1 });
      const done = await savePNG(blob, `snowflake-${flakeId().replace('/', '-')}.png`);
      if (done) toast(done);
    } catch (err) {
      if (native && mobile) toast((err as Error).message);
      else fail(`Export failed: ${err}`);
    } finally {
      saveBtn.disabled = false;
    }
  };
  window.addEventListener('keydown', (e) => {
    if (e.key === 's') saveBtn.click();
  });

  const toastEl = document.querySelector<HTMLDivElement>('#toast')!;
  let toastTimer = 0;
  const toast = (msg: string) => {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 1800);
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Webviews and insecure origins may refuse the async clipboard.
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (!ok) throw new Error('copy failed');
    }
  };

  // Share the link (it regrows this exact flake); where the platform accepts files,
  // the picture goes with it.
  const shareBtn = document.querySelector<HTMLButtonElement>('#share')!;
  shareBtn.onclick = async (e) => {
    e.stopPropagation();
    const url = native ? (PUBLIC_URL ? `${PUBLIC_URL.replace(/\/?$/, '/')}#${flakeId()}` : '') : location.href;
    const title = `Snowflake ${flakeId()}`;
    const text = recipe.regimes.map((_, i) => describeStage(recipe, i)).join(' → ');
    shareBtn.disabled = true;
    try {
      if (nativeShare) {
        const blob = await engine.exportPNG({ ...view(), fade: 1 }, 2048);
        await nativeShare(title, url ? `${text}\n${url}` : `${text} · #${flakeId()}`, {
          blob,
          name: `snowflake-${flakeId().replace('/', '-')}.png`,
        });
      } else if (navigator.share) {
        let data: ShareData = url ? { title, text, url } : { title, text: `${text} · #${flakeId()}` };
        if (navigator.canShare?.({ files: [new File([], 'x.png', { type: 'image/png' })] })) {
          const blob = await engine.exportPNG({ ...view(), fade: 1 }, 2048);
          const file = new File([blob], `snowflake-${flakeId().replace('/', '-')}.png`, { type: 'image/png' });
          if (navigator.canShare({ ...data, files: [file] })) data = { ...data, files: [file] };
        }
        try {
          await navigator.share(data);
        } catch (err) {
          // The PNG render can outlast the click's user activation: retry with the link.
          if ((err as DOMException).name === 'NotAllowedError' && data.files) await navigator.share({ ...data, files: undefined });
          else if ((err as DOMException).name !== 'AbortError') throw err;
        }
      } else {
        await copyText(url || `#${flakeId()}`);
        toast(url ? 'Link copied' : 'Seed copied');
      }
    } catch {
      toast(native ? 'Sharing is not available here' : 'Copy the link from the address bar');
    } finally {
      shareBtn.disabled = false;
    }
  };

  // Debug hook: fast-forward growth independent of the display refresh.
  (window as unknown as { snow: unknown }).snow = {
    engine,
    exportPNG: (longSide?: number) => engine.exportPNG({ ...view(), fade: 1 }, longSide),
    async fastForward(ms: number, chunk = 300) {
      const t0 = performance.now();
      while (performance.now() - t0 < ms && !engine.latestStats.done) {
        await engine.frame(chunk, view());
        await new Promise((r) => setTimeout(r, 0));
      }
      await engine.frame(0, view());
      await new Promise((r) => setTimeout(r, 50));
      await engine.frame(0, view());
      return engine.latestStats;
    },
    // Calibration for detail.ts: grow flakes at the reference size, counting model
    // steps and cells simulated (window area summed per step).
    async profile(seeds = 5, chunk = 256) {
      paused = true;
      const runs: { seed: string; steps: number; cellSteps: number; s: number }[] = [];
      try {
        for (let i = 0; i < seeds; i++) {
          start(randomSeed(), false, REFERENCE_N);
          const t0 = performance.now();
          let cellSteps = 0;
          let last = 0;
          while (!engine.latestStats.done) {
            const r = engine.latestStats.radius;
            await engine.frame(chunk, view());
            cellSteps += windowArea(engine.n, engine.maxRadius, r) * (engine.step - last);
            last = engine.step;
          }
          const steps = engine.latestStats.doneStep;
          runs.push({ seed: seedToString(recipe.seed), steps, cellSteps, s: (performance.now() - t0) / 1000 });
        }
      } finally {
        paused = false;
      }
      const median = (k: 'steps' | 'cellSteps') => runs.map((r) => r[k]).sort((a, b) => a - b)[runs.length >> 1];
      return { runs, steps: median('steps'), cellSteps: median('cellSteps') };
    },
  };

  if (linked) start(linked.seed, false, linked.n);
  else start(randomSeed(), false);

  const frame = (now: number) => {
    requestAnimationFrame(frame);
    if (paused) return;
    if (inFlight >= MAX_IN_FLIGHT) {
      skipped++;
      return;
    }

    const stats = engine.latestStats;

    fade = 1;
    time = (now % 10000) / 1000;
    const t = now - phaseStart;
    if (phase === 'growing') {
      if (stats.done) {
        phase = 'holding';
        phaseStart = now;
      }
    } else if (phase === 'holding') {
      if (auto && t > HOLD_MS) next();
    } else if (phase === 'fadeOut') {
      fade = 1 - Math.min(1, t / FADE_MS);
      if (t >= FADE_MS) {
        if (pending !== null) start(pending.seed, false, pending.n);
        else start(randomSeed(), true);
        pending = null;
        phase = 'fadeIn';
        phaseStart = now;
        fade = 0;
      }
    } else if (phase === 'fadeIn') {
      fade = Math.min(1, t / FADE_MS);
      if (t >= FADE_MS) {
        phase = 'growing';
        phaseStart = now;
      }
    }

    // Adapt the simulation budget: grow while the GPU keeps up with the display,
    // back off when the previous frame's work spilled into the next refresh.
    if (skipped > 0) stepsPerFrame = Math.max(8, Math.floor(stepsPerFrame * 0.8));
    else stepsPerFrame = Math.min(1024, Math.ceil(stepsPerFrame * 1.06));
    skipped = 0;

    const grow = (phase === 'growing' || phase === 'fadeIn') && !stats.done;
    inFlight++;
    engine.frame(grow ? stepsPerFrame : 0, view()).then(() => inFlight--);

    hud.update(stats.radius / stopRadius);
    info.textContent =
      `#${flakeId()} · ${recipe.regimes.map((_, i) => describeStage(recipe, i)).join(' → ')} · ` +
      `step ${(stats.done ? stats.doneStep : engine.step).toLocaleString()} · r ${stats.radius}/${stopRadius} · ${stepsPerFrame}/frame · ` +
      `${engine.n}² · ${engine.name}`;
  };
  requestAnimationFrame(frame);
}

main();

// Offline support for the installed web app (production builds only: in dev it
// would cache Vite's unhashed modules).
if (import.meta.env.PROD && !native && 'serviceWorker' in navigator) {
  addEventListener('load', () => navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(console.warn));
}
