// Shareable "receipt" image of API-equivalent usage, drawn on a canvas so it can be saved as PNG.
const DAY = 86400000;
const TITLES = { 1: 'Daily', 7: 'Weekly', 30: 'Monthly', 90: 'Quarterly', 365: 'Yearly', all: 'All-time' };
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const whole = new Intl.NumberFormat('en-US');
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });

export function receiptMoney(value, unknown = false) {
  if (unknown) return 'unpriced';
  return value > 0 && value < 0.005 ? '<$0.01' : usd.format(value || 0);
}

function scoped(period, provider) {
  if (!period) return null;
  return provider === 'all' ? period : period.providers?.find(row => row.runtimeId === provider) || null;
}

// Consecutive UTC days with usage, ending today (or yesterday if today has none yet).
export function usageStreak(days = [], now = new Date()) {
  const active = new Set(days.filter(day => day.calls).map(day => day.date));
  let cursor = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (!active.has(new Date(cursor).toISOString().slice(0, 10))) cursor -= DAY;
  let streak = 0;
  while (active.has(new Date(cursor).toISOString().slice(0, 10))) { streak++; cursor -= DAY; }
  return streak;
}

export function receiptData(analytics, { period = '7', provider = 'all', now = new Date(analytics?.generatedAt || Date.now()), providerName = id => id } = {}) {
  const total = scoped(analytics?.periods?.[period], provider) || { calls: 0, days: [], models: [] };
  const firstDay = total.days?.[0]?.date;
  const start = period === 'all' ? (firstDay ? new Date(firstDay + 'T00:00:00Z') : now) : new Date(now.getTime() - Number(period) * DAY);
  const spanDays = period === 'all' ? Math.max(1, Math.round((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - start.getTime()) / DAY) + 1) : Number(period);
  const activeDays = (total.days || []).filter(day => day.calls).length;
  const byCost = (a, b) => (b.costUsd || 0) - (a.costUsd || 0) || (b.totalTokens || 0) - (a.totalTokens || 0);
  const providers = (provider === 'all' ? total.providers || [] : total.calls ? [{ ...total, runtimeId: provider }] : [])
    .filter(row => row.calls).sort(byCost)
    .map(row => ({
      runtimeId: row.runtimeId, name: providerName(row.runtimeId), costUsd: row.costUsd || 0, unpriced: row.unknownCosts === row.records,
      models: [...(row.models || [])].sort(byCost).map(model => ({ name: model.model || 'Model not recorded', costUsd: model.costUsd || 0, unpriced: model.unknownCosts === model.records })),
    }));
  return {
    title: `${TITLES[period] || 'Usage'} AI receipt`, start, end: now, issued: now,
    costUsd: total.costUsd || 0, unpricedRecords: total.unknownCosts || 0,
    streak: usageStreak(scoped(analytics?.periods?.all, provider)?.days, now),
    calls: total.calls || 0, conversations: total.sessions || 0, activeDays, spanDays: Math.max(spanDays, activeDays),
    perActiveDay: activeDays ? (total.costUsd || 0) / activeDays : 0,
    providers,
    tokens: { total: total.totalTokens || 0, input: total.uncachedInputTokens || 0, cacheRead: total.cachedInputTokens || 0, cacheWrite: total.cacheWriteTokens || 0, output: total.outputTokens || 0 },
    cacheHitRate: total.inputTokens ? (total.cachedInputTokens || 0) / total.inputTokens : 0,
  };
}

const MONO = '"Cascadia Mono", "SF Mono", Menlo, Consolas, "Liberation Mono", ui-monospace, monospace';
const INK = '#23201c', MUTED = '#8b857b', PAPER = '#f7f3ec', W = 600, PAPER_X = 62, PAPER_W = W - PAPER_X * 2, PAD = 34, MAX_MODELS = 6;
const dateText = date => date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
const issuedText = date => `${dateText(date)} ${date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })}`;

// Builds a flat list of drawable lines; heights are fixed so the canvas can be sized before drawing.
function layout(data, colors) {
  const lines = [];
  const add = (height, draw) => lines.push({ height, draw });
  const row = (label, value, { bold = false, size = 15, indent = 0, dot, bullet = false, labelColor = INK } = {}) => add(size + 15, (ctx, y, left, right) => {
    ctx.font = `${bold ? 'bold ' : ''}${size}px ${MONO}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'right'; ctx.fillStyle = INK;
    ctx.fillText(value, right, y); const valueWidth = ctx.measureText(value).width;
    let x = left + indent;
    if (dot || bullet) { ctx.fillStyle = dot || INK; ctx.beginPath(); ctx.arc(x + 5, y, bullet ? 2.5 : 6, 0, Math.PI * 2); ctx.fill(); x += bullet ? 16 : 20; }
    ctx.textAlign = 'left'; ctx.fillStyle = labelColor; ctx.fillText(fit(ctx, label, right - valueWidth - 18 - x), x, y);
  });
  const centered = (text, size, { bold = false, color = INK, spacing = 0, gap = 10 } = {}) => add(size + gap, (ctx, y) => {
    ctx.font = `${bold ? 'bold ' : ''}${size}px ${MONO}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'center'; ctx.fillStyle = color;
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${spacing}px`;
    ctx.fillText(text, W / 2 + spacing / 2, y);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  });
  const rule = () => add(30, (ctx, y, left, right) => { ctx.strokeStyle = '#b9b2a6'; ctx.lineWidth = 1.2; ctx.setLineDash([6, 5]); ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(right, y); ctx.stroke(); ctx.setLineDash([]); });
  const space = height => add(height, () => {});

  space(28); centered(data.title.toUpperCase(), data.title.length > 18 ? 27 : 31, { bold: true, gap: 14 }); centered('tracked with Convoke', 13, { color: MUTED, gap: 16 });
  row('Period', `${dateText(data.start)} – ${dateText(data.end)}`, { size: 13 }); row('Issued', issuedText(data.issued), { size: 13 }); rule();
  centered('API-EQUIVALENT TOTAL', 13, { spacing: 4, gap: 14 });
  const amount = receiptMoney(data.costUsd);
  centered(amount, amount.length > 10 ? 50 : 60, { bold: true, gap: 20 });
  centered(data.unpricedRecords ? `Estimated at API prices · ${whole.format(data.unpricedRecords)} unpriced` : 'Estimated at API prices · not an invoice', 12, { color: MUTED, gap: 14 }); rule();
  row('Streak', `${data.streak} day${data.streak === 1 ? '' : 's'}`); row('Agent calls', whole.format(data.calls)); row('Conversations', whole.format(data.conversations));
  row('Active days', `${data.activeDays} / ${data.spanDays}`); row('Avg per active day', receiptMoney(data.perActiveDay)); rule();
  row('AGENT / MODEL', 'COST', { size: 13, labelColor: MUTED });
  if (!data.providers.length) row('No recorded usage', '—', { labelColor: MUTED });
  for (const provider of data.providers) {
    space(4); row(provider.name.toUpperCase(), receiptMoney(provider.costUsd, provider.unpriced), { bold: true, size: 16, dot: colors(provider.runtimeId) });
    const shown = provider.models.length > MAX_MODELS ? provider.models.slice(0, MAX_MODELS - 1) : provider.models;
    for (const model of shown) row(model.name.toUpperCase(), receiptMoney(model.costUsd, model.unpriced), { size: 13, indent: 18, bullet: true });
    const rest = provider.models.slice(shown.length);
    if (rest.length) row(`${rest.length} MORE MODELS`, receiptMoney(rest.reduce((sum, model) => sum + model.costUsd, 0)), { size: 13, indent: 18, bullet: true, labelColor: MUTED });
  }
  rule();
  row('Total tokens', compact.format(data.tokens.total)); row('Input', compact.format(data.tokens.input)); row('Cache read', compact.format(data.tokens.cacheRead));
  if (data.tokens.cacheWrite) row('Cache write', compact.format(data.tokens.cacheWrite));
  row('Output', compact.format(data.tokens.output)); row('Cache hit rate', `${Math.round(data.cacheHitRate * 100)}%`); rule();
  centered('Tracked locally with Convoke', 13, { bold: true, gap: 10 }); centered('Every agent, every model, one workspace', 12, { color: MUTED, gap: 10 }); space(26);
  return lines;
}

function fit(ctx, text, width) {
  if (ctx.measureText(text).width <= width) return text;
  let value = text;
  while (value.length > 1 && ctx.measureText(value + '…').width > width) value = value.slice(0, -1);
  return value + '…';
}

function gingham(ctx, width, height) {
  ctx.fillStyle = '#fdf6f1'; ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = 'rgba(221, 98, 86, .5)';
  for (let x = 0; x < width; x += 36) ctx.fillRect(x, 0, 18, height);
  for (let y = 0; y < height; y += 36) ctx.fillRect(0, y, width, 18);
}

export function drawReceipt(canvas, data, { scale = 2, colors = () => INK } = {}) {
  const lines = layout(data, colors);
  const paperHeight = lines.reduce((sum, line) => sum + line.height, 0);
  const top = 56, tooth = 7, height = top + paperHeight + tooth + 56;
  canvas.width = W * scale; canvas.height = height * scale;
  const ctx = canvas.getContext('2d'); ctx.setTransform(scale, 0, 0, scale, 0, 0);
  gingham(ctx, W, height);
  const right = PAPER_X + PAPER_W, bottom = top + paperHeight;
  ctx.save(); ctx.shadowColor = 'rgba(60, 20, 10, .28)'; ctx.shadowBlur = 22; ctx.shadowOffsetY = 8; ctx.fillStyle = PAPER;
  ctx.beginPath(); ctx.moveTo(PAPER_X, top); ctx.lineTo(right, top); ctx.lineTo(right, bottom);
  for (let x = right; x > PAPER_X; x -= tooth * 2) { ctx.lineTo(Math.max(PAPER_X, x - tooth), bottom + tooth); ctx.lineTo(Math.max(PAPER_X, x - tooth * 2), bottom); }
  ctx.closePath(); ctx.fill(); ctx.restore();
  let y = top;
  for (const line of lines) { line.draw(ctx, y + line.height / 2, PAPER_X + PAD, right - PAD); y += line.height; }
  return canvas;
}
