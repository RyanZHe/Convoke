import test from 'node:test';
import assert from 'node:assert/strict';
import {
  commandCandidates,
  parseSlashCommand,
  renderCommandTokens,
  installMentionAutocomplete,
  mentionQueryAt,
  filterMentionCandidates,
  applyMention,
} from '../public/mention-autocomplete.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';

function createFakeDom() {
  class FakeClassList {
    constructor(el) { this.el = el; this.set = new Set(); }
    syncFromString(str) {
      this.set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }
    toString() { return [...this.set].join(' '); }
    add(...names) { names.forEach(n => this.set.add(n)); }
    remove(...names) { names.forEach(n => this.set.delete(n)); }
    contains(name) { return this.set.has(name); }
    toggle(name, force) {
      const next = force === undefined ? !this.set.has(name) : Boolean(force);
      if (next) this.set.add(name);
      else this.set.delete(name);
      return next;
    }
  }

  class FakeElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this.children = [];
      this.childNodes = [];
      this.attrs = new Map();
      this.dataset = {};
      this.hidden = false;
      this.listeners = new Map();
      this.classList = new FakeClassList(this);
      this.value = '';
      this.selectionStart = 0;
      this.selectionEnd = 0;
      this.focused = false;
    }
    get className() { return this.classList.toString(); }
    set className(val) { this.classList.syncFromString(val); }
    get textContent() {
      return this.childNodes.map(n => (typeof n === 'string' ? n : n.textContent)).join('');
    }
    set textContent(val) {
      this.children = [];
      this.childNodes = val === '' || val == null ? [] : [String(val)];
    }
    append(...nodes) {
      for (const node of nodes) {
        if (typeof node === 'string') {
          this.childNodes.push(node);
        } else if (node) {
          this.childNodes.push(node);
          this.children.push(node);
        }
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.childNodes = [];
      this.append(...nodes);
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    removeAttribute(k) { this.attrs.delete(k); }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatchEvent(event) {
      const list = this.listeners.get(event.type) || [];
      for (const fn of list) {
        fn(event);
        if (event._immediateStopped) break;
      }
    }
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
    focus() { this.focused = true; }
    scrollIntoView() {}
    querySelectorAll(selector) {
      const cls = selector.startsWith('.') ? selector.slice(1) : null;
      const out = [];
      const walk = node => {
        for (const child of node.children) {
          if (cls ? child.classList.contains(cls) : child.tagName === selector.toUpperCase()) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
  }

  const document = {
    activeElement: null,
    createElement: tag => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
  };
  return { document, FakeElement };
}

test('mentionQueryAt detects @queries at word boundaries and ignores emails', () => {
  assert.deepEqual(mentionQueryAt('@cl', 3), { start: 0, end: 3, query: 'cl' });
  assert.deepEqual(mentionQueryAt('Hey @codex check this', 10), { start: 4, end: 10, query: 'codex' });
  assert.deepEqual(mentionQueryAt('Ask (@', 6), { start: 5, end: 6, query: '' });
  assert.equal(mentionQueryAt('me@codex', 8), null);
  assert.equal(mentionQueryAt('plain text', 10), null);
});

test('filterMentionCandidates ranks prefix matches before substring matches', () => {
  const candidates = [
    { alias: 'codex', label: 'Codex' },
    { alias: 'claude', label: 'Claude' },
    { alias: 'cursor', label: 'Cursor' },
    { alias: 'all', label: 'Everyone' },
  ];
  assert.deepEqual(filterMentionCandidates(candidates, 'c').map(c => c.alias), ['codex', 'claude', 'cursor']);
  assert.deepEqual(filterMentionCandidates(candidates, 'la').map(c => c.alias), ['claude']);
  assert.deepEqual(filterMentionCandidates(candidates, 'every').map(c => c.alias), ['all']);
  assert.deepEqual(filterMentionCandidates(candidates, '').map(c => c.alias), ['codex', 'claude', 'cursor', 'all']);
});

test('applyMention replaces the partial token and places the cursor after a space', () => {
  const match = mentionQueryAt('Hi @cl please', 6);
  assert.deepEqual(applyMention('Hi @cl please', match, 'claude'), {
    text: 'Hi @claude please',
    cursor: 11,
  });
  const endMatch = mentionQueryAt('Ping @', 6);
  assert.deepEqual(applyMention('Ping @', endMatch, 'all'), {
    text: 'Ping @all ',
    cursor: 10,
  });
});

test('the server serves the mention autocomplete module for the browser', async t => {
  const app = createApp({ store: { data: seededData(), save() {} }, env: {} });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${app.address().port}/mention-autocomplete.js`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/javascript/);
  assert.match(await response.text(), /installMentionAutocomplete/);
});

test('slash commands filter by command, subcommand, and option values while leaving task text alone', () => {
  const options = (text, opts) => commandCandidates(text, opts).map(item => item.alias);
  assert.deepEqual(options('/'), ['/goal', '/loop', '/research', '/teammate']);
  assert.deepEqual(options('/b'), ['/bot'], '/bot is listed once typed');
  assert.deepEqual(options('/teammate watch CI'), []);
  assert.deepEqual(options('/GO'), ['/goal']);
  assert.deepEqual(options('/re'), ['/research']);
  assert.deepEqual(options('/research p'), ['/research pause']);
  assert.ok(options('/research ').includes('/research setup'));
  assert.ok(options('/research ').includes('/research finalize'));
  assert.deepEqual(options('/goal p'), ['/goal pause']);
  assert.ok(options('/loop --').includes('/loop --reviewer'));
  assert.deepEqual(options('/goal fix the build'), []);
  assert.deepEqual(options('use /goal'), []);

  // Multi-stage option value completions
  assert.deepEqual(options('/goal --budget '), ['/goal --budget 10000', '/goal --budget 25000', '/goal --budget 50000', '/goal --budget 100000']);
  assert.deepEqual(options('/goal --budget 5'), ['/goal --budget 50000']);
  assert.deepEqual(options('/goal --budget 50000 fix it'), []);
  assert.deepEqual(options('/loop --every '), ['/loop --every 15m', '/loop --every 30m', '/loop --every 1h', '/loop --every 6h', '/loop --every 1d']);
  assert.deepEqual(options('/loop --every 3'), ['/loop --every 30m']);
  assert.deepEqual(options('/loop --every 2h '), []);
  assert.deepEqual(options('/loop --every 2h -'), ['/loop --every 2h --reviewer']);
  assert.deepEqual(options('/loop --reviewer cl'), ['/loop --reviewer claude']);
  assert.deepEqual(options('/loop --reviewer=cl'), ['/loop --reviewer=claude']);
  assert.deepEqual(options('/loop --every 2h --reviewer c'), ['/loop --every 2h --reviewer codex', '/loop --every 2h --reviewer claude', '/loop --every 2h --reviewer cursor']);
  assert.deepEqual(
    options('/loop --reviewer ', { reviewers: [{ alias: 'claude', label: 'Claude' }] }),
    ['/loop --reviewer claude'],
  );
});

test('parseSlashCommand parses /goal and /loop variants, chained flags, and validation warnings', () => {
  assert.equal(parseSlashCommand('plain message'), null);
  assert.equal(parseSlashCommand('/looping fast'), null);

  const bareGoal = parseSlashCommand('/goal');
  assert.equal(bareGoal.command, '/goal');
  assert.equal(bareGoal.instant, true);
  assert.equal(bareGoal.readyToRun, true);
  assert.equal(bareGoal.body, '');

  const pauseGoal = parseSlashCommand('  /goal pause');
  assert.equal(pauseGoal.instant, true);
  assert.equal(pauseGoal.tokens[1].text, 'pause');
  assert.equal(pauseGoal.tokens[1].tone, 'warning');

  // "pause" followed by objective text is an objective, matching src/goals.js
  const pauseObjective = parseSlashCommand('/goal pause the deploy script and verify logs');
  assert.equal(pauseObjective.instant, false);
  assert.equal(pauseObjective.tokens.length, 1);
  assert.equal(pauseObjective.body, 'pause the deploy script and verify logs');

  const budgeted = parseSlashCommand('/goal --budget 50000 Refactor auth');
  assert.equal(budgeted.readyToRun, true);
  assert.equal(budgeted.warning, null);
  assert.equal(budgeted.body, 'Refactor auth');
  assert.deepEqual(budgeted.tokens[1], {
    kind: 'kv',
    flag: '--budget',
    value: '50000',
    displayValue: '50,000',
    invalid: false,
  });

  const badBudget = parseSlashCommand('/goal --budget 0 Refactor auth');
  assert.equal(badBudget.readyToRun, false);
  assert.ok(badBudget.warning);
  assert.equal(badBudget.tokens[1].invalid, true);

  const schedule = parseSlashCommand('/loop --schedule');
  assert.equal(schedule.instant, true);
  assert.equal(schedule.readyToRun, true);
  assert.equal(schedule.tokens[1].text, '--schedule');
  assert.equal(schedule.tokens[1].tone, 'info');

  const extraSchedule = parseSlashCommand('/loop --schedule extra');
  assert.equal(extraSchedule.readyToRun, false);
  assert.ok(extraSchedule.warning);

  const chained = parseSlashCommand('/loop --every 2h --reviewer claude Audit open PRs');
  assert.equal(chained.readyToRun, true);
  assert.equal(chained.warning, null);
  assert.equal(chained.body, 'Audit open PRs');
  assert.equal(chained.tokens.length, 3);
  assert.equal(chained.tokens[1].flag, '--every');
  assert.equal(chained.tokens[1].displayValue, '2h');
  assert.equal(chained.tokens[2].flag, '--reviewer');
  assert.equal(chained.tokens[2].displayValue, 'claude');

  const eqReviewer = parseSlashCommand('/loop --reviewer=claude Fix parser');
  assert.equal(eqReviewer.readyToRun, true);
  assert.equal(eqReviewer.tokens[1].displayValue, 'claude');
  assert.equal(eqReviewer.body, 'Fix parser');

  const badReviewer = parseSlashCommand('/loop --reviewer bob Fix parser');
  assert.equal(badReviewer.readyToRun, false);
  assert.ok(badReviewer.warning);

  const badInterval = parseSlashCommand('/loop --every 0m Fix parser');
  assert.equal(badInterval.readyToRun, false);
  assert.ok(badInterval.warning);

  const bareResearch = parseSlashCommand('/research');
  assert.equal(bareResearch.command, '/research');
  assert.equal(bareResearch.instant, true);
  assert.equal(bareResearch.readyToRun, true);

  const researchFinalize = parseSlashCommand('/research finalize research/perf-win');
  assert.equal(researchFinalize.command, '/research');
  assert.equal(researchFinalize.instant, true);
  assert.equal(researchFinalize.tokens[1].flag, 'finalize');
  assert.equal(researchFinalize.tokens[1].displayValue, 'research/perf-win');

  const researchObj = parseSlashCommand('/research Cut build time by 30%');
  assert.equal(researchObj.command, '/research');
  assert.equal(researchObj.instant, false);
  assert.equal(researchObj.body, 'Cut build time by 30%');
});

test('renderCommandTokens builds structured pills with clean spacing and escapes untrusted values', () => {
  const prevDoc = globalThis.document;
  const { document } = createFakeDom();
  globalThis.document = document;
  try {
    const parent = document.createElement('div');
    renderCommandTokens(parent, parseSlashCommand('/loop --every 2h --reviewer claude Audit PRs'));
    assert.equal(parent.textContent, '/loop --every 2h --reviewer claude');
    assert.equal(parent.querySelectorAll('.cmd-pill').length, 1);
    assert.equal(parent.querySelectorAll('.cmd-kv-pill').length, 2);
    assert.equal(parent.querySelectorAll('svg').length, 1);

    const scheduleEl = document.createElement('div');
    renderCommandTokens(scheduleEl, parseSlashCommand('/loop --schedule'));
    assert.equal(scheduleEl.textContent, '/loop --schedule');
    assert.equal(scheduleEl.querySelectorAll('.cmd-arg-pill')[0].dataset.tone, 'info');

    // Untrusted text stays plain textContent (never HTML-injected)
    const xssEl = document.createElement('div');
    renderCommandTokens(xssEl, parseSlashCommand('/loop --reviewer <img/onerror=1> test'));
    assert.equal(xssEl.querySelectorAll('img').length, 0);
    assert.match(xssEl.textContent, /<img\/onerror=1>/);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('installMentionAutocomplete navigates command options cleanly across header and commits smartly', () => {
  const prevDoc = globalThis.document;
  const { document } = createFakeDom();
  globalThis.document = document;
  try {
    const textarea = document.createElement('textarea');
    const menu = document.createElement('div');
    menu.id = 'mentionMenu';
    menu.hidden = true;

    const controller = installMentionAutocomplete({
      textarea,
      menu,
      commandsEnabled: () => true,
      getCandidates: () => [],
    });

    const type = value => {
      textarea.value = value;
      textarea.selectionStart = textarea.selectionEnd = value.length;
      textarea.dispatchEvent({ type: 'input' });
    };
    const keydown = key => {
      const ev = {
        type: 'keydown',
        key,
        shiftKey: false,
        isComposing: false,
        defaultPrevented: false,
        _immediateStopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopImmediatePropagation() { this._immediateStopped = true; },
        stopPropagation() {},
      };
      textarea.dispatchEvent(ev);
      return ev;
    };

    // Typing "/" opens menu with header + 4 options
    type('/');
    assert.equal(controller.isOpen(), true);
    assert.equal(menu.classList.contains('is-command-menu'), true);
    assert.equal(menu.querySelectorAll('.command-menu-header').length, 1);
    assert.equal(menu.querySelectorAll('.mention-option').length, 4);
    assert.equal(textarea.getAttribute('aria-activedescendant'), 'composer-option-0');

    // ArrowDown moves to /loop (header is not counted as an option)
    keydown('ArrowDown');
    assert.equal(textarea.getAttribute('aria-activedescendant'), 'composer-option-1');

    // Tab commits "/loop " with trailing space and opens /loop options
    keydown('Tab');
    assert.equal(textarea.value, '/loop ');
    assert.equal(controller.isOpen(), true);
    assert.equal(menu.querySelectorAll('.mention-option').length, 4);

    // ArrowDown twice selects --schedule (index 2) and commits WITHOUT trailing space
    keydown('ArrowDown');
    keydown('ArrowDown');
    keydown('Enter');
    assert.equal(textarea.value, '/loop --schedule');
    assert.equal(controller.isOpen(), false);

    // Typing "/goal " opens options, but pressing Enter without navigating lets bare "/goal" submit
    type('/goal ');
    assert.equal(controller.isOpen(), true);
    const submitEnter = keydown('Enter');
    assert.equal(submitEnter.defaultPrevented, false);
    assert.equal(controller.isOpen(), false);

    // Multi-stage flow: /loop --every -> interval -> optional - -> --reviewer -> agent
    type('/loop --every ');
    assert.equal(controller.isOpen(), true);
    keydown('ArrowDown'); // 30m
    keydown('Tab');
    assert.equal(textarea.value, '/loop --every 30m ');
    assert.equal(controller.isOpen(), false);

    type('/loop --every 30m -');
    assert.equal(controller.isOpen(), true);
    keydown('Tab');
    assert.equal(textarea.value, '/loop --every 30m --reviewer ');
    assert.equal(controller.isOpen(), true);
    keydown('ArrowDown'); // claude
    keydown('Tab');
    assert.equal(textarea.value, '/loop --every 30m --reviewer claude ');
    assert.equal(controller.isOpen(), false);
  } finally {
    globalThis.document = prevDoc;
  }
});
