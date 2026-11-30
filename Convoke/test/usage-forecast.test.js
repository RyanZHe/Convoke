import test from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateParallelUsage,
  recordQuotaObservation,
  selectSynthesisForecastParticipants,
  formatForecastPercent,
  formatForecastRange,
  forecastWindowApplies,
} from '../public/usage-forecast.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';

const NOW = Date.parse('2026-11-30T15:00:00Z');
const FIVE_HOURS_AHEAD = new Date(NOW + 2 * 3600000).toISOString(); // 60% elapsed of 5-hour window
const WEEK_AHEAD = new Date(NOW + 3 * 86400000).toISOString();

function samplePlanUsage(overrides = {}) {
  return [
    {
      runtimeId: 'claude',
      status: 'available',
      windows: [
        { id: 'five_hour', label: '5-hour', bucket: 'Claude', usedPercent: 30, resetsAt: FIVE_HOURS_AHEAD },
        { id: 'seven_day', label: 'Weekly', bucket: 'Claude', usedPercent: 18, resetsAt: WEEK_AHEAD },
        { id: 'seven_day_sonnet', label: 'Sonnet weekly', bucket: 'Claude', usedPercent: 10, resetsAt: WEEK_AHEAD },
        { id: 'seven_day_cowork', label: 'Cowork weekly', bucket: 'Claude', usedPercent: 99, resetsAt: WEEK_AHEAD },
      ],
      ...overrides.claude,
    },
    {
      runtimeId: 'codex',
      status: 'available',
      windows: [
        { id: 'codex-primary', label: '5-hour', windowDurationMins: 300, bucket: 'Codex', usedPercent: 20, resetsAt: FIVE_HOURS_AHEAD },
        { id: 'codex-secondary', label: 'Weekly', windowDurationMins: 10080, bucket: 'Codex', usedPercent: 12, resetsAt: WEEK_AHEAD },
      ],
      ...overrides.codex,
    },
    {
      runtimeId: 'cursor-agent',
      status: 'available',
      windows: [
        { id: 'total', label: 'Monthly included', bucket: 'Cursor', usedPercent: 15, resetsAt: WEEK_AHEAD },
        { id: 'auto', label: 'Monthly Auto', bucket: 'Cursor', usedPercent: 10, resetsAt: WEEK_AHEAD },
        { id: 'api', label: 'Monthly API models', bucket: 'Cursor', usedPercent: 95, resetsAt: WEEK_AHEAD },
      ],
      ...overrides.cursor,
    },
    {
      runtimeId: 'antigravity-cli',
      status: 'available',
      windows: [
        { id: 'gemini-neon-5h', label: '5-hour', windowDurationMins: 300, bucket: 'Gemini Neon', usedPercent: 40, resetsAt: FIVE_HOURS_AHEAD },
      ],
      ...overrides.antigravity,
    },
  ];
}

test('returns null for ask mode or empty participants', () => {
  assert.equal(estimateParallelUsage({ mode: 'ask', participants: [{ runtimeId: 'claude' }] }), null);
  assert.equal(estimateParallelUsage({ mode: 'compare', participants: [] }), null);
});

test('estimates Compare quota impact per provider and scales with thinking, worktrees, and prompt size', () => {
  const base = estimateParallelUsage({
    mode: 'compare',
    participants: [
      { runtimeId: 'claude', name: 'Claude', model: 'claude-opus-4-6', effort: 'medium' },
      { runtimeId: 'codex', name: 'Codex', model: 'gpt-5-sol', effort: 'low' },
    ],
    planUsage: samplePlanUsage(),
    draftText: 'Explain event loop phases.',
    now: NOW,
  });
  assert.equal(base.totalCalls, 2);
  assert.equal(base.level, 'ok');
  assert.match(base.summaryText, /Est\. 2 parallel calls:/);
  assert.match(base.summaryText, /Claude/);
  assert.match(base.summaryText, /Codex/);

  const claudeBase = base.items.find(i => i.runtimeId === 'claude');
  const codexBase = base.items.find(i => i.runtimeId === 'codex');
  assert.equal(claudeBase.primaryWindow.id, 'five_hour');
  assert.ok(claudeBase.primaryWindow.estimatedPercent > codexBase.primaryWindow.estimatedPercent);
  assert.ok(claudeBase.primaryWindow.projectedPercent > 30);

  const heavy = estimateParallelUsage({
    mode: 'compare',
    participants: [
      { runtimeId: 'claude', name: 'Claude', model: 'claude-opus-4-6', effort: 'max' },
      { runtimeId: 'codex', name: 'Codex', model: 'gpt-5-sol', effort: 'high' },
    ],
    planUsage: samplePlanUsage(),
    draftText: 'x'.repeat(20000),
    attachmentCount: 2,
    worktrees: true,
    webSearch: true,
    now: NOW,
  });
  const claudeHeavy = heavy.items.find(i => i.runtimeId === 'claude');
  assert.ok(claudeHeavy.primaryWindow.estimatedPercent > claudeBase.primaryWindow.estimatedPercent * 4);
});

test('Synthesize accounts for Claude running twice (answer + final synthesis) and picks strongest catalog models', () => {
  const runtimes = [
    { id: 'codex', name: 'Codex', enabled: true },
    { id: 'claude', name: 'Claude', enabled: true },
    { id: 'cursor-agent', name: 'Cursor', enabled: true },
    { id: 'antigravity', name: 'Antigravity', enabled: true },
  ];
  const catalogs = {
    codex: [{ id: 'gpt-6-sol', label: 'Sol' }, { id: 'gpt-6-astra', label: 'Astra' }],
    claude: [{ id: 'claude-sonnet', label: 'Sonnet' }, { id: 'claude-fable', label: 'Fable' }],
    'cursor-agent': [{ id: 'claude-opus-4', label: 'Opus' }, { id: 'grok-4.7-high', label: 'Grok 4.7 High' }],
    antigravity: [{ id: 'gemini-hydrogen', label: 'Hydrogen' }, { id: 'gemini-neon', label: 'Neon' }],
  };
  const { participants, synthesizerId } = selectSynthesisForecastParticipants(runtimes, catalogs);
  assert.equal(synthesizerId, 'claude');
  assert.equal(participants.find(p => p.runtimeId === 'claude').model, 'claude-fable');
  assert.equal(participants.find(p => p.runtimeId === 'codex').model, 'gpt-6-astra');
  assert.equal(participants.find(p => p.runtimeId === 'cursor-agent').model, 'grok-4.7-high');
  assert.equal(participants.find(p => p.runtimeId === 'antigravity').model, 'gemini-neon');

  const forecast = estimateParallelUsage({
    mode: 'fusion',
    participants,
    synthesizerId,
    planUsage: samplePlanUsage(),
    now: NOW,
  });
  assert.equal(forecast.totalCalls, 5); // 4 peer answers + 1 Claude synthesis pass
  const claude = forecast.items.find(i => i.runtimeId === 'claude');
  assert.equal(claude.calls, 2);
  assert.equal(claude.roleNote, 'answer + synthesis');
  assert.match(forecast.summaryText, /Claude 2×/);

  // Cursor Grok should use included/Auto pool, NOT the 95% API models pool!
  const cursor = forecast.items.find(i => i.runtimeId === 'cursor-agent');
  assert.notEqual(cursor.primaryWindow.id, 'api');
  assert.equal(cursor.level, 'ok');

  // Antigravity falls back to antigravity-cli quota when available.
  const ag = forecast.items.find(i => i.runtimeId === 'antigravity');
  assert.equal(ag.primaryWindow.id, 'gemini-neon-5h');
  assert.match(ag.quotaSourceNote, /Antigravity CLI/);
});

test('Discuss forecasts a reply range and increases expected burn for @mentioned agents', () => {
  const forecast = estimateParallelUsage({
    mode: 'discuss',
    participants: [
      { runtimeId: 'claude', name: 'Claude', model: 'claude-sonnet' },
      { runtimeId: 'codex', name: 'Codex', model: 'gpt-6-sol' },
    ],
    planUsage: samplePlanUsage(),
    draftText: '@claude can you check this approach?',
    now: NOW,
  });
  const claude = forecast.items.find(i => i.runtimeId === 'claude');
  const codex = forecast.items.find(i => i.runtimeId === 'codex');
  assert.equal(claude.roleNote, '@mentioned');
  assert.equal(codex.roleNote, 'may reply or pass');
  assert.ok(claude.primaryWindow.estimatedMinPercent > codex.primaryWindow.estimatedMinPercent);
  assert.ok(claude.primaryWindow.estimatedMaxPercent > claude.primaryWindow.estimatedMinPercent);
  assert.match(forecast.summaryText, /Est\. 1–\d+ replies:/);
});

test('surfaces caution and danger warnings when quota is near limit, above pace, or exhausted', () => {
  const nearLimit = estimateParallelUsage({
    mode: 'fusion',
    participants: [
      { runtimeId: 'claude', name: 'Claude', model: 'claude-fable' },
      { runtimeId: 'codex', name: 'Codex', model: 'gpt-6-astra' },
    ],
    synthesizerId: 'claude',
    planUsage: samplePlanUsage({
      claude: {
        windows: [{ id: 'five_hour', label: '5-hour', bucket: 'Claude', usedPercent: 92, resetsAt: FIVE_HOURS_AHEAD }],
      },
    }),
    now: NOW,
  });
  assert.equal(nearLimit.level, 'danger');
  assert.match(nearLimit.warningText, /Claude \(92% of 5-hour\) may hit its limit/);

  const exhausted = estimateParallelUsage({
    mode: 'compare',
    participants: [
      { runtimeId: 'claude', name: 'Claude', model: 'claude-opus' },
      { runtimeId: 'codex', name: 'Codex', model: 'gpt-6-sol' },
    ],
    planUsage: samplePlanUsage({
      claude: {
        windows: [{ id: 'five_hour', label: '5-hour', bucket: 'Claude', usedPercent: 100, limitStatus: 'rejected', resetsAt: FIVE_HOURS_AHEAD }],
      },
    }),
    now: NOW,
  });
  assert.equal(exhausted.level, 'danger');
  assert.match(exhausted.warningText, /Claude is at its 5-hour limit/);

  // Cowork weekly at 99% must NOT apply to chat models!
  assert.equal(forecastWindowApplies('claude', 'claude-opus-4-6', { id: 'seven_day_cowork', label: 'Cowork weekly' }), false);
});

test('recordQuotaObservation calibrates burn rate from real before/after deltas and skips resets or stale reads', () => {
  const before = samplePlanUsage();
  const after = samplePlanUsage({
    claude: {
      windows: [
        { id: 'five_hour', label: '5-hour', bucket: 'Claude', usedPercent: 42, resetsAt: FIVE_HOURS_AHEAD }, // +12% delta!
        { id: 'seven_day', label: 'Weekly', bucket: 'Claude', usedPercent: 16, resetsAt: new Date(NOW + 7 * 86400000).toISOString() }, // reset!
      ],
    },
    codex: {
      stale: true,
      windows: [{ id: 'codex-primary', label: '5-hour', windowDurationMins: 300, bucket: 'Codex', usedPercent: 30, resetsAt: FIVE_HOURS_AHEAD }],
    },
  });

  const calibration = recordQuotaObservation({}, before, after, {
    agents: [
      { runtimeId: 'claude', model: 'claude-opus', units: 2.0 },
      { runtimeId: 'codex', model: 'gpt-6-sol', units: 1.0 },
    ],
  }, NOW);

  assert.equal(calibration['claude:five_hour'].samples, 1);
  assert.equal(calibration['claude:five_hour'].avgPercentPerUnit, 6);
  assert.equal(calibration['claude:seven_day'], undefined); // skipped because resetsAt changed
  assert.equal(calibration['codex:codex-primary'], undefined); // skipped because stale

  const uncalibrated = estimateParallelUsage({
    mode: 'compare',
    participants: [{ runtimeId: 'claude', name: 'Claude', model: 'claude-opus' }, { runtimeId: 'codex', name: 'Codex', model: 'gpt-6-sol' }],
    planUsage: samplePlanUsage(),
    now: NOW,
  });
  const calibrated = estimateParallelUsage({
    mode: 'compare',
    participants: [{ runtimeId: 'claude', name: 'Claude', model: 'claude-opus' }, { runtimeId: 'codex', name: 'Codex', model: 'gpt-6-sol' }],
    planUsage: samplePlanUsage(),
    calibration,
    now: NOW,
  });
  assert.ok(calibrated.calibratedCount >= 1);
  assert.ok(
    calibrated.items[0].primaryWindow.estimatedPercent > uncalibrated.items[0].primaryWindow.estimatedPercent,
    'higher observed burn rate should shift calibrated estimate upward'
  );
});

test('includes historical API-equivalent cost estimates when tokenAnalytics has priced calls', () => {
  const analytics = {
    periods: {
      30: {
        providers: [
          {
            runtimeId: 'claude', calls: 10, records: 10, unknownCosts: 0, costUsd: 1.5,
            models: [{ model: 'claude-opus', calls: 5, records: 5, unknownCosts: 0, costUsd: 1.0 }],
          },
          { runtimeId: 'codex', calls: 4, records: 4, unknownCosts: 0, costUsd: 0.4, models: [] },
        ],
      },
    },
  };
  const forecast = estimateParallelUsage({
    mode: 'compare',
    participants: [
      { runtimeId: 'claude', name: 'Claude', model: 'claude-opus' },
      { runtimeId: 'codex', name: 'Codex', model: 'gpt-6-sol' },
    ],
    planUsage: samplePlanUsage(),
    tokenAnalytics: analytics,
    now: NOW,
  });
  assert.ok(Math.abs(forecast.totalEstimatedCostUsd - 0.3) < 0.001);
  assert.equal(formatForecastPercent(0.2), '<0.5%');
  assert.equal(formatForecastPercent(2.44), '~2.4%');
  assert.equal(formatForecastRange(1.2, 4.8), '~1.2–4.8%');
});

test('server serves /usage-forecast.js with strict CSP', async () => {
  const server = createApp({ store: { data: seededData(), save() {} }, env: {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(`${base}/usage-forecast.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /javascript/);
    assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
