// Settings -> Network & Team -> Two-way channels card: live status for Telegram, Slack, and Discord,
// credential configuration (saved locally, never echoed back), and scheduled daily Brief pushes.

const LABELS = { telegram: 'Telegram', slack: 'Slack', discord: 'Discord' };

export function installChannelsSettings({ request, child, toast }) {
  const $ = id => document.getElementById(id);
  const section = $('channelsSettings');
  if (!section) return { refresh: async () => {} };

  const statusList = $('channelsStatusList');
  const briefEnabled = $('channelsBriefEnabled');
  const briefCron = $('channelsBriefCron');
  const briefSkipQuiet = $('channelsBriefSkipQuiet');
  const briefNext = $('channelsBriefNext');
  const previewSelect = $('channelsPayloadPreview');
  const sendNowBtn = $('channelsSendBriefNow');
  const saveScheduleBtn = $('channelsSaveSchedule');
  const configForm = $('channelsConfigForm');
  const kindSelect = $('channelsConfigKind');
  const telegramFields = $('channelsTelegramFields');
  const slackFields = $('channelsSlackFields');
  const discordFields = $('channelsDiscordFields');
  const clearBtn = $('channelsClearChannel');

  let latest = null;

  function syncKindFields() {
    const kind = kindSelect?.value || 'telegram';
    if (telegramFields) telegramFields.hidden = kind !== 'telegram';
    if (slackFields) slackFields.hidden = kind !== 'slack';
    if (discordFields) discordFields.hidden = kind !== 'discord';
    if (clearBtn) {
      const info = latest?.channels?.[kind];
      const source = latest?.sources?.[kind] || null;
      clearBtn.hidden = !(info?.configured && source === 'saved');
    }
  }

  function render(data) {
    latest = data;
    if (!data) return;
    if (statusList) {
      statusList.replaceChildren();
      for (const kind of ['telegram', 'slack', 'discord']) {
        const info = data.channels?.[kind] || { configured: false, connected: false, lastError: null };
        const source = data.sources?.[kind] || null;
        const row = child(statusList, 'div', 'channel-status-row');
        const left = child(row, 'div', 'channel-status-left');
        child(left, 'strong', '', LABELS[kind]);
        if (source) child(left, 'span', 'brief-pill', source === 'env' ? 'env' : 'saved');
        const stateText = info.connected ? 'Connected' : info.configured ? (info.lastError ? 'Error' : 'Connecting…') : 'Not configured';
        const tone = info.connected ? 'brief-pill-tm-done' : info.lastError ? 'brief-pill-warn' : '';
        child(row, 'span', `brief-pill ${tone}`.trim(), stateText);
        if (info.lastError) child(row, 'p', 'settings-help channel-status-error', info.lastError);
      }
    }
    const brief = data.dailyBrief || {};
    if (briefEnabled) briefEnabled.checked = Boolean(brief.enabled);
    if (briefCron) briefCron.value = brief.cron || '30 8 * * 1-5';
    if (briefSkipQuiet) briefSkipQuiet.checked = brief.skipWhenQuiet !== false;
    if (previewSelect) previewSelect.value = data.preview === 'hidden' ? 'hidden' : 'preview';
    if (briefNext) {
      briefNext.textContent = brief.enabled && brief.nextAt
        ? `Next scheduled Brief: ${new Date(brief.nextAt).toLocaleString()}`
        : 'Scheduled daily Brief push is off.';
    }
    const anyConfigured = Object.values(data.channels || {}).some(item => item?.configured);
    if (sendNowBtn) sendNowBtn.disabled = !anyConfigured;
    syncKindFields();
  }

  async function refresh() {
    try {
      render(await request('/api/channels'));
    } catch {}
  }

  kindSelect?.addEventListener('change', syncKindFields);

  saveScheduleBtn?.addEventListener('click', async () => {
    saveScheduleBtn.disabled = true;
    try {
      const updated = await request('/api/channels', {
        method: 'PUT',
        body: JSON.stringify({
          preview: previewSelect?.value || 'preview',
          dailyBrief: {
            enabled: Boolean(briefEnabled?.checked),
            cron: briefCron?.value.trim() || '30 8 * * 1-5',
            skipWhenQuiet: Boolean(briefSkipQuiet?.checked),
          },
        }),
      });
      render(updated);
      toast('Saved channel Brief settings.');
    } catch (error) {
      toast(error.message || 'Could not save channel settings.', { tone: 'error' });
    } finally {
      saveScheduleBtn.disabled = false;
    }
  });

  sendNowBtn?.addEventListener('click', async () => {
    sendNowBtn.disabled = true;
    try {
      const res = await request('/api/channels/brief', { method: 'POST', body: '{}' });
      render(res);
      toast(`Sent Today’s Brief to ${res.sent} channel${res.sent === 1 ? '' : 's'}.`);
    } catch (error) {
      toast(error.message || 'Could not send Brief.', { tone: 'error' });
    } finally {
      sendNowBtn.disabled = false;
    }
  });

  clearBtn?.addEventListener('click', async () => {
    const kind = kindSelect?.value || 'telegram';
    clearBtn.disabled = true;
    try {
      const res = await request('/api/channels', { method: 'PUT', body: JSON.stringify({ clear: kind }) });
      render(res);
      configForm?.reset();
      if (kindSelect) kindSelect.value = kind;
      syncKindFields();
      toast(`Cleared saved ${LABELS[kind]} credentials.`);
    } catch (error) {
      toast(error.message, { tone: 'error' });
    } finally {
      clearBtn.disabled = false;
    }
  });

  configForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const kind = kindSelect?.value || 'telegram';
    const submitBtn = $('channelsSaveCredentials');
    if (submitBtn) submitBtn.disabled = true;
    try {
      const body = {};
      if (kind === 'telegram') {
        body.telegram = {
          token: $('chTgToken')?.value.trim() || '',
          chatId: $('chTgChatId')?.value.trim() || '',
          ownerId: $('chTgOwnerId')?.value.trim() || '',
        };
      } else if (kind === 'slack') {
        body.slack = {
          appToken: $('chSlackAppToken')?.value.trim() || '',
          botToken: $('chSlackBotToken')?.value.trim() || '',
          chatId: $('chSlackChannelId')?.value.trim() || '',
          ownerId: $('chSlackOwnerId')?.value.trim() || '',
        };
      } else if (kind === 'discord') {
        body.discord = {
          token: $('chDiscordToken')?.value.trim() || '',
          chatId: $('chDiscordChannelId')?.value.trim() || '',
          ownerId: $('chDiscordOwnerId')?.value.trim() || '',
        };
      }
      const res = await request('/api/channels', { method: 'PUT', body: JSON.stringify(body) });
      render(res);
      for (const input of configForm.querySelectorAll('input')) input.value = '';
      toast(`Saved ${LABELS[kind]} channel and connected.`);
    } catch (error) {
      toast(error.message || 'Could not save channel credentials.', { tone: 'error' });
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  return { refresh };
}
