// Differences between the plain web page and the native (Tauri) app. The Tauri
// modules are imported lazily so the web build never loads them.

/** Running inside the Tauri shell (desktop or mobile). */
export const native = '__TAURI_INTERNALS__' in window;
export const mobile = /Android|iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));

/** The Kotlin bridge in MainActivity (Android app only). Each call returns "" or an error. */
interface AndroidBridge {
  save(name: string): string;
  share(name: string, title: string, text: string): string;
}
const bridge = (window as unknown as { SnowflakesAndroid?: AndroidBridge }).SnowflakesAndroid;

/**
 * Android's WebView has neither the Web Share API nor downloads: the PNG goes to
 * the app cache (exports/), where the bridge picks it up by name.
 */
async function writeExport(blob: Blob, name: string): Promise<void> {
  const { BaseDirectory, mkdir, remove, writeFile } = await import('@tauri-apps/plugin-fs');
  const opts = { baseDir: BaseDirectory.AppCache };
  // Only the latest export is kept (a share target may still be reading it).
  await remove('exports', { ...opts, recursive: true }).catch(() => {});
  await mkdir('exports', { ...opts, recursive: true });
  await writeFile(`exports/${name}`, new Uint8Array(await blob.arrayBuffer()), opts);
}

const check = (error: string) => {
  if (error) throw new Error(error);
};

/** Native share sheet without the Web Share API (Android app); null where the page should use its own. */
export const nativeShare = bridge
  ? async (title: string, text: string, image?: { blob: Blob; name: string }) => {
      if (image) await writeExport(image.blob, image.name);
      check(bridge.share(image?.name ?? '', title, text));
    }
  : null;

/** In the native app, send the page's console and uncaught errors to the Tauri log. */
export async function initPlatform(): Promise<void> {
  if (!native) return;
  const log = await import('@tauri-apps/plugin-log');
  const text = (args: unknown[]) => args.map((a) => (a instanceof Error ? a.stack ?? a.message : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
  for (const [name, sink] of [
    ['log', log.info],
    ['info', log.info],
    ['warn', log.warn],
    ['error', log.error],
  ] as const) {
    const original = console[name].bind(console);
    console[name] = (...args: unknown[]) => {
      original(...args);
      sink(text(args)).catch(() => {});
    };
  }
  addEventListener('error', (e) => log.error(`${e.message} at ${e.filename}:${e.lineno}`).catch(() => {}));
  addEventListener('unhandledrejection', (e) => log.error(`Unhandled rejection: ${text([e.reason])}`).catch(() => {}));
}

/**
 * Save a PNG or MP4 where the user expects it: a download on the web, a save
 * dialog in the desktop app, the photo library on mobile. Returns a message to
 * confirm it with ('' for none), or null if the user cancelled.
 */
export async function saveFile(blob: Blob, name: string): Promise<string | null> {
  const video = name.endsWith('.mp4');
  if (bridge) {
    await writeExport(blob, name);
    check(bridge.save(name));
    return video ? 'Saved to Movies' : 'Saved to Pictures';
  }
  if (native && !mobile) {
    const [{ save }, { writeFile }] = await Promise.all([import('@tauri-apps/plugin-dialog'), import('@tauri-apps/plugin-fs')]);
    const filter = video ? { name: 'MP4 video', extensions: ['mp4'] } : { name: 'PNG image', extensions: ['png'] };
    const path = await save({ defaultPath: name, filters: [filter] });
    if (!path) return null;
    await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
    return 'Saved';
  }
  if (native && mobile) {
    // A download link does nothing in WKWebView; its share sheet has "Save Image" / "Save Video".
    const file = new File([blob], name, { type: blob.type || (video ? 'video/mp4' : 'image/png') });
    if (!navigator.canShare?.({ files: [file] })) throw new Error('Saving is not available here');
    try {
      await navigator.share({ files: [file] });
    } catch (err) {
      if ((err as DOMException).name === 'AbortError') return null;
      throw err;
    }
    return '';
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  return '';
}
