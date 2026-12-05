export function configureLoopSchedule(room, body, settings, now = Date.now()) {
  const match = /^\/loop\s+--(every|schedule|unschedule)(?=\s|$)\s*([\s\S]*)$/i.exec(body.trim());
  if (!match) return null;
  const action = match[1].toLowerCase();
  const argument = match[2].trim();
  if (action !== 'every' && argument) throw new Error('Schedule status and removal take no arguments.');
  if (action === 'unschedule') {
    delete room.loopSchedule;
    return 'Recurring loop disabled.';
  }
  if (action === 'every') {
    const interval = /^(\d+)([mhd])\s+([\s\S]+)$/i.exec(argument);
    if (!interval) throw new Error('Use /loop --every 30m <task>. Intervals accept minutes (m), hours (h), or days (d).');
    const intervalMs = Number(interval[1]) * { m: 60000, h: 3600000, d: 86400000 }[interval[2].toLowerCase()];
    if (intervalMs < 60000 || !Number.isSafeInteger(now + intervalMs) || now + intervalMs > 8640000000000000) throw new Error('Choose a valid interval of at least one minute.');
    room.loopSchedule = { intervalMs, interval: interval[1] + interval[2].toLowerCase(), nextAt: now + intervalMs,
      projectPath: room.project?.path || null, options: { ...settings, body: '/loop ' + interval[3].trim() } };
  }
  const schedule = room.loopSchedule;
  if (!schedule) return 'This chat has no scheduled task.';
  const description = schedule.kind === 'cron' ? `Cron schedule ${schedule.cron}.` : schedule.kind === 'reminder' ? 'One-shot reminder.' : `Recurring loop every ${schedule.interval}.`;
  return `${description} ${schedule.paused ? 'Paused.' : 'Next due ' + new Date(schedule.nextAt).toISOString() + '.'}\n\n${schedule.options.body}`;
}
export function dispatchDueLoops(rooms, { now, busy, save, start }) {
  for (const room of rooms) {
    const schedule = room.loopSchedule;
    if (!schedule || schedule.paused || room.archivedAt || schedule.nextAt > now || busy(room)) continue;
    // Claim before starting. After sleep or restart only one overdue run is dispatched.
    if (schedule.kind === 'reminder') delete room.loopSchedule;
    else if (schedule.kind === 'cron') schedule.nextAt = nextCronTime(schedule.cron, now);
    else schedule.nextAt = now + schedule.intervalMs;
    save();
    start(room, schedule);
  }
}
function cronField(field, min, max) {
  const matches = new Set();
  for (const part of field.split(',')) {
    const match = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part);
    if (!match || (match[1] === '*' && match[2])) throw new Error('Use five cron fields with numeric values, ranges, lists or steps.');
    const [, first, last, every] = match;
    const start = first === '*' ? min : Number(first);
    const end = last ? Number(last) : first === '*' || every ? max : start;
    const step = every ? Number(every) : 1;
    if (start < min || end > max || start > end || step < 1 || step > max - min + 1) throw new Error('A cron value is out of range.');
    for (let value = start; value <= end; value += step) matches.add(value);
  }
  return matches;
}

export function nextCronTime(expression, now = Date.now()) {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error('Enter five cron fields for minute, hour, day, month and weekday.');
  const minutes = [...cronField(fields[0], 0, 59)].sort((a, b) => a - b);
  const hours = [...cronField(fields[1], 0, 23)].sort((a, b) => a - b);
  const days = cronField(fields[2], 1, 31);
  const months = cronField(fields[3], 1, 12);
  const weekdays = cronField(fields[4], 0, 7);
  if (weekdays.has(7)) weekdays.add(0);
  const bothSpecified = !fields[2].startsWith('*') && !fields[4].startsWith('*');
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  for (let offset = 0; offset < 366 * 8; offset++, day.setDate(day.getDate() + 1)) {
    const dateMatches = days.has(day.getDate());
    const weekdayMatches = weekdays.has(day.getDay());
    if (!months.has(day.getMonth() + 1) || !(bothSpecified ? dateMatches || weekdayMatches : dateMatches && weekdayMatches)) continue;
    for (const hour of hours) {
      for (const minute of minutes) {
        const candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute);
        if (candidate.getHours() === hour && candidate.getMinutes() === minute && candidate.getTime() > now) return candidate.getTime();
      }
    }
  }
  throw new Error('This cron expression has no upcoming occurrence within eight years.');
}

export function createScheduledTask(room, { kind, cron, at, body, runtimeId }, now = Date.now()) {
  if (typeof body !== 'string' || !body.trim() || body.length > 12000) throw new Error('Enter a task or reminder of up to 12,000 characters.');
  const options = { body: body.trim(), mode: 'ask', runtimeId };
  const projectPath = room.project?.path || null;
  if (kind === 'cron' && typeof cron === 'string' && cron.length <= 120) {
    const expression = cron.trim();
    return { kind, cron: expression, projectPath, options, nextAt: nextCronTime(expression, now) };
  }
  if (kind === 'reminder' && typeof at === 'string') {
    const nextAt = Date.parse(at);
    if (Number.isFinite(nextAt) && nextAt > now) return { kind, projectPath, options, nextAt };
    throw new Error('Choose a future time for the reminder.');
  }
  throw new Error('Choose a cron schedule or a one-shot reminder.');
}
