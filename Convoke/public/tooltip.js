// One label tooltip for icon-only controls. It takes over their `title` on first hover or focus,
// so call sites keep setting `title` as usual.
const OPEN_DELAY = 500;
const WARM = 300;
const GAP_GRACE = 80;
let warmUntil = 0;

// How long a label waits before opening: not at all just after another one closed.
export const labelDelay = () => (Date.now() < warmUntil ? 0 : OPEN_DELAY);
export const labelClosed = () => { warmUntil = Date.now() + WARM; };

export function installTooltips() {
  const tip = document.createElement('div');
  tip.className = 'tooltip';
  tip.id = 'tooltip';
  tip.popover = 'manual';
  tip.setAttribute('role', 'tooltip');
  document.body.append(tip);
  let hovered = null;
  let shown = null;
  let openTimer;
  let hideTimer;

  const trigger = node => {
    const el = node?.closest?.('button, a[href], [role="button"]');
    if (!el || !(el.hasAttribute('title') || el.dataset.tip)) return null;
    return el.matches('.icon-button, .sidebar-tool') || el.textContent.trim().length <= 2 ? el : null;
  };
  const adopt = el => {
    if (!el.hasAttribute('title')) return;
    const text = el.getAttribute('title');
    el.removeAttribute('title');
    if (text) el.dataset.tip = text;
    else delete el.dataset.tip;
    // The title may have been the only accessible name.
    if (text && (el.dataset.tipNamed || (!el.hasAttribute('aria-label') && !/[\p{L}\p{N}]/u.test(el.textContent)))) {
      el.dataset.tipNamed = 'true';
      el.setAttribute('aria-label', text);
    }
  };
  const release = () => {
    if (shown?.getAttribute('aria-describedby') === tip.id) shown.removeAttribute('aria-describedby');
    shown = null;
  };
  const hide = () => {
    clearTimeout(openTimer);
    clearTimeout(hideTimer);
    if (!shown) return;
    release();
    tip.hidePopover();
    labelClosed();
  };
  const show = el => {
    clearTimeout(hideTimer);
    if (!el.isConnected || !el.dataset.tip) { hide(); return; }
    release();
    shown = el;
    if (!el.hasAttribute('aria-describedby')) el.setAttribute('aria-describedby', tip.id);
    tip.textContent = el.dataset.tip;
    const rect = el.getBoundingClientRect();
    tip.dataset.side = rect.bottom + 40 > innerHeight ? 'above' : 'below';
    if (!tip.matches(':popover-open')) tip.showPopover();
    const left = rect.left + rect.width / 2 - tip.offsetWidth / 2;
    tip.style.left = `${Math.round(Math.max(8, Math.min(left, innerWidth - tip.offsetWidth - 8)))}px`;
    tip.style.top = `${Math.round(tip.dataset.side === 'above' ? rect.top - tip.offsetHeight - 8 : rect.bottom + 8)}px`;
  };

  document.addEventListener('pointerover', event => {
    if (event.pointerType === 'touch') return;
    const el = trigger(event.target);
    if (el === hovered) return;
    hovered = el;
    clearTimeout(openTimer);
    clearTimeout(hideTimer);
    // A short grace lets the label cross the gap to a neighbour without blinking.
    if (!el) { if (shown) hideTimer = setTimeout(hide, GAP_GRACE); return; }
    adopt(el);
    if (shown) show(el);
    else openTimer = setTimeout(show, labelDelay(), el);
  });
  document.documentElement.addEventListener('pointerleave', () => { hovered = null; hide(); });
  // A pressed control stays quiet until the pointer has left it.
  document.addEventListener('pointerdown', () => { hide(); warmUntil = 0; }, true);
  document.addEventListener('focusin', event => {
    const el = trigger(event.target);
    if (!el?.matches(':focus-visible')) return;
    adopt(el);
    show(el);
  });
  document.addEventListener('focusout', event => { if (event.target === shown) hide(); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); }, true);
  document.addEventListener('scroll', event => { if (shown && event.target.contains?.(shown)) hide(); }, true);
  window.addEventListener('blur', hide);
  new MutationObserver(() => {
    if (shown && !shown.isConnected) hide();
    if (!hovered?.hasAttribute('title')) return;
    adopt(hovered);
    if (shown === hovered) tip.textContent = hovered.dataset.tip || '';
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });
}
