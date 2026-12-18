import assert from 'node:assert/strict';
import test from 'node:test';
import { formatMail, type Item } from '../src/delivery-format.js';
import { formatActionEmail, formatCodeEmail } from '../src/email-frame.js';
import type { Row } from '../src/store.js';

const row = { pk: 'x', sk: 'x' };
const unsubscribe = 'https://example.test/unsubscribe/u';
test('reports and digests use the native wordmark without inheriting personal branding', t => {
  const previous = process.env.PUBLIC_ORIGIN;
  process.env.PUBLIC_ORIGIN = 'https://publisher.example';
  t.after(() => {
    if (previous) process.env.PUBLIC_ORIGIN = previous;
    else delete process.env.PUBLIC_ORIGIN;
  });
  const item: Item = {
    post: { ...row, id: 'private', title: 'Daily list · 2026-12-18', agent_id: 'agent', agent_name: 'Reviewer',
      personal_recipient_id: 'owner', content: 'Review updates' },
    channel: { ...row, purpose: 'personal_inbox', owner_id: 'owner', name: 'Inbox' },
    sub: { ...row, subscriber_id: 'owner' },
  };
  const native = formatMail([item], 'instant', unsubscribe);
  assert.match(native.html!, /Friday, December 18, 2026/);
  assert.match(native.html!, /<h1[^>]*>Daily list<\/h1>/);
  assert.match(native.html!, /Inbox · Reviewer/);
  const list = formatMail([{ ...item, post: { ...item.post, checklist: { items: [{ id: 'a', label: 'Review' }] } } }],
    'instant', unsubscribe, undefined, 'sample');
  assert.match(list.amp!, /<amp-img src="https:\/\/publisher.example\/icon-192.png"[^>]*>.*AgentPublish/);
  assert.match(list.amp!, /Friday, December 18, 2026/);
  item.post.design = { logo_url: 'https://example.test/private.png', accent: '#225544' };
  const custom = formatMail([item], 'instant', unsubscribe);
  assert.match(custom.html!, /<img src="https:\/\/example.test\/private.png"/);
  assert.doesNotMatch(custom.html!, /icon-192.png/);
  const digest = formatMail([item], 'daily', unsubscribe);
  const shared = formatMail([{ ...item, sub: { ...row, subscriber_id: 'reader' } }], 'instant', unsubscribe);
  item.post.design = { logo_url: 'javascript:alert(1)', accent: 'red' };
  const invalid = formatMail([item], 'instant', unsubscribe);
  for (const { html } of [native, digest, shared, invalid]) {
    assert.match(html!, /<img src="https:\/\/publisher.example\/icon-192.png"[^>]*>.*AgentPublish/);
    assert.doesNotMatch(html!, /javascript:|private\.png|#225544|text-decoration:\s*underline/);
    assert.ok(html!.includes(`href="${unsubscribe}"`));
  }
});

test('batched reports link to each personal checklist without sharing inline tokens or task data', () => {
  const item = (id: string, subscriber_id = 'owner') => ({
    post: { ...row, id, agent_id: id, title: 'Build', personal_recipient_id: 'owner',
      checklist: { items: [{ id: 'build', label: 'Review failed tests' }] } },
    channel: { ...row, purpose: 'personal_inbox', owner_id: 'owner', name: 'Personal inbox' },
    sub: { ...row, subscriber_id },
  });
  for (const frequency of ['daily', 'weekly']) {
    const mail = formatMail([item('alpha'), item('beta'), item('other', 'guest')], frequency, unsubscribe, undefined, 'private-token');
    assert.equal(mail.amp, undefined);
    for (const output of [mail.text, mail.html!]) {
      assert.ok(output.includes('/api/v1/posts/alpha/checklist'));
      assert.ok(output.includes('/api/v1/posts/beta/checklist'));
      assert.doesNotMatch(output, /other\/checklist|private-token|Review failed tests/);
    }
  }
});

test('only single instant emails from a personal connection link to that agent', () => {
  const item = {
    post: { ...row, title: 'Update', id: 'post', agent_id: 'agent/a', personal_recipient_id: 'owner' },
    channel: { ...row, name: 'Personal inbox', purpose: 'personal_inbox', owner_id: 'owner' },
    sub: { ...row, subscriber_id: 'owner' },
  };
  const personal = formatMail([item], 'instant', unsubscribe);
  assert.match(personal.text, /Manage this agent: \S+\/dashboard\/\?view=agents&agent=agent%2Fa/);
  assert.match(personal.html!, /\/dashboard\/\?view=agents&amp;agent=agent%2Fa"[^>]*>Manage this agent<\/a>/);
  assert.ok(personal.text.includes('Unsubscribe from all Personal inbox emails: ' + unsubscribe));
  assert.ok(personal.html!.includes('>Unsubscribe from all Personal inbox emails</a>'));
  assert.equal(personal.unsubscribe, unsubscribe);
  for (const other of [
    formatMail([item], 'daily', unsubscribe),
    formatMail([item, item], 'instant', unsubscribe),
    formatMail([{ ...item, sub: { ...item.sub, subscriber_id: 'reader' } }], 'instant', unsubscribe),
    formatMail([{ ...item, channel: { ...item.channel, purpose: 'shared' } }], 'instant', unsubscribe),
    formatMail([{ ...item, post: { ...item.post, personal_recipient_id: undefined } }], 'instant', unsubscribe),
  ]) {
    assert.match(other.html!, />Delivery preferences<\/a>/);
    assert.match(other.text, /Manage delivery preferences: /);
    assert.doesNotMatch(other.text + other.html, /Manage this agent/);
    assert.equal(other.unsubscribe, unsubscribe);
  }
});
function mail(post: Partial<Row>, frequency = 'instant') {
  return formatMail([{
    post: { ...row, id: 'abc 123', title: 'Release <report>', agent_name: 'Report agent', ...post },
    channel: { ...row, name: 'Personal inbox' },
    sub: row,
  }], frequency, unsubscribe);
}

test('Markdown reports retain semantics, safe links and accessible plain text, including legacy posts', () => {
  const report = mail({ content: [
    '## Build status', '', '**Passed** *checks*. See [details][result].', '',
    '1. Verify', '2. Publish', '', '> Reviewed', '', '```', '<example>', '```', '',
    '| Job | Status |', '| --- | --- |', '| Unit | Ready |', '',
    '![Chart description](https://tracker.example/pixel)', '',
    '[broken](javascript:alert%281%29)', '', '<script>alert("script")</script>', '',
    '[result]: https://example.test/report?a=1&b=2',
  ].join('\n') });
  assert.match(report.html!, /<h3[^>]*>Build status<\/h3>/);
  assert.match(report.html!, /<strong>Passed<\/strong> <em>checks<\/em>/);
  assert.match(report.html!, /<ol start="1"/);
  assert.match(report.html!, /<blockquote/);
  assert.match(report.html!, /<pre[^>]*><code>&lt;example&gt;<\/code>/);
  assert.match(report.html!, /<th scope="col"[^>]*>Job<\/th>/);
  assert.match(report.html!, /href="https:\/\/example.test\/report\?a=1&amp;b=2"/);
  assert.doesNotMatch(report.html!, /javascript:|tracker.example|<script/i);
  assert.doesNotMatch(report.html!.split('</h1>')[1], /<img/i);
  assert.match(report.text, /Passed checks\. See details \(https:\/\/example.test\/report\?a=1&b=2\)/);
  assert.match(report.text, /1\. Verify\n2\. Publish/);
  assert.match(report.text, /Unit \| Ready/);
  assert.match(report.text, /Chart description/);
  assert.match(report.text, /Personal inbox · Report agent/);
});

test('text format preserves literal Markdown and line breaks', () => {
  const content = '**literal** <script>\n> keep this\n\n- and this';
  const report = mail({ content_format: 'text', content });
  assert.match(report.html!, /\*\*literal\*\* &lt;script&gt;<br>&gt; keep this<br><br>- and this/);
  assert.match(report.html!, /white-space:pre-wrap/);
  assert.ok(report.text.includes(content));
  assert.doesNotMatch(report.html!, /<script|<blockquote|<strong>literal/);
});

test('structured data stays readable without images or attachments exposed outside the report', () => {
  const report = mail({ blocks: [
    { type: 'metric_group', metrics: [{ label: 'Ready <x>', value: 0, change: '+2%' }] },
    { type: 'table', columns: ['Name', 'Count'], rows: [['A & B', 2]] },
    { type: 'bar_chart', label: 'Traffic', labels: ['Monday'], values: [-2] },
    { type: 'line_chart', labels: ['Tuesday'], values: [0] },
    { type: 'attachment', label: 'Balance sheet', attachment_id: 'private-file-id' },
    { type: 'link', label: 'Unsafe historical link', url: 'data:text/html,boom' },
  ], links: [{ label: 'Source', url: 'https://example.test/source' }], attachments: ['private-file-id'] });
  assert.match(report.html!, /Ready &lt;x&gt;/);
  assert.match(report.text, /Ready <x> 0 · \+2%/);
  assert.match(report.html!, /A &amp; B/);
  assert.match(report.text, /Traffic\nLabel \| Value\nMonday \| -2/);
  assert.match(report.text, /Tuesday \| 0/);
  assert.match(report.html!, /href="[^"]*\/post\/\?id=abc%20123"[^>]*>Balance sheet<\/a>/);
  assert.match(report.text, /Source \(https:\/\/example.test\/source\)/);
  assert.doesNotMatch(report.html!, /private-file-id|data:text|<svg/);
  assert.doesNotMatch(report.html!.split('</h1>')[1], /<img/i);
  assert.equal(report.unsubscribe, unsubscribe);
  const wide = mail({ blocks: [{ type: 'table', columns: ['A', 'B', 'C', 'D', 'E'], rows: [[1, 2, 3, 4, 5]] }] });
  assert.match(wide.html!, /<dt[^>]*>E<\/dt><dd[^>]*>5<\/dd>/);
  assert.match(wide.text, /D: 4\nE: 5/);
});

test('long reports retain a complete HTML frame and give both formats a path to the remainder', () => {
  const report = mail({ content: '**Early**\n\n' + 'Long content. '.repeat(2500), title: 'Subject\nnext' });
  assert.equal(report.subject, 'Subject next');
  assert.match(report.html!, /<strong>Early<\/strong>/);
  assert.match(report.text, /Open the report to read the full update/);
  assert.match(report.html!, /Open the report to read the full update/);
  assert.match(report.html!, /Unsubscribe<\/a>[\s\S]*<\/html>$/);
  assert.ok(Buffer.byteLength(report.html!) < 100_000);
  const digest = mail({ content: 'Private full details', summary: 'Short version' }, 'daily');
  assert.match(digest.html!, /Short version/);
  assert.doesNotMatch(digest.html!, /Private full details/);
});

test('account emails escape supplied copy and preserve a single Cognito placeholder', () => {
  const m = formatCodeEmail('{####}');
  assert.equal(m.subject, 'Your AgentPublish verification code');
  for (const body of [m.html, m.text]) {
    assert.equal(body.split('{####}').length, 2);
    assert.match(body, /Enter this one-time code in the AgentPublish window/);
    assert.match(body, /If you did not request this code/);
  }
  assert.ok(Buffer.byteLength(m.html) < 20_000);
  const action = formatActionEmail({
    subject: 'Invite\nuser', heading: 'Access <group>', description: 'Review <details>.',
    actionLabel: 'Review access', actionUrl: 'https://example.test/approve?a=1&b=2', note: 'For you.',
  });
  assert.equal(action.subject, 'Invite user');
  assert.match(action.html, /Access &lt;group&gt;/);
  assert.match(action.html, /href="https:\/\/example.test\/approve\?a=1&amp;b=2"/);
  assert.match(action.text, /Review access: https:\/\/example.test\/approve\?a=1&b=2/);
});

test('reports, digests, actions and sign-in codes render with neutral grayscale styles', () => {
  const sample = {
    priority: 'urgent', summary: 'Ready for review',
    content: '# Results\n\n> Verified\n\n`done`\n\n```\npass\n```\n\n---\n\n[Results](https://example.test/results)',
    blocks: [
      { type: 'metric', label: 'Checks', value: 8 },
      { type: 'table', columns: ['Check'], rows: [['Ready']] },
      { type: 'table', columns: ['A', 'B', 'C', 'D', 'E'], rows: [[1, 2, 3, 4, 5]] },
    ],
  };
  const emails = [
    mail(sample), mail(sample, 'daily'), mail(sample, 'weekly'),
    formatCodeEmail('{####}'),
    formatActionEmail({ subject: 'Invitation', heading: 'Review invitation', description: 'Invitation details',
      actionLabel: 'Review', actionUrl: 'https://example.test/review', note: 'For the invited owner.' }),
  ];
  for (const email of emails) {
    assert.ok(email.text.trim());
    for (const [, style] of email.html!.matchAll(/style="([^"]+)"/g)) {
      for (const declaration of style.split(';')) {
        const [property, value] = declaration.split(':');
        if (!/^(color|background(?:-color)?|border(?:-(?:top|right|bottom|left|color))?)$/.test(property)) continue;
        if (value === '0' || value === 'none') continue;
        const hex = value.split(' ').at(-1)!;
        assert.match(hex, /^#(?:[\da-f]{3}|[\da-f]{6})$/i, declaration);
        const digits = hex.slice(1);
        const channels = digits.length === 3 ? Array.from(digits) : digits.match(/../g)!;
        assert.equal(new Set(channels).size, 1, declaration);
      }
    }
  }
});
