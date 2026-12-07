import qrcode from './vendor/qrcode.mjs';

export function drawPairingCode(canvas, url) {
  const code = qrcode(0, 'M');
  code.addData(url);
  code.make();
  const size = code.getModuleCount();
  const cell = 5;
  canvas.width = canvas.height = (size + 8) * cell;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = 'black';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (code.isDark(y, x)) ctx.fillRect((x + 4) * cell, (y + 4) * cell, cell, cell);
    }
  }
}

export function installPhoneSharing({ request, rooms, currentRoom, copyText }) {
  const el = id => document.getElementById(id);
  const dialog = el('phoneSharingDialog');
  const roomSelect = el('phoneConversation');
  const addressSelect = el('phoneAddress');
  const link = el('phoneLink');
  const plaintext = el('phoneAllowPlaintext');
  const mode = el('phoneMode');
  let revision = 0;
  let timer;
  let busy = false;
  let tls = false;
  let tailscale = null;
  let lastData = null;
  el('phoneSharingSettings').hidden = el('openPhoneSharing').hidden = false;

  function error(message = '') {
    el('phoneError').textContent = message;
    el('phoneError').hidden = !message;
  }

  function clearCode() {
    link.value = '';
    el('phoneQr').width = 0;
    el('phonePairing').hidden = el('copyPhoneLink').hidden = true;
  }

  function usingHttps() {
    return addressSelect.value === 'tailscale' || tls;
  }

  function syncTransportUi() {
    const https = usingHttps();
    if (addressSelect.value === 'tailscale' && tailscale?.httpsReady) {
      el('phoneTransport').textContent = 'Tailscale HTTPS (' + (tailscale.origin || tailscale.dnsName) + '). Private to your Tailscale network with automatic trusted certificates.';
    } else if (tls) {
      el('phoneTransport').textContent = 'Local HTTPS. Your phone must trust the certificate for the selected PC address.';
    } else {
      const hint = tailscale?.reason || 'Install Tailscale for automatic HTTPS, or set CONVOKE_MOBILE_TLS_CERT and CONVOKE_MOBILE_TLS_KEY.';
      el('phoneTransport').textContent = 'HTTPS is not set up on this LAN address, so messages travel over unencrypted local HTTP. ' + hint;
    }
    el('phonePlaintextOption').hidden = https;
    syncStart();
    if (lastData && !lastData.active) syncInactiveStatus();
  }

  function syncInactiveStatus() {
    const https = usingHttps();
    let status;
    if (!addressSelect.value) status = 'Connect your PC to Tailscale or a private IPv4 network, then reopen this dialog.';
    else if (mode.value !== 'multi' && !roomSelect.value) status = 'Choose a conversation that supports this access level.';
    else if (mode.value === 'monitor') status = 'The phone can see run status and approval alerts.';
    else if (mode.value === 'control') status = https ? 'The phone can reply and answer project approvals until sharing ends.' : 'Select Tailscale HTTPS (or configure TLS) before enabling project replies and approvals.';
    else if (mode.value === 'multi') status = https ? 'The phone can open every chat and project, start new ones, use all enabled agents with Ask, Compare and Synthesize, and answer approvals.' : 'The phone can switch between Ask chats and start new ones (tools disabled). Use Tailscale HTTPS for projects, every agent, Compare and Synthesize.';
    else status = https ? 'The phone can continue this chat with any enabled agent, Compare and Synthesize.' : 'Phone messages use native Claude or Cursor with tools disabled.';
    el('phoneStatus').textContent = status;
  }

  function show(data) {
    lastData = data;
    tailscale = data.tailscale || null;
    tls = Boolean(data.tlsConfigured);
    const previous = addressSelect.value;
    const options = [];
    if (tailscale?.httpsReady) {
      options.push(new Option('Tailscale HTTPS (' + tailscale.dnsName + ')', 'tailscale'));
    }
    for (const ip of data.addresses || []) {
      options.push(new Option('Local Wi-Fi (' + ip + ')', ip));
    }
    addressSelect.replaceChildren(...options);
    if (options.some(option => option.value === previous)) addressSelect.value = previous;
    else if (options.length) addressSelect.value = options[0].value;
    el('phoneSetup').hidden = data.active;
    el('startPhoneSharing').hidden = data.active;
    el('stopPhoneSharing').hidden = !data.active;
    el('stopPhoneSharing').disabled = busy;
    syncTransportUi();
    if (data.active) {
      const name = rooms().find(r => r.id === data.conversationId)?.title || 'Conversation';
      const target = data.multi ? (data.full ? 'your chats and projects' : 'Ask chats') : '“' + name + '”';
      const network = data.transport === 'tailscale' ? 'On Tailscale' : 'On the same Wi-Fi';
      let status;
      if (data.paired) status = 'Phone paired to ' + target + '.';
      else if (data.pairingUrl) status = network + ', scan the code to open ' + target + '.';
      else status = 'The pairing link expired. Stop sharing and start again for a new code.';
      el('phoneStatus').textContent = status;
    } else {
      syncInactiveStatus();
    }
    if (data.pairingUrl) {
      if (link.value !== data.pairingUrl) drawPairingCode(el('phoneQr'), data.pairingUrl);
      link.value = data.pairingUrl;
      el('phonePairing').hidden = el('copyPhoneLink').hidden = false;
    } else clearCode();
  }

  function syncStart() {
    const https = usingHttps();
    const needsRoom = mode.value !== 'multi';
    el('phoneConversationField').hidden = !needsRoom;
    el('startPhoneSharing').disabled = busy || !addressSelect.value || (needsRoom && !roomSelect.value) || (!https && (mode.value === 'control' || !plaintext.checked));
  }

  function chooseRooms() {
    const selected = roomSelect.value || currentRoom();
    const available = rooms().filter(room => !room.archivedAt && (['chat', 'multi'].includes(mode.value)
      ? !room.project && !room.remote && !room.goal && !room.research && !room.loopSchedule : room.project?.path));
    roomSelect.replaceChildren(...available.map(room => new Option(room.title || 'Conversation', room.id)));
    if (available.some(room => room.id === selected)) roomSelect.value = selected;
    syncStart();
    if (lastData && !lastData.active) syncInactiveStatus();
  }

  async function refresh(force = false) {
    const now = ++revision;
    try {
      const data = await request(force ? '/api/mobile?refresh=1' : '/api/mobile');
      if (dialog.open && now === revision) {
        show(data);
        if (data.active) timer = setTimeout(() => refresh(false), 1800);
      }
    } catch (err) {
      if (dialog.open && now === revision) error(err.message);
    }
  }

  function open() {
    mode.value = rooms().find(room => room.id === currentRoom())?.project ? 'monitor' : 'multi';
    lastData = null;
    chooseRooms();
    plaintext.checked = false;
    clearCode();
    error();
    el('phoneStatus').textContent = 'Checking connection…';
    el('startPhoneSharing').hidden = el('stopPhoneSharing').hidden = el('phoneSetup').hidden = true;
    dialog.showModal();
    refresh(true);
  }

  async function change(action, body) {
    if (busy) return;
    busy = true;
    ++revision;
    clearTimeout(timer);
    el('startPhoneSharing').disabled = el('stopPhoneSharing').disabled = true;
    error();
    try {
      await request('/api/mobile/' + action, { method: 'POST', body: JSON.stringify(body) });
    } catch (err) {
      if (dialog.open) error(err.message);
    } finally {
      busy = false;
      if (dialog.open) refresh(false);
    }
  }

  el('managePhoneSharing').onclick = el('openPhoneSharing').onclick = open;
  el('startPhoneSharing').onclick = () => {
    const useTailscale = addressSelect.value === 'tailscale';
    return change('start', {
      conversationId: mode.value === 'multi' ? (currentRoom() || null) : roomSelect.value,
      address: addressSelect.value,
      transport: useTailscale ? 'tailscale' : 'lan',
      mode: mode.value,
      allowPlaintext: !usingHttps() && plaintext.checked,
    });
  };
  mode.onchange = () => { chooseRooms(); syncTransportUi(); };
  roomSelect.onchange = () => { syncStart(); if (lastData && !lastData.active) syncInactiveStatus(); };
  addressSelect.onchange = syncTransportUi;
  plaintext.onchange = syncStart;
  el('stopPhoneSharing').onclick = () => change('stop', {});
  el('copyPhoneLink').onclick = async () => {
    try { await copyText(link.value); el('phoneStatus').textContent = 'Pairing link copied.'; }
    catch { link.select(); error('Copy the selected link.'); }
  };
  dialog.addEventListener('close', () => {
    ++revision;
    clearTimeout(timer);
    // After the exit animation, so the dialog does not resize while it fades.
    setTimeout(() => { if (!dialog.open) clearCode(); }, 200);
  });
}
