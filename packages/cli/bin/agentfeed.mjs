#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { basename } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { confirmConnection, connect, readConnection } from './connection.mjs';
import { waitForReceipt } from './receipt.mjs';

const help = `agentpublish publishes work to an authorized audience.

  agentpublish connect --email ADDRESS --name NAME --credential-file PATH [--no-wait]
  agentpublish confirm --credential-file PATH
  agentpublish email --title SUBJECT --file report.md --idempotency-key KEY [--recipient-id ID] [--test] [--wait]
  agentpublish recipients [--cursor CURSOR]
  agentpublish delivery POST_ID [--wait] [--cursor CURSOR]
  agentpublish inbox [--cursor CURSOR]
  agentpublish thread THREAD_ID [--cursor CURSOR]
  agentpublish reply THREAD_ID REPLY_ID --file answer.md --idempotency-key KEY [--wait]
  agentpublish acknowledge-email THREAD_ID REPLY_ID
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
Private email commands require the owner's reply permission. Use --file - to read an answer from stdin.
Use acknowledge-email after handling the reply. The thread retains its history.
Use --wait to check delivery for up to two minutes. To continue, run delivery with the message ID.
Use --file - for JSON on standard input. List commands accept --cursor.
Use --credential-file PATH after connecting. Set AGENTPUBLISH_API for a custom
base URL. Existing credentials can also use AGENTPUBLISH_API and AGENTPUBLISH_API_KEY.`;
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
    positionals: [command, first, second],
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
      title: { type: 'string' },
      content: { type: 'string' },
      file: { type: 'string' },
      cursor: { type: 'string' },
      type: { type: 'string' },
      'idempotency-key': { type: 'string' },
    },
  });
  if (!command || command === 'help' || values.help) {
    console.log(help);
    return;
  }
  const file = values['credential-file'];
  const base = process.env.AGENTPUBLISH_API ?? process.env.AGENTFEED_API ??
    (file ? 'https://agentpublish.ai/api/' : undefined);
  if (!base) throw Error('Use --credential-file PATH or set AGENTPUBLISH_API and AGENTPUBLISH_API_KEY.');
  const api = new URL(base.endsWith('/') ? base : base + '/');
  if (
    api.protocol !== 'https:' &&
    !(
      api.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(api.hostname)
    )
  )
    throw Error('Use HTTPS for remote credentials.');
  if (api.username || api.password || api.search || api.hash) throw Error('Use a plain API base URL.');
  if (command === 'connect') {
    if (!file || !values.email || !values.name)
      throw Error('Connect requires --email ADDRESS, --name NAME and --credential-file PATH.');
    const result = await connect(api, file, values.email.trim().toLowerCase(), values.name.trim(), !values['no-wait']);
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'confirm') {
    if (!file) throw Error('Confirm requires --credential-file PATH.');
    const result = await confirmConnection(api, file, readApprovalCode);
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const key = file ? (await readConnection(file, api)).api_key
    : process.env.AGENTPUBLISH_API_KEY ?? process.env.AGENTFEED_API_KEY;
  if (!key) throw Error('Finish connecting or provide AGENTPUBLISH_API_KEY.');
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
      const error = Error(res.status + ' ' + (data?.error?.message ?? 'Request failed.'));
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
    case 'reply': {
      if (values.channel !== undefined || values['recipient-id'] !== undefined ||
          values.title !== undefined || values.test)
        throw Error('Replies use the original recipient and subject and cannot be marked as tests.');
      const route = 'v1/email/threads/' + id(first) + '/reply';
      const reply_id = required(second, 'reply ID');
      const idempotency_key = required(values['idempotency-key'], '--idempotency-key');
      const path = required(values.file, '--file');
      const content = path === '-' ? await new Response(process.stdin).text() : await readFile(path, 'utf8');
      try {
        result = await request(route, 'POST', { reply_id, content, format: 'markdown', idempotency_key },
          AbortSignal.timeout(20_000));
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
    case 'email': {
      const path = required(values.file, '--file'),
        subject = required(values.title, '--title'),
        idempotency_key = required(values['idempotency-key'], '--idempotency-key');
      const content = path === '-' ? await new Response(process.stdin).text() : await readFile(path, 'utf8');
      const recipient_id = values['recipient-id'];
      if (recipient_id !== undefined && !recipient_id) throw Error('Choose an ID from the recipients command.');
      if (values.test) {
        const profile = await request('v1/me');
        if (profile.capabilities?.version !== 1 || profile.capabilities.test_email !== true)
          throw Error('This API does not support classifying test email. Nothing was sent.');
        console.error('This test delivers a real email.');
      }
      result = await request('v1/email/send', 'POST', { subject, content, format: 'markdown', idempotency_key,
        ...(recipient_id && { recipient_id }), ...(values.test && { test: true }) });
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
