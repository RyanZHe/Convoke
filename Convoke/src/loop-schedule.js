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
  return schedule ? `Recurring loop every ${schedule.interval}. Next due ${new Date(schedule.nextAt).toISOString()}.\n\n${schedule.options.body}` : 'This chat has no recurring loop.';
}

export function dispatchDueLoops(rooms, { now, busy, save, start }) {
  for (const room of rooms) {
    const schedule = room.loopSchedule;
    if (!schedule || room.archivedAt || schedule.nextAt > now || busy(room)) continue;
    // Claim before starting. After sleep or restart only one overdue run is dispatched.
    schedule.nextAt = now + schedule.intervalMs;
    save();
    start(room, schedule);
  }
}
