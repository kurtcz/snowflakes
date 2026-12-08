import './style.css';
import { Engine, type ViewParams } from './engine';
import { WeatherHud } from './hud';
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
// Part of a flake's definition: changing these changes every seed's shape.
const MAX_STEPS = 120_000;
const STALL_STEPS = 12_000;
const GRACE_STEPS = 800;

type Phase = 'growing' | 'holding' | 'fadeOut' | 'fadeIn';

async function main() {
  const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
  const info = document.querySelector<HTMLDivElement>('#info')!;
  const fail = (msg: string) => {
    document.querySelector<HTMLDivElement>('#error')!.textContent = msg;
  };

  if (!navigator.gpu) return fail('This browser does not support WebGPU yet.');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return fail('No WebGPU adapter available.');
  const device = await adapter.requestDevice();
  device.lost.then((e) => fail(`GPU device lost: ${e.message}`));

  const context = canvas.getContext('webgpu')!;
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });

  const query = new URLSearchParams(location.search);
  const n = Math.min(2048, Math.max(256, Number(query.get('n')) || 768));
  const engine = new Engine(device, context, format, n);
  const stopRadius = Math.floor(engine.maxRadius * 0.84);

  let recipe: FlakeRecipe;
  let phase: Phase = 'fadeIn';
  let phaseStart = performance.now();
  let auto = query.get('auto') !== '0';
  const sigmaOverride = query.has('sigma') ? Number(query.get('sigma')) : null;
  const ringOverride = query.has('ringw') ? Number(query.get('ringw')) : null;
  let stepsPerFrame = 64;
  let gpuBusy = false;
  let skipped = 0;
  let fade = 0;
  let time = 0;

  const hud = new WeatherHud(document.querySelector<HTMLDivElement>('#left')!);
  const backBtn = document.querySelector<HTMLButtonElement>('#back')!;
  // Our position in this tab's history of grown flakes (browser Back/Forward walks it).
  const historyIndex = () => (history.state as { i?: number } | null)?.i ?? 0;
  const syncBack = () => (backBtn.disabled = historyIndex() === 0);
  let pendingSeed: number | null = null;

  const start = (seed: number, push: boolean) => {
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
    const url = `${location.pathname}${location.search}#${seedToString(seed)}`;
    if (push) history.pushState({ i: historyIndex() + 1 }, '', url);
    else history.replaceState({ i: historyIndex() }, '', url);
    syncBack();
  };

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
    const s = seedFromString(location.hash.slice(1));
    if (s === null || (s === recipe.seed && phase !== 'fadeOut')) return;
    if (history.state === null) history.replaceState({ i: 0 }, '');
    syncBack();
    pendingSeed = s;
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
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `snowflake-${seedToString(recipe.seed)}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (err) {
      fail(`Export failed: ${err}`);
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
    const url = location.href;
    const title = `Snowflake ${seedToString(recipe.seed)}`;
    const text = recipe.regimes.map((_, i) => describeStage(recipe, i)).join(' → ');
    shareBtn.disabled = true;
    try {
      if (navigator.share) {
        let data: ShareData = { title, text, url };
        if (navigator.canShare?.({ files: [new File([], 'x.png', { type: 'image/png' })] })) {
          const blob = await engine.exportPNG({ ...view(), fade: 1 }, 2048);
          const file = new File([blob], `snowflake-${seedToString(recipe.seed)}.png`, { type: 'image/png' });
          if (navigator.canShare({ ...data, files: [file] })) data = { ...data, files: [file] };
        }
        try {
          await navigator.share(data);
        } catch (err) {
          // The PNG render can outlast the click's user activation: retry with the link.
          if ((err as DOMException).name === 'NotAllowedError' && data.files) await navigator.share({ title, text, url });
          else if ((err as DOMException).name !== 'AbortError') throw err;
        }
      } else {
        await copyText(url);
        toast('Link copied');
      }
    } catch {
      toast('Copy the link from the address bar');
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
        const enc = device.createCommandEncoder();
        engine.simulate(enc, chunk);
        engine.pollStats(enc);
        device.queue.submit([enc.finish()]);
        engine.afterSubmit();
        await device.queue.onSubmittedWorkDone();
        await new Promise((r) => setTimeout(r, 0));
      }
      await new Promise((r) => setTimeout(r, 50));
      return engine.latestStats;
    },
  };

  start(seedFromString(location.hash.slice(1)) ?? randomSeed(), false);

  const frame = (now: number) => {
    requestAnimationFrame(frame);
    if (gpuBusy) {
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
        if (pendingSeed !== null) start(pendingSeed, false);
        else start(randomSeed(), true);
        pendingSeed = null;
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

    const encoder = device.createCommandEncoder();
    if (phase === 'growing' || phase === 'fadeIn') {
      if (!stats.done) engine.simulate(encoder, stepsPerFrame);
    }
    engine.pollStats(encoder);
    engine.render(encoder, view());
    device.queue.submit([encoder.finish()]);
    engine.afterSubmit();
    gpuBusy = true;
    device.queue.onSubmittedWorkDone().then(() => (gpuBusy = false));

    hud.update(stats.radius / stopRadius);
    info.textContent =
      `#${seedToString(recipe.seed)} · ${recipe.regimes.map((_, i) => describeStage(recipe, i)).join(' → ')} · ` +
      `step ${(stats.done ? stats.doneStep : engine.step).toLocaleString()} · r ${stats.radius}/${stopRadius} · ${stepsPerFrame}/frame`;
  };
  requestAnimationFrame(frame);
}

main();
