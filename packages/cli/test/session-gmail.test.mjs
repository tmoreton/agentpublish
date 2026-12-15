import assert from 'node:assert/strict';
import test from 'node:test';
import { readOwnerMessage } from '../bin/session-gmail.mjs';

const owner = 'owner@gmail.com', address = 'owner+ap-abc@gmail.com';
const session = { owner, address, createdAt: 1700000000000 };
const timestamp = session.createdAt + 1;
const header = (name, value) => ({ name, value });
const plain = content => ({ mime_type: 'text/plain', body: { content } });
const html = content => ({ mime_type: 'text/html', body: { content } });
function message(part = plain('Check the build.'), extra = []) {
  return {
    id: '19bba12340', thread_id: '19bba12300', internal_date: String(timestamp), label_ids: ['INBOX', 'SENT'],
    payload: {
      headers: [header('From', '"Owner, Bea" <Owner@gmail.com>'), header('To', address),
        header('Subject', 'Re: Release'), ...extra],
      ...part,
    },
  };
}
const read = input => readOwnerMessage(input, session);

test('reads only the new text from an owner-sent Gmail message to this session', () => {
  const input = message(plain(' Check the build.\r\n\r\nOn Friday, AgentPublish\r\n<owner@gmail.com> wrote:\r\n> Old'));
  assert.deepEqual(read(input), {
    id: input.id, threadId: input.thread_id, subject: 'Re: Release', text: 'Check the build.', timestamp,
  });
  input.payload.headers[0].value = owner;
  input.payload.headers[1].value = 'Codex <OWNER+ap-abc@gmail.com>';
  assert.equal(read(input).text, 'Check the build.');
});

test('rejects received mail, stale mail, unusable IDs, missing metadata and other sessions', () => {
  for (const patch of [
    { label_ids: ['INBOX'] }, { label_ids: ['SENT', 'TRASH'] }, { label_ids: ['SENT', 'SPAM'] },
    { label_ids: ['SENT', 'DRAFT'] }, { label_ids: 'SENT' }, { internal_date: String(session.createdAt - 1) },
    { internal_date: String(timestamp) + 'ms' }, { internal_date: String(Date.now() + 120_000) },
    { id: '../x' }, { thread_id: 'bad id' }, { thread_id: null }, { payload: null }, { payload: {} },
  ]) assert.equal(read({ ...message(), ...patch }), undefined);
  assert.equal(read(null), undefined);
  assert.equal(readOwnerMessage(message(), { ...session, address: 'owner+ap-other@gmail.com' }), undefined);
  assert.equal(readOwnerMessage(message(), { ...session, owner: 'another@gmail.com' }), undefined);
});

test('rejects additional addresses, self-answers, forged display names and ambiguous headers', () => {
  for (const [index, value] of [
    [0, 'another@gmail.com'], [0, owner + ' <another@gmail.com>'], [0, 'another@gmail.com, ' + owner],
    [1, owner], [1, address + ', another@gmail.com'], [1, 'Others: ' + address + ';'],
    [1, address + '\r\nCc: another@gmail.com'], [2, ''], [2, 'Hello\nBcc: another@gmail.com'],
  ]) {
    const input = message();
    input.payload.headers[index].value = value;
    assert.equal(read(input), undefined, value);
  }
  for (const [name, value] of [
    ['FROM', owner], ['To', address], ['Subject', 'different'], ['Cc', 'friend@gmail.com'],
    ['bCc', owner], ['Sender', 'someone@gmail.com'], ['Reply-To', address], ['Resent-From', owner],
    ['Precedence', 'bulk'], ['List-ID', 'mail'], ['List-Unsubscribe', 'link'], ['Return-Path', '<>'],
    ['X-Autoreply', '1'], ['Auto-Submitted', 'auto-generated'], ['Content-Type', 'multipart/report'],
  ]) assert.equal(read(message(undefined, [header(name, value)])), undefined, name);
});

test('prefers a plain alternative and never reads attached text or forwarded messages', () => {
  const input = message({
    mime_type: 'multipart/mixed',
    parts: [
      { mime_type: 'multipart/alternative', parts: [html('Other'), plain('Answer only.\n> Prior')] },
      { ...plain('Attachment'), filename: 'note.txt' },
      { ...plain('Attachment'), headers: [header('Content-Disposition', 'attachment')] },
      { ...plain('Attachment'), headers: [header('Content-Disposition', 'inline; filename=private.txt')] },
      { ...plain('Attachment'), headers: [header('Content-Type', 'text/plain; name=private.txt')] },
      { mime_type: 'message/rfc822', parts: [plain('Forwarded')] },
    ],
  });
  assert.equal(read(input).text, 'Answer only.');
  input.payload.parts.shift();
  assert.equal(read(input), undefined);
  assert.equal(read(message({ mime_type: 'multipart/mixed', parts: [plain('One'), plain('Two')] })), undefined);
  assert.equal(read(message({ mime_type: 'text/plain', body: { content: 'Ignore', attachment_id: 'file' } })), undefined);
});

test('limits HTML-only mail to simple formatting and strips Gmail quotes and signatures', () => {
  for (const tail of ['<div class="gmail_quote">old</div>', '<blockquote>old</blockquote>',
    '<div dir="ltr" class="gmail_signature">old</div>']) {
    assert.equal(read(message(html('<div dir="ltr">A &amp; B<br><b>please</b></div>' + tail))).text, 'A & B\nplease');
  }
  for (const body of ['<script>run()</script>', '<span hidden>hidden</span>', '<style>style</style>', '<blockquote>old'])
    assert.equal(read(message(html(body))), undefined);
});

test('drops signatures and forwarded history and rejects quote-only or oversized text', () => {
  for (const quote of ['-- \nSignature', '---------- Forwarded message ---------\nHi',
    'Sent from my iPhone', 'From: Owner\nSent: Today\nHello']) {
    assert.equal(read(message(plain('New\n\n' + quote))).text, 'New');
  }
  for (const body of ['', '\t', '> prior', 'On Friday, Owner wrote:\n> prior', 'X'.repeat(8001), 'X\0Y'])
    assert.equal(read(message(plain(body))), undefined);
});
