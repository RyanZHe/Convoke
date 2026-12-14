// Decides which pose a desktop avatar shows and what it says, from its agent's activity.
// The poses are the eight cells of each sprite strip, in this order (see pet-art/build-sprites.py).
export const POSES = ['idle', 'greeting', 'working', 'alert', 'done', 'failed', 'petted', 'sleeping'];
export const REACTION_MS = 6000;
export const PETTED_MS = 1600;
export const SLEEP_AFTER_MS = 5 * 60000;
// Without the character art, an avatar is a built-in profile picture (teammate-pfp.js): each pose
// becomes a status ring and a face.
export const POSE_PFP = Object.freeze({
  idle: ['idle', 'calm'], greeting: ['idle', 'happy'], working: ['working', 'active'], alert: ['needs', 'attentive'],
  done: ['done', 'happy'], failed: ['needs', 'sad'], petted: ['idle', 'happy'], sleeping: ['idle', 'sleepy'],
});

function quote(title) {
  const text = String(title || 'Chat').trim() || 'Chat';
  return `“${text.length > 36 ? `${text.slice(0, 35)}…` : text}”`;
}

// `activity` is this agent's entry from /api/pet (or undefined when it is not running),
// `reaction` the reply that just ended, and the rest what the user did to the avatar. Times are in ms.
// The bubble is a few words, since avatars stand side by side; `detail` is the full sentence for the tooltip.
// A sticky bubble stays up until the mood changes; the others show briefly.
export function avatarMood({ activity, reaction, interaction, pettedAt = 0, hovering = false, lastActiveAt = 0 }, now) {
  if (activity?.state === 'waiting') return { pose: 'alert', bubble: { text: 'Needs you!', detail: `Waiting for your approval in ${quote(activity.title)}`, sticky: true } };
  if (now - pettedAt < PETTED_MS) return { pose: 'petted', bubble: null };
  // An avatar another agent turned to looks up even from its work.
  if (interaction?.priority && now < interaction.until) return interaction;
  if (activity?.state === 'working') return { pose: 'working', bubble: { text: 'Working…', detail: `Working on ${quote(activity.title)}`, sticky: false } };
  if (reaction && now - reaction.at < REACTION_MS) {
    if (reaction.outcome === 'failed') return { pose: 'failed', bubble: { text: 'It failed…', detail: `Something went wrong in ${quote(reaction.title)}`, sticky: false } };
    // The agent may have chosen its own look, move, face, mark and words for this reply.
    const chosen = reaction.expression || {};
    return { pose: chosen.pose || 'done', ...(chosen.motion ? { motion: chosen.motion } : {}), ...(chosen.face ? { face: chosen.face } : {}), ...(chosen.mark ? { mark: chosen.mark } : {}),
      bubble: { text: chosen.say || 'Done!', detail: `Finished in ${quote(reaction.title)}${chosen.say ? `: ${chosen.say}` : ''}`, sticky: false } };
  }
  if (activity?.state === 'attention') {
    return {
      pose: 'alert',
      bubble: {
        text: activity.label || 'Needs review',
        detail: activity.detail || `Task needs you in ${quote(activity.title)}`,
        sticky: false,
      },
    };
  }
  if (interaction && now < interaction.until) return interaction;
  if (hovering) return { pose: 'greeting', bubble: null };
  if (now - lastActiveAt > SLEEP_AFTER_MS) return { pose: 'sleeping', bubble: null };
  return { pose: 'idle', bubble: null };
}
