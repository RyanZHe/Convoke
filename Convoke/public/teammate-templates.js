// Ready-made teammate roles for the New teammate dialog. Picking one fills the
// name, role and ongoing instruction so creating a teammate takes one click.
// Pure data and helpers only, so the server can import it too.

export const SCHEDULE_PRESETS = Object.freeze({
  manual: { label: 'Only when I ask', trigger: { kind: 'manual' } },
  'weekday-morning': { label: 'Weekday mornings (8:30 AM)', trigger: { kind: 'cron', expr: '30 8 * * 1-5', timezone: 'local' } },
  daily: { label: 'Daily (9:00 AM)', trigger: { kind: 'cron', expr: '0 9 * * *', timezone: 'local' } },
  hourly: { label: 'Every hour', trigger: { kind: 'interval', everyMinutes: 60 } },
  custom: { label: 'Custom cron expression', trigger: null },
});

// The trigger a schedule choice stands for: a preset key, or 'custom' with a cron expression.
export function scheduleTrigger(schedule, cron = '') {
  if (schedule === 'custom') return { kind: 'cron', expr: String(cron || '').trim(), timezone: 'local' };
  return SCHEDULE_PRESETS[schedule]?.trigger || { kind: 'manual' };
}

export function scheduleLabel(schedule, cron = '') {
  if (schedule === 'custom') return `Cron: ${String(cron || '').trim()}`;
  return SCHEDULE_PRESETS[schedule]?.label || SCHEDULE_PRESETS.manual.label;
}

export const TEAMMATE_TEMPLATES = Object.freeze([
  Object.freeze({
    key: 'release-scout',
    label: 'Release Scout',
    name: 'Release Scout',
    summary: 'Tracks user-visible changes and drafts release notes.',
    instruction: 'Check commits since the last reported checkpoint. Draft user-visible release notes. Stay quiet if nothing user-visible changed.',
    schedulePreset: 'weekday-morning',
    wantsRepo: true,
  }),
  Object.freeze({
    key: 'pr-reviewer',
    label: 'PR Reviewer',
    name: 'PR Reviewer',
    summary: 'Reviews open pull requests and drafts review notes.',
    instruction: 'Look at pull requests opened or updated since the last check. For each one, draft review notes covering correctness bugs, missing tests and risky changes. Keep the notes as local drafts. Stay quiet if no pull request changed.',
    schedulePreset: 'hourly',
    wantsRepo: true,
  }),
  Object.freeze({
    key: 'ci-watcher',
    label: 'CI Watcher',
    name: 'CI Watcher',
    summary: 'Watches CI on the default branch and explains failures.',
    instruction: 'Check the latest CI runs on the default branch. When a run fails, find the failing step, the likely cause and the commit that introduced it, and draft a short fix note. Stay quiet while CI is green.',
    schedulePreset: 'hourly',
    wantsRepo: true,
  }),
  Object.freeze({
    key: 'dependency-watch',
    label: 'Dependency Watch',
    name: 'Dependency Watch',
    summary: 'Flags outdated or vulnerable dependencies.',
    instruction: 'Check the project dependencies for security advisories and major version updates. Draft an upgrade plan ordered by risk, with the breaking changes to expect. Stay quiet if nothing new appeared since the last check.',
    schedulePreset: 'daily',
    wantsRepo: true,
  }),
  Object.freeze({
    key: 'research-digest',
    label: 'Research Digest',
    name: 'Research Digest',
    summary: 'Collects news on a topic and writes a short digest.',
    instruction: 'Research what is new about TOPIC since the last check. Write a short digest with links to the sources. Stay quiet if nothing notable happened.',
    schedulePreset: 'daily',
    wantsRepo: false,
  }),
]);

export function findTeammateTemplate(key) {
  return TEAMMATE_TEMPLATES.find(template => template.key === key) || null;
}

// A role line taken from the instruction, used when the person leaves the role empty.
export function deriveTeammateSummary(instruction, max = 240) {
  const text = String(instruction || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const sentence = text.match(/^.+?[.!?](?=\s|$)/)?.[0] || text;
  if (sentence.length <= max) return sentence;
  return `${sentence.slice(0, max - 1).trimEnd()}…`;
}

// "Release Scout" becomes "Release Scout 2" when a teammate already has that name.
export function uniqueTeammateName(base, existingNames = []) {
  const name = String(base || '').trim();
  if (!name) return '';
  const taken = new Set(existingNames.map(item => String(item || '').trim().toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let n = 2; n < 100; n += 1) {
    const candidate = `${name} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return name;
}

// The repository most recently attached to a chat in this project folder (the same order the
// server's folderRepositories uses), so a teammate placed in the folder needs no typed path.
export function folderRepoPath(conversations, folderId) {
  if (!folderId || !Array.isArray(conversations)) return null;
  let best = null;
  for (const room of conversations) {
    const path = room?.project?.path;
    if (room?.folderId !== folderId || typeof path !== 'string' || !path.trim()) continue;
    const createdAt = String(room.createdAt || '');
    if (!best || createdAt > best.createdAt) best = { path: path.trim(), createdAt };
  }
  return best?.path || null;
}
