import { randomUUID } from 'node:crypto';
import { normalizeTokenUsage } from './token-usage.js';

export function goalStatus(goal) {
  if (!goal) return 'No goal in this conversation.';
  return ['Goal ' + goal.status + ' · ' + goal.turns + ' turns', goal.objective, goal.note,
    goal.tokenBudget && `Token budget: ${goal.tokensUsed} / ${goal.tokenBudget} reported tokens.`].filter(Boolean).join('\n\n');
}

export function goalCommand(room, argument, options) {
  const command = argument.toLowerCase();
  const goal = room.goal;
  if (!command) return goalStatus(goal);
  if (command === 'clear') {
    delete room.goal;
    return 'Goal cleared.';
  }
  if (command === 'pause' || command === 'resume') {
    if (!goal) throw new Error('This conversation has no goal.');
    if (['complete', 'budget-limited'].includes(goal.status)) throw new Error('Set a new objective to start another goal.');
    goal.status = command === 'pause' ? 'paused' : 'active';
    goal.note = '';
    return goalStatus(goal);
  }
  if (goal && !['complete', 'budget-limited'].includes(goal.status)) throw new Error('Clear the existing goal before setting a new objective.');
  const match = /^--budget\s+(\d+)\s+([\s\S]+)$/i.exec(argument);
  const tokenBudget = match ? Number(match[1]) : null;
  if (/^--budget\b/i.test(argument) && (!Number.isSafeInteger(tokenBudget) || tokenBudget < 1)) throw new Error('Use /goal --budget <positive token count> <objective>.');
  const objective = (match?.[2] ?? argument).trim();
  if (!objective || objective.length > 10000) throw new Error('Supply a goal of 1–10,000 characters.');
  room.goal = { id: randomUUID(), objective, status: 'active', tokenBudget, tokensUsed: 0, turns: 0, options,
    projectPath: room.project?.path ?? null, note: '', inFlight: false };
  return goalStatus(room.goal);
}

export function finishGoalStep(goal, result) {
  const tokens = normalizeTokenUsage(result).totalTokens;
  goal.tokensUsed += tokens ?? 0;
  const text = result.content.trim();
  const marker = /(?:^|\n)GOAL_STATUS: (complete|continue|blocked)\s*$/i.exec(text);
  const report = text.slice(0, marker?.index ?? text.length).trim();
  const verdict = marker?.[1].toLowerCase();
  if (!report || !verdict) {
    goal.status = 'paused';
    goal.note = 'The worker did not return a progress report with a valid status.';
  } else if (verdict === 'complete' || verdict === 'blocked') {
    goal.status = verdict;
  } else if (goal.tokenBudget && goal.tokensUsed >= goal.tokenBudget) {
    goal.status = 'budget-limited';
    goal.note = 'The goal reached its token budget.';
  } else if (goal.tokenBudget && tokens === null) {
    goal.status = 'paused';
    goal.note = 'The provider did not report usage for this budgeted turn.';
  } else if (goal.turns > 1 && !result.activity?.entries?.some(entry => entry.kind === 'step')) {
    goal.status = 'paused';
    goal.note = 'The continuation reported no tool activity.';
  }
  return [report, `Goal ${goal.status}.`, goal.note].filter(Boolean).join('\n\n');
}
