// A wrapping button bar, evened out: when its buttons need more than one row, the
// rows start further in (padding on the leading side) until any more would add a
// row, so the last row is about as full as the others and no button sits alone.
export function balanceRows(bar: HTMLElement) {
  let queued = false;
  const rows = () => {
    const tops = new Set<number>();
    for (const b of bar.children) {
      const e = b as HTMLElement;
      if (e.offsetParent) tops.add(e.offsetTop);
    }
    return tops.size;
  };
  const balance = () => {
    queued = false;
    bar.style.paddingInlineStart = '';
    const n = rows();
    if (n < 2) return;
    // lo keeps n rows, hi does not; rows only grow as the padding grows.
    let lo = 0;
    let hi = bar.clientWidth;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      bar.style.paddingInlineStart = `${mid}px`;
      if (rows() === n) lo = mid;
      else hi = mid;
    }
    bar.style.paddingInlineStart = lo ? `${lo}px` : '';
  };
  const queue = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(balance);
  };
  // The bar's own box keeps its size as the padding changes; its width, its height
  // (a row more or less), the window and its labels and buttons are what move rows.
  const resize = new ResizeObserver(queue);
  resize.observe(bar, { box: 'border-box' });
  if (bar.parentElement) resize.observe(bar.parentElement);
  new MutationObserver(queue).observe(bar, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['hidden', 'class', 'disabled'],
  });
  // Modes (journal, puzzle, sky…) hide buttons by a class on the body.
  new MutationObserver(queue).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  document.fonts?.ready.then(queue);
  queue();
}
