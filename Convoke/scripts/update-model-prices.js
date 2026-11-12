import { readFile, writeFile } from 'node:fs/promises';
import { parseModelPrices, PRICING_URL } from '../src/model-pricing.js';

// Refresh the release's offline fallback; curated Cursor rates retain their own source.
const target = new URL('../src/model-prices.json', import.meta.url);
const previous = JSON.parse(await readFile(target, 'utf8'));
const response = await fetch(PRICING_URL, { signal: AbortSignal.timeout(15000) });
if (!response.ok) throw new Error(`Pricing download failed (${response.status})`);
const fetched = parseModelPrices(await response.json());
const prices = { ...previous.prices, ...fetched };
if (Object.keys(prices).length < 20) throw new Error('Refusing to replace the snapshot with an incomplete catalog.');
for (const [key, price] of Object.entries(previous.prices)) if (key.startsWith('cursor/')) prices[key] = price;
await writeFile(target, JSON.stringify({ source: PRICING_URL, additionalSources: previous.additionalSources, updatedAt: new Date().toISOString(), prices }, null, 2) + '\n');
console.log(`Bundled ${Object.keys(prices).length} model prices.`);
