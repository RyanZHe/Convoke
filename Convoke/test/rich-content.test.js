import test from 'node:test';
import assert from 'node:assert/strict';
import { artifactDocument, artifactKind, codeLanguage, compareCells, numericColumn, parseNumber, rowsToCsv, rowsToHtml, rowsToTsv, sortRows } from '../public/rich-content.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';

test('code blocks report their fence language', () => {
  assert.equal(codeLanguage('language-Python'), 'python');
  assert.equal(codeLanguage('hljs language-c++'), 'c++');
  assert.equal(codeLanguage(''), '');
  assert.equal(codeLanguage('TypeScript'), 'typescript');
  assert.equal(codeLanguage('a b'), '');
});

test('only HTML and SVG code blocks open as previews', () => {
  assert.equal(artifactKind('html', '<p>hi</p>'), 'html');
  assert.equal(artifactKind('', '<!DOCTYPE html><html></html>'), 'html');
  assert.equal(artifactKind('svg', '<svg></svg>'), 'svg');
  assert.equal(artifactKind('xml', '<?xml version="1.0"?>\n<svg viewBox="0 0 1 1"></svg>'), 'svg');
  assert.equal(artifactKind('xml', '<note></note>'), null);
  assert.equal(artifactKind('javascript', '<!doctype html>'), null);
  assert.equal(artifactKind('', 'plain text'), null);
  assert.match(artifactDocument('svg', '<svg></svg>'), /^<!doctype html>.*<body><svg><\/svg><\/body>/);
  assert.equal(artifactDocument('html', '<p>x</p>'), '<p>x</p>');
});

test('numbers parse with currency, grouping, percent and accounting negatives', () => {
  assert.equal(parseNumber('1,234.5'), 1234.5);
  assert.equal(parseNumber('$12'), 12);
  assert.equal(parseNumber('-€3.5'), -3.5);
  assert.equal(parseNumber('45%'), 45);
  assert.equal(parseNumber('(200)'), -200);
  assert.equal(parseNumber('−4'), -4);
  assert.equal(parseNumber('1e3'), 1000);
  for (const text of ['', 'abc', '12 ms', '1.2.3', 'v2']) assert.equal(parseNumber(text), null, text);
  assert.equal(numericColumn(['1', '2.5', '—', '']), true);
  assert.equal(numericColumn(['1', 'two']), false);
  assert.equal(numericColumn(['', '-']), false);
});

test('table rows sort stably, numerically or by natural text order, with blanks last', () => {
  const rows = [['b', '10'], ['a', '9'], ['c', ''], ['a2', '9']];
  assert.deepEqual(sortRows(rows, 1, 'asc', true).map(row => row[0]), ['a', 'a2', 'b', 'c']);
  assert.deepEqual(sortRows(rows, 0, 'desc', false).map(row => row[0]), ['c', 'b', 'a2', 'a']);
  assert.deepEqual(sortRows(rows, 0, null, false), rows);
  assert.ok(compareCells('item 2', 'item 10', false) < 0);
});

test('tables export as CSV, TSV and escaped HTML', () => {
  const rows = [['Name', 'Note'], ['A, Inc.', 'said "hi"'], ['B', 'two\nlines\tand tab']];
  assert.equal(rowsToCsv(rows), 'Name,Note\r\n"A, Inc.","said ""hi"""\r\nB,"two\nlines\tand tab"');
  assert.equal(rowsToTsv(rows), 'Name\tNote\nA, Inc.\tsaid "hi"\nB\ttwo lines and tab');
  assert.equal(rowsToHtml([['<b>'], ['a & b']]), '<table><thead><tr><th>&lt;b&gt;</th></tr></thead><tbody><tr><td>a &amp; b</td></tr></tbody></table>');
});

test('artifact frame is sandboxed, isolated from the app, and embeddable only by it', async t => {
  const server = createApp({ store: { data: seededData(), save() {} }, env: {}, accessToken: 'frame-token' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${base}/artifact-frame`)).status, 403);
  const response = await fetch(`${base}/artifact-frame`, { headers: { 'X-Convoke-Token': 'frame-token' } });
  assert.equal(response.status, 200);
  const policy = response.headers.get('content-security-policy');
  assert.match(policy, /^sandbox allow-scripts allow-modals;/);
  assert.doesNotMatch(policy, /allow-same-origin|allow-top-navigation|allow-popups/);
  assert.doesNotMatch(policy, /(default|script|connect|img)-src[^;]*('self'|http:)/);
  assert.match(policy, /connect-src https:;/);
  assert.match(policy, /frame-ancestors 'self'$/);
  assert.match(await response.text(), /event\.source!==parent/);
  // The app page itself still refuses to be framed.
  const app = await fetch(`${base}/`, { headers: { 'X-Convoke-Token': 'frame-token' } });
  assert.match(app.headers.get('content-security-policy'), /frame-ancestors 'none'/);
});
