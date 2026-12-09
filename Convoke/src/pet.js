// Desktop avatars: one character per enabled chat agent, standing on the desktop outside the main window.
// This module holds their saved settings, the activity summary their windows poll, and window placement.

import { ACTIONABLE_ATTENTION_KINDS, deriveTaskAttention, taskAttentionAgent } from './project-tasks.js';

// Sprite height in pixels for each size. Sprites are PET_ASPECT wide (see pet-art/build-sprites.py).
export const PET_SIZES = { small: 110, medium: 150, large: 200 };
export const PET_ASPECT = 315 / 400;
export const DEFAULT_PET_SETTINGS = { enabled: true, size: 'medium', interactions: true, expressions: true };

// Avatar artwork. The built-in profile pictures (public/teammate-pfp.js) are first-party and in every build.
// The character sprites in public/pet/ are CC BY-NC-SA fan art: only non-commercial builds include them
// (CONVOKE_AVATAR_ART=characters when packaging; see electron-builder.cjs). Where they are present,
// CONVOKE_AVATAR_ART=builtin still turns them off.
export function characterArtIds(spriteIds, env = process.env) {
  return new Set(env.CONVOKE_AVATAR_ART === 'builtin' ? [] : spriteIds);
}
// Room above the sprite for the speech bubble.
const BUBBLE_HEIGHT = 40;
const EDGE_MARGIN = 16;

function validPosition(position) {
  return Boolean(position) && Number.isFinite(position.x) && Number.isFinite(position.y);
}

// Saved settings with defaults filled in. Anything unreadable falls back to its default.
export function petSettings(saved) {
  const settings = { ...DEFAULT_PET_SETTINGS, positions: {} };
  if (typeof saved?.interactions === 'boolean') settings.interactions = saved.interactions;
  if (typeof saved?.expressions === 'boolean') settings.expressions = saved.expressions;
  if (typeof saved?.enabled === 'boolean') settings.enabled = saved.enabled;
  if (Object.hasOwn(PET_SIZES, saved?.size)) settings.size = saved.size;
  for (const [id, position] of Object.entries(saved?.positions || {})) {
    if (/^[\w-]{1,40}$/.test(id) && validPosition(position)) settings.positions[id] = { x: Math.round(position.x), y: Math.round(position.y) };
  }
  return settings;
}

// Applies a change from the settings page or an avatar's menu. `lineUp` forgets where avatars were dragged.
export function validatePetSettings(patch, current) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Avatar settings must be an object.');
  const next = petSettings(current);
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'interactions' && typeof value === 'boolean') next.interactions = value;
    else if (key === 'expressions' && typeof value === 'boolean') next.expressions = value;
    else if (key === 'enabled' && typeof value === 'boolean') next.enabled = value;
    else if (key === 'size' && Object.hasOwn(PET_SIZES, value)) next.size = value;
    else if (key === 'lineUp' && value === true) next.positions = {};
    else throw new Error(['enabled', 'size', 'lineUp', 'interactions', 'expressions'].includes(key) ? `Invalid avatar ${key}.` : `Unknown avatar setting: ${key}`);
  }
  return next;
}

const ATTENTION_BUBBLES = {
  approval: 'Needs you!',
  worktrees_ready: 'Review diff!',
  goal_blocked: 'Goal blocked',
  goal_budget: 'Budget hit',
  goal_paused: 'Goal paused',
  error: 'Task failed',
};

// What each avatar reacts to: whether its agent is working or waiting on the user, and how its last reply ended.
export function petActivity({ operations = [], conversations = [], outcomes = {}, projectTasks = [], messages = [], teammates = [], teammateDecisions = [] } = {}) {
  const title = id => conversations.find(room => room.id === id)?.title || 'Chat';
  const agents = {};
  for (const operation of operations) {
    for (const agent of operation.agents || []) {
      const waiting = Boolean(agent.approvals?.length);
      // An agent busy in two conversations shows the one that needs the user.
      if (agents[agent.runtimeId] && !waiting) continue;
      agents[agent.runtimeId] = { state: waiting ? 'waiting' : 'working', conversationId: operation.conversationId, title: title(operation.conversationId) };
    }
  }
  if (teammates.length > 0) {
    const pendingByTeammate = new Map();
    for (const decision of teammateDecisions) {
      if (decision.status === 'pending' && !pendingByTeammate.has(decision.teammateId)) {
        pendingByTeammate.set(decision.teammateId, decision);
      }
    }
    for (const tm of teammates) {
      if (tm.paused) continue;
      const runtimeId = tm.routing?.defaultRuntimeId;
      if (!runtimeId || runtimeId === 'auto') continue;
      const decision = pendingByTeammate.get(tm.id);
      if (decision || tm.status === 'needs') {
        if (agents[runtimeId]?.state === 'waiting') continue;
        agents[runtimeId] = {
          state: 'attention',
          conversationId: tm.conversationId || null,
          teammateId: tm.id,
          title: tm.name,
          label: 'Needs your call',
          detail: decision?.title || tm.statusLine || `${tm.name} needs your call`,
        };
      } else if (tm.status === 'working' && !agents[runtimeId]) {
        agents[runtimeId] = {
          state: 'working',
          conversationId: tm.conversationId || null,
          teammateId: tm.id,
          title: tm.name,
        };
      }
    }
  }
  if (projectTasks.length > 0) {
    const data = { conversations, messages, projectTasks };
    for (const task of projectTasks) {
      if (task.status === 'done' || !task.conversationId) continue;
      const attention = deriveTaskAttention(data, task, operations);
      if (!ACTIONABLE_ATTENTION_KINDS.includes(attention.kind)) continue;
      const agentId = taskAttentionAgent(data, task);
      if (!agentId || agents[agentId]) continue;
      agents[agentId] = {
        state: 'attention',
        conversationId: task.conversationId,
        title: task.title,
        label: ATTENTION_BUBBLES[attention.kind] || 'Needs review',
        detail: `${attention.label} in “${task.title}”`,
      };
    }
  }
  return {
    agents,
    outcomes: Object.fromEntries(Object.entries(outcomes).map(([id, outcome]) => [id, { ...outcome, title: title(outcome.conversationId) }])),
  };
}

export function petWindowSize(size) {
  const sprite = PET_SIZES[size] || PET_SIZES[DEFAULT_PET_SETTINGS.size];
  return { width: Math.round(sprite * PET_ASPECT) + 16, height: sprite + BUBBLE_HEIGHT };
}

// Where avatar number `index` stands when it has not been dragged: a row along the bottom of the
// primary display, starting at the right, side by side.
export function petHomePosition(index, size, workArea) {
  const window = petWindowSize(size);
  return {
    x: workArea.x + workArea.width - EDGE_MARGIN - window.width * (index + 1),
    y: workArea.y + workArea.height - window.height,
  };
}

// Keeps a window fully inside the display nearest to it.
export function placePetWindow(size, position, workAreas) {
  const centerX = position.x + size.width / 2, centerY = position.y + size.height / 2;
  const distance = area => Math.hypot(
    Math.max(area.x - centerX, 0, centerX - (area.x + area.width)),
    Math.max(area.y - centerY, 0, centerY - (area.y + area.height)),
  );
  const area = workAreas.reduce((best, candidate) => distance(candidate) < distance(best) ? candidate : best);
  const clamp = (value, min, max) => Math.round(Math.min(Math.max(value, min), Math.max(min, max)));
  return {
    x: clamp(position.x, area.x, area.x + area.width - size.width),
    y: clamp(position.y, area.y, area.y + area.height - size.height),
  };
}
