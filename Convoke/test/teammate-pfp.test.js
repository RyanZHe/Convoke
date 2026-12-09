import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { buildConfig, NONCOMMERCIAL_ART } from '../electron-builder.cjs';
import { characterArtIds } from '../src/pet.js';
import { POSES, POSE_PFP } from '../public/pet-mood.js';
import {
  agentPfpPreset, DEFAULT_PFP_PRESET, PFP_EXPRESSIONS, PFP_PRESETS, PFP_STATES, pfpDrawing, pfpExpression, pfpPreset, pfpState, safePfpImage,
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
