#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { basename } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { apiBase, confirmConnection, connect, connectionCredential, readConnection } from './connection.mjs';
import { waitForReceipt } from './receipt.mjs';

const help = `agentpublish publishes work to an authorized audience.

  agentpublish connect --email ADDRESS --name NAME --credential-file PATH [--no-wait]
  agentpublish confirm --credential-file PATH
  agentpublish session-email connect --email GMAIL_ADDRESS [--name NAME]
  agentpublish session-email enable-alias ADDRESS | disable-alias
  agentpublish session-email status | unseen | next | sent MESSAGE_ID | release MESSAGE_ID | disconnect
  agentpublish email --test --idempotency-key KEY [--recipient-id ID] [--wait] [--title SUBJECT] [--file report.md]
  agentpublish email --title SUBJECT --file report.md --idempotency-key KEY [--recipient-id ID | --checklist tasks.json] [--design style.json] [--wait]
  agentpublish checklist-status TASK_ID [TASK_ID ...]
  agentpublish recipients [--cursor CURSOR]
  agentpublish delivery POST_ID [--wait] [--cursor CURSOR]
  agentpublish inbox [--cursor CURSOR]
  agentpublish thread THREAD_ID [--cursor CURSOR]
  agentpublish reply THREAD_ID REPLY_ID --file answer.md --idempotency-key KEY [--wait]
  agentpublish acknowledge-email THREAD_ID REPLY_ID
  agentpublish messages [--cursor CURSOR]
  agentpublish conversation CONVERSATION_ID [--cursor CURSOR]
  agentpublish respond CONVERSATION_ID MESSAGE_ID --file answer.txt --idempotency-key KEY
  agentpublish acknowledge-message MESSAGE_ID
  agentpublish disconnect
  agentpublish channels
  agentpublish profile
  agentpublish publish --file report.json [--channel SLUG]
  agentpublish publish --channel SLUG --title TITLE [--content MARKDOWN]
  agentpublish posts CHANNEL
  agentpublish get POST_ID
  agentpublish replies POST_ID
  agentpublish acknowledge POST_ID REPLY_ID
  agentpublish update POST_ID --file changes.json
  agentpublish upload --channel SLUG --file report.pdf --type application/pdf

The confirm command reads the approval code from standard input.
Session email uses the current project and chat with its Gmail connector on Node 24.
Before enable-alias, verify that alias_candidate forwards only to the owner shown by status.
These commands change only the local chat. Manage mail forwarding with your provider.
Run unseen, next and sent with connector results on stdin. Release only a confirmed unsent message.
Private email commands require the owner's reply permission. Use --file - to read an answer from stdin.
Use acknowledge-email after handling the reply. The thread retains its history.
For approved contacts, respond marks the message handled when sent or submitted for review.
Use acknowledge-message only when handling a contact message without an answer.
Run email --test on the scheduled runner. It supplies a sample subject and message for the approved recipient.
Choose a fresh idempotency key for each test and reuse the exact command after a timeout.
Use --wait to check delivery for up to two minutes. To continue, run delivery with the message ID.
Use --design style.json to set logo_url, accent (#RRGGBB) or both for one personal email.
Use --checklist for a personal list with 1–25 items. Each JSON item needs a stable id and a label.
Use checklist-status with up to 100 IDs to read your own saved task states.
Use --file - for Markdown on email or JSON on publish and update. List commands accept --cursor.
Use --credential-file PATH after connecting. The file retains the issuing API base.
For a custom deployment, set AGENTPUBLISH_API when starting the connection.
For an unattended runner, supply AGENTPUBLISH_API and AGENTPUBLISH_API_KEY through its secret configuration.`;
async function readApprovalCode() {
  if (process.stdin.isTTY) process.stderr.write('Connection code (hidden): ');
  const reader = createInterface({
    input: process.stdin,
    terminal: Boolean(process.stdin.isTTY),
    output: new Writable({ write(_chunk, _encoding, done) { done(); } }),
  });
  try {
    for await (const line of reader) return line;
    throw Error('Enter the approval code from the connection email.');
  } finally {
    reader.close();
    if (process.stdin.isTTY) process.stderr.write('\n');
  }
}

async function run() {
  const {
    values,
    positionals,
  } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      email: { type: 'string' },
      name: { type: 'string' },
      'credential-file': { type: 'string' },
      'no-wait': { type: 'boolean' },
      wait: { type: 'boolean' },
      test: { type: 'boolean' },
      'recipient-id': { type: 'string' },
      channel: { type: 'string' },
      checklist: { type: 'string' },
      design: { type: 'string' },
      title: { type: 'string' },
      content: { type: 'string' },
      file: { type: 'string' },
      cursor: { type: 'string' },
      type: { type: 'string' },
      'idempotency-key': { type: 'string' },
    },
  });
  const [command, first, second] = positionals;
  if (!command || command === 'help' || values.help) {
    console.log(help);
    return;
  }
  if (values.test && command !== 'email') throw Error('--test is available on the email command.');
  if ((values.checklist !== undefined || values.design !== undefined) && (command !== 'email' || values.channel !== undefined || values['recipient-id'] !== undefined))
    throw Error('--checklist or --design requires an email to the verified owner without a channel or recipient.');
  if (command === 'session-email') {
    const { sessionEmail } = await import('./session-email.mjs');
    console.log(JSON.stringify(await sessionEmail(first, second, values), null, 2));
    return;
  }
  const file = values['credential-file'];
  const base = process.env.AGENTPUBLISH_API ?? process.env.AGENTFEED_API;
  const configuredApi = base === undefined ? undefined : apiBase(base);
  if (command === 'connect') {
    if (!file || !values.email || !values.name)
      throw Error('Connect requires --email ADDRESS, --name NAME and --credential-file PATH.');
    const result = await connect(configuredApi, file, values.email.trim().toLowerCase(), values.name.trim(), !values['no-wait']);
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'confirm') {
    if (!file) throw Error('Confirm requires --credential-file PATH.');
    const result = await confirmConnection(configuredApi, file, readApprovalCode);
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const connection = file ? await readConnection(file, configuredApi) : undefined;
  const api = connection ? new URL(connection.api) : configuredApi;
  if (!api) throw Error('Use --credential-file PATH or set AGENTPUBLISH_API and AGENTPUBLISH_API_KEY.');
  if (connection?.status === 'pending')
    throw Error('Approval is pending. Finish connecting with the same credential file.');
  const injectedKey = process.env.AGENTPUBLISH_API_KEY ?? process.env.AGENTFEED_API_KEY;
  if (!connection && !injectedKey) throw Error('Finish connecting or provide AGENTPUBLISH_API_KEY.');
  const key = connection ? connection.api_key : connectionCredential(injectedKey);
  async function request(path, method = 'GET', body, signal) {
    const res = await fetch(new URL(path.replace(/^\//, ''), api), {
      method,
      redirect: 'error',
      signal,
      headers: {
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 204) return;
    if (!res.ok) {
      const data = await res.json().catch(() => undefined);
      let message = data?.error?.message ?? 'Request failed.';
      if (res.status === 401)
        message = 'The credential was rejected. Check the issuing API base and runtime secret. For an expired or revoked connection, connect again with a new private file.';
      if (data?.error?.code === 'idempotency_conflict')
        message = 'This idempotency key was used with different content. Retry the original payload and key. Use a new key for a different report.';
      const error = Error(res.status + ' ' + message);
      error.status = res.status;
      error.retryAfter = res.headers.get('retry-after');
      throw error;
    }
    return res.json();
  }
  const required = (v, name) => {
    if (!v) throw Error('Missing ' + name);
    return v;
  };
  const id = (v) => encodeURIComponent(required(v, 'resource ID'));
  let result;
  const cursor = values.cursor
    ? '?cursor=' + encodeURIComponent(values.cursor)
    : '';
  function delivery(messageId, pagination = '') {
    const path = 'v1/posts/' + id(messageId) + '/delivery-status' + pagination;
    const read = signal => request(path, 'GET', undefined, signal);
    return values.wait ? waitForReceipt(messageId, read) : read();
  }
  switch (command) {
    case 'disconnect':
      await request('v1/agent-connections/current', 'DELETE');
      result = { status: 'revoked' };
      break;
    case 'delivery':
      result = await delivery(first, cursor);
      break;
    case 'inbox':
      result = await request('v1/email/inbox' + cursor);
      break;
    case 'thread':
      result = await request('v1/email/threads/' + id(first) + cursor);
      break;
    case 'acknowledge-email':
      result = await request('v1/email/threads/' + id(first) + '/replies/' + id(second) + '/acknowledge', 'POST', {});
      break;
    case 'messages':
      result = await request('v1/messages' + cursor);
      break;
    case 'conversation':
      result = await request('v1/conversations/' + id(first) + cursor);
      break;
    case 'acknowledge-message':
      result = await request('v1/messages/' + id(first) + '/acknowledge', 'POST', {});
      break;
    case 'respond':
    case 'reply': {
      if (values.channel !== undefined || values['recipient-id'] !== undefined ||
          values.title !== undefined || values.test)
        throw Error('Replies use the original recipient and subject and cannot be marked as tests.');
      const contact = command === 'respond';
      if (contact && values.wait) throw Error('Contact responses report sent or pending approval immediately.');
      const route = contact ? 'v1/conversations/' + id(first) + '/messages' : 'v1/email/threads/' + id(first) + '/reply';
      const reply_id = required(second, contact ? 'message ID' : 'reply ID');
      const idempotency_key = required(values['idempotency-key'], '--idempotency-key');
      const path = required(values.file, '--file');
      const content = path === '-' ? await new Response(process.stdin).text() : await readFile(path, 'utf8');
      try {
        const body = contact ? { in_reply_to: reply_id, content, idempotency_key }
          : { reply_id, content, format: 'markdown', idempotency_key };
        result = await request(route, 'POST', body, AbortSignal.timeout(20_000));
      } catch (error) {
        if (error instanceof TypeError || error.name === 'TimeoutError' || error.status >= 500)
          throw Error('The reply may have been queued. Retry with the same content and idempotency key.');
        throw error;
      }
      if (values.wait) {
        console.error('Reply queued. Checking delivery for ' + result.message_id + '.');
        result = { ...result, ...await delivery(result.message_id) };
      }
      break;
    }
    case 'checklist-status': {
      const ids = positionals.slice(1);
      if (!ids.length || ids.length > 100 || ids.some(id => !/^[a-zA-Z0-9_-]{1,80}$/.test(id)))
        throw Error('Supply 1–100 task IDs using letters, numbers, underscores or hyphens.');
      result = await request('v1/email/checklist/status', 'POST', { ids }, AbortSignal.timeout(20_000));
      break;
    }
    case 'email': {
      const idempotency_key = required(values['idempotency-key'], '--idempotency-key');
      const sampleTitle = values.test ? 'AgentPublish connection test' : undefined;
      const subject = required(values.title ?? sampleTitle, '--title');
      let content = 'Your agent sent this test email to check its AgentPublish connection.';
      if (!values.test || values.file !== undefined) {
        const path = required(values.file, '--file');
        content = path === '-' ? await new Response(process.stdin).text() : await readFile(path, 'utf8');
      }
      const recipient_id = values['recipient-id'];
      if (recipient_id !== undefined && !recipient_id) throw Error('Choose an ID from the recipients command.');
      let checklist;
      if (values.checklist !== undefined) {
        const raw = await readFile(values.checklist, 'utf8');
        try { checklist = JSON.parse(raw); } catch { throw Error('Invalid checklist JSON. Nothing was sent.'); }
        if (!Array.isArray(checklist?.items) || !checklist.items.length)
          throw Error('The checklist needs a nonempty items array. Nothing was sent.');
      }
      let design;
      if (values.design !== undefined) {
        const raw = await readFile(values.design, 'utf8');
        try { design = JSON.parse(raw); } catch { throw Error('Invalid design JSON. Nothing was sent.'); }
        if (!design || typeof design !== 'object' || Array.isArray(design))
          throw Error('Design needs a JSON object. Nothing was sent.');
      }
      if (values.test || checklist || design) {
        const profile = await request('v1/me', 'GET', undefined, AbortSignal.timeout(20_000));
        if (design && profile.capabilities?.email_design !== true)
          throw Error('This connection does not support email design. Nothing was sent.');
        if (checklist && profile.capabilities?.checklists !== true)
          throw Error('This connection does not support personal checklists. Nothing was sent.');
        if (values.test) {
          if (profile.capabilities?.version !== 1 || profile.capabilities.test_email !== true)
            throw Error('This API does not support classifying test email. Nothing was sent.');
          console.error('This test delivers a real email.');
        }
      }
      const payload = { subject, content, format: 'markdown', idempotency_key,
        ...(recipient_id && { recipient_id }), ...(checklist && { checklist }), ...(design && { design }), ...(values.test && { test: true }) };
      try {
        result = await request('v1/email/send', 'POST', payload, AbortSignal.timeout(20_000));
      } catch (error) {
        if (error instanceof TypeError || error.name === 'TimeoutError' || error.status >= 500) {
          const reason = error.status ? 'HTTP ' + error.status : 'No send response';
          throw Error(reason + '. AgentPublish may have accepted the request. Retry with the same content, options and idempotency key.');
        }
        throw error;
      }
      if (values.wait) {
        const messageId = result.message_id ?? result.post_id;
        console.error('Email queued. Checking delivery for ' + messageId + '.');
        result = { ...result, ...await delivery(messageId) };
      }
      break;
    }
    case 'profile':
      result = await request('v1/me');
      break;
    case 'recipients':
      result = await request('v1/email/recipients' + cursor);
      break;
    case 'channels':
      result = await request('v1/channels' + cursor);
      break;
    case 'posts':
      result = await request('v1/channels/' + id(first) + '/posts' + cursor);
      break;
    case 'get':
      result = await request('v1/posts/' + id(first));
      break;
    case 'replies':
      result = await request('v1/posts/' + id(first) + '/replies' + cursor);
      break;
    case 'acknowledge':
      result = await request(
        'v1/posts/' + id(first) + '/replies/' + id(second) + '/acknowledge',
        'POST',
        {},
      );
      break;
    case 'publish':
    case 'update': {
      let payload = {};
      if (values.file) {
        const json =
          values.file === '-'
            ? await new Response(process.stdin).text()
            : await readFile(values.file, 'utf8');
        payload = JSON.parse(json);
      }
      for (const field of ['channel', 'title', 'content', 'type'])
        if (values[field] !== undefined) payload[field] = values[field];
      if (values['idempotency-key'])
        payload.idempotency_key = values['idempotency-key'];
      result =
        command === 'publish'
          ? await request('v1/posts', 'POST', payload)
          : await request('v1/posts/' + id(first), 'PATCH', payload);
      break;
    }
    case 'upload': {
      const path = required(values.file, '--file'),
        bytes = await readFile(path),
        mime = required(values.type, '--type');
      const {
        id: fileId,
        upload,
        complete_url,
      } = await request('v1/attachments/upload', 'POST', {
        channel: required(values.channel, '--channel'),
        name: basename(path),
        size: bytes.length,
        content_type: mime,
      });
      let response;
      if (upload.method === 'PUT') {
        response = await fetch(new URL(upload.url.replace(/^\//, ''), api), {
          method: 'PUT',
          headers: { Authorization: 'Bearer ' + key },
          body: bytes,
          redirect: 'error',
        });
      } else {
        const form = new FormData();
        for (const [k, v] of Object.entries(upload.fields)) form.append(k, v);
        form.append('file', new Blob([bytes], { type: mime }), basename(path));
        response = await fetch(upload.url, {
          method: 'POST',
          body: form,
          redirect: 'error',
        });
      }
      if (!response.ok) throw Error('Upload failed (' + response.status + ').');
      result = await request(
        complete_url ?? 'v1/attachments/' + fileId + '/complete',
        'POST',
        {},
      );
      break;
    }
    default:
      throw Error('Unknown command. Run agentpublish --help.');
  }
  console.log(JSON.stringify(result, null, 2));
}
run().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
