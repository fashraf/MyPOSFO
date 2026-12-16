/**
 * Keeps search results visible while the on-screen keyboard is open, and repaints when it closes.
 *
 * Root cause of defects 04 and 05 (SUNMI V2, Android 7.1 WebView, 2026-12-15):
 *  - 04: the WebView shrinks the page to the space above the keyboard (adjustResize). The bottom navigation and
 *    the POS "View cart / Charge" bar stay pinned to the new bottom edge, right on top of the first search result,
 *    so the matching product's price and the stock row were hidden until the keyboard closed.
 *  - 05: when the keyboard closes the page grows back, but this old WebView only repaints the parts it thinks
 *    changed: a strip of the previous frame stayed above the navigation until the user scrolled.
 *
 * Fix: while a text field has focus and the page lost at least 120 px of height (the keyboard), <html> gets
 * `kb-open`; on phones CSS hides everything marked `data-kb-hide` (bottom nav, cart bar, category rail). When the
 * keyboard closes the page is forced to repaint once.
 */
const TEXT = /^(input|textarea)$/i;
const NOT_TEXT = /^(button|checkbox|radio|range|color|file|submit|reset|image|hidden)$/i;

function isTextField(el: Element | null): boolean {
  if (!el) return false;
  if ((el as HTMLElement).isContentEditable) return true;
  if (!TEXT.test(el.tagName)) return false;
  return !(el instanceof HTMLInputElement && NOT_TEXT.test(el.type));
}

/** Repaint the whole page once (old Android WebViews leave stale strips after a resize). */
export function repaint(): void {
  const root = document.documentElement;
  root.style.transform = 'translateZ(0)';
  requestAnimationFrame(() => {
    root.style.transform = '';
    window.dispatchEvent(new Event('scroll'));
  });
}

let installed = false;

export function installKeyboardAware(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const root = document.documentElement;
  const height = () => window.visualViewport?.height ?? window.innerHeight;
  let tallest = height();
  let width = window.innerWidth;
  let open = false;

  const update = () => {
    /* A rotation changes the baseline. */
    if (Math.abs(window.innerWidth - width) > 40) { width = window.innerWidth; tallest = height(); }
    const h = height();
    if (!isTextField(document.activeElement) || h > tallest) tallest = Math.max(tallest, h);
    const next = isTextField(document.activeElement) && tallest - h >= 120;
    if (next === open) return;
    open = next;
    root.classList.toggle('kb-open', open);
    if (!open) repaint();
  };

  window.addEventListener('resize', update);
  window.visualViewport?.addEventListener('resize', update);
  document.addEventListener('focusin', () => setTimeout(update, 50));
  document.addEventListener('focusout', () => setTimeout(update, 120));
}
