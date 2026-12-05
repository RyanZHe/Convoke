import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReactArtifact, compileReactComponent, importedModules, missingModules, TAILWIND_CDN } from '../src/react-artifacts.js';
import { artifactKind } from '../public/rich-content.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';

const COUNTER = `import React, { useState } from 'react';
import { Check } from 'lucide-react';
import './counter.css';
type Props = { start?: number };
export default function Counter({ start = 0 }: Props) {
  const [count, setCount] = useState(start);
  return <button onClick={() => setCount(count + 1)}><Check /> Clicked {count} {'</script><!--'}</button>;
}`;

test('JSX and TSX code blocks open as React previews', () => {
  assert.equal(artifactKind('jsx', 'export default () => <div />'), 'react');
  assert.equal(artifactKind('tsx', COUNTER), 'react');
  assert.equal(artifactKind('javascript', "import React from 'react';\nexport default function App() { return <main>Hi</main>; }"), 'react');
  assert.equal(artifactKind('js', 'function App() { const [a] = useState(0); return (<p>{a}</p>); }'), 'react');
  assert.equal(artifactKind('javascript', 'const total = items.reduce((a, b) => a + b, 0);'), null);
  assert.equal(artifactKind('ts', 'if (a < b) return a;'), null);
  assert.equal(artifactKind('html', '<h1>Hi</h1>'), 'html');
});

test('React sources compile with their imports listed and unknown packages flagged', () => {
  assert.deepEqual(importedModules(COUNTER), ['react', 'lucide-react', './counter.css']);
  assert.deepEqual(missingModules(COUNTER), ['lucide-react', './counter.css']);
  assert.deepEqual(missingModules("import { createRoot } from 'react-dom/client';\nconst x = require('react-dom');"), []);
  const code = compileReactComponent(COUNTER, 'tsx');
  assert.match(code, /createElement\(_lucidereact\.Check/);
  assert.doesNotMatch(code, /type Props/);
  assert.throws(() => compileReactComponent('export default function App() { return <div>; }', 'jsx'), error => error.status === 422 && /could not be compiled \(line 1/.test(error.message));
});

test('the preview page inlines React, keeps user code inside its script tag, and loads Tailwind only on request', async () => {
  const { html, missing } = await buildReactArtifact(COUNTER, { language: 'tsx' });
  assert.deepEqual(missing, ['lucide-react', './counter.css']);
  assert.match(html, /<div id="root"><\/div>/);
  assert.ok(html.includes('react.production.min.js') || html.includes('React'), 'React runtime is inlined');
  assert.equal((html.match(/<\/script/gi) || []).length, 4, 'only the four inline scripts close; nothing inside them ends a tag early');
  assert.equal((html.match(/<!--/g) || []).length, 0, 'no comment openers that would change how the scripts parse');
  assert.ok(html.includes('<\\/script><\\!--'), 'closing tags inside the component are escaped');
  assert.ok(!html.includes(TAILWIND_CDN));
  const styled = await buildReactArtifact('export default () => <p className="p-4">Hi</p>;', { tailwind: true });
  assert.ok(styled.html.includes(`<script src="${TAILWIND_CDN}"></script>`));
  await assert.rejects(buildReactArtifact('   '), /empty/);
});

test('the React preview endpoint builds pages and reports compile errors', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-react-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(path.join(dir, 'state.json'));
  store.data = seededData();
  const app = createApp({ store, env: {} });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.address().port}`;
  const post = body => fetch(`${base}/api/artifacts/react`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const ok = await post({ code: COUNTER, language: 'tsx' });
  assert.equal(ok.status, 200);
  const built = await ok.json();
  assert.match(built.html, /window\.__convokeComponent/);
  assert.deepEqual(built.missing, ['lucide-react', './counter.css']);
  const broken = await post({ code: 'export default function App() { return <div>; }', language: 'jsx' });
  assert.equal(broken.status, 422);
  assert.match((await broken.json()).error, /could not be compiled/);
  assert.equal((await post({ language: 'jsx' })).status, 400);
});
