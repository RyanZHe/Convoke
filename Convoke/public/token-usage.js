const $ = id => document.getElementById(id);
const count = value => new Intl.NumberFormat().format(value || 0);
const money = value => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(value || 0);
function node(parent, tag, text, className = '') {
  const element = document.createElement(tag); element.textContent = text; element.className = className; parent.append(element); return element;
}
function costText(total) {
  if (!total?.calls) return '—';
  if (total.unknownCosts === total.calls) return 'Unavailable';
  return `${money(total.costUsd)}${total.estimatedCosts ? ' est.' : ''}${total.unknownCosts ? ' + unpriced' : ''}`;
}
function summary(parent, total) {
  parent.replaceChildren();
  for (const [label, value] of [['Total tokens', count(total?.totalTokens)], ['Input / output', `${count(total?.inputTokens)} / ${count(total?.outputTokens)}`], ['Cost (USD)', costText(total)], ['Agent calls', count(total?.calls)]]) {
    const card = node(parent, 'div', '', 'token-stat'); node(card, 'span', label); node(card, 'strong', value);
  }
  if (total?.unknownTokens || total?.unknownCosts) node(parent, 'p', `${count(total.unknownTokens)} calls without token counts · ${count(total.unknownCosts)} calls without cost. Totals include available reports and estimates.`, 'settings-help token-coverage');
}
let latest, onOpen, request, refreshPending;
async function refreshUsage(force = false) {
  if (refreshPending) return refreshPending;
  $('refreshTokenUsage').disabled = true;
  refreshPending = (async () => {
    try { latest.tokenAnalytics = await request('/api/usage/tokens' + (force ? '?refresh=1' : '')); renderDashboard(); $('tokenUsageStatus').textContent = 'Usage refreshed.'; }
    catch (error) { $('tokenUsageStatus').textContent = error.message; }
    finally { refreshPending = null; $('refreshTokenUsage').disabled = false; }
  })();
  return refreshPending;
}
export function installTokenUsage(api, openConversation) {
  request = api; onOpen = openConversation;
  $('tokenPeriod').onchange = renderDashboard;
  $('refreshTokenUsage').onclick = () => refreshUsage(true);
  $('addTokenPrice').onclick = () => priceRow({});
  $('tokenPricingForm').onsubmit = async event => {
    event.preventDefault();
    const pricing = [...$('tokenPriceRows').children].map(row => Object.fromEntries([...row.querySelectorAll('input')].map(input => [input.name, ['runtimeId', 'model'].includes(input.name) ? input.value : Number(input.value)])));
    try { latest.tokenAnalytics = await request('/api/usage/pricing', { method: 'PUT', body: JSON.stringify({ pricing }) }); renderDashboard(); $('tokenUsageStatus').textContent = 'Prices saved. Estimates updated.'; }
    catch (error) { $('tokenUsageStatus').textContent = error.message; }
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
function renderDashboard() {
  if (!latest) return;
  const analytics = latest.tokenAnalytics;
  const automatic = analytics?.automaticPricing;
  if (automatic) $('automaticPricingStatus').textContent = `${automatic.models} automatic model prices - ${automatic.status === 'current' ? 'Updated' : automatic.status === 'stale' ? 'Refresh failed; using saved prices from' : 'Bundled snapshot from'} ${new Date(automatic.fetchedAt || automatic.bundledAt).toLocaleDateString()}.`;

  summary($('tokenTotals'), analytics?.periods[$('tokenPeriod').value]);
  const models = $('tokenModelRows'); models.replaceChildren();
  for (const row of analytics?.periods[$('tokenPeriod').value]?.models || []) {
    const tr = node(models, 'tr', '');
    for (const value of [row.runtimeId || 'Unknown', row.model || 'Not reported', count(row.calls), count(row.inputTokens), count(row.outputTokens), count(row.cachedInputTokens), costText(row), (row.priceSources || []).map(source => ({ automatic: 'Default rates', custom: 'Custom rates', reported: 'Provider report', unavailable: 'Unpriced' })[source]).join(', ')]) node(tr, 'td', value);
    const action = node(tr, 'td', ''); const edit = node(action, 'button', 'Set price', 'secondary-button'); edit.onclick = () => { $('tokenPricingDetails').open = true; priceRow({ ...row.defaultPrice, runtimeId: row.runtimeId || '', model: row.model || '' }); };
  }
  const conversations = $('tokenConversationRows'); conversations.replaceChildren();
  for (const room of latest.conversations) {
    const total = analytics?.conversations[room.id]; if (!total?.calls) continue;
    const tr = node(conversations, 'tr', ''); const name = node(tr, 'td', '');
    const button = node(name, 'button', room.title + (room.archivedAt ? ' (archived)' : ''), 'secondary-button'); button.onclick = () => onOpen(room.id);
    for (const value of [count(total.calls), count(total.totalTokens), costText(total)]) node(tr, 'td', value);
  }
}
let pricingLoaded = false;
export function renderTokenUsage(state, roomId) {
  latest = state;
  summary($('conversationTokenUsage'), state.tokenAnalytics?.conversations[roomId]);
  if (location.hash === '#usage') {
    renderDashboard();
    if (!pricingLoaded) { $('tokenPriceRows').replaceChildren(); for (const price of state.tokenAnalytics?.pricing || []) priceRow(price); pricingLoaded = true; refreshUsage(); }
  } else pricingLoaded = false;
}
