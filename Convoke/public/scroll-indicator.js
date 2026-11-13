// Vertical scroll indicator: a bar that travels between two bound ticks on the hovered or scrolling area.
// The bar's length reflects how much of the area is visible, and its position is exact: it touches the upper tick
// at the top and the lower tick at the end.
const TRACK = 96;      // Track length in px; shorter areas use their own height.
const MIN_BAR = 14;   // Shortest the bar gets, so long areas still have something to grab.
const EDGE = 2;        // Gap between the indicator and the area's right edge.
const HIDE_DELAY = 900;

const indicator = document.createElement('div');
indicator.className = 'scroll-indicator';
indicator.hidden = true;
indicator.setAttribute('aria-hidden', 'true'); // Keyboard and wheel scrolling are unchanged; this is a visual aid.
const bar = document.createElement('span');
bar.className = 'scroll-bar';
indicator.append(bar);
document.body.append(indicator);

let active = null;
let hovered = false;
let dragging = false;
let hideTimer = 0;
let frame = 0;
let grab = 0;         // Where on the bar the pointer took hold, so dragging doesn't make it jump.

function scrollable(node) {
  if (!(node instanceof Element) || node.scrollHeight <= node.clientHeight + 1) return false;
  return ['auto', 'scroll', 'overlay'].includes(getComputedStyle(node).overflowY);
}
function scrollerFor(node) {
  for (; node instanceof Element && node !== document.documentElement; node = node.parentElement) if (scrollable(node)) return node;
  return null;
}
const maxScroll = () => active.scrollHeight - active.clientHeight;
const barLength = length => Math.min(length, Math.max(MIN_BAR, length * active.clientHeight / active.scrollHeight));

function place() {
  if (!active?.isConnected || !scrollable(active)) return hide();
  const rect = active.getBoundingClientRect();
  const length = Math.max(24, Math.min(TRACK, rect.height - 12));
  indicator.style.height = `${length}px`;
  indicator.style.left = `${rect.right - EDGE - 12}px`;
  indicator.style.top = `${rect.top + (rect.height - length) / 2}px`;
  const ratio = maxScroll() > 0 ? Math.min(1, Math.max(0, active.scrollTop / maxScroll())) : 0;
  const size = barLength(length);
  bar.style.height = `${size}px`;
  bar.style.transform = `translateY(${ratio * (length - size)}px)`;
}
// Follows layout changes (streaming replies, panel resizes) while visible; stops when hidden.
function loop() {
  place();
  frame = indicator.hidden ? 0 : requestAnimationFrame(loop);
}
function show(element) {
  clearTimeout(hideTimer);
  active = element;
  indicator.hidden = false;
  if (!frame) loop();
}
function hide() {
  clearTimeout(hideTimer);
  indicator.hidden = true;
  cancelAnimationFrame(frame); frame = 0;
  active = null;
}
function scheduleHide() {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { if (!hovered && !dragging) hide(); }, HIDE_DELAY);
}

document.addEventListener('pointerover', event => {
  if (dragging || indicator.contains(event.target)) return;
  const element = scrollerFor(event.target);
  hovered = Boolean(element);
  if (element) show(element);
  else if (active) scheduleHide();
}, { passive: true });
document.documentElement.addEventListener('pointerleave', () => { hovered = false; if (active) scheduleHide(); });
document.addEventListener('scroll', event => {
  const element = event.target === document ? null : event.target;
  if (!scrollable(element)) return;
  // A background area scrolling (e.g. a streaming reply) does not steal the indicator from the hovered one.
  if (hovered && active && active !== element) return;
  show(element);
  if (!hovered) scheduleHide();
}, { capture: true, passive: true });

// Click the track to centre the bar on the pointer; drag the bar to move it from where it was grabbed.
function seek(event) {
  const rect = indicator.getBoundingClientRect();
  const size = barLength(rect.height);
  const ratio = rect.height > size ? Math.min(1, Math.max(0, (event.clientY - rect.top - grab) / (rect.height - size))) : 0;
  active.scrollTo({ top: ratio * maxScroll(), behavior: 'instant' });
}
indicator.addEventListener('pointerdown', event => {
  if (event.button !== 0 || !active) return;
  event.preventDefault();
  indicator.setPointerCapture(event.pointerId);
  dragging = true; indicator.classList.add('dragging');
  const barRect = bar.getBoundingClientRect();
  const onBar = event.clientY >= barRect.top && event.clientY <= barRect.bottom;
  grab = onBar ? event.clientY - barRect.top : barLength(indicator.getBoundingClientRect().height) / 2;
  if (!onBar) seek(event);
});
indicator.addEventListener('pointermove', event => { if (dragging && active) seek(event); });
const endDrag = () => {
  if (!dragging) return;
  dragging = false; indicator.classList.remove('dragging');
  scheduleHide();
};
indicator.addEventListener('pointerup', endDrag);
indicator.addEventListener('pointercancel', endDrag);
// Leaving the indicator for somewhere outside any scroll area starts the hide timer.
indicator.addEventListener('pointerleave', () => { if (!dragging) { hovered = false; scheduleHide(); } });
