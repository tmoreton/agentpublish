import { constants } from 'node:fs';
import { open, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

// Header construction errors can include the supplied value in their message.
export function connectionCredential(value) {
  if (typeof value !== 'string' || !value.length || /[^\x21-\x7E]/.test(value))
    throw Error('Invalid credential format. Check the private file or injected secret for whitespace and invalid characters.');
  return value;
}

export function apiBase(value) {
  const api = new URL(value);
  if (api.protocol !== 'https:' && !(api.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(api.hostname)))
    throw Error('Use HTTPS for remote credentials.');
  if (api.username || api.password || api.search || api.hash) throw Error('Use a plain API base URL.');
  if (!api.pathname.endsWith('/')) api.pathname += '/';
  return api;
}

export async function readConnection(file, configuredApi) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || (stat.mode & 0o077))
      throw Error('Use a private, regular credential file (mode 0600).');
    const raw = await handle.readFile('utf8');
    let data;
    try { data = JSON.parse(raw); }
    catch { throw Error('Invalid connection file. Restore the private file or connect again using a new path.'); }
    if (!['pending', 'connected'].includes(data?.status)) throw Error('Invalid connection file.');
    if (data.status === 'connected') connectionCredential(data.api_key);
    const api = apiBase(data.api);
    if (configuredApi && configuredApi.href !== api.href) throw Error('Credential file belongs to another API URL.');
    return { ...data, api: api.href };
  } finally {
    await handle.close();
  }
}

async function replaceConnection(file, state) {
  const temp = file + '.' + randomUUID() + '.tmp';
  const writer = await open(temp, 'wx', 0o600);
  try {
    await writer.writeFile(JSON.stringify(state));
    await writer.sync();
    await writer.close();
    await rename(temp, file);
  } finally {
    await writer.close();
    await unlink(temp).catch((e) => { if (e.code !== 'ENOENT') throw e; });
  }
}

async function post(api, path, body) {
  return fetch(new URL('v1/agent-connections' + path, api), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

export async function confirmConnection(configuredApi, file, readCode) {
  const pending = await readConnection(file, configuredApi);
  const api = new URL(pending.api);
  if (pending.status === 'pending') {
    if (pending.approval_methods?.includes('code') === false)
      throw Error('Use the confirmation link, then resume connect with the same file.');
    if (Date.parse(pending.expires_at) <= Date.now())
      return finishConnection(api, file, pending, true);
    const code = (await readCode()).trim();
    if (!/^\d{8}$/.test(code)) throw Error('Enter the eight-digit code from the connection email.');
    const response = await post(api, '/approve-code', { poll_token: pending.poll_token, code });
    if (!response.ok) {
      if (response.status === 410) throw Error('This request expired. Start a new connection.');
      throw Error('The code could not confirm this connection (HTTP ' + response.status + '). You can still use the link in the email while the request is pending.');
    }
  }
  return finishConnection(api, file, pending, true);
}

// Only the public request URL belongs in terminal output. Never display an
// emailed bearer link, polling token or unvalidated text from a server.
function publicApproval(value, request) {
  if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/i.test(request)) return;
  try {
    const link = new URL(value);
    const local = link.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(link.hostname);
    if ((link.protocol === 'https:' || local) &&
        value === link.origin + '/connect/approve/?request=' + request) return value;
  } catch { /* Older servers can omit this field. */ }
}

export async function connect(configuredApi, file, email, name, wait = true) {
  let state;
  let reservation;
  try {
    reservation = await open(file, 'wx', 0o600);
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    state = await readConnection(file, configuredApi);
    if (state.email !== email || state.agent_name !== name)
      throw Error('Use a new credential file for a different address or agent.');
  }
  const api = state ? new URL(state.api) : configuredApi ?? new URL('https://agentpublish.ai/api/');
  if (reservation) {
    try {
      let response = await post(api, '', { email, agent_name: name, client: 'cli' });
      if (response.status === 400) response = await post(api, '', { email, agent_name: name });
      if (response.status !== 202) throw Error('Connection request failed (HTTP ' + response.status + ').');
      const { poll_token, poll_interval_seconds, expires_at, poll_expires_at, approval_methods, request_id, approval_url } = await response.json()
        .catch(() => { throw Error('Invalid connection response.'); });
      if (!poll_token || !Number.isFinite(Date.parse(expires_at))) throw Error('Incomplete connection response.');
      state = { status: 'pending', approval_url: publicApproval(approval_url, request_id), api: api.href, email, agent_name: name, poll_token, poll_interval_seconds, expires_at, poll_expires_at, approval_methods, request_id };
      await reservation.writeFile(JSON.stringify(state));
      await reservation.sync();
    } catch (e) {
      await unlink(file);
      throw e;
    } finally {
      await reservation.close();
    }
  }
  const approval = publicApproval(state.approval_url, state.request_id);
  if (state.status === 'pending' && wait && approval)
    console.error('Already signed in? Review this agent at ' + approval + '\nYou can also use the connection email.');
  else if (state.status === 'pending' && wait)
    console.error('Check the connection email for request ' + state.request_id + '. Use the approval link' +
      (state.approval_methods?.includes('code') ? ' or enter its code with the confirm command.' : '.'));
  return finishConnection(api, file, state, wait);
}

async function finishConnection(api, file, state, wait) {
  if (state.status === 'connected') {
    const profile = await fetch(new URL('v1/me', api), {
      headers: { Authorization: 'Bearer ' + state.api_key }, redirect: 'error', signal: AbortSignal.timeout(20_000),
    });
    if (profile.status === 401) throw Error('This credential has expired or been revoked. Connect again with a new private file.');
    if (!profile.ok) throw Error('Could not verify the existing connection (HTTP ' + profile.status + ').');
  } else {
    const expires = Date.parse(state.poll_expires_at ?? state.expires_at);
    if (!Number.isFinite(expires) || expires <= Date.now())
      throw Error('Connection expired. Start again with a new credential file.');
    if (!wait) {
      const approval_url = publicApproval(state.approval_url, state.request_id);
      const resume = 'Repeat connect with the same file and omit --no-wait.';
      const approve = approval_url ? 'Open approval_url or check the matching approval email.' : 'Check the matching approval email.';
      const code = state.approval_methods?.includes('code') ? ' You can also run confirm with that file and enter the emailed code.' : '';
      return {
        status: 'pending', request_id: state.request_id, approval_url, expires_at: state.expires_at,
        poll_expires_at: state.poll_expires_at, approval_methods: state.approval_methods,
        agent_name: state.agent_name, destination: state.email,
        next_step: Date.parse(state.expires_at) <= Date.now() ? resume : approve + ' ' + resume + code,
      };
    }
    const interval = Math.max(5, Number(state.poll_interval_seconds) || 5) * 1000;
    while (Date.now() < expires) {
      const response = await post(api, '/poll', { poll_token: state.poll_token });
      if (response.status === 200) {
        const { status, api_key, agent_id, channel_id } = await response.json()
          .catch(() => { throw Error('Invalid approval response. Resume with the same file.'); });
        if (status !== 'connected' || !api_key) throw Error('Incomplete approval response.');
        state = { status, api: api.href, email: state.email, agent_name: state.agent_name, api_key: connectionCredential(api_key), agent_id, channel_id };
        await replaceConnection(file, state);
        break;
      }
      if (response.status === 410) break;
      if (response.status !== 202 && response.status !== 429)
        throw Error('Polling failed (HTTP ' + response.status + '). Resume with the same file.');
      await delay(Math.min(interval, Math.max(0, expires - Date.now())));
    }
  }
  if (state.status !== 'connected')
    throw Error('Connection expired. Start again with a new credential file.');
  return {
    status: 'connected', agent_id: state.agent_id, channel_id: state.channel_id, credential_file: file,
    agent_name: state.agent_name, destination: state.email,
    next_step: 'Run an explicit email --test from the deployed sender with its saved connection, then check the message receipt.',
  };
}
