import qrcode from './vendor/qrcode.mjs';

function drawPairingCode(canvas, url) {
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
    else if (!roomSelect.value) status = 'Create an Ask conversation without a project on the PC first.';
    else status = 'Phone messages use native Claude or Cursor with tools disabled.';
    el('phoneStatus').textContent = status;
    if (data.pairingUrl) {
      if (link.value !== data.pairingUrl) drawPairingCode(el('phoneQr'), data.pairingUrl);
      link.value = data.pairingUrl;
      el('phonePairing').hidden = el('copyPhoneLink').hidden = false;
    } else clearCode();
  }

  function syncStart() {
    el('startPhoneSharing').disabled = busy || !addressSelect.value || !roomSelect.value || (!tls && !plaintext.checked);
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
    const available = rooms().filter(r => !r.archivedAt && !r.project && !r.goal && !r.research && !r.loopSchedule);
    roomSelect.replaceChildren(...available.map(r => new Option(r.title || 'Conversation', r.id)));
    if (available.some(r => r.id === currentRoom())) roomSelect.value = currentRoom();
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
  el('startPhoneSharing').onclick = () => change('start', { conversationId: roomSelect.value, address: addressSelect.value, allowPlaintext: !tls && plaintext.checked });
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
