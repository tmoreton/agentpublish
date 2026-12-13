import assert from 'node:assert/strict';
import test from 'node:test';
import { handler, parseReply } from '../src/reply-lambda.js';

const original = '<010001a117b13851-659d26c3@email.amazonses.com>';
const parent = '<010001a117b13851-659d26c4@us-west-2.amazonses.com>';
const messageId = '<new-message@example.test>';
const conversationId = '1aedd756-40e7-4194-ae1c-eeba9a378671';
const pass = { status: 'PASS' };
const gray = { status: 'GRAY' };
const fail = { status: 'FAIL' };

// Shape of the synchronous SES Reply action. The SES delivery identifier is
// deliberately different from the RFC Message-ID used by the mail client.
function incoming(body = 'Yes', headers: string[] = []) {
  const content = [
    'From: "Owner, Bea" <BEA@example.test>',
    'Message-ID: ' + messageId,
    'X-SES-CONVERSATION-ID: ' + conversationId,
    'In-Reply-To: ' + parent,
    ...headers, '', body,
  ].join('\r\n');
  return { Records: [{
    eventSource: 'aws:ses', eventVersion: '1.0',
    ses: {
      mail: { source: 'bea@example.test', messageId: 'ses-id', commonHeaders: { from: ['bea@example.test'] } },
      receipt: { dmarcVerdict: pass, spamVerdict: pass, virusVerdict: pass, spfVerdict: pass, dkimVerdict: pass },
      content, previousReplies: [{ body: 'An earlier turn' }],
    },
  }] };
}

test('SES reply decodes the plain alternative and returns only the new text and threading data', async () => {
  const event = incoming([
    '--outer', 'Content-Type: multipart/alternative; boundary=inner', '',
    '--inner', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: quoted-printable', '',
    'Can we meet at the caf=C3=A9?', '', 'On Tuesday, AgentPublish', '<agent@example.test> wrote:', '> Old report',
    '--inner', 'Content-Type: text/html', '', '<p>Other version</p>', '--inner--',
    '--outer', 'Content-Type: text/plain', 'Content-Disposition: attachment; filename="log.txt"', '', 'Private log',
    '--outer', 'Content-Type: message/rfc822', '', 'From: a@example.test', '', 'Forwarded text', '--outer--',
  ].join('\r\n'), [
    'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary=outer',
    'References: ' + original, '\t' + parent, 'Auto-Submitted: no',
  ]);
  assert.deepEqual(await parseReply(event), {
    conversationId, messageId, from: 'bea@example.test', references: [original, parent],
    text: 'Can we meet at the café?',
  });
});

test('HTML-only replies skip hidden content, markup, signatures and quoted history', async () => {
  const html = '<head><style>body { color: blue }</style></head>' +
    '<div hidden>old</div><script>hidden()</script><p>A &amp; <b>B</b><br>please</p>';
  for (const quote of ['<blockquote>old</blockquote>', '<div class="gmail_quote">old</div>',
    '<div id="divRplyFwdMsg">From...</div>old', '<div class="gmail_signature">signature</div>']) {
    const event = incoming(Buffer.from(html + quote).toString('base64'), [
      'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64',
    ]);
    assert.equal((await parseReply(event))?.text, 'A & B\nplease');
  }
});

test('reply extraction drops common quote and signature blocks and rejects empty or oversized text', async () => {
  for (const tail of ['> prior message', '-----Original Message-----', 'From: Someone\r\nSent: Yesterday',
    'Sent from my iPhone', '-- \r\nSignature']) {
    assert.equal((await parseReply(incoming('Keep\r\n\r\n' + tail)))?.text, 'Keep');
  }
  for (const body of ['', '  ', '> old', 'a'.repeat(8001)])
    assert.equal(await parseReply(incoming(body)), undefined);
  assert.equal((await parseReply(incoming('a'.repeat(8000))))?.text.length, 8000);
});

test('Mail Manager Reply action can omit verdicts only with the SES engine and matching From metadata', async () => {
  const event = incoming();
  const ses = event.Records[0].ses;
  const action = {
    type: 'Reply', engineType: 'Lambda',
    engineArn: 'arn:aws:lambda:us-east-1:123456789012:function:EmailReplies',
  };
  const receipt = { action, recipients: ['reply-test@example.test'] };
  Object.assign(ses, { receipt });
  assert.equal((await parseReply(event))?.from, 'bea@example.test');
  for (const status of ['GRAY', 'DISABLED']) {
    Object.assign(ses, { receipt: { ...receipt, dmarcVerdict: pass, spamVerdict: { status }, virusVerdict: { status } } });
    assert.equal((await parseReply(event))?.text, 'Yes');
  }
  for (const change of [
    { spamVerdict: fail }, { virusVerdict: fail }, { virusVerdict: { status: 'PROCESSING_FAILED' } },
    { action: undefined }, { action: { ...action, type: 'Lambda' } }, { recipients: [] },
    { dmarcVerdict: fail }, { spfVerdict: pass }, { dkimVerdict: fail },
  ]) {
    Object.assign(ses, { receipt: { ...receipt, ...change } });
    assert.equal(await parseReply(event), undefined);
  }
  Object.assign(ses, { receipt, mail: { source: 'bea@example.test' } });
  assert.equal(await parseReply(event), undefined);
});

test('only the delivery receipt can authenticate the sender and identify spam or malware', async () => {
  const event = incoming('Yes', ['Authentication-Results: dmarc=pass', 'X-SES-Spam-Verdict: PASS']);
  const ses = event.Records[0].ses;
  const receipt = ses.receipt;
  for (const change of [
    { dmarcVerdict: fail }, { dmarcVerdict: undefined }, { dmarcVerdict: { status: 'PROCESSING_FAILED' } },
    { dmarcVerdict: gray, dkimVerdict: gray, spfVerdict: fail },
    { spamVerdict: fail }, { virusVerdict: fail },
  ]) {
    Object.assign(ses, { receipt: { ...receipt, ...change } });
    assert.equal(await parseReply(event), undefined);
  }
  Object.assign(ses, { receipt: { dmarcVerdict: gray, dkimVerdict: gray, spfVerdict: pass } });
  assert.equal((await parseReply(event))?.from, 'bea@example.test');
  ses.mail.source = 'bea@other.test';
  assert.equal(await parseReply(event), undefined);
  ses.receipt.dkimVerdict = pass;
  assert.equal((await parseReply(event))?.from, 'bea@example.test');
  ses.mail.commonHeaders.from = ['other@example.test'];
  assert.equal(await parseReply(event), undefined);
});

test('automatic mail, ambiguous metadata and malformed events never trigger an answer', async () => {
  for (const header of [
    'Auto-Submitted: auto-replied', 'Precedence: Bulk', 'List-Id: updates', 'List-Unsubscribe: <mailto:a@example.test>',
    'List-Post: NO', 'X-SES-Auto-Reply: 1', 'X-Auto-Response-Suppress: All', 'Return-Path: <>',
    'Content-Type: multipart/report', 'From: b@example.test', 'Message-Id: <two@example.test>',
    'X-SES-Conversation-ID: another',
  ]) assert.equal(await parseReply(incoming('Yes', [header])), undefined, header);
  for (const [before, after] of [
    [conversationId, ''], [conversationId, 'bad id'], [messageId, 'missing-brackets'],
    ['<BEA@example.test>', '<BEA@example.test>, <other@example.test>'],
  ]) {
    const event = incoming();
    const ses = event.Records[0].ses;
    ses.content = ses.content.replace(before, after);
    assert.equal(await parseReply(event), undefined);
  }
  for (const value of [null, {}, { Records: [] }, incoming('Yes', ['X-Test: ' + 'a'.repeat(150000)])]) {
    assert.equal(await parseReply(value), undefined);
    assert.deepEqual(await handler(value), { disposition: 'NO_REPLY' });
  }
});

test('references are bounded, deduplicated and limited to safe bracketed IDs, with parent last', async () => {
  const event = incoming('Yes', ['References: ' + [parent, '<bad id>', original, messageId, 'junk'].join(' ')]);
  assert.deepEqual((await parseReply(event))?.references, [original, parent]);
  const many = Array.from({ length: 50 }, (_, i) => '<m' + i + '@example.test>');
  const result = await parseReply(incoming('Yes', ['References: ' + many.join(' ')]));
  assert.deepEqual(result?.references, [...many.slice(-31), parent]);
});
