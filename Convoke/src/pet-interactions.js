// One director for all desktop windows. Scenes never move windows or queue stale events.
export const SCENE_MS = 3500;
export const SCENE_COOLDOWN_MS = 12000;

export function createPetInteractions() {
  let previous = null;
  let nextSceneAt = 0;
  const recentResults = new Map();

  function scene(kind, source, activity, avatars, now) {
    if (now < nextSceneAt || !avatars[source]) return [];
    const free = id => !activity.agents[id] && now - (recentResults.get(id) ?? -Infinity) >= 6000;
    const origin = avatars[source];
    const center = item => ({ x: item.x + item.width / 2, y: item.y + item.height / 2 });
    const a = center(origin);
    const neighbors = Object.entries(avatars).filter(([id, item]) => id !== source && free(id)
      && item.display === origin.display && Math.abs(center(item).y - a.y) < 160)
      .sort(([, left], [, right]) => Math.abs(center(left).x - a.x) - Math.abs(center(right).x - a.x));
    const neighbor = neighbors.find(([, item]) => Math.abs(center(item).x - a.x) <= 420);
    if (!neighbor) return [];
    const [target, other] = neighbor;
    const choices = {
      working: ['greeting', 'You got this!', 'cheer'],
      waiting: ['greeting', 'Needs you!', 'listen'],
      done: ['done', 'Nice work!', 'cheer'],
      failed: ['greeting', 'Here for you', 'listen'],
      greeting: ['greeting', 'Hi, friend!', 'wave'],
      petted: ['greeting', 'Me too!', 'wave'],
    };
    const [pose, text, motion] = choices[kind];
    const cue = (id, peer, toward, words) => ({ id, pose, motion, direction: toward, until: now + SCENE_MS,
      bubble: { text: words, detail: `${avatars[id].name} to ${avatars[peer].name}: ${words}`, sticky: false } });
    const direction = center(other).x >= a.x ? 1 : -1;
    nextSceneAt = now + SCENE_COOLDOWN_MS;
    const cues = [cue(target, source, -direction, text)];
    if (kind === 'greeting' && free(source)) cues.push(cue(source, target, direction, 'Hello!'));
    return cues;
  }

  return {
    update(activity, avatars, now, enabled = true) {
      const events = [];
      if (previous) {
        for (const [id, result] of Object.entries(activity.outcomes)) {
          if (result.seq !== previous.outcomes[id]?.seq) {
            recentResults.set(id, now);
            if (['done', 'failed'].includes(result.outcome)) events.push([result.outcome, id]);
          }
        }
        for (const [id, value] of Object.entries(activity.agents)) {
          if (value.state !== previous.agents[id]?.state || value.conversationId !== previous.agents[id]?.conversationId) events.push([value.state, id]);
        }
      }
      previous = activity;
      if (!enabled) return [];
      for (const [kind, id] of events) {
        const cues = scene(kind, id, activity, avatars, now);
        if (cues.length) return cues;
      }
      return [];
    },
    gesture(kind, id, activity, avatars, now) {
      return ['greeting', 'petted'].includes(kind) ? scene(kind, id, activity, avatars, now) : [];
    },
  };
}
