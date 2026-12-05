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

  function show(data) {
    const address = addressSelect.value;
    addressSelect.replaceChildren(...data.addresses.map(ip => new Option(ip, ip)));
    if (data.addresses.includes(address)) addressSelect.value = address;
    el('phoneSetup').hidden = data.active;
    tls = data.tlsConfigured;
    el('phoneTransport').textContent = tls
      ? 'Local HTTPS. Your phone must trust the certificate for the selected PC address.'
      : 'HTTPS is not set up, so messages and the pairing link would travel unencrypted over local HTTP. To use HTTPS, set CONVOKE_MOBILE_TLS_CERT and CONVOKE_MOBILE_TLS_KEY before starting Convoke.';
    el('phonePlaintextOption').hidden = tls;
    el('startPhoneSharing').hidden = data.active;
    el('stopPhoneSharing').hidden = !data.active;
    syncStart();
    el('stopPhoneSharing').disabled = busy;
    const name = rooms().find(r => r.id === data.conversationId)?.title || 'Conversation';
    let status;
    if (data.active) {
      if (data.paired) status = 'Phone paired to “' + name + '”.';
      else if (data.pairingUrl) status = 'On the same Wi-Fi, scan the code to open “' + name + '”.';
      else status = 'The pairing link expired. Stop sharing and start again for a new code.';
    } else if (!addressSelect.value) status = 'Connect your PC to a private IPv4 network, then reopen this dialog.';
    else if (!roomSelect.value) status = 'Choose a conversation that supports this access level.';
    else if (mode.value === 'monitor') status = 'The phone can see run status and approval alerts.';
    else if (mode.value === 'control') status = tls ? 'The phone can reply and answer project approvals until sharing ends.' : 'Set up HTTPS before enabling project replies and approvals.';
    else status = 'Phone messages use native Claude or Cursor with tools disabled.';
    el('phoneStatus').textContent = status;
    if (data.pairingUrl) {
      if (link.value !== data.pairingUrl) drawPairingCode(el('phoneQr'), data.pairingUrl);
      link.value = data.pairingUrl;
      el('phonePairing').hidden = el('copyPhoneLink').hidden = false;
    } else clearCode();
  }

  function syncStart() {
    el('startPhoneSharing').disabled = busy || !addressSelect.value || !roomSelect.value || (!tls && (mode.value === 'control' || !plaintext.checked));
  }

  function chooseRooms() {
    const selected = roomSelect.value || currentRoom();
    const available = rooms().filter(room => !room.archivedAt && (mode.value === 'chat'
      ? !room.project && !room.remote && !room.goal && !room.research && !room.loopSchedule : room.project?.path));
    roomSelect.replaceChildren(...available.map(room => new Option(room.title || 'Conversation', room.id)));
    if (available.some(room => room.id === selected)) roomSelect.value = selected;
    syncStart();
  }

  async function refresh() {
    const now = ++revision;
    try {
      const data = await request('/api/mobile');
      if (dialog.open && now === revision) {
        show(data);
        if (data.active) timer = setTimeout(refresh, 1800);
      }
    } catch (err) {
      if (dialog.open && now === revision) error(err.message);
    }
  }

  function open() {
    mode.value = rooms().find(room => room.id === currentRoom())?.project ? 'monitor' : 'chat';
    chooseRooms();
    plaintext.checked = false;
    clearCode();
    error();
    el('phoneStatus').textContent = 'Checking connection…';
    el('startPhoneSharing').hidden = el('stopPhoneSharing').hidden = el('phoneSetup').hidden = true;
    dialog.showModal();
    refresh();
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
      if (dialog.open) refresh();
    }
  }

  el('managePhoneSharing').onclick = el('openPhoneSharing').onclick = open;
  el('startPhoneSharing').onclick = () => change('start', { conversationId: roomSelect.value, address: addressSelect.value, mode: mode.value, allowPlaintext: !tls && plaintext.checked });
  mode.onchange = () => { chooseRooms(); void refresh(); };
  roomSelect.onchange = addressSelect.onchange = syncStart;
  plaintext.onchange = syncStart;
  el('stopPhoneSharing').onclick = () => change('stop', {});
  el('copyPhoneLink').onclick = async () => {
    try { await copyText(link.value); el('phoneStatus').textContent = 'Pairing link copied.'; }
    catch { link.select(); error('Copy the selected link.'); }
  };
  dialog.addEventListener('close', () => {
    ++revision;
    clearTimeout(timer);
    clearCode();
  });
}
