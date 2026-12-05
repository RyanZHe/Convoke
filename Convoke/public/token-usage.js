import { drawUsageChart } from './usage-chart.js';
import { renderUsageLimits } from './usage-limits.js';
import { drawReceipt, receiptData } from './usage-receipt.js';
const $ = id => document.getElementById(id);
const count = value => new Intl.NumberFormat().format(value || 0);
const compact = value => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(value || 0);
const money = value => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: Math.abs(value || 0) < 0.01 ? 5 : 2 }).format(value || 0);
const providerInfo = id => ({ codex: { name: 'Codex', color: 'var(--usage-codex-color, #e4e0d8)', icon: 'openai' }, claude: { name: 'Claude Code', color: '#df805c', icon: 'claude' }, 'cursor-agent': { name: 'Cursor', color: '#72b3bc', icon: 'cursor' }, antigravity: { name: 'Antigravity', color: '#9c85d7', icon: 'gemini' }, 'antigravity-cli': { name: 'Antigravity CLI', color: '#9c85d7', icon: 'gemini' }, 'opencode-go': { name: 'OpenCode Go', color: '#7ab99c', icon: 'opencode' }, 'opencode-zen': { name: 'OpenCode Zen', color: '#c48fb0', icon: 'opencode' }, openrouter: { name: 'OpenRouter', color: '#d0a85e', icon: 'openrouter' } })[id] || { name: id || 'Unknown provider', color: '#8a847a' };
const tokenText = total => total?.records && total.unknownTokens === total.records ? 'Unavailable' : compact(total?.totalTokens) + (total?.unknownTokens ? ' + unknown' : '');
const shortDate = date => new Date(date + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
function node(parent, tag, text, className = '') {
  const element = document.createElement(tag); element.textContent = text; element.className = className; parent.append(element); return element;
}
function costText(total) {
  if (!total?.calls) return '\u2014';
  if (total.unknownCosts === (total.records ?? total.calls)) return 'Unpriced';
  return `${money(total.costUsd)}${total.estimatedCosts ? ' est.' : ''}${total.unknownCosts ? ' + unpriced' : ''}`;
}
const cursorEstimateBasis = 'Assumes Composer 2.5 and Grok 4.7 at Standard and Fast speeds, with all four equally weighted.';
function stat(parent, label, value) { const item = node(parent, 'div', '', 'token-stat'); node(item, 'span', label); node(item, 'strong', value); }
function summary(parent, total) {
  parent.replaceChildren();
  for (const [label, value] of [['Total tokens', total?.records && total.unknownTokens === total.records ? 'Unavailable' : count(total?.totalTokens)], ['Input / output', `${count(total?.inputTokens)} / ${count(total?.outputTokens)}`], ['Cost (USD)', costText(total)], ['Agent calls', count(total?.calls)]]) stat(parent, label, value);
  if (total?.unknownTokens || total?.unknownCosts) node(parent, 'p', `${count(total.unknownTokens)} records without token counts / ${count(total.unknownCosts)} without cost.`, 'settings-help token-coverage');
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
    const button = node($('usagePeriodTabs'), 'button', label); button.type = 'button'; button.dataset.period = value;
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
function renderDashboard() {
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
  const headline = $('usageHeadline'); headline.replaceChildren(); node(headline, 'strong', metric === 'tokens' ? tokenText(period) : costText(period), 'usage-headline-number'); node(headline, 'p', `${count(period.sessions)} conversations / ${count(period.calls)} calls`);
  const providerList = $('usageProviders'); providerList.replaceChildren();
  const metricTotal = metric === 'tokens' ? period.totalTokens : period.costUsd;
  for (const provider of [...series].sort((a, b) => metric === 'tokens' ? b.totalTokens - a.totalTokens : b.costUsd - a.costUsd)) {
    const row = node(providerList, 'button', '', 'usage-provider-row'); row.type = 'button'; row.onclick = () => { $('usageProvider').value = filtered ? 'all' : provider.runtimeId; renderDashboard(); };
    const heading = node(row, 'span', '', 'usage-provider-heading'); providerName(heading, provider.runtimeId); node(heading, 'strong', metric === 'tokens' ? tokenText(provider) : costText(provider));
    node(row, 'small', `${metricTotal ? ((metric === 'tokens' ? provider.totalTokens : provider.costUsd) / metricTotal * 100).toFixed(1) : '0.0'}% of ${metric === 'tokens' ? 'tokens' : 'known cost'} / ${count(provider.sessions)} conversations / ${metric === 'tokens' ? costText(provider) : compact(provider.totalTokens) + ' tokens'}`);
  }
  drawUsageChart({ period, series, now: analytics.generatedAt, selectedPeriod: $('tokenPeriod').value, metric, providerInfo, compact, money, count, costText, shortDate });
  const totals = $('tokenTotals'); totals.replaceChildren();
  stat(totals, metric === 'tokens' ? 'Processed tokens' : 'Cost (USD)', metric === 'tokens' ? tokenText(period) : costText(period));
  stat(totals, 'Cached input', compact(period.cachedInputTokens)); stat(totals, 'Uncached input', compact(period.uncachedInputTokens)); stat(totals, 'Output', compact(period.outputTokens)); stat(totals, 'Cache savings (est.)', money(period.cacheSavingsUsd) + (period.unknownSavings ? ' + unknown' : ''));
  renderTokenTypes(period); renderBreakdown(period, metricTotal);
  $('usageCoverage').textContent = period.unknownCosts || period.unknownTokens ? `${count(period.unknownCosts)} usage records unpriced / ${count(period.unknownTokens)} without token counts. Totals include available reports and estimates; missing data is not treated as free usage.` : 'All recorded usage in this selection has token counts and cost coverage.';
  const conversations = $('tokenConversationRows'); conversations.replaceChildren();
  for (const room of latest.conversations) {
    const total = analytics.conversations[room.id]; if (!total?.calls) continue;
    const tr = node(conversations, 'tr', ''); const name = node(tr, 'td', '');
    const button = node(name, 'button', room.title + (room.archivedAt ? ' (archived)' : ''), 'usage-text-button'); button.onclick = () => onOpen(room.id);
    for (const value of [count(total.calls), compact(total.totalTokens), costText(total)]) node(tr, 'td', value);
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
    const cost = node(tr, 'td', costText(row), row.unknownCosts === row.records ? 'usage-muted' : '');
    cost.title = (row.priceSources || []).map(source => source === 'conditional estimate' ? cursorEstimateBasis : source).join(', ');
    node(tr, 'td', `${share.toFixed(1)}%`, 'usage-muted'); node(tr, 'td', tokenText(row), 'usage-muted');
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
