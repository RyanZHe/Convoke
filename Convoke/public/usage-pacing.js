// Compare usage with the elapsed share of a known reset window.
export function usagePacing(window, now = Date.now()) {
  if (!Number.isFinite(window?.usedPercent) || !window.resetsAt) return null;
  const end = Date.parse(window.resetsAt);
  const label = String(window.label || '').toLowerCase();
  const interval = label.match(/^(\d+(?:\.\d+)?)-(hour|minute)$/);
  const minutes = window.windowDurationMins ?? (label.includes('weekly') ? 10080 : interval ? Number(interval[1]) * (interval[2] === 'hour' ? 60 : 1) : null);
  const start = window.startsAt ? Date.parse(window.startsAt) : Number.isFinite(minutes) && minutes > 0 ? end - minutes * 60000 : NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || now < start || now >= end) return null;
  const elapsedPercent = (now - start) / (end - start) * 100;
  const difference = window.usedPercent - elapsedPercent;
  const status = Math.abs(difference) < 1 ? 'On pace' : difference > 0 ? 'Above pace' : 'Below pace';
  return { elapsedPercent, difference, status };
}
