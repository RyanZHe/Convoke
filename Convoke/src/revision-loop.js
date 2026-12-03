// A step returns a candidate and its stable content key. Evaluation returns actionable
// feedback, or an accepted value. Execution errors propagate to the caller.
export async function runRevisionLoop({ propose, evaluate, signal, maxAttempts = 3, onUnresolved }) {
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) throw new Error('Invalid revision limit.');
  const seen = new Set();
  let previous;
  let feedback;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    signal?.throwIfAborted();
    const candidate = await propose({ attempt, previous, feedback });
    signal?.throwIfAborted();
    if (seen.has(candidate.key)) {
      const reason = `Revision loop stopped at attempt ${attempt}: repeated candidate. Outstanding issue: ${feedback}`;
      if (onUnresolved) return onUnresolved(candidate, reason);
      throw new Error(reason);
    }
    seen.add(candidate.key);
    const verdict = await evaluate(candidate, attempt);
    signal?.throwIfAborted();
    if (verdict.accepted === true) return verdict.value;
    if (verdict.accepted !== false || typeof verdict.feedback !== 'string' || !verdict.feedback.trim()) {
      throw new Error('Evaluation returned no actionable verdict.');
    }
    previous = candidate;
    feedback = verdict.feedback;
  }
  const reason = `Revision limit reached after ${maxAttempts} attempts: ${feedback}`;
  if (onUnresolved) return onUnresolved(previous, reason);
  throw new Error(reason);
}
