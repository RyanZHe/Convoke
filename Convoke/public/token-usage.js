import { drawUsageChart } from './usage-chart.js';
import { renderUsageLimits } from './usage-limits.js';
import { drawReceipt, receiptData } from './usage-receipt.js';
import { growFrom } from './chat-helpers.js';
import { labelClosed, labelDelay } from './tooltip.js';
const $ = id => document.getElementById(id);
const count = value => new Intl.NumberFormat().format(value || 0);
const compact = value => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(value || 0);
const money = value => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: Math.abs(value || 0) < 0.01 ? 5 : 2 }).format(value || 0);
const providerInfo = id => ({ codex: { name: 'Codex', color: 'var(--usage-codex-color, #e4e0d8)', icon: 'openai' }, claude: { name: 'Claude Code', color: '#df805c', icon: 'claude' }, 'cursor-agent': { name: 'Cursor', color: '#72b3bc', icon: 'cursor' }, antigravity: { name: 'Antigravity', color: '#9c85d7', icon: 'gemini' }, 'antigravity-cli': { name: 'Antigravity CLI', color: '#9c85d7', icon: 'gemini' }, 'opencode-go': { name: 'OpenCode Go', color: '#7ab99c', icon: 'opencode' }, 'opencode-zen': { name: 'OpenCode Zen', color: '#c48fb0', icon: 'opencode' }, openrouter: { name: 'OpenRouter', color: '#d0a85e', icon: 'openrouter' } })[id] || { name: id || 'Unknown provider', color: '#8a847a' };
const shortDate = date => new Date(date + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
function node(parent, tag, text, className = '') {
  const element = document.createElement(tag); element.textContent = text; element.className = className; parent.append(element); return element;
}
function missingPercent(unknown, records) {
  if (!records || !unknown) return null;
  if (unknown >= records) return '100%';
  const pct = (unknown / records) * 100;
  if (pct < 0.1) return '<0.1%';
  if (pct >= 99.95) return '99.9%';
  return `${Number(pct.toFixed(1))}%`;
}
export function unpricedPercent(total) {
  return missingPercent(total?.unknownCosts || 0, total?.records ?? total?.calls ?? 0);
}
export function unknownTokensPercent(total) {
  return missingPercent(total?.unknownTokens || 0, total?.records ?? total?.calls ?? 0);
}
export function costEstimateNote(total) {
  if (!total?.calls) return '';
  const records = total.records ?? total.calls;
  const unknown = total.unknownCosts || 0;
  if (unknown > 0) {
    if (unknown >= records) return 'All recorded usage in this selection is unpriced.';
    return `API estimate excludes ${unpricedPercent(total)} unpriced records.`;
  }
  return 'API-equivalent estimate, not your subscription bill.';
}
export function tokenCoverageNote(total) {
  if (!total?.calls) return '';
  const records = total.records ?? total.calls;
  const unknown = total.unknownTokens || 0;
  if (unknown > 0) {
    if (unknown >= records) return 'No token counts were recorded in this selection.';
    return `Recorded tokens exclude ${unknownTokensPercent(total)} untracked records.`;
  }
  return `Total recorded input, cache, and output tokens across ${count(total.calls)} ${total.calls === 1 ? 'call' : 'calls'}.`;
}
export function cacheSavingsNote(total) {
  const records = total?.records ?? total?.calls ?? 0;
  const unknown = total?.unknownSavings || 0;
  if (!records || !unknown) return '';
  return `Cache savings exclude ${missingPercent(unknown, records)} records without cache-read pricing.`;
}
export function tokenText(total) {
  const records = total?.records ?? total?.calls ?? 0;
  if (records && total.unknownTokens === records) return 'Unavailable';
  return compact(total?.totalTokens);
}
export function costText(total) {
  if (!total?.calls) return '\u2014';
  if (total.unknownCosts === (total.records ?? total.calls)) return 'Unpriced';
  return money(total.costUsd);
}
export function chartTokenText(total) {
  const records = total?.records ?? total?.calls ?? 0;
  if (records && total.unknownTokens === records) return 'tokens unavailable';
  const base = `${count(total?.totalTokens)} tokens`;
  const pct = unknownTokensPercent(total);
  return pct && total.unknownTokens < records ? `${base} (excludes ${pct} untracked)` : base;
}
export function chartCostText(total) {
  const base = costText(total);
  const pct = unpricedPercent(total);
  return pct && total.unknownCosts < (total.records ?? total.calls) ? `${base} (excludes ${pct} unpriced)` : base;
}
const cursorEstimateBasis = 'Assumes Composer 2.5 and Grok 4.7 at Standard and Fast speeds, with all four equally weighted.';
let tooltipEl, activeTrigger = null, pinnedTrigger = null, tooltipListenersInstalled = false;
function ensureTooltip() {
  if (!tooltipEl) {
    tooltipEl = document.createElement('div');
    tooltipEl.id = 'usageInfoTooltip';
    tooltipEl.className = 'usage-info-tooltip';
    tooltipEl.setAttribute('role', 'tooltip');
    tooltipEl.hidden = true;
    document.body.append(tooltipEl);
  }
  if (!tooltipListenersInstalled) {
    tooltipListenersInstalled = true;
    document.addEventListener('pointerdown', event => { if (pinnedTrigger && !pinnedTrigger.contains(event.target)) hideTooltip(true); });
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && activeTrigger) hideTooltip(true); });
    window.addEventListener('resize', () => { if (activeTrigger) positionTooltip(activeTrigger); });
    window.addEventListener('scroll', () => { if (activeTrigger) hideTooltip(true); }, true);
  }
  return tooltipEl;
}
function positionTooltip(trigger) {
  const tip = ensureTooltip();
  const rect = trigger.getBoundingClientRect();
  tip.classList.remove('wrapped');
  if (tip.scrollWidth > tip.clientWidth) tip.classList.add('wrapped');
  const width = tip.offsetWidth, height = tip.offsetHeight;
  const left = Math.max(12, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 12));
  let top = rect.top - height - 8;
  if (top < 12) top = Math.min(window.innerHeight - height - 12, rect.bottom + 8);
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}
function showTooltip(trigger, text, { pin = false } = {}) {
  if (!text) return;
  const tip = ensureTooltip();
  if (activeTrigger && activeTrigger !== trigger) {
    activeTrigger.removeAttribute('aria-describedby');
    if (activeTrigger.tagName === 'BUTTON') activeTrigger.setAttribute('aria-expanded', 'false');
  }
  activeTrigger = trigger;
  if (pin) pinnedTrigger = trigger;
  tip.textContent = text;
  tip.hidden = false;
  tip.classList.remove('visible');
  positionTooltip(trigger);
  trigger.setAttribute('aria-describedby', tip.id);
  if (trigger.tagName === 'BUTTON') trigger.setAttribute('aria-expanded', String(pinnedTrigger === trigger));
  requestAnimationFrame(() => { if (activeTrigger === trigger) tip.classList.add('visible'); });
}
function hideTooltip(force = false) {
  if (!force && pinnedTrigger) return;
  if (activeTrigger) {
    activeTrigger.removeAttribute('aria-describedby');
    if (activeTrigger.tagName === 'BUTTON') activeTrigger.setAttribute('aria-expanded', 'false');
  }
  activeTrigger = null;
  if (force) pinnedTrigger = null;
  if (tooltipEl) { tooltipEl.classList.remove('visible'); tooltipEl.hidden = true; }
}
function infoIcon(parent, text, { interactive = true, label = 'API estimate details' } = {}) {
  if (!text) return null;
  const trigger = document.createElement(interactive ? 'button' : 'span');
  trigger.className = interactive ? 'usage-info-trigger' : 'usage-info-icon';
  if (interactive) { trigger.type = 'button'; trigger.setAttribute('aria-label', label); trigger.setAttribute('aria-expanded', 'false'); }
  else trigger.setAttribute('aria-hidden', 'true');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of [['viewBox', '0 0 24 24'], ['width', '14'], ['height', '14'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '1.8'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true']]) svg.setAttribute(k, v);
  const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  circle.setAttribute('cx', '12'); circle.setAttribute('cy', '12'); circle.setAttribute('r', '9.5');
  const stem = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  stem.setAttribute('d', 'M12 16v-4');
  const dot = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  dot.setAttribute('d', 'M12 8h.01');
  svg.append(circle, stem, dot);
  trigger.append(svg);
  let waiting;
  trigger.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') waiting = setTimeout(() => { if (trigger.isConnected) showTooltip(trigger, text); }, labelDelay()); });
  trigger.addEventListener('pointerleave', () => { clearTimeout(waiting); if (activeTrigger === trigger && pinnedTrigger !== trigger) { hideTooltip(); labelClosed(); } });
  if (interactive) {
    trigger.addEventListener('focus', () => showTooltip(trigger, text));
    trigger.addEventListener('blur', () => { if (activeTrigger === trigger) hideTooltip(true); });
    trigger.addEventListener('click', event => { event.stopPropagation(); clearTimeout(waiting); if (pinnedTrigger === trigger) hideTooltip(true); else showTooltip(trigger, text, { pin: true }); });
  }
  parent.append(trigger);
  return trigger;
}
function appendCostValue(parent, row, { interactive = true } = {}) {
  const text = costText(row);
  const partialUnpriced = row?.calls && row.unknownCosts > 0 && row.unknownCosts < (row.records ?? row.calls);
  if (!partialUnpriced) { parent.textContent = text; return; }
  const wrap = node(parent, 'span', '', 'usage-cost-cell');
  node(wrap, 'span', text);
  infoIcon(wrap, costEstimateNote(row), { interactive, label: 'API estimate details' });
}
function appendTokenValue(parent, row, { interactive = true } = {}) {
  const text = tokenText(row);
  const partialUnknown = row?.calls && row.unknownTokens > 0 && row.unknownTokens < (row.records ?? row.calls);
  if (!partialUnknown) { parent.textContent = text; return; }
  const wrap = node(parent, 'span', '', 'usage-cost-cell');
  node(wrap, 'span', text);
  infoIcon(wrap, tokenCoverageNote(row), { interactive, label: 'Token coverage details' });
}
function stat(parent, label, value, { tooltip = '', tooltipLabel = 'Usage details' } = {}) {
  const item = node(parent, 'div', '', 'token-stat');
  const heading = node(item, 'span', '', tooltip ? 'usage-stat-label' : '');
  if (tooltip) { node(heading, 'span', label); infoIcon(heading, tooltip, { label: tooltipLabel }); }
  else heading.textContent = label;
  node(item, 'strong', value);
}
function summary(parent, total) {
  parent.replaceChildren();
  if (activeTrigger && !activeTrigger.isConnected) hideTooltip(true);
  stat(parent, 'Total tokens', total?.records && total.unknownTokens === total.records ? 'Unavailable' : count(total?.totalTokens), { tooltip: total?.calls && total.unknownTokens > 0 ? tokenCoverageNote(total) : '', tooltipLabel: 'Token coverage details' });
  stat(parent, 'Input / output', `${count(total?.inputTokens)} / ${count(total?.outputTokens)}`);
  stat(parent, 'API estimate', costText(total), { tooltip: total?.calls && total.unknownCosts > 0 ? costEstimateNote(total) : '', tooltipLabel: 'API estimate details' });
  stat(parent, 'Agent calls', count(total?.calls));
}
let latest, onOpen, request, refreshPending;
let metric = 'tokens', breakdown = 'model', pricingLoaded = false;
let limits = { agents: [], loading: true, error: '' };
// app.js owns plan-usage polling and hands each result here.
export function setUsageLimits(agents, { loading = false, error = '' } = {}) {
  limits = { agents: agents || [], loading, error };
  if (metric === 'limits' && location.hash === '#usage') renderLimits();
}
function renderLimits() {
  selectButtons('usageMetricTabs', 'metric', metric);
  setProviderOptions(limits.agents);
  renderUsageLimits($('usageLimits'), limits.agents, { provider: $('usageProvider').value, loading: limits.loading, error: limits.error });
}
function showView() {
  const showLimits = metric === 'limits';
  for (const element of $('usageLimits').parentElement.children) element.hidden = showLimits ? element.id !== 'usageLimits' : element.id === 'usageLimits';
  $('usagePeriodTabs').hidden = showLimits; $('tokenPeriod').hidden = showLimits; $('openUsageReceipt').hidden = showLimits;
  return showLimits;
}
async function refreshUsage(force = false) {
  if (refreshPending) return refreshPending;
  $('refreshTokenUsage').disabled = true;
  refreshPending = (async () => {
    try { latest.tokenAnalytics = await request('/api/usage/tokens' + (force ? '?refresh=1' : '')); renderDashboard(); $('tokenUsageStatus').textContent = 'API-equivalent estimates, not your subscription bill. Usage refreshed.'; }
    catch (error) { $('tokenUsageStatus').textContent = error.message; }
    finally { refreshPending = null; $('refreshTokenUsage').disabled = false; }
  })();
  return refreshPending;
}
export function installTokenUsage(api, openConversation) {
  request = api; onOpen = openConversation;
  for (const [value, label] of [['1', 'Past 24h'], ['7', '7 days'], ['30', '30 days'], ['90', '90 days'], ['365', '1 year'], ['all', 'All time']]) {
    const button = node($('usagePeriodTabs'), 'button', ''); button.type = 'button'; button.dataset.period = value;
    node(button, 'span', label, 'stable-label').dataset.label = label;
    button.onclick = () => { $('tokenPeriod').value = value; renderDashboard(); };
  }
  $('tokenPeriod').onchange = renderDashboard; $('usageProvider').onchange = renderDashboard; installProviderPicker();
  for (const button of $('usageMetricTabs').querySelectorAll('[data-metric]')) button.onclick = () => { metric = button.dataset.metric; if (metric === 'limits') document.dispatchEvent(new CustomEvent('usage-limits-open')); renderDashboard(); };
  for (const button of $('usageBreakdownTabs').querySelectorAll('button')) button.onclick = () => { breakdown = button.dataset.breakdown; renderDashboard(); };
  $('refreshTokenUsage').onclick = () => metric === 'limits' ? document.dispatchEvent(new CustomEvent('usage-limits-open', { detail: { refresh: true } })) : refreshUsage(true);
  installReceipt();
  $('addTokenPrice').onclick = () => priceRow({});
  $('tokenPricingForm').onsubmit = async event => {
    event.preventDefault();
    const pricing = [...$('tokenPriceRows').children].map(row => Object.fromEntries([...row.querySelectorAll('input')].map(input => [input.name, ['runtimeId', 'model'].includes(input.name) ? input.value : Number(input.value)])));
    try { latest.tokenAnalytics = await request('/api/usage/pricing', { method: 'PUT', body: JSON.stringify({ pricing }) }); renderDashboard(); $('tokenUsageStatus').textContent = 'Prices saved. Estimates updated.'; }
    catch (error) { $('tokenUsageStatus').textContent = error.message; }
  };
}
function receiptBlob() { return new Promise((resolve, reject) => $('usageReceiptCanvas').toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not create the receipt image.')), 'image/png')); }
function installReceipt() {
  const dialog = $('usageReceiptDialog'), status = $('usageReceiptStatus');
  $('openUsageReceipt').onclick = () => {
    const analytics = latest?.tokenAnalytics; if (!analytics) return;
    const colors = id => { const color = providerInfo(id).color; return id === 'codex' || color.startsWith('var(') || color === '#e8e8e8' || color === '#aaa' || color === '#8a847a' ? '#23201c' : color; };
    drawReceipt($('usageReceiptCanvas'), receiptData(analytics, { period: $('tokenPeriod').value, provider: $('usageProvider').value, now: new Date(), providerName: id => providerInfo(id).name }), { colors });
    status.textContent = ''; dialog.showModal();
  };
  $('closeUsageReceipt').onclick = () => dialog.close();
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  $('saveUsageReceipt').onclick = async () => {
    try {
      const url = URL.createObjectURL(await receiptBlob()); const link = document.createElement('a');
      link.href = url; link.download = `convoke-usage-receipt-${new Date().toISOString().slice(0, 10)}.png`; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000); status.textContent = 'Receipt saved.';
    } catch (error) { status.textContent = error.message; }
  };
  $('copyUsageReceipt').onclick = async () => {
    try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': receiptBlob() })]); status.textContent = 'Receipt copied to clipboard.'; }
    catch { status.textContent = 'Could not copy the image. Use Save PNG instead.'; }
  };
}
function priceRow(price) {
  if (price.runtimeId && price.model) {
    const existing = [...$('tokenPriceRows').children].find(row => row.querySelector('[name="runtimeId"]').value === price.runtimeId && row.querySelector('[name="model"]').value === price.model);
    if (existing) { existing.scrollIntoView({ block: 'nearest' }); existing.querySelector('[name="input"]').focus(); return; }
  }
  const row = node($('tokenPriceRows'), 'div', '', 'token-price-row');
  for (const [name, label] of [['runtimeId', 'Agent ID'], ['model', 'Exact model ID'], ['input', 'Input'], ['output', 'Output'], ['cachedInput', 'Cache read'], ['cacheWrite', 'Cache write']]) {
    const field = node(row, 'label', label); const input = node(field, 'input', ''); input.name = name; input.required = true;
    input.value = price[name] ?? (['runtimeId', 'model'].includes(name) || Object.hasOwn(price, name) ? '' : 0);
    if (!['runtimeId', 'model'].includes(name)) { input.type = 'number'; input.min = '0'; input.max = '1000000'; input.step = 'any'; }
  }
  const remove = node(row, 'button', 'Remove', 'secondary-button'); remove.type = 'button'; remove.onclick = () => row.remove();
}
function selectButtons(container, key, value) {
  for (const button of $(container).querySelectorAll(`[data-${key}]`)) { const selected = button.dataset[key] === value; button.classList.toggle('selected', selected); button.setAttribute('aria-pressed', String(selected)); }
}
function providerName(parent, id) {
  const info = providerInfo(id); const dot = node(parent, 'span', '', 'usage-dot'); dot.style.background = info.color;
  if (info.icon) { const icon = node(parent, 'img', ''); icon.src = `/icons/${info.icon}.svg`; icon.alt = ''; icon.width = icon.height = 17; }
  node(parent, 'span', info.name);
}
// Styled stand-in for the hidden provider <select>, which stays the source of truth.
function syncProviderPicker() {
  const select = $('usageProvider'), menu = $('usageProviderMenu');
  const options = [...select.options];
  const key = options.map(option => option.value).join('|') + '#' + select.value;
  $('usageProviderLabel').textContent = select.selectedOptions[0]?.textContent || 'All providers';
  if (menu.dataset.key === key) return;
  menu.dataset.key = key; menu.replaceChildren();
  for (const option of options) {
    const item = node(menu, 'button', '', 'usage-picker-item'); item.type = 'button';
    item.setAttribute('role', 'menuitemradio'); item.setAttribute('aria-checked', String(option.value === select.value));
    const info = option.value === 'all' ? null : providerInfo(option.value);
    if (info?.icon) { const icon = node(item, 'img', ''); icon.src = `/icons/${info.icon}.svg`; icon.alt = ''; icon.width = icon.height = 15; }
    else if (info) { const dot = node(item, 'span', '', 'usage-dot'); dot.style.background = info.color; }
    else node(item, 'span', '', 'usage-picker-all');
    node(item, 'span', option.textContent);
    const check = node(item, 'span', '✓', 'usage-picker-check'); check.setAttribute('aria-hidden', 'true');
    item.onclick = () => { menu.hidePopover(); if (select.value !== option.value) { select.value = option.value; select.dispatchEvent(new Event('change')); } $('usageProviderButton').focus(); };
  }
}
function installProviderPicker() {
  const menu = $('usageProviderMenu'), button = $('usageProviderButton');
  const items = () => [...menu.querySelectorAll('.usage-picker-item')];
  const positionFallback = () => {
    if (!menu.matches(':popover-open') || CSS.supports('anchor-name', '--a')) return;
    const rect = button.getBoundingClientRect();
    menu.style.left = `${Math.max(12, Math.min(rect.left, innerWidth - menu.offsetWidth - 12))}px`;
    menu.style.top = `${Math.max(12, Math.min(rect.bottom + 6, innerHeight - menu.offsetHeight - 12))}px`;
  };
  menu.addEventListener('toggle', event => {
    const open = event.newState === 'open';
    button.setAttribute('aria-expanded', String(open));
    if (open) {
      positionFallback();
      const anchor = button.getBoundingClientRect();
      growFrom(menu, anchor.left, anchor.top);
      (items().find(item => item.getAttribute('aria-checked') === 'true') || items()[0])?.focus();
    }
  });
  menu.addEventListener('keydown', event => {
    if (event.key === 'Tab') { menu.hidePopover(); return; }
    const list = items(), index = list.indexOf(document.activeElement);
    const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: list.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault(); list[(next + list.length) % list.length]?.focus();
  });
  button.addEventListener('keydown', event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); menu.showPopover(); } });
  window.addEventListener('resize', positionFallback);
}
function setProviderOptions(available) {
  const select = $('usageProvider');
  const key = available.map(provider => provider.runtimeId).join('|');
  if (select.dataset.key !== key) {
    const selectedProvider = select.value;
    select.replaceChildren(); const all = node(select, 'option', 'All providers'); all.value = 'all';
    for (const provider of available) { const option = node(select, 'option', providerInfo(provider.runtimeId).name); option.value = provider.runtimeId; }
    select.value = available.some(provider => provider.runtimeId === selectedProvider) ? selectedProvider : 'all';
    select.dataset.key = key;
  }
  syncProviderPicker();
}
function coverageText(period) {
  const hasUnknownCosts = period.unknownCosts > 0;
  const hasUnknownTokens = period.unknownTokens > 0;
  if (!hasUnknownCosts && !hasUnknownTokens) return 'All recorded usage in this selection has token counts and cost coverage.';
  const records = period.records ?? period.calls;
  const parts = [];
  if (hasUnknownCosts) {
    parts.push(period.unknownCosts >= records
      ? `All ${count(records)} usage records are unpriced.`
      : `API estimate excludes ${unpricedPercent(period)} unpriced records (${count(period.unknownCosts)} of ${count(records)}).`);
  }
  if (hasUnknownTokens) {
    parts.push(period.unknownTokens >= records
      ? `All ${count(records)} usage records are missing token counts.`
      : `Recorded tokens exclude ${unknownTokensPercent(period)} untracked records (${count(period.unknownTokens)} of ${count(records)}).`);
  }
  if (hasUnknownCosts) parts.push('Missing prices are not treated as free usage.');
  return parts.join(' ');
}
function renderHeadline(period) {
  const headline = $('usageHeadline'); headline.replaceChildren();
  node(headline, 'strong', metric === 'tokens' ? tokenText(period) : costText(period), 'usage-headline-number');
  const meta = node(headline, 'p', '', 'usage-headline-meta');
  const conversations = `${count(period.sessions)} ${period.sessions === 1 ? 'conversation' : 'conversations'}`;
  if (period.calls) {
    node(meta, 'span', `${conversations} \u00b7`);
    const qualifier = node(meta, 'span', '', 'usage-estimate-label');
    if (metric === 'cost') {
      node(qualifier, 'span', 'API estimate');
      infoIcon(qualifier, costEstimateNote(period), { label: 'API estimate details' });
    } else {
      node(qualifier, 'span', 'Recorded tokens');
      infoIcon(qualifier, tokenCoverageNote(period), { label: 'Token coverage details' });
    }
  } else {
    meta.textContent = `${conversations} \u00b7 0 calls`;
  }
}
function renderDashboard() {
  hideTooltip(true);
  if (showView()) return renderLimits();
  const analytics = latest?.tokenAnalytics;
  setProviderOptions(analytics?.periods.all?.providers || []);
  if (!analytics) return;
  const full = analytics.periods[$('tokenPeriod').value];
  const filtered = $('usageProvider').value !== 'all';
  const period = filtered ? full.providers.find(provider => provider.runtimeId === $('usageProvider').value) || { calls: 0, days: [], models: [] } : full;
  const series = filtered ? (period.calls ? [period] : []) : full.providers || [];
  selectButtons('usagePeriodTabs', 'period', $('tokenPeriod').value); selectButtons('usageMetricTabs', 'metric', metric); selectButtons('usageBreakdownTabs', 'breakdown', breakdown);
  const automatic = analytics.automaticPricing;
  if (automatic) $('automaticPricingStatus').textContent = `${automatic.models} automatic model prices - ${automatic.status === 'current' ? 'Updated' : automatic.status === 'stale' ? 'Refresh failed; using saved prices from' : 'Bundled snapshot from'} ${new Date(automatic.fetchedAt || automatic.bundledAt).toLocaleDateString()}.`;
  renderHeadline(period);
  const providerList = $('usageProviders'); providerList.replaceChildren();
  const metricTotal = metric === 'tokens' ? period.totalTokens : period.costUsd;
  for (const provider of [...series].sort((a, b) => metric === 'tokens' ? b.totalTokens - a.totalTokens : b.costUsd - a.costUsd)) {
    const row = node(providerList, 'button', '', 'usage-provider-row'); row.type = 'button'; row.onclick = () => { $('usageProvider').value = filtered ? 'all' : provider.runtimeId; renderDashboard(); };
    const heading = node(row, 'span', '', 'usage-provider-heading'); providerName(heading, provider.runtimeId);
    const valueWrap = node(heading, 'span', '', 'usage-provider-value');
    node(valueWrap, 'strong', metric === 'tokens' ? tokenText(provider) : costText(provider));
    const providerRecords = provider.records ?? provider.calls;
    if (metric === 'cost' && provider.unknownCosts > 0 && provider.unknownCosts < providerRecords) infoIcon(valueWrap, costEstimateNote(provider), { interactive: false, label: 'API estimate details' });
    else if (metric === 'tokens' && provider.unknownTokens > 0 && provider.unknownTokens < providerRecords) infoIcon(valueWrap, tokenCoverageNote(provider), { interactive: false, label: 'Token coverage details' });
    const convLabel = `${count(provider.sessions)} ${provider.sessions === 1 ? 'conversation' : 'conversations'}`;
    const secondary = metric === 'tokens' ? costText(provider) : (provider.unknownTokens === providerRecords ? 'Tokens unavailable' : `${compact(provider.totalTokens)} tokens`);
    node(row, 'small', `${metricTotal ? ((metric === 'tokens' ? provider.totalTokens : provider.costUsd) / metricTotal * 100).toFixed(1) : '0.0'}% of ${metric === 'tokens' ? 'tokens' : 'cost'} \u00b7 ${convLabel} \u00b7 ${secondary}`);
  }
  drawUsageChart({ period, series, now: analytics.generatedAt, selectedPeriod: $('tokenPeriod').value, metric, providerInfo, compact, money, count, costText: chartCostText, tokenText: chartTokenText, shortDate });
  const totals = $('tokenTotals'); totals.replaceChildren();
  stat(totals, metric === 'tokens' ? 'Processed tokens' : 'API estimate', metric === 'tokens' ? tokenText(period) : costText(period), {
    tooltip: period.calls ? (metric === 'cost' ? costEstimateNote(period) : tokenCoverageNote(period)) : '',
    tooltipLabel: metric === 'cost' ? 'API estimate details' : 'Token coverage details',
  });
  stat(totals, 'Cached input', compact(period.cachedInputTokens)); stat(totals, 'Uncached input', compact(period.uncachedInputTokens)); stat(totals, 'Output', compact(period.outputTokens));
  stat(totals, 'Cache savings (est.)', money(period.cacheSavingsUsd), { tooltip: cacheSavingsNote(period), tooltipLabel: 'Cache savings details' });
  renderTokenTypes(period); renderBreakdown(period, metricTotal);
  $('usageCoverage').textContent = coverageText(period);
  const conversations = $('tokenConversationRows'); conversations.replaceChildren();
  for (const room of latest.conversations) {
    const total = analytics.conversations[room.id]; if (!total?.calls) continue;
    const tr = node(conversations, 'tr', ''); const name = node(tr, 'td', '');
    const button = node(name, 'button', room.title + (room.archivedAt ? ' (archived)' : ''), 'usage-text-button'); button.onclick = () => onOpen(room.id);
    node(tr, 'td', count(total.calls));
    const tokens = node(tr, 'td', '', total.unknownTokens === (total.records ?? total.calls) ? 'usage-muted' : '');
    appendTokenValue(tokens, total);
    const cost = node(tr, 'td', '', total.unknownCosts === (total.records ?? total.calls) ? 'usage-muted' : '');
    appendCostValue(cost, total);
  }
}
function renderTokenTypes(period) {
  const bar = $('usageTokenBar'), legend = $('usageTokenLegend'); bar.replaceChildren(); legend.replaceChildren();
  const types = [['Input', period.uncachedInputTokens || 0, 'var(--usage-type-input, #9a948a)'], ['Cache read', period.cachedInputTokens || 0, 'var(--usage-type-cache-read, #57534c)'], ['Cache write', period.cacheWriteTokens || 0, 'var(--usage-type-cache-write, #c2bab0)'], ['Output', period.outputTokens || 0, 'var(--usage-type-output, #ece8e0)']];
  const typeTotal = types.reduce((sum, [, value]) => sum + value, 0);
  for (const [label, value, color] of types) {
    if (value > 0) { const part = node(bar, 'span', ''); part.style.width = `${value / typeTotal * 100}%`; part.style.background = color; part.title = `${label}: ${count(value)}`; }
    const item = node(legend, 'span', ''); const dot = node(item, 'i', ''); dot.style.background = color; node(item, 'span', label); node(item, 'strong', compact(value));
  }
  bar.setAttribute('aria-label', types.map(([label, value]) => `${label}: ${count(value)}`).join(', '));
}
function renderBreakdown(period, metricTotal) {
  const rows = $('tokenModelRows'); rows.replaceChildren(); $('usageBreakdownLabel').textContent = breakdown === 'model' ? 'Model' : 'Day (UTC)';
  const sorted = [...(breakdown === 'model' ? period.models || [] : period.days || [])].sort((a, b) => breakdown === 'day' ? b.date.localeCompare(a.date) : metric === 'tokens' ? b.totalTokens - a.totalTokens : b.costUsd - a.costUsd);
  sorted.forEach((row, index) => {
    const tr = node(rows, 'tr', ''); node(tr, 'td', String(index + 1), 'usage-rank'); const name = node(tr, 'td', '', 'usage-model-name');
    const identity = node(name, 'div', '', 'usage-model-identity'); const info = providerInfo(row.runtimeId);
    if (breakdown === 'model' && info.icon) { const icon = node(identity, 'img', ''); icon.src = `/icons/${info.icon}.svg`; icon.width = icon.height = 16; icon.alt = info.name; }
    node(identity, 'strong', breakdown === 'day' ? shortDate(row.date) : row.model || 'Model not recorded');
    const share = metricTotal ? (metric === 'tokens' ? row.totalTokens : row.costUsd) / metricTotal * 100 : 0;
    const shareBar = node(name, 'div', '', 'usage-model-share'); shareBar.style.width = `${Math.max(0, Math.min(100, share))}%`; shareBar.style.background = info.color;
    if (row.unpricedReasons?.length) {
      const detail = node(name, 'details', '', 'usage-unpriced-detail'); node(detail, 'summary', 'Why unpriced?');
      for (const reason of row.unpricedReasons) node(detail, 'p', reason);
    }
    const cost = node(tr, 'td', '', row.unknownCosts === row.records ? 'usage-muted' : '');
    appendCostValue(cost, row);
    cost.title = (row.priceSources || []).map(source => source === 'conditional estimate' ? cursorEstimateBasis : source).join(', ');
    node(tr, 'td', `${share.toFixed(1)}%`, 'usage-muted');
    const tokens = node(tr, 'td', '', 'usage-muted');
    appendTokenValue(tokens, row);
    const action = node(tr, 'td', '', 'usage-row-action');
    if (breakdown === 'model' && row.model?.trim() && !['auto', 'default'].includes(row.model.trim().toLowerCase())) {
      const edit = node(action, 'button', 'Set price', 'usage-text-button');
      edit.type = 'button';
      edit.onclick = () => { $('tokenPricingDetails').open = true; priceRow({ ...row.defaultPrice, runtimeId: row.runtimeId || '', model: row.model }); $('tokenPricingDetails').scrollIntoView({ block: 'nearest' }); };
    }
  });
  if (!sorted.length) { const row = node(rows, 'tr', ''); const empty = node(row, 'td', 'No recorded usage for this selection.', 'usage-muted'); empty.colSpan = 6; }
}
export function renderTokenUsage(state, roomId) {
  latest = state; summary($('conversationTokenUsage'), state.tokenAnalytics?.conversations[roomId]);
  if (location.hash === '#usage') {
    renderDashboard();
    if (!pricingLoaded) { $('tokenPriceRows').replaceChildren(); for (const price of state.tokenAnalytics?.pricing || []) priceRow(price); pricingLoaded = true; refreshUsage(); }
  } else pricingLoaded = false;
}
