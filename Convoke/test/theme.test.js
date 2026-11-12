import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../public/theme.js', import.meta.url), 'utf8');
function setup({ saved, dark = false, storageBlocked = false } = {}) {
  const listeners = {}, mediaListeners = {}, inputListeners = {};
  const selector = { value: '', addEventListener: (name, fn) => { inputListeners[name] = fn; } };
  const root = { dataset: {}, style: {} };
  let stored = saved, meta;
  const media = { matches: dark, addEventListener: (name, fn) => { mediaListeners[name] = fn; } };
  const document = {
    documentElement: root,
    querySelector: () => ({ setAttribute: (_, value) => { meta = value; } }),
    getElementById: () => selector,
    addEventListener: (name, fn) => { listeners[name] = fn; },
  };
  runInNewContext(script, {
    document,
    window: { matchMedia: () => media, addEventListener: (name, fn) => { listeners[name] = fn; } },
    localStorage: {
      getItem: () => { if (storageBlocked) throw Error('blocked'); return stored; },
      setItem: (_, value) => { if (storageBlocked) throw Error('blocked'); stored = value; },
    },
  });
  return {
    root, selector, get stored() { return stored; }, get meta() { return meta; },
    ready: () => listeners.DOMContentLoaded(),
    choose(value) { selector.value = value; inputListeners.change({ target: selector }); },
    system(value) { media.matches = value; mediaListeners.change(); },
    storage(value) { listeners.storage({ key: 'convoke-theme', newValue: value }); },
  };
}

test('first paint follows system by default and for invalid saved preferences', () => {
  for (const saved of [undefined, 'invalid', 'system']) {
    const app = setup({ saved, dark: true });
    assert.equal(app.root.dataset.theme, 'dark');
    app.ready();
    assert.equal(app.selector.value, 'system');
    app.system(false);
    assert.equal(app.root.dataset.theme, 'light');
    assert.equal(app.root.style.colorScheme, 'light');
    assert.equal(app.meta, '#ffffff');
  }
});

test('explicit choices persist and ignore system changes until Follow system is chosen', () => {
  const app = setup({ saved: 'light', dark: true });
  assert.equal(app.root.dataset.theme, 'light');
  app.ready();
  app.choose('dark');
  assert.equal(app.stored, 'dark');
  app.system(false);
  assert.equal(app.root.dataset.theme, 'dark');
  app.choose('system');
  assert.equal(app.stored, 'system');
  assert.equal(app.root.dataset.theme, 'light');
  app.system(true);
  assert.equal(app.root.dataset.theme, 'dark');
});

test('other tabs synchronize the preference and clearing storage restores system mode', () => {
  const app = setup({ saved: 'dark' });
  app.ready();
  app.storage('light');
  assert.equal(app.root.dataset.theme, 'light');
  assert.equal(app.selector.value, 'light');
  app.storage(null);
  assert.equal(app.selector.value, 'system');
  app.system(true);
  assert.equal(app.root.dataset.theme, 'dark');
});

test('theme switching works when local storage is unavailable', () => {
  const app = setup({ storageBlocked: true });
  app.ready();
  app.choose('dark');
  assert.equal(app.root.dataset.theme, 'dark');
});
