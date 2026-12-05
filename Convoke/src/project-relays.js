function webhook(value, host, prefix) {
  const url = value && URL.parse(value);
  return url?.protocol === 'https:' && url.hostname === host && !url.port && !url.username && !url.password && !url.search && !url.hash && url.pathname.startsWith(prefix) ? url.href : null;
}

export function createProjectRelays({ env, fetchImpl }) {
  const conversationId = env.CONVOKE_RELAY_CONVERSATION_ID;
  const slack = webhook(env.CONVOKE_SLACK_WEBHOOK, 'hooks.slack.com', '/services/');
  const discord = webhook(env.CONVOKE_DISCORD_WEBHOOK, 'discord.com', '/api/webhooks/');
  const telegramToken = env.CONVOKE_TELEGRAM_BOT_TOKEN;
  const telegramChat = env.CONVOKE_TELEGRAM_CHAT_ID;
  const telegram = /^\d+:[A-Za-z0-9_-]+$/.test(telegramToken || '') && /^-?\d+$/.test(telegramChat || '') ? 'https://api.telegram.org/bot' + telegramToken + '/sendMessage' : null;
  const targets = [
    ...(slack ? [{ url: slack, make: text => ({ text: text.replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]), mrkdwn: false }) }] : []),
    ...(discord ? [{ url: discord, make: content => ({ content, allowed_mentions: { parse: [] } }) }] : []),
    ...(telegram ? [{ url: telegram, make: text => ({ chat_id: telegramChat, text }) }] : []),
  ];
  let lastRun = null;
  const warned = new Set();

  function send(text) {
    for (const target of targets) {
      void Promise.resolve().then(() => fetchImpl(target.url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error',
        signal: AbortSignal.timeout(5000), body: JSON.stringify(target.make(text)),
      })).then(response => { void response.body?.cancel().catch(() => {}); }, () => {});
    }
  }

  return (data, operations) => {
    if (!targets.length || !conversationId) return;
    const room = data.conversations.find(item => item.id === conversationId && item.project && !item.archivedAt);
    if (!room) { lastRun = null; warned.clear(); return; }
    const operation = operations.get(conversationId);
    const title = String(room.title || 'Project').replace(/[\r\n]/g, ' ').slice(0, 100);
    if (!operation) {
      if (lastRun) send('Convoke · ' + title + ' · Project run ended.');
      lastRun = null;
      warned.clear();
      return;
    }
    if (lastRun !== operation.replyToId) {
      lastRun = operation.replyToId;
      warned.clear();
    }
    // External relays carry a signal only. Command contents and approval tokens stay in Convoke.
    const pending = operation.agents.flatMap(agent => agent.approvals || []);
    for (const approval of pending) {
      if (warned.has(approval.id)) continue;
      warned.add(approval.id);
      send('Convoke · ' + title + ' · An agent is waiting for approval. Open Convoke or its paired phone page to respond.');
    }
  };
}
