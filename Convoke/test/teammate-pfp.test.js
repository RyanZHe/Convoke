import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { buildConfig, NONCOMMERCIAL_ART } from '../electron-builder.cjs';
import { characterArtIds } from '../src/pet.js';
import { POSES, POSE_PFP } from '../public/pet-mood.js';
import {
  agentPfpPreset, DEFAULT_PFP_PRESET, PFP_EXPRESSIONS, PFP_FACE_RANGES, PFP_PRESETS, PFP_STATES, pfpCustomFace, pfpDrawing, pfpExpression, pfpPreset, pfpState, safePfpImage,
} from '../public/teammate-pfp.js';

const flatten = node => [node, ...(node[2] || []).flatMap(flatten)];

test('built-in pictures cover the four states, each with its own face, and fall back safely', () => {
  assert.deepEqual(PFP_STATES, ['idle', 'working', 'needs', 'done']);
  assert.deepEqual(PFP_STATES.map(state => pfpExpression(state)), ['calm', 'active', 'attentive', 'happy']);
  assert.equal(pfpState('asleep'), 'idle');
  assert.equal(pfpExpression('working', 'sleepy'), 'sleepy', 'a chosen face wins over the state default');
  assert.equal(pfpExpression('working', 'grin'), 'active');
  assert.equal(pfpPreset('neon-unicorn'), DEFAULT_PFP_PRESET);
  for (const [name, preset] of Object.entries(PFP_PRESETS)) {
    assert.match(name, /^(?:circle|square|blob)-[a-z]+$/);
    assert.ok(preset.hue >= 0 && preset.hue < 360 && preset.saturation > 0 && preset.saturation <= 100, name);
  }
});

test('every agent and unknown id gets a stable preset', () => {
  for (const id of ['codex', 'claude', 'cursor-agent', 'antigravity', 'opencode-go', 'opencode-zen', 'openrouter', 'tm_release_scout', '', undefined]) {
    assert.ok(Object.hasOwn(PFP_PRESETS, agentPfpPreset(id)), String(id));
    assert.equal(agentPfpPreset(id), agentPfpPreset(id));
  }
  assert.notEqual(agentPfpPreset('codex'), agentPfpPreset('claude'));
});

test('drawings are self-contained first-party SVG with one face per expression', () => {
  const faces = new Set();
  for (const preset of Object.keys(PFP_PRESETS)) {
    for (const expression of PFP_EXPRESSIONS) {
      const nodes = flatten(pfpDrawing({ preset, expression }));
      const text = JSON.stringify(nodes);
      // No images, links, fonts, scripts, or inline styles: nothing to license or load, and nothing the CSP blocks.
      assert.doesNotMatch(text, /href|url\(|<|image|script|style|font/i, `${preset} ${expression}`);
      assert.ok(nodes.every(([tag]) => ['svg', 'g', 'circle', 'ellipse', 'rect', 'path'].includes(tag)));
      assert.equal(nodes.filter(([, attrs]) => attrs.class === 'tm-pfp-face-bg').length, 1);
      if (preset === DEFAULT_PFP_PRESET) faces.add(JSON.stringify(nodes.find(([, attrs]) => attrs.class === 'tm-pfp-expression')));
    }
  }
  assert.equal(faces.size, PFP_EXPRESSIONS.length, 'each expression looks different');
  const photo = flatten(pfpDrawing({ photo: true }));
  assert.ok(photo.some(([, attrs]) => attrs.class === 'tm-pfp-arc'), 'a custom photo keeps the status ring');
  assert.ok(!photo.some(([, attrs]) => attrs.class === 'tm-pfp-face'), 'and replaces the face');
});

test('a described face keeps only numbers, each held to its range', () => {
  assert.deepEqual(Object.keys(PFP_FACE_RANGES), ['brow', 'eyes', 'mouth', 'open', 'blush']);
  assert.deepEqual(pfpCustomFace({ blush: 3, brow: -0.004, eyes: 0.456, mouth: '1', open: NaN, grin: 1 }), { brow: 0, eyes: 0.46, blush: 1 });
  assert.ok(Object.is(pfpCustomFace({ brow: -0.004 }).brow, 0), 'no negative zero');
  for (const value of [null, undefined, 'eyes=1', 7, [], {}, { mouth: Infinity }]) assert.equal(pfpCustomFace(value), null, JSON.stringify(value));
});

test('described faces are drawn from the same safe shapes, and each part shows only when asked for', () => {
  const features = face => flatten(pfpDrawing({ preset: 'blob-coral', expression: 'calm', face })).find(([, attrs]) => attrs.class === 'tm-pfp-expression');
  const parts = face => flatten(features(face)).slice(1);
  const corners = [-1, 0, 0.5, 1];
  const drawn = new Set();
  for (const brow of corners) for (const eyes of [0, 0.3, 0.6, 1]) for (const mouth of corners) for (const open of [0, 0.04, 0.6, 1]) {
    const node = features({ brow, eyes, mouth, open, blush: 1 });
    const text = JSON.stringify(node);
    assert.doesNotMatch(text, /href|url\(|<|image|script|style|font|NaN|Infinity|null|undefined/i, text);
    assert.ok(flatten(node).every(([tag]) => ['g', 'ellipse', 'circle', 'path'].includes(tag)));
    drawn.add(text);
  }
  assert.equal(drawn.size, 4 * 4 * 4 * 4 - 4 * 4 * 4, 'every face differs, except that a mouth under 0.05 open is closed');
  // Only the eyes are drawn by default, half open.
  assert.deepEqual(parts({ eyes: 0.6 }).map(([, attrs]) => attrs.class), ['tm-pfp-ink', 'tm-pfp-ink']);
  assert.deepEqual(parts({ blush: 0 }), parts({ eyes: 0.6 }));
  assert.deepEqual(parts({ brow: 0, mouth: 0, open: 0.5, blush: 0.4 }).map(([, attrs]) => attrs.class),
    ['tm-pfp-ink', 'tm-pfp-ink', 'tm-pfp-stroke', 'tm-pfp-stroke', 'tm-pfp-mouth', 'tm-pfp-cheek', 'tm-pfp-cheek']);
  assert.equal(parts({ blush: 0.4 }).find(([, attrs]) => attrs.class === 'tm-pfp-cheek')[1]['fill-opacity'], 0.4);
  // Shut eyes smile with the mouth and droop without it, like the happy and sleepy faces.
  assert.deepEqual(parts({ eyes: 0, mouth: 1 }).slice(0, 2), flatten(pfpDrawing({ expression: 'happy' })).filter(([, attrs]) => attrs.class === 'tm-pfp-stroke').slice(0, 2));
  assert.deepEqual(parts({ eyes: 0 }), flatten(pfpDrawing({ expression: 'sleepy' })).filter(([, attrs]) => attrs.class === 'tm-pfp-stroke'));
  // Worried brows lift their inner ends, cross ones lower them.
  const browY = brow => parts({ brow }).filter(([, attrs]) => attrs.class === 'tm-pfp-stroke')[0][1].d.match(/^M21\.5 ([\d.]+)L27\.5 ([\d.]+)$/).slice(1).map(Number);
  assert.ok(browY(1)[1] < browY(1)[0] && browY(-1)[1] > browY(-1)[0]);
  // Nothing readable draws the named expression.
  assert.deepEqual(features({ mouth: 'wide' }), features(undefined));
});

test('custom photos load only from the app, a blob, or inline PNG/JPEG/WebP data', () => {
  for (const src of ['/api/teammates/tm_1/pfp', 'blob:http://127.0.0.1/abc', 'data:image/png;base64,iVBORw0KGgo=', 'data:image/webp;base64,UklGRg==']) assert.equal(safePfpImage(src), src);
  for (const src of ['https://example.com/a.png', '//example.com/a.png', '/\\example.com', 'javascript:alert(1)', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:text/html,hi', '/a b.png', '', null, 42]) {
    assert.equal(safePfpImage(src), null, String(src));
  }
});

test('the stylesheet animates rings without motion for people who ask for less', async () => {
  const css = await readFile(new URL('../public/teammate-pfp.css', import.meta.url), 'utf8');
  for (const state of ['working', 'needs', 'done']) assert.match(css, new RegExp(`data-state="${state}"`));
  assert.match(css, /prefers-reduced-motion: reduce[\s\S]*animation: none/);
  assert.match(css, /data-interactive="true"\]:hover/, 'interactive hover lift is styled');
  assert.match(css, /--pfp-look-x/, 'interactive eye glance uses CSS custom properties');
  assert.match(css, /data-bounce="true"/, 'interactive click bounce is styled');
  assert.match(css, /:root\[data-theme="light"\] \.tm-pfp/, 'follows the app theme');
  assert.match(css, /\.tm-pfp-mouth \{ fill: var\(--pfp-ink\)/, 'an open mouth is filled with the face ink');
  assert.match(css, /prefers-color-scheme: light[\s\S]*data-pfp-scheme="system"/, 'and the system theme in avatar windows');
  assert.doesNotMatch(css, /url\(|@import/);
});

test('each desktop avatar pose maps to a ring state and a face', () => {
  assert.deepEqual(Object.keys(POSE_PFP).sort(), [...POSES].sort());
  for (const [state, expression] of Object.values(POSE_PFP)) {
    assert.ok(PFP_STATES.includes(state) && PFP_EXPRESSIONS.includes(expression));
  }
  assert.deepEqual(POSE_PFP.alert, ['needs', 'attentive']);
  assert.deepEqual(POSE_PFP.working, ['working', 'active']);
});

test('no file in the app folder takes the place of an npm script command on Windows', async () => {
  // npm runs scripts through cmd.exe, which looks in the current folder before PATH and tries each
  // PATHEXT extension, so electron-builder.js would open in Windows Script Host instead of the CLI.
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const names = (await readdir(new URL('..', import.meta.url))).map(name => name.toLowerCase());
  const runnable = ['.com', '.exe', '.bat', '.cmd', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.msc'];
  for (const script of Object.values(pkg.scripts)) {
    const command = script.trim().split(/\s+/)[0].toLowerCase();
    const shadow = runnable.map(ext => command + ext).find(name => names.includes(name));
    assert.equal(shadow, undefined, `${shadow} would run instead of ${command} on Windows`);
  }
});

test('packaged builds leave out the non-commercial character art unless a non-commercial build asks for it', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.build, undefined, 'electron-builder.cjs is the only build configuration');
  assert.deepEqual(NONCOMMERCIAL_ART, ['public/pet/**']);
  const commercial = buildConfig({});
  assert.ok(commercial.files.includes('!public/pet/**'));
  assert.ok(commercial.files.indexOf('!public/pet/**') > commercial.files.indexOf('public/**'), 'the exclusion follows the folder it trims');
  assert.ok(!buildConfig({ CONVOKE_AVATAR_ART: 'characters' }).files.some(pattern => pattern.startsWith('!')));
  assert.deepEqual(buildConfig({ CONVOKE_AVATAR_ART: 'Characters' }).files, commercial.files, 'only the exact flag includes them');
  assert.ok(!commercial.files.some(pattern => /pet-art/.test(pattern)), 'the pose sheets are never packaged');

  assert.deepEqual([...characterArtIds(['claude'], {})], ['claude'], 'sprites present in the build are used');
  assert.deepEqual([...characterArtIds(['claude'], { CONVOKE_AVATAR_ART: 'builtin' })], [], 'unless built-in art is forced');
});
