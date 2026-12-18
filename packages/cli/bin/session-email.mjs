import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isSentMessage, readOwnerMessage, validId } from './session-gmail.mjs';

// The host supplies the current chat. Never pick the last active chat, or
// accept a session, project or delivery address from a message body.
function currentChat() {
  const { CODEX_THREAD_ID, CLAUDE_SESSION_ID } = process.env;
  const id = CODEX_THREAD_ID || CLAUDE_SESSION_ID;
  if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id) || (CODEX_THREAD_ID && CLAUDE_SESSION_ID))
    throw Error('Run in a specific Codex or Claude Code chat with one session ID.');
  const host = CODEX_THREAD_ID ? 'codex' : 'claude';
  const key = createHash('sha256').update(JSON.stringify([process.cwd(), host, id])).digest('hex');
  return { host, key };
}

function openInbox() {
  const dir = join('.local', 'session-email');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'inbox.sqlite');
  const fd = openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077)) throw Error('Session inbox needs a private file (0600).');
  } finally {
    closeSync(fd);
  }
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS chats (
      chat TEXT PRIMARY KEY, owner TEXT NOT NULL, address TEXT UNIQUE NOT NULL, createdAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS aliases (
      chat TEXT PRIMARY KEY REFERENCES chats(chat) ON DELETE CASCADE,
      address TEXT UNIQUE NOT NULL, enabledAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS replies (
      chat TEXT REFERENCES chats(chat) ON DELETE CASCADE,
      id TEXT NOT NULL, thread_id TEXT NOT NULL, sent_id TEXT, PRIMARY KEY (chat, id), UNIQUE (chat, sent_id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS pending ON replies(chat) WHERE sent_id IS NULL;`);
  return db;
}

function connect(db, key, owner, name, existing) {
  const local = /^([a-z0-9]+(?:\.[a-z0-9]+)*)@gmail\.com$/.exec(owner)?.[1];
  if (!local || local.length > 32 || !/^[a-z][a-z0-9-]{0,15}$/.test(name))
    throw Error('Use a primary @gmail.com address and a short name starting with a letter (a-z, 0-9, hyphen).');
  const prefix = local + '+' + name + '-';
  if (existing) {
    if (existing.owner !== owner || existing.address.slice(0, existing.address.lastIndexOf('-') + 1) !== prefix)
      throw Error('This chat is already connected. Disconnect before changing its inbox.');
    return existing;
  }
  // Keep the local part within 64 characters even for long Gmail names.
  const suffix = randomBytes(Math.min(10, Math.floor((64 - prefix.length) / 2))).toString('hex');
  const address = prefix + suffix + '@gmail.com';
  // The Gmail connector can timestamp delivery at whole-second resolution.
  const createdAt = Math.floor(Date.now() / 1000) * 1000;
  db.prepare('INSERT INTO chats VALUES (?, ?, ?, ?)').run(key, owner, address, createdAt);
  return { owner, address, createdAt };
}

// Keep existing 5-byte tags when adding an alias to a paired chat.
// Forwarding must be configured separately before enabling the candidate.
function aliasCandidate({ owner, address }) {
  const tag = /^[a-z0-9.]+\+([a-z][a-z0-9-]{0,15}-(?:[a-f0-9]{10}|(?:[a-f0-9]{2}){7,10}))@gmail\.com$/.exec(address)?.[1];
  if (!tag || address !== owner.replace('@gmail.com', '+' + tag + '@gmail.com'))
    throw Error('Invalid session Gmail address.');
  return tag + '@agentpublish.ai';
}

async function connectorInput() {
  let size = 0;
  const chunks = [];
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 2_000_000) throw Error('Read fewer messages at a time.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Error('Expected Gmail connector JSON on stdin.'); }
}

function action(db, chat, command, id, values, input) {
  const { key, host } = chat;
  let binding = db.prepare('SELECT owner, address, createdAt FROM chats WHERE chat=?').get(key);
  if (command === 'connect')
    binding = connect(db, key, values.email?.trim().toLowerCase(), values.name ?? host, binding);
  if (!binding) throw Error('This chat is not connected in this project. Run session-email connect first.');
  const { owner, address: gmail_address, createdAt } = binding;
  const pending = db.prepare('SELECT id, thread_id FROM replies WHERE chat=? AND sent_id IS NULL').get(key);
  if (command === 'disconnect') {
    db.prepare('DELETE FROM chats WHERE chat=?').run(key);
    return { status: 'disconnected' };
  }
  if (command === 'release') {
    if (!pending || pending.id !== id) throw Error('No matching pending message.');
    db.prepare('DELETE FROM replies WHERE chat=? AND id=? AND sent_id IS NULL').run(key, id);
    return { status: 'released' };
  }
  const alias_candidate = aliasCandidate(binding);
  if (command === 'enable-alias' || command === 'disable-alias') {
    if (pending) throw Error('Resolve the pending email before changing the forwarding address.');
    if (command === 'enable-alias') {
      if (id !== alias_candidate) throw Error('Enable only the exact forwarding address shown by session-email status.');
      db.prepare('INSERT INTO aliases VALUES (?, ?, ?) ON CONFLICT(chat) DO NOTHING')
        .run(key, alias_candidate, Math.floor(Date.now() / 1000) * 1000);
    } else {
      db.prepare('DELETE FROM aliases WHERE chat=?').run(key);
    }
  }
  const alias = db.prepare('SELECT address, enabledAt FROM aliases WHERE chat=?').get(key);
  if (alias && alias.address !== alias_candidate) throw Error('Forwarding address does not match this chat.');
  const address = alias?.address ?? gmail_address;
  if (['connect', 'status', 'enable-alias', 'disable-alias'].includes(command)) {
    const recipients = alias ? '{to:' + address + ' to:' + gmail_address + '}' : 'to:' + gmail_address;
    const query = 'in:sent from:me ' + recipients + ' after:' + (Math.floor(createdAt / 1000) - 1);
    return { status: 'connected', owner, address, gmail_address, alias_candidate, query, pending };
  }
  if (typeof input?.email !== 'string' || input.email.toLowerCase() !== owner)
    throw Error('The connected Gmail account does not match this chat.');
  const lookup = db.prepare('SELECT 1 FROM replies WHERE chat=? AND (id=? OR sent_id=?)');
  const known = messageId => Boolean(lookup.get(key, messageId, messageId));
  if (command === 'sent') {
    const row = id && db.prepare('SELECT thread_id, sent_id FROM replies WHERE chat=? AND id=?').get(key, id);
    if (!row || row.thread_id !== input.thread_id || !isSentMessage(input) ||
        (row.sent_id ? row.sent_id !== input.id : known(input.id)))
      throw Error('Expected a sent Gmail reply in the reserved thread.');
    db.prepare('UPDATE replies SET sent_id=? WHERE chat=? AND id=?').run(input.id, key, id);
    return { status: 'sent' };
  }
  // Leave ambiguous sends reserved until the operator checks Gmail. No
  // automatic timeout can establish whether an external send succeeded.
  if (pending) return { status: 'pending', ...pending };
  if (command === 'unseen') {
    const ids = input.message_ids;
    if (!Array.isArray(ids) || ids.length > 500 || !ids.every(validId)) throw Error('Expected Gmail message IDs.');
    return { message_ids: [...new Set(ids)].filter(id => !known(id)) };
  }
  if (!Array.isArray(input.messages) || input.messages.length > 100) throw Error('Expected up to 100 Gmail messages.');
  const forwarding = alias && { owner, address, createdAt: alias.enabledAt };
  const next = input.messages.map(message => readOwnerMessage(message, binding) ??
      (forwarding && readOwnerMessage(message, forwarding))).filter(Boolean)
    .sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id))
    .find(m => !known(m.id));
  if (!next) return { status: 'idle' };
  db.prepare('INSERT INTO replies (chat, id, thread_id) VALUES (?, ?, ?)').run(key, next.id, next.threadId);
  return {
    status: 'ready', text: next.text, thread_id: next.threadId,
    reply: { to: owner, reply_to: address, reply_message_id: next.id, subject: next.subject },
  };
}

export async function sessionEmail(command, id, values) {
  const chat = currentChat();
  if (!['connect', 'status', 'enable-alias', 'disable-alias', 'unseen', 'next', 'sent', 'release', 'disconnect'].includes(command))
    throw Error('Use session-email connect, status, enable-alias, disable-alias, unseen, next, sent, release or disconnect.');
  const input = ['unseen', 'next', 'sent'].includes(command) ? await connectorInput() : undefined;
  const db = openInbox();
  try {
    db.exec('BEGIN IMMEDIATE');
    const result = action(db, chat, command, id, values, input);
    db.exec('COMMIT');
    return result;
  } finally {
    db.close();
  }
}
