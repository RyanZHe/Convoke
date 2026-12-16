import test from 'node:test';
import assert from 'node:assert/strict';
import { withoutControlSecrets } from '../src/child-env.js';

test('child processes get the environment without Convoke’s own credentials', () => {
  const env = withoutControlSecrets({
    PATH: '/bin', GITHUB_TOKEN: 'user', CONVOKE_HOME: '/data', CONVOKE_TERMINAL_SHELL: 'bash',
    CONVOKE_TELEGRAM_BOT_TOKEN: 'a', CONVOKE_SLACK_BOT_TOKEN: 'b', CONVOKE_SLACK_APP_TOKEN: 'c', CONVOKE_DISCORD_BOT_TOKEN: 'd',
    CONVOKE_DELIVERY_TOKEN: 'e', CONVOKE_TEAM_TLS_KEY: 'f', CONVOKE_MOBILE_TLS_KEY: 'g', CONVOKE_ROOM_TOKEN: 'h', Convoke_Network_Token: 'i',
  });
  assert.deepEqual(env, { PATH: '/bin', GITHUB_TOKEN: 'user', CONVOKE_HOME: '/data', CONVOKE_TERMINAL_SHELL: 'bash' });
  assert.deepEqual(withoutControlSecrets(undefined), {});
});
