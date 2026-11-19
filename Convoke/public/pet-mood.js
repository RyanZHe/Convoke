// Decides which pose a desktop avatar shows and what it says, from its agent's activity.
// The poses are the eight cells of each sprite strip, in this order (see pet-art/build-sprites.py).
export const POSES = ['idle', 'greeting', 'working', 'alert', 'done', 'failed', 'petted', 'sleeping'];
export const REACTION_MS = 6000;
export const PETTED_MS = 1600;
export const SLEEP_AFTER_MS = 5 * 60000;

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
  if (activity?.state === 'working') return { pose: 'working', bubble: { text: 'Working…', detail: `Working on ${quote(activity.title)}`, sticky: false } };
  if (reaction && now - reaction.at < REACTION_MS) {
    return reaction.outcome === 'failed'
      ? { pose: 'failed', bubble: { text: 'It failed…', detail: `Something went wrong in ${quote(reaction.title)}`, sticky: false } }
      : { pose: 'done', bubble: { text: 'Done!', detail: `Finished in ${quote(reaction.title)}`, sticky: false } };
  }
  if (interaction && now < interaction.until) return interaction;
  if (hovering) return { pose: 'greeting', bubble: null };
  if (now - lastActiveAt > SLEEP_AFTER_MS) return { pose: 'sleeping', bubble: null };
  return { pose: 'idle', bubble: null };
}
