import { avatarMood, POSE_PFP } from '/pet-mood.js';
import { agentPfpPreset, createPfp, updatePfp } from '/teammate-pfp.js';

// The desktop shell opens this page once per agent: /pet?agent=<runtime id>&name=<display name>&art=<character|builtin>.
// Character art is non-commercial fan art that only some builds include; every build has the built-in picture.
const params = new URLSearchParams(location.search);
const agent = /^[\w-]{1,40}$/.test(params.get('agent') || '') ? params.get('agent') : 'claude';
const agentName = (params.get('name') || 'Agent').slice(0, 40);
const bridge = globalThis.convokeAvatar;
const avatar = document.getElementById('avatar');
const bubble = document.getElementById('bubble');
const strip = document.getElementById('strip');
const mark = document.getElementById('mark');
const BUBBLE_MS = 4500;
const DRAG_SLOP = 4;

document.body.dataset.agent = agent;
avatar.setAttribute('aria-label', `${agentName} avatar`);
let pfp = null;
function useBuiltinArt() {
  if (pfp) return;
  pfp = createPfp({ preset: agentPfpPreset(agent), label: agentName });
  strip.remove();
  document.getElementById('sprite').append(pfp);
  document.body.dataset.art = 'builtin';
  document.body.dataset.ready = 'true';
}
if (params.get('art') === 'character') {
  document.body.dataset.art = 'character';
  strip.addEventListener('load', () => { document.body.dataset.ready = 'true'; });
  strip.addEventListener('error', useBuiltinArt, { once: true });
  strip.src = `/pet/${agent}.webp`;
} else useBuiltinArt();

const state = { activity: undefined, reaction: null, pettedAt: 0, hovering: false, lastActiveAt: Date.now() };
let seenOutcome = null;
let lastConversationId = null;
let shownText = '';
let bubbleTimer;

function showBubble(next) {
  clearTimeout(bubbleTimer);
  bubble.textContent = next.text;
  bubble.hidden = false;
  if (!next.sticky) bubbleTimer = setTimeout(() => { bubble.hidden = true; }, BUBBLE_MS);
}
function render() {
  const now = Date.now();
  const mood = avatarMood(state, now);
  if (mood.pose !== 'idle' && mood.pose !== 'sleeping') state.lastActiveAt = now;
  document.body.dataset.pose = mood.pose;
  // A face the agent drew shows on the built-in picture; character art has only its poses.
  if (pfp) { const [state, expression] = POSE_PFP[mood.pose] || POSE_PFP.idle; updatePfp(pfp, { state, expression, face: mood.face }); }
  document.body.dataset.scene = mood.motion || '';
  document.body.style.setProperty('--peer-direction', mood.direction || 1);
  mark.textContent = mood.mark || '';
  document.body.toggleAttribute('data-marked', Boolean(mood.mark));
  const text = mood.bubble?.text || '';
  if (text !== shownText) {
    shownText = text;
    if (mood.bubble) showBubble(mood.bubble);
    else { clearTimeout(bubbleTimer); bubble.hidden = true; }
  }
  avatar.title = mood.bubble ? `${agentName}: ${mood.bubble.detail}` : agentName;
}
bridge?.onScene(cue => { state.interaction = cue; render(); });
async function poll() {
  try {
    const response = await fetch('/api/pet');
    if (!response.ok) return;
    const { activity } = await response.json();
    state.activity = activity.agents[agent];
    if (state.activity && !state.interaction?.priority) state.interaction = null;
    if (state.activity) lastConversationId = state.activity.conversationId;
    const outcome = activity.outcomes[agent];
    // Replies that ended before this window opened are old news.
    if (seenOutcome !== null && outcome && outcome.seq !== seenOutcome) {
      state.reaction = { outcome: outcome.outcome, title: outcome.title, expression: outcome.expression, at: Date.now() };
      lastConversationId = outcome.conversationId;
    }
    seenOutcome = outcome?.seq ?? 0;
    render();
  } catch { /* the app is closing or restarting */ }
}
poll();
setInterval(poll, 1000);
setInterval(render, 500);

// The window ignores the mouse except over the character or its bubble, so the desktop behind stays clickable.
let interactive = false;
let pointer = null;
function setInteractive(next) {
  if (next === interactive) return;
  interactive = next;
  bridge?.setInteractive(next);
}
addEventListener('mousemove', event => {
  const over = Boolean(event.target instanceof Element && event.target.closest('#avatar, #bubble'));
  if (over !== state.hovering) { state.hovering = over; render(); }
  setInteractive(over || Boolean(pointer));
});
document.documentElement.addEventListener('mouseleave', () => {
  if (state.hovering) { state.hovering = false; render(); }
  if (!pointer) setInteractive(false);
});

avatar.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  avatar.setPointerCapture(event.pointerId);
  pointer = { id: event.pointerId, x: event.screenX, y: event.screenY, dragging: false };
});
avatar.addEventListener('pointermove', event => {
  if (!pointer || event.pointerId !== pointer.id) return;
  if (!pointer.dragging && Math.hypot(event.screenX - pointer.x, event.screenY - pointer.y) > DRAG_SLOP) {
    pointer.dragging = true;
    state.interaction = null;
    render();
    bridge?.dragStart();
  }
  if (pointer.dragging) bridge?.drag();
});
let justDragged = false;
function endPointer(event) {
  if (!pointer || event.pointerId !== pointer.id) return;
  if (pointer.dragging) { bridge?.dragEnd(); justDragged = true; setTimeout(() => { justDragged = false; }, 0); }
  pointer = null;
}
avatar.addEventListener('pointerup', endPointer);
avatar.addEventListener('pointercancel', endPointer);
avatar.addEventListener('click', () => {
  if (justDragged) return;
  state.pettedAt = Date.now();
  bridge?.pet();
  render();
});
avatar.addEventListener('dblclick', () => bridge?.open(lastConversationId));
addEventListener('contextmenu', event => { event.preventDefault(); bridge?.menu(); });
