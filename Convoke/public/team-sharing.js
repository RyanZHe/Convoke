// Host controls for team mode: start sharing on the network, invite people, manage members,
// and choose which conversations the team can read, post in, or ask agents in.
import { drawPairingCode } from './phone-sharing.js';

const ACCESS_LABELS = { read: 'Team can read', chat: 'Members can post', agents: 'Members can post and ask agents' };
export const teamAccessLabel = access => ACCESS_LABELS[access] || 'Not shared';

const ago = value => {
  const time = Date.parse(value || '');
  if (!Number.isFinite(time)) return 'never';
  const minutes = Math.round((Date.now() - time) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : new Date(time).toLocaleDateString();
};

export function installTeamSharing({ request, child, toast, copyText, confirmAction, getState, getRoom, onChange }) {
  const el = id => document.getElementById(id);
  let data = null;
  let busy = false;
  let editing = null;
  el('teamSettings').hidden = false;

  async function call(url, options) {
    busy = true;
    sync();
    try {
      const result = await request(url, options);
      if (result.addresses) data = result;
      return result;
    } finally {
      busy = false;
      sync();
    }
  }

  function showInvite(link, label) {
    el('teamInviteResult').hidden = !link;
    if (!link) return;
    el('teamInviteLabel').textContent = label;
    el('teamInviteLink').value = link;
    try { drawPairingCode(el('teamInviteQr'), link); } catch { el('teamInviteQr').width = 0; }
    el('teamInviteLink').select();
  }

  function sync() {
    if (!data) return;
    const live = getState()?.team;
    const active = live ? live.active : data.active;
    el('teamStatus').textContent = active ? `Sharing at ${live?.url || data.url}` : 'Not sharing';
    el('teamStatus').classList.toggle('active', Boolean(active));
    const address = el('teamAddress').value || data.address;
    el('teamAddress').replaceChildren(...data.addresses.map(ip => new Option(ip, ip)));
    if (data.addresses.includes(address)) el('teamAddress').value = address;
    el('teamAddress').disabled = active || busy;
    el('teamTransport').textContent = data.addresses.length === 0 ? 'Connect this PC to a private network to share.'
      : data.tls ? 'Local HTTPS. People’s browsers must trust the certificate for the selected address. Anyone who joined over HTTP needs a new sign-in link.'
        : 'HTTPS is not set up, so messages and sign-ins would travel unencrypted over local HTTP, and members cannot ask agents. To use HTTPS, set CONVOKE_TEAM_TLS_CERT and CONVOKE_TEAM_TLS_KEY before starting Convoke.';
    el('teamPlaintextOption').hidden = data.tls || active;
    el('startTeam').hidden = active;
    el('stopTeam').hidden = !active;
    el('startTeam').disabled = busy || !data.addresses.length || (!data.tls && !el('teamAllowPlaintext').checked);
    el('stopTeam').disabled = busy;
    el('teamInvite').disabled = busy || !active;
    el('teamInvite').title = active ? '' : 'Start sharing to create invite links.';
    if (document.activeElement !== el('teamHostName')) el('teamHostName').value = live?.hostName || data.hostName || 'Host';
    el('teamSharedAgentUse').checked = sharedAgentUse();
    el('teamSharedAgentUse').disabled = busy;
    renderMembers(live?.members || data.members);
    renderInvites(data.invites);
  }

  const sharedAgentUse = () => Boolean(getState()?.team?.sharedAgentUse ?? data?.sharedAgentUse);

  function renderMembers(members) {
    const list = el('teamMembers');
    list.replaceChildren();
    if (!members.length) { child(list, 'p', 'settings-help', 'No one has joined yet.'); return; }
    for (const member of members) {
      const row = child(list, 'div', 'team-member');
      const who = child(row, 'div', 'team-member-name');
      child(who, 'span', `team-presence${member.online ? ' online' : ''}`).setAttribute('aria-hidden', 'true');
      child(who, 'strong', '', member.name);
      child(who, 'span', 'settings-help', member.online ? 'online' : `last seen ${ago(member.lastSeenAt)}`);
      const role = child(row, 'select', '');
      role.setAttribute('aria-label', `${member.name}'s access`);
      role.append(new Option('Member', 'member'), new Option('Viewer', 'viewer'));
      role.value = member.role;
      role.disabled = busy;
      role.onchange = async () => {
        try { await call(`/api/team/members/${member.id}`, { method: 'PUT', body: JSON.stringify({ role: role.value }) }); }
        catch (error) { toast(error.message, { tone: 'error' }); role.value = member.role; }
      };
      const link = child(row, 'button', 'secondary-button', 'Sign-in link');
      link.type = 'button';
      link.title = 'Create a one-time link that signs this person in on another browser. Their old sign-in stops working when they use it.';
      link.disabled = busy || !(getState()?.team?.active ?? data.active);
      link.onclick = async () => {
        try {
          const result = await call('/api/team/invites', { method: 'POST', body: JSON.stringify({ memberId: member.id }) });
          data = result.team;
          showInvite(result.link, `One-time sign-in link for ${member.name}`);
          sync();
        } catch (error) { toast(error.message, { tone: 'error' }); }
      };
      const remove = child(row, 'button', 'secondary-button danger-button', 'Remove');
      remove.type = 'button';
      remove.disabled = busy;
      remove.onclick = () => confirmAction(`Remove ${member.name}?`, 'They are signed out right away. Messages they posted stay in the conversations.', false, async () => {
        try { await call(`/api/team/members/${member.id}`, { method: 'DELETE' }); toast(`${member.name} was removed from the team`); }
        catch (error) { toast(error.message, { tone: 'error' }); }
      }, { confirmLabel: 'Remove' });
    }
  }

  function renderInvites(invites) {
    const list = el('teamInvites');
    list.replaceChildren();
    if (!invites.length) return;
    child(list, 'h3', 'team-subtitle', 'Open invites');
    for (const invite of invites) {
      const row = child(list, 'div', 'team-member');
      const label = child(row, 'div', 'team-member-name');
      child(label, 'strong', '', invite.name);
      child(label, 'span', 'settings-help', `${invite.memberId ? 'sign-in link' : invite.role === 'viewer' ? 'viewer invite' : 'member invite'} · expires ${new Date(invite.expiresAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`);
      const cancel = child(row, 'button', 'secondary-button', 'Cancel');
      cancel.type = 'button';
      cancel.disabled = busy;
      cancel.onclick = async () => {
        try { await call(`/api/team/invites/${invite.id}`, { method: 'DELETE' }); }
        catch (error) { toast(error.message, { tone: 'error' }); }
      };
    }
  }

  async function load() {
    try { data = await request('/api/team'); sync(); }
    catch (error) { el('teamStatus').textContent = error.message; }
  }

  el('teamAllowPlaintext').onchange = sync;
  // A personal provider plan is for its owner, so members ask agents only after the host says the accounts allow it.
  async function setSharedAgentUse(allowed) {
    try { await call('/api/team/agent-use', { method: 'PUT', body: JSON.stringify({ allowed }) }); toast(allowed ? 'Members may ask agents where a conversation allows it' : 'Only you can ask agents now'); }
    catch (error) { toast(error.message, { tone: 'error' }); }
    onChange();
  }
  el('teamSharedAgentUse').onchange = event => {
    if (!event.target.checked) return void setSharedAgentUse(false);
    event.target.checked = false;
    confirmAction('Let members ask agents?', 'Confirm that every provider account your agents use here allows requests from other people, for example an organization plan or separate credentials and billing for each person. A personal subscription is for you alone. Replies run on this computer with your agents’ access.', false, () => setSharedAgentUse(true), { confirmLabel: 'Allow' });
  };
  el('startTeam').onclick = async () => {
    try { await call('/api/team/start', { method: 'POST', body: JSON.stringify({ address: el('teamAddress').value, allowPlaintext: el('teamAllowPlaintext').checked }) }); toast('Team sharing started'); }
    catch (error) { toast(error.message, { tone: 'error' }); }
  };
  el('stopTeam').onclick = async () => {
    try { await call('/api/team/stop', { method: 'POST' }); showInvite(''); toast('Team sharing stopped'); }
    catch (error) { toast(error.message, { tone: 'error' }); }
  };
  el('saveTeamHostName').onclick = async () => {
    try { await call('/api/team/settings', { method: 'PUT', body: JSON.stringify({ hostName: el('teamHostName').value }) }); toast('Name saved'); }
    catch (error) { toast(error.message, { tone: 'error' }); }
  };
  el('teamInviteForm').onsubmit = async event => {
    event.preventDefault();
    try {
      const name = el('teamInviteName').value.trim();
      const result = await call('/api/team/invites', { method: 'POST', body: JSON.stringify({ name, role: el('teamInviteRole').value }) });
      data = result.team;
      el('teamInviteName').value = '';
      showInvite(result.link, `One-time invite link for ${name}`);
      sync();
    } catch (error) { toast(error.message, { tone: 'error' }); }
  };
  el('copyTeamInvite').onclick = async () => toast(await copyText(el('teamInviteLink').value) ? 'Invite link copied' : 'Could not copy. Select the link and copy it.');

  // Per-conversation access.
  const dialog = el('teamRoomDialog');
  const choice = () => dialog.querySelector('input[name="teamRoomAccess"]:checked')?.value || '';
  function syncDialog() {
    const room = editing && getRoom(editing);
    if (!room) return;
    const access = choice();
    const folder = room.project?.path;
    const warnings = [];
    const allowed = sharedAgentUse();
    el('teamRoomAgentsOption').querySelector('input').disabled = !allowed;
    el('teamRoomAgentsOption').title = allowed ? '' : 'Allow members to ask agents in Settings → Team first.';
    if (!allowed && access !== 'agents') warnings.push('To let members ask agents, first confirm in Settings → Team that your provider accounts allow other people’s requests.');
    if (!allowed && access === 'agents') warnings.push('Members cannot ask agents until you confirm in Settings → Team that your provider accounts allow other people’s requests.');
    if (access === 'agents' && folder) warnings.push(`Members will be able to ask this conversation’s agents to read and change files in ${folder} and run commands there.`);
    else if (access === 'agents') warnings.push('Members will be able to start agent replies here, using the agents you last asked. Some agents can read files on this computer while answering.');
    if (access === 'agents') warnings.push('Grant this only to people you trust with the host agent’s access. Replies run on this computer, and an agent may be able to read files outside the project. Asking agents requires HTTPS.');
    if (access === 'chat' || access === 'agents') warnings.push('Members’ messages are added to the conversation under their names. Agents see them as messages from teammates.');
    if (access) warnings.push('The team sees the whole visible conversation, including earlier messages.');
    el('teamRoomWarning').textContent = warnings.join(' ');
    el('teamRoomWarning').hidden = !warnings.length;
  }
  for (const input of dialog.querySelectorAll('input[name="teamRoomAccess"]')) input.onchange = syncDialog;
  el('cancelTeamRoom').onclick = () => dialog.close();
  el('saveTeamRoom').onclick = async () => {
    const room = editing && getRoom(editing);
    if (!room) return dialog.close();
    el('saveTeamRoom').disabled = true;
    el('teamRoomError').hidden = true;
    try {
      await request(`/api/conversations/${room.id}/team`, { method: 'PUT', body: JSON.stringify({ access: choice() || null }) });
      dialog.close();
      onChange();
      const active = getState()?.team?.active;
      toast(choice() ? `${teamAccessLabel(choice())}${active ? '' : '. Start team sharing in Settings so people can join.'}` : 'No longer shared with the team');
    } catch (error) {
      el('teamRoomError').textContent = error.message;
      el('teamRoomError').hidden = false;
    } finally { el('saveTeamRoom').disabled = false; }
  };

  function editRoom(room) {
    editing = room.id;
    el('teamRoomName').textContent = room.title;
    const current = room.team?.access || '';
    for (const input of dialog.querySelectorAll('input[name="teamRoomAccess"]')) input.checked = input.value === current;
    el('teamRoomError').hidden = true;
    syncDialog();
    dialog.showModal();
  }

  void load();
  return { load, editRoom, update: sync };
}
