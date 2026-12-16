// Convoke's own credentials: they authenticate its chat channels (Telegram, Slack, Discord), its
// delivery intake, its Team and phone listeners, and connected apps' room and network bridges.
// Agents, commands and model checks that Convoke starts never need them, so they are left out.
const CONTROL_SECRET = /^CONVOKE_\w*_(?:TOKEN|KEY|SECRET)$/i;

export function withoutControlSecrets(env) {
  const result = {};
  for (const [key, value] of Object.entries(env || {})) if (!CONTROL_SECRET.test(key)) result[key] = value;
  return result;
}
