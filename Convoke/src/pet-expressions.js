// Expressions the agents choose for their own desktop avatars. An agent may end a reply with one hidden line,
//   <!--avatar look=cheer move=hop face="eyes=0.9 mouth=1 open=0.5" mark=🎉 say="Nailed it!" to=@codex-->
// which is removed from the reply and shown by its avatar when the reply lands. `to` turns the avatar toward
// another agent's avatar, which reacts. `face` draws the built-in picture's face part by part; character art,
// which has only its drawn poses, uses `look`. The line is model output, so every part is checked before it is used.
import { DISCUSSION_ALIASES, discussionMentions } from './discussion.js';
import { PFP_FACE_RANGES, pfpCustomFace } from '../public/teammate-pfp.js';

// What an agent may call each of the eight drawn poses (see public/pet-mood.js).
export const LOOKS = { calm: 'idle', wave: 'greeting', focused: 'working', alert: 'alert', cheer: 'done', upset: 'failed', happy: 'petted', sleepy: 'sleeping' };
// Each move is an animation in public/pet.css: body[data-scene="<move>"].
export const MOVES = ['hop', 'nod', 'shake', 'wiggle', 'sway', 'bob', 'droop', 'squish'];
export const SAY_LENGTH = 24;

// Only a line that ends the reply counts, so a reply that quotes the syntax keeps its text.
const TAG = /\s*<!--\s*avatar\b((?:(?!-->)[\s\S])*)-->\s*$/i;
const UNFINISHED_TAG = /\s*<!--\s*avatar\b(?:(?!-->)[\s\S])*$/i;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function emoji(value) {
  const first = [...graphemes.segment(String(value || '').trim())][0]?.segment || '';
  return first.length <= 16 && /\p{Extended_Pictographic}|\p{Regional_Indicator}|^[!?♥♪]$/u.test(first) ? first : '';
}
// "brow=-0.4 eyes=0.7", with any separators, as numbers held to their ranges (null when no part is readable).
function face(value) {
  const parts = {};
  for (const [, part, number] of String(value || '').matchAll(/([a-z]+)\s*[=:]\s*([-+]?(?:\d+(?:\.\d*)?|\.\d+))/gi)) {
    if (Object.hasOwn(PFP_FACE_RANGES, part.toLowerCase())) parts[part.toLowerCase()] = Number(number);
  }
  return pfpCustomFace(parts);
}
function words(value) {
  const text = [...String(value || '').replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim()];
  return text.length > SAY_LENGTH ? `${text.slice(0, SAY_LENGTH - 1).join('')}…` : text.join('');
}

// Splits a reply into the text to keep and the expression it asked for (null when it asked for none).
// `self` is the replying agent, which cannot address itself. With `mentions`, a reply that names no
// avatar to turn to addresses the first agent it @mentions.
export function readAvatarExpression(content, { self = '', mentions = false } = {}) {
  const text = String(content ?? '');
  const tag = text.match(TAG);
  const body = tag ? text.slice(0, tag.index) : text.replace(UNFINISHED_TAG, '');
  const fields = Object.fromEntries([...(tag?.[1] || '').matchAll(/([a-z]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/gi)]
    .map(([, key, double, single, bare]) => [key.toLowerCase(), double ?? single ?? bare]));
  const expression = {};
  const look = String(fields.look || '').toLowerCase(), move = String(fields.move || '').toLowerCase();
  if (Object.hasOwn(LOOKS, look)) expression.pose = LOOKS[look];
  if (MOVES.includes(move)) expression.motion = move;
  const drawn = face(fields.face);
  if (drawn) expression.face = drawn;
  if (emoji(fields.mark)) expression.mark = emoji(fields.mark);
  if (words(fields.say)) expression.say = words(fields.say);
  const addressed = fields.to ? `@${fields.to.replace(/^@/, '')}` : mentions ? body : '';
  const to = discussionMentions(addressed).ids.find(id => id !== self);
  if (to) expression.to = to;
  return { content: body, expression: Object.keys(expression).length ? expression : null };
}

// Added to an agent's instructions while avatars are on. `peerIds` are the other agents with an avatar;
// `face` says whether this agent's avatar is the built-in picture, whose face it may draw.
export function avatarInstructions(peerIds = [], { face = false } = {}) {
  const peers = peerIds.filter(id => DISCUSSION_ALIASES[id]).map(id => `@${DISCUSSION_ALIASES[id]}`);
  return `\nYou have a small avatar on the user's desktop. You may end your reply with one final line that sets how it reacts to this reply, in exactly this form: <!--avatar look=LOOK move=MOVE${face ? ' face="brow=N eyes=N mouth=N open=N blush=N"' : ''} mark=EMOJI say="A FEW WORDS"${peers.length ? ' to=@NAME' : ''}-->
Every part is optional. look is one of ${Object.keys(LOOKS).join(', ')}. move is one of ${MOVES.join(', ')}.${face ? ' face draws its face more finely than look, with numbers: brow -1 (cross) to 1 (worried), eyes 0 (shut) to 1 (wide), mouth -1 (frown) to 1 (smile), open 0 (closed) to 1 (wide open), blush 0 to 1; a part you leave out stays plain.' : ''} mark is a single emoji shown over its head. say is its speech bubble, at most ${SAY_LENGTH} characters.${peers.length ? ` to turns it toward another agent's avatar, which reacts: ${peers.join(', ')}.` : ''}
Choose what honestly fits this reply and vary it from reply to reply; leave the line out when nothing fits. The line is removed before anyone reads your message, so never mention it.`;
}
