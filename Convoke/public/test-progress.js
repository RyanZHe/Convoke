// Capture runner identities before the activity display trims command output.
export function testResult(command, output, failed) {
  if (!/(?:^|[\s;&|])(?:node\s+[^;&|]*--test\b|(?:npm|pnpm|yarn|bun|cargo|go|dotnet)\s+(?:run\s+)?test\b|(?:pytest|jest|vitest)\b)/i.test(command)) return undefined;
  const failures = new Set();
  if (failed) {
    for (const line of String(output || '').replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/)) {
      const name = line.match(/^\s*(?:not ok\s+\d+\s+-\s+|FAILED\s+|--- FAIL:\s+|[✖×]\s+|●\s+)(.+?)\s*$/u)?.[1]
        || line.match(/^test (.+?) \.\.\. FAILED\s*$/)?.[1];
      if (!name || failures.size >= 12) continue;
      const id = (line.trimStart().startsWith('FAILED ') ? name.split(' - ')[0] : name).replace(/\s+\([\d.]+\s*(?:ms|s)\).*$/, '').trim();
      if (id && id.length <= 240 && !/^failing tests:$/i.test(id)) failures.add(id);
    }
  }
  return { failed, failures: [...failures] };
}

// Only completed project replies on the active branch can supply evidence. Each
// counted failure must follow a successful edit; rerunning a command is one attempt.
export function stalledProjectTest(messages, projectPath, previous) {
  if (!projectPath || !previous) return null;
  const replies = [];
  for (let i = messages.length - 1; i >= 0 && replies.length < 2; i--) {
    const reply = messages[i];
    if (reply.senderId === 'you') continue;
    if (reply.kind !== 'message' || reply.project?.path !== projectPath || reply.runtimeId !== previous.runtimeId
      || (reply.requestedModel || reply.model || '') !== previous.model || !reply.activity) break;
    replies.unshift(reply);
  }
  let failures = new Map(), edited = false, tested = false;
  for (const reply of replies) {
    tested = false;
    for (const step of reply.activity.entries || []) {
      if (step.action === 'edit' && step.status === 'done') edited = true;
      if (step.action !== 'command' || !['failed', 'done'].includes(step.status)) continue;
      const result = step.testResult ?? testResult(step.detail, step.output, step.status === 'failed' || Boolean(step.exitCode));
      if (!result) continue;
      tested = true;
      const next = new Map();
      for (const name of result.failures) {
        const key = step.detail + '\n' + name;
        next.set(key, (failures.get(key) || 0) + Number(edited));
      }
      failures = next;
      edited = false;
    }
  }
  const repeated = [...failures].find(([, attempts]) => attempts >= 2);
  return repeated && tested && !edited ? { name: repeated[0].split('\n').at(-1), effort: replies.at(-1).requestedEffort } : null;
}

