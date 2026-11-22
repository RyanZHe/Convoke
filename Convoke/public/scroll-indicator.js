// Overlay scrollbar, styled after T3 Code's: a slim rounded thumb running the full height of the hovered or
// scrolling area. It fades in on hover or scroll and fades out shortly after (the fade delay lives in the CSS).
const MIN_BAR = 16;    // Shortest the thumb gets, so long areas still have something to grab.
const EDGE = 1;        // Gap between the scrollbar and the area's right edge.
const INSET = 4;       // Gap above and below the track.
const WIDTH = 6;
const HIDE_DELAY = 150; // How long scrolling must pause before the fade-out starts.

const indicator = document.createElement('div');
indicator.className = 'scroll-indicator';
indicator.setAttribute('aria-hidden', 'true'); // Keyboard and wheel scrolling are unchanged; this is a visual aid.
const bar = document.createElement('span');
bar.className = 'scroll-bar';
indicator.append(bar);
document.body.append(indicator);

// Turn minimap, modelled on T3 Code's: one short strip per prompt in the thread's left gutter, spaced evenly
// rather than by scroll position. Strips near the pointer grow, strips for turns on screen are brighter,
// and hovering shows the prompt with the start of its reply. Click, or Enter on the focused rail, jumps there.
const thread = document.getElementById('messages');
const STEP = 8;               // Gap between strips, in px.
const PERSISTENT_GUTTER = 48; // Gutters this wide keep the minimap visible; narrower ones show it on hover.
const MIN_HIT = 14;           // Narrower hit areas are too small to aim at, so the rail ignores the pointer.
const JUMP_OFFSET = 24;       // Space left above a prompt after jumping to it.
const SCALES = [1, 0.667, 0.417]; // Strip widths by distance from the hovered strip; the rest are 0.333.

const timeline = document.createElement('nav');
timeline.className = 'scroll-timeline';
timeline.setAttribute('aria-label', 'Conversation turns');
timeline.hidden = true;
const rail = document.createElement('div');
rail.className = 'scroll-timeline-rail';
const hit = document.createElement('button');
hit.type = 'button';
hit.className = 'scroll-timeline-hit';
hit.setAttribute('aria-label', 'Jump to message');
const preview = document.createElement('span');
preview.className = 'scroll-timeline-preview';
preview.hidden = true;
const previewCard = document.createElement('span');
previewCard.className = 'scroll-timeline-card';
const previewTitle = document.createElement('span');
previewTitle.className = 'scroll-timeline-title';
const previewReply = document.createElement('span');
previewReply.className = 'scroll-timeline-reply';
previewCard.append(previewTitle, previewReply);
preview.append(previewCard);
hit.append(preview);

function stepButton(direction) {
  const wrap = document.createElement('span');
  wrap.className = `scroll-timeline-step ${direction}`;
  const button = document.createElement('button');
  button.type = 'button';
  button.title = direction === 'previous' ? 'Previous turn' : 'Next turn';
  button.setAttribute('aria-label', button.title);
  const path = direction === 'previous' ? 'M4 10l4-4 4 4' : 'M4 6l4 4 4-4';
  button.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="${path}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  wrap.append(button);
  return { wrap, button };
}
const previousStep = stepButton('previous');
const nextStep = stepButton('next');
rail.append(previousStep.wrap, hit, nextStep.wrap);
timeline.append(rail);
thread.after(timeline);

let items = [];     // { id, target, title, reply, strip }
let pointed = null; // Index under the pointer or keyboard focus.
let current = null; // Turn at the top of the view.
let viewFrame = 0;

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const percent = index => items.length <= 1 ? 0 : index / (items.length - 1) * 100;
const clean = text => text?.trim().replace(/\s+/g, ' ') || '';

function jump(item) {
  if (!item?.target.isConnected) return;
  const top = item.target.getBoundingClientRect().top - thread.getBoundingClientRect().top + thread.scrollTop - JUMP_OFFSET;
  thread.scrollTo({ top: Math.max(0, top), behavior: reducedMotion() ? 'instant' : 'smooth' });
}

function indexAt(clientY) {
  const rect = hit.getBoundingClientRect();
  if (!items.length || rect.height <= 0) return null;
  if (items.length === 1) return 0;
  const ratio = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
  return Math.round(ratio * (items.length - 1));
}

function paintHover() {
  items.forEach((item, index) => {
    const distance = pointed === null ? null : Math.abs(index - pointed);
    item.strip.classList.toggle('hovered', distance === 0);
    item.strip.style.setProperty('--strip-scale', distance === null ? 0.333 : SCALES[distance] ?? 0.333);
  });
  const item = pointed === null ? null : items[pointed];
  preview.hidden = !item;
  if (!item) return;
  preview.style.top = `${percent(pointed)}%`;
  previewTitle.textContent = item.title;
  previewReply.textContent = item.reply;
  previewReply.hidden = !item.reply;
  hit.setAttribute('aria-label', `Jump to message: ${item.title}`);
}
function setHovered(index) {
  if (index === pointed) return;
  pointed = index;
  paintHover();
}

// Brightens the strips whose turns are on screen and finds the turn at the top of the view.
function syncView() {
  cancelAnimationFrame(viewFrame);
  viewFrame = requestAnimationFrame(() => {
    if (timeline.hidden) return;
    const view = thread.getBoundingClientRect();
    const tops = items.map(item => item.target.getBoundingClientRect().top);
    current = null;
    items.forEach((item, index) => {
      const start = tops[index];
      const end = index + 1 < tops.length ? tops[index + 1] : Infinity;
      item.strip.dataset.inView = String(start < view.bottom && end > view.top);
      if (start <= view.top + 25) current = index;
      else if (current === null && start < view.bottom) current = index;
    });
    const atEnd = thread.scrollHeight - thread.scrollTop - thread.clientHeight <= 1;
    previousStep.button.disabled = current === null || current === 0;
    nextStep.button.disabled = current === null || atEnd || current >= items.length - 1;
  });
}

function layoutTimeline() {
  timeline.hidden = items.length < 2;
  if (timeline.hidden) return;
  const rect = thread.getBoundingClientRect();
  const gutter = parseFloat(getComputedStyle(thread).paddingLeft) || 0;
  const hitWidth = Math.max(0, Math.min(40, Math.floor(gutter) - 12));
  timeline.classList.toggle('persistent', gutter >= PERSISTENT_GUTTER);
  timeline.classList.toggle('interactive', hitWidth >= MIN_HIT);
  timeline.style.left = `${rect.left}px`;
  timeline.style.top = `${rect.top}px`;
  timeline.style.height = `${rect.height}px`;
  rail.style.width = `${hitWidth}px`;
  rail.style.height = `${Math.min(Math.max(1, (items.length - 1) * STEP), Math.max(64, rect.height - 236))}px`;
  syncView();
}

new ResizeObserver(layoutTimeline).observe(thread);
addEventListener('resize', layoutTimeline);
thread.addEventListener('scroll', syncView, { passive: true });

hit.addEventListener('mousemove', event => setHovered(indexAt(event.clientY)));
hit.addEventListener('mouseleave', () => { if (document.activeElement !== hit) setHovered(null); });
hit.addEventListener('mousedown', event => event.preventDefault()); // A click shouldn't leave a focus ring.
hit.addEventListener('click', event => {
  const index = event.detail ? indexAt(event.clientY) : pointed;
  if (index !== null) jump(items[index]);
});
hit.addEventListener('focus', () => setHovered(pointed ?? current ?? 0));
hit.addEventListener('blur', () => setHovered(null));
hit.addEventListener('keydown', event => {
  const moves = { ArrowDown: (pointed ?? 0) + 1, ArrowUp: (pointed ?? 0) - 1, Home: 0, End: items.length - 1 };
  if (!(event.key in moves)) return;
  event.preventDefault();
  setHovered(Math.max(0, Math.min(items.length - 1, moves[event.key])));
});
previousStep.button.addEventListener('click', () => { if (current > 0) jump(items[current - 1]); });
nextStep.button.addEventListener('click', () => { if (current !== null) jump(items[current + 1]); });
// The wheel scrolls the thread underneath, so the rail never traps scrolling.
rail.addEventListener('wheel', event => {
  if (event.ctrlKey) return;
  event.preventDefault();
  const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? thread.clientHeight : 1;
  thread.scrollBy({ top: event.deltaY * unit });
}, { passive: false });

export function updateScrollTimeline(messages, nodes) {
  const replyByPrompt = new Map();
  let promptId;
  for (const message of messages) {
    if (message.senderId === 'you') promptId = message.id;
    else if (message.senderId !== 'system' && message.body) {
      const id = message.replyToId || promptId;
      if (id && !replyByPrompt.has(id)) replyByPrompt.set(id, message.body);
    }
  }
  const oldStrips = new Map(items.map(item => [item.id, item.strip]));
  items = [];
  for (const message of messages) {
    if (message.senderId !== 'you') continue;
    const target = nodes.get(message.id)?.node;
    if (!target?.isConnected) continue;
    let strip = oldStrips.get(message.id);
    oldStrips.delete(message.id);
    if (!strip) {
      strip = document.createElement('span');
      strip.className = 'scroll-timeline-strip';
      strip.setAttribute('aria-hidden', 'true');
    }
    items.push({
      id: message.id,
      target,
      strip,
      title: clean(message.body).slice(0, 180) || 'Message with attachments',
      reply: clean(replyByPrompt.get(message.id)).slice(0, 320)
    });
  }
  for (const strip of oldStrips.values()) strip.remove();
  items.forEach((item, index) => {
    item.strip.style.top = `${percent(index)}%`;
    hit.insertBefore(item.strip, preview);
  });
  if (pointed !== null && pointed >= items.length) pointed = null;
  paintHover();
  layoutTimeline();
}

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
  const length = Math.max(MIN_BAR, rect.height - 2 * INSET);
  indicator.style.height = `${length}px`;
  indicator.style.left = `${rect.right - EDGE - WIDTH}px`;
  indicator.style.top = `${rect.top + INSET}px`;
  const ratio = maxScroll() > 0 ? Math.min(1, Math.max(0, active.scrollTop / maxScroll())) : 0;
  const size = barLength(length);
  bar.style.height = `${size}px`;
  bar.style.transform = `translateY(${ratio * (length - size)}px)`;
}
// Follows layout changes (streaming replies, panel resizes) while shown; stops once fading out.
function loop() {
  place();
  frame = indicator.classList.contains('visible') ? requestAnimationFrame(loop) : 0;
}
function show(element) {
  clearTimeout(hideTimer);
  active = element;
  indicator.classList.add('visible');
  if (!frame) loop();
}
function hide() {
  clearTimeout(hideTimer);
  indicator.classList.remove('visible');
  cancelAnimationFrame(frame); frame = 0;
  active = null;
}
function scheduleHide() {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { if (!hovered && !dragging) hide(); }, HIDE_DELAY);
}

document.addEventListener('pointerover', event => {
  if (dragging || indicator.contains(event.target)) return;
  const element = timeline.contains(event.target) ? thread : scrollerFor(event.target);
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
