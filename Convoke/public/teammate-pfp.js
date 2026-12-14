// Built-in teammate profile pictures: simple faces drawn in code, inside a ring that shows what the
// teammate is doing. They are first-party artwork under the project's MIT licence, so every build may
// ship them. Styles live in teammate-pfp.css; colours follow the app theme (or the system, on pages
// that set data-pfp-scheme="system" on the root element).
//
// States: idle (muted ring, resting eyes), working (turning arc), needs (pulsing warning ring),
// done (success ring, happy face). A custom photo gets the same ring in place of the face.

export const PFP_STATES = Object.freeze(['idle', 'working', 'needs', 'done']);
export const PFP_EXPRESSIONS = Object.freeze(['calm', 'active', 'attentive', 'happy', 'sleepy', 'sad']);
const STATE_EXPRESSIONS = { idle: 'calm', working: 'active', needs: 'attentive', done: 'happy' };

// A preset is a face shape and a colour. Hue and saturation feed the theme-aware colours in the CSS.
export const PFP_PRESETS = Object.freeze({
  'circle-blue': { shape: 'round', hue: 214, saturation: 70 },
  'circle-green': { shape: 'round', hue: 152, saturation: 46 },
  'circle-amber': { shape: 'round', hue: 38, saturation: 80 },
  'circle-rose': { shape: 'round', hue: 344, saturation: 62 },
  'square-violet': { shape: 'square', hue: 262, saturation: 52 },
  'square-teal': { shape: 'square', hue: 178, saturation: 48 },
  'blob-coral': { shape: 'blob', hue: 14, saturation: 68 },
  'blob-slate': { shape: 'blob', hue: 218, saturation: 16 },
});
export const DEFAULT_PFP_PRESET = 'circle-blue';
const AGENT_PRESETS = {
  codex: 'square-teal', claude: 'blob-coral', 'cursor-agent': 'blob-slate', antigravity: 'circle-blue',
  'opencode-go': 'square-violet', 'opencode-zen': 'circle-amber', openrouter: 'circle-rose',
};

export const pfpPreset = id => Object.hasOwn(PFP_PRESETS, id) ? id : DEFAULT_PFP_PRESET;
export const pfpState = value => PFP_STATES.includes(value) ? value : 'idle';
export const pfpExpression = (state, expression) => PFP_EXPRESSIONS.includes(expression) ? expression : STATE_EXPRESSIONS[pfpState(state)];

// A face described part by part instead of named, as an agent may choose for its desktop avatar
// (src/pet-expressions.js): brow -1 cross … 1 worried, eyes 0 shut … 1 wide, mouth -1 frown … 1 smile,
// open 0 closed … 1 wide open, blush 0 … 1. A part left out is not drawn, except the eyes, which rest half open.
export const PFP_FACE_RANGES = Object.freeze({ brow: [-1, 1], eyes: [0, 1], mouth: [-1, 1], open: [0, 1], blush: [0, 1] });

// The parts of `value` that are numbers, each held to its range and rounded to two places; null when none are.
export function pfpCustomFace(value) {
  if (!value || typeof value !== 'object') return null;
  const face = {};
  for (const [part, [min, max]] of Object.entries(PFP_FACE_RANGES)) {
    // `|| 0` turns -0 into 0.
    if (Number.isFinite(value[part])) face[part] = Math.round(Math.min(max, Math.max(min, value[part])) * 100) / 100 || 0;
  }
  return Object.keys(face).length ? face : null;
}
const faceText = face => face ? Object.entries(face).map(([part, number]) => `${part}=${number}`).join(' ') : '';

// A stable default for an agent or teammate id, so the same one always gets the same face.
export function agentPfpPreset(id) {
  if (Object.hasOwn(AGENT_PRESETS, id)) return AGENT_PRESETS[id];
  const names = Object.keys(PFP_PRESETS);
  let hash = 0;
  for (const char of String(id || '')) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  return names[hash % names.length];
}

// Custom photos come from this app (a same-origin path), a local blob, or an inline PNG/JPEG/WebP.
// Anything else, such as a remote URL that would leak a request, is refused.
export function safePfpImage(src) {
  if (typeof src !== 'string' || src.length > 4_000_000) return null;
  if (/^\/(?![/\\])[^\s]*$/.test(src)) return src;
  if (/^blob:/.test(src)) return src;
  if (/^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/]+=*$/i.test(src)) return src;
  return null;
}

// The drawing as plain data, [tag, attributes, children], so it can be checked without a DOM.
// The face sits inside a 64-unit square; the ring has radius 30.
const SHAPES = {
  round: ['circle', { cx: 32, cy: 32, r: 24.5 }],
  square: ['rect', { x: 10, y: 10, width: 44, height: 44, rx: 14 }],
  blob: ['path', { d: 'M33 7.6c12.6.6 23 10.1 23.4 22.9.4 14-9.4 25.6-23.4 26.1C19 57.1 7.6 47.4 7.5 33.4 7.4 19.3 19.4 7 33 7.6Z' }],
};
const eye = (cx, rx, ry, catchlight) => [
  ['ellipse', { class: 'tm-pfp-ink', cx, cy: 31, rx, ry }],
  ...(catchlight ? [['circle', { class: 'tm-pfp-catch', cx: cx + 1, cy: 29.6, r: 1 }]] : []),
];
const stroke = d => ['path', { class: 'tm-pfp-stroke', d }];
const EXPRESSIONS = {
  calm: () => [...eye(25, 2.5, 3.1), ...eye(39, 2.5, 3.1)],
  active: () => [...eye(25, 2.9, 3.7, true), ...eye(39, 2.9, 3.7, true)],
  attentive: () => [...eye(25, 3.2, 4.2, true), ...eye(39, 3.2, 4.2, true), stroke('M21.5 23.6l6-1.4'), stroke('M42.5 23.6l-6-1.4')],
  happy: () => [stroke('M22 32.5q3-4.2 6 0'), stroke('M36 32.5q3-4.2 6 0'), stroke('M28.5 39.5q3.5 3.2 7 0'),
    ['ellipse', { class: 'tm-pfp-cheek', cx: 19.5, cy: 37, rx: 3, ry: 1.8 }], ['ellipse', { class: 'tm-pfp-cheek', cx: 44.5, cy: 37, rx: 3, ry: 1.8 }]],
  sleepy: () => [stroke('M22 31.5q3 2.4 6 0'), stroke('M36 31.5q3 2.4 6 0')],
  sad: () => [...eye(25, 2.4, 2.9), ...eye(39, 2.4, 2.9), stroke('M21.5 26.4l6-1.8'), stroke('M42.5 26.4l-6-1.8'), stroke('M29 41.5q3-2.6 6 0')],
};

const at = number => Math.round(number * 100) / 100;
// Draws a face from pfpCustomFace, on the same grid as the named expressions: eyes at x 25 and 39 around y 31,
// the mouth centred under them at y 40.5.
function customFeatures({ brow, eyes = 0.6, mouth, open = 0, blush = 0 }) {
  const parts = [];
  const shut = eyes < 0.15;
  for (const cx of [25, 39]) {
    // Shut eyes curve up when the mouth smiles, and droop otherwise.
    if (shut) parts.push(stroke(mouth > 0.2 ? `M${cx - 3} 32.5q3-4.2 6 0` : `M${cx - 3} 31.5q3 2.4 6 0`));
    else parts.push(...eye(cx, at(2 + 1.2 * eyes), at(1 + 3.2 * eyes), eyes >= 0.7));
  }
  if (brow !== undefined) {
    // Brows sit just above the eyes, so wide eyes raise them. They tilt about their middle: inner ends up when worried.
    const y = (shut ? 29 : 30 - 3.2 * eyes) - 3.2, tilt = 1.1 * brow;
    for (const [outer, inner] of [[21.5, 27.5], [42.5, 36.5]]) parts.push(stroke(`M${outer} ${at(y + tilt)}L${inner} ${at(y - tilt)}`));
  }
  if (mouth !== undefined || open >= 0.05) {
    const curve = mouth ?? 0, y = at(40.5 - curve);
    if (open < 0.05) parts.push(stroke(`M28.5 ${y}q3.5 ${at(3.6 * curve)} 7 0`));
    else {
      // An open mouth: the upper lip follows the smile or frown and lifts as the mouth opens; the lower lip is a
      // rounded curve, its control points straight below the corners, placed so the opening is `gap` deep in the
      // middle (a cubic reaches 3/4 of its control depth there, a quadratic 1/2). It narrows toward an O.
      const width = at(7 - 1.5 * open), upper = 3 * curve - 2 * open, gap = 1.5 + 4 * open, lower = at((gap + upper / 2) / 0.75);
      parts.push(['path', { class: 'tm-pfp-mouth', d: `M${at(32 - width / 2)} ${y}q${at(width / 2)} ${at(upper)} ${width} 0c0 ${lower} ${-width} ${lower} ${-width} 0Z` }]);
    }
  }
  if (blush >= 0.05) {
    for (const cx of [19.5, 44.5]) parts.push(['ellipse', { class: 'tm-pfp-cheek', cx, cy: 37, rx: 3, ry: 1.8, 'fill-opacity': blush }]);
  }
  return parts;
}

// The eyes, brows and mouth: a described face when there is one, otherwise the named expression.
export function pfpFeatures(expression, face) {
  const custom = pfpCustomFace(face);
  return ['g', { class: 'tm-pfp-expression' }, custom ? customFeatures(custom) : EXPRESSIONS[pfpExpression('idle', expression)]()];
}

export function pfpFace(preset, expression, face) {
  const { shape } = PFP_PRESETS[pfpPreset(preset)];
  const [tag, attrs] = SHAPES[shape];
  return ['g', { class: 'tm-pfp-face' }, [
    [tag, { ...attrs, class: 'tm-pfp-face-bg' }],
    ['ellipse', { class: 'tm-pfp-shine', cx: 24, cy: 18, rx: 9, ry: 5, transform: 'rotate(-24 24 18)' }],
    pfpFeatures(expression, face),
  ]];
}

export function pfpDrawing({ preset, expression, face, photo = false } = {}) {
  return ['svg', { class: 'tm-pfp-svg', viewBox: '0 0 64 64', 'aria-hidden': 'true', focusable: 'false' }, [
    ['circle', { class: 'tm-pfp-track', cx: 32, cy: 32, r: 30, pathLength: 100 }],
    ['circle', { class: 'tm-pfp-arc', cx: 32, cy: 32, r: 30, pathLength: 100 }],
    ...(photo ? [] : [pfpFace(preset, expression, face)]),
  ]];
}

const SVG = 'http://www.w3.org/2000/svg';
function build(doc, [tag, attrs, children = []]) {
  const node = doc.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  for (const item of children) node.append(build(doc, item));
  return node;
}

const STATE_WORDS = { idle: 'Idle', working: 'Working', needs: 'Needs you', done: 'Done' };

function reducedMotion(win) {
  try { return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches); }
  catch { return false; }
}

function showStatusBubble(root, text) {
  const doc = root.ownerDocument;
  if (!doc || !text) return;
  let bubble = root.querySelector('.tm-pfp-bubble');
  if (!bubble) {
    bubble = doc.createElement('span');
    bubble.className = 'tm-pfp-bubble';
    bubble.setAttribute('role', 'status');
    root.append(bubble);
  }
  bubble.textContent = String(text).slice(0, 80);
  root.dataset.bubble = 'true';
  clearTimeout(root._pfpBubbleTimer);
  root._pfpBubbleTimer = setTimeout(() => {
    delete root.dataset.bubble;
  }, 2400);
}

// Wires hover eye-glance (respecting prefers-reduced-motion) and click bounce + brief status bubble.
export function attachPfpInteractions(root) {
  if (!root || root._pfpInteractive) return root;
  root._pfpInteractive = true;
  root.dataset.interactive = 'true';
  const win = root.ownerDocument?.defaultView || globalThis;

  root.addEventListener('pointermove', event => {
    if (reducedMotion(win)) return;
    const rect = root.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width - 0.5) * 2));
    const ny = Math.max(-1, Math.min(1, ((event.clientY - rect.top) / rect.height - 0.5) * 2));
    root.style.setProperty('--pfp-look-x', `${(nx * 2.2).toFixed(2)}px`);
    root.style.setProperty('--pfp-look-y', `${(ny * 1.8).toFixed(2)}px`);
  });

  root.addEventListener('pointerleave', () => {
    root.style.setProperty('--pfp-look-x', '0px');
    root.style.setProperty('--pfp-look-y', '0px');
  });

  root.addEventListener('click', () => {
    if (!reducedMotion(win)) {
      delete root.dataset.bounce;
      // Trigger bounce cleanly on next frame.
      root.dataset.bounce = 'true';
      clearTimeout(root._pfpBounceTimer);
      root._pfpBounceTimer = setTimeout(() => { delete root.dataset.bounce; }, 380);
    }
    const line = root.dataset.statusText || STATE_WORDS[pfpState(root.dataset.state)] || 'Idle';
    showStatusBubble(root, line);
  });

  return root;
}

// One profile picture. `image` replaces the face with a custom photo; `label` names it for screen readers;
// `face` (see pfpCustomFace) draws a described face in place of `expression`.
export function createPfp({ preset, image, state, expression, face, label = 'Teammate', statusText = '', interactive = false } = {}, doc = globalThis.document) {
  const photo = safePfpImage(image);
  const chosen = pfpPreset(preset);
  const root = doc.createElement('span');
  root.className = 'tm-pfp';
  root.setAttribute('role', 'img');
  root.dataset.preset = chosen;
  root.dataset.label = String(label).slice(0, 80);
  const { hue, saturation } = PFP_PRESETS[chosen];
  // CSSOM custom properties, which the app's style-src policy allows (style attributes are not).
  root.style.setProperty('--pfp-hue', String(hue));
  root.style.setProperty('--pfp-sat', `${saturation}%`);
  root.append(build(doc, pfpDrawing({ preset: chosen, expression: pfpExpression(state, expression), face, photo: Boolean(photo) })));
  if (photo) {
    const img = doc.createElement('img');
    img.className = 'tm-pfp-photo';
    img.alt = '';
    img.draggable = false;
    img.decoding = 'async';
    img.src = photo;
    root.dataset.photo = 'true';
    root.append(img);
  }
  const dot = doc.createElement('span');
  dot.className = 'tm-pfp-dot';
  dot.setAttribute('aria-hidden', 'true');
  root.append(dot);
  updatePfp(root, { state, expression, face, statusText });
  if (interactive) attachPfpInteractions(root);
  return root;
}

// Moves a picture to a new state, face, tooltip, or photo. Unchanged values touch nothing, so it is cheap to call often.
// Like `expression`, a `face` left out means none: the picture shows the named expression again.
export function updatePfp(root, { state, expression, face, label, statusText, image, preset } = {}) {
  const doc = root.ownerDocument;
  if (preset !== undefined) {
    const chosen = pfpPreset(preset);
    if (root.dataset.preset !== chosen) {
      root.dataset.preset = chosen;
      const { hue, saturation } = PFP_PRESETS[chosen];
      root.style.setProperty('--pfp-hue', String(hue));
      root.style.setProperty('--pfp-sat', `${saturation}%`);
    }
  }
  if (image !== undefined) {
    const photo = safePfpImage(image);
    const existingImg = root.querySelector('.tm-pfp-photo');
    if (photo) {
      if (existingImg) {
        if (existingImg.getAttribute('src') !== photo) existingImg.src = photo;
      } else {
        const img = doc.createElement('img');
        img.className = 'tm-pfp-photo';
        img.alt = '';
        img.draggable = false;
        img.decoding = 'async';
        img.src = photo;
        root.dataset.photo = 'true';
        const dot = root.querySelector('.tm-pfp-dot');
        root.insertBefore(img, dot || null);
      }
      root.querySelector('.tm-pfp-face')?.remove();
    } else if (existingImg) {
      existingImg.remove();
      delete root.dataset.photo;
      const svg = root.querySelector('.tm-pfp-svg');
      if (svg && !svg.querySelector('.tm-pfp-face')) {
        svg.append(build(doc, pfpFace(root.dataset.preset, root.dataset.expression || 'calm', root._pfpFace)));
      }
    }
  }
  const nextState = pfpState(state ?? root.dataset.state);
  const nextExpression = pfpExpression(nextState, expression);
  const nextFace = pfpCustomFace(face);
  if (label !== undefined) root.dataset.label = String(label).slice(0, 80);
  if (statusText !== undefined) {
    const clean = String(statusText || '').trim().slice(0, 120);
    if (clean) root.dataset.statusText = clean;
    else delete root.dataset.statusText;
  }
  if (root.dataset.state !== nextState) root.dataset.state = nextState;
  if (root.dataset.expression !== nextExpression || (root.dataset.face || '') !== faceText(nextFace)) {
    root.dataset.expression = nextExpression;
    if (nextFace) root.dataset.face = faceText(nextFace);
    else delete root.dataset.face;
    root._pfpFace = nextFace;
    const holder = root.querySelector('.tm-pfp-expression');
    if (holder) holder.replaceWith(build(doc, pfpFeatures(nextExpression, nextFace)));
  }
  const spoken = `${root.dataset.label}: ${STATE_WORDS[nextState]}`;
  if (root.getAttribute('aria-label') !== spoken) root.setAttribute('aria-label', spoken);
  const tip = root.dataset.statusText || spoken;
  if (root.getAttribute('title') !== tip) root.setAttribute('title', tip);
  return root;
}
