// Pictures grown at build time (scripts/pregen.mjs) and shipped in public/pregen/:
// the morphology map's whole-diagram tiles and the puzzle's region pictures.
// Names carry a hash of what grows them, so a stale file is never picked up;
// a missing one (a dev checkout without them) just means growing it here.

/** A picture shipped with the build at pregen/<path>, or null when there is none. */
export async function builtImage(path: string): Promise<Blob | null> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}pregen/${path}`);
    // A missing file can come back as the page itself (dev server, SPA fallback).
    if (!res.ok || !res.headers.get('content-type')?.startsWith('image/')) return null;
    return await res.blob();
  } catch {
    return null;
  }
}

/** The bitmap as WebP (PNG where the browser can't write WebP), optionally scaled to fit `size`. */
export async function toWebp(bmp: ImageBitmap, size?: number): Promise<Blob> {
  const k = size ? Math.min(1, size / Math.max(bmp.width, bmp.height)) : 1;
  const cv = document.createElement('canvas');
  cv.width = Math.round(bmp.width * k);
  cv.height = Math.round(bmp.height * k);
  const g = cv.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, cv.width, cv.height);
  return new Promise<Blob>((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error('no picture'))), 'image/webp', 0.92));
}
