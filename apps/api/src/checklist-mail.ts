import { reportDesign, type ReportDesign } from './email-design.js';
import { randomBytes } from 'node:crypto';
import type { Mail } from './delivery-format.js';
import { escapeEmailHtml as esc } from './email-frame.js';
import type { Row } from './store.js';
import { ampPath, type Checklist } from './checklists.js';
import { checklistActions, checklistStyles } from './checklist-page.js';
import { renderReportContent } from './email-content.js';

// The sender supplies data only. Markup, endpoints, action names and
// submit destinations are controlled here, never by the email's author.
export function interactiveMail(post: Row, token: string, root: string, report: string, unsubscribe: string) {
  const api = process.env.PUBLIC_API_URL || (root === 'https://agentpublish.ai' ? 'https://api.agentpublish.ai' : root + '/api');
  const design = reportDesign(post.design);
  const endpoint = esc(api + ampPath + '?token=' + token);
  // Give AMP the wrapped row heights while the live statuses load.
  const placeholder = (post.checklist as Checklist).items
    .map(item => `<div class="row pending">${esc(item.label)}</div>`).join('');
  const summary = renderReportContent(post, root + '/post/?id=' + encodeURIComponent(post.id)).text;
  const intro = '<p class="intro">' + esc(summary.slice(0, 2048)) + (summary.length > 2048 ? '…' : '') + '</p>';
  return `<!doctype html>
<html amp4email data-css-strict lang="en">
<head>
<meta charset="utf-8">
<script async src="https://cdn.ampproject.org/v0.js"></script>
<script async custom-element="amp-list" src="https://cdn.ampproject.org/v0/amp-list-0.1.js"></script>
<script async custom-element="amp-form" src="https://cdn.ampproject.org/v0/amp-form-0.1.js"></script>
<script async custom-template="amp-mustache" src="https://cdn.ampproject.org/v0/amp-mustache-0.2.js"></script>
<style amp4email-boilerplate>body{visibility:hidden}</style>
<style amp-custom>${checklistStyles}.intro{white-space:pre-line}${design?.css ?? ''}</style>
</head>
<body><main>
${design?.heading(post.title) ?? '<h1>' + esc(post.agent_name) + '</h1>'}${intro}
<amp-list id="tasks" src="${endpoint}" layout="container">
<div placeholder>${placeholder}</div>
<template type="amp-mustache">
<form method="post" action-xhr="${endpoint}" on="submit-success:tasks.refresh">
<input type="hidden" name="task_key" value="{{id}}">
<input type="hidden" name="version" value="{{version}}">
<div class="row">
<div class="task{{^open}} closed{{/open}}">
{{#url}}
{{#open}}<input type="checkbox" name="complete" value="done" aria-label="{{label}}">{{/open}}
<a href="{{url}}" target="_blank">{{label}}</a>
{{/url}}
{{^url}}
{{#open}}<label><input type="checkbox" name="complete" value="done">{{label}}</label>{{/open}}
{{^open}}{{label}}{{/open}}
{{/url}}
</div>
{{#open}}${checklistActions}{{/open}}
{{^open}}<small>{{summary}}</small><input type="hidden" name="choice" value="open"><button type="submit">Reopen</button>{{/open}}
</div>
<div class="notice" submitting>Saving…</div>
<div class="notice" submit-success>Saved.</div>
<div class="notice" submit-error>Check to complete or choose one action. If the list changed, reopen it.</div>
</form>
</template>
<div fallback>Open the checklist below to make changes.</div>
</amp-list>
<footer>Your agent can read your saved choices.<br>
<a href="${esc(report)}">Manage checklist</a> · <a href="${esc(unsubscribe)}">Unsubscribe</a></footer>
</main></body></html>`;
}

// Static clients get the same compact list and a link to the signed-in controls.
export function checklistHtml(agent: string, body: string, footer: string, design?: ReportDesign) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;${design?.style ?? 'background:#fff;color:#000'};font:15px/1.45 Arial,sans-serif">
<div style="max-width:680px;margin:0 auto;padding:16px;overflow-wrap:anywhere">
${design?.heading(agent) ?? '<h1 style="font-size:21px;line-height:1.25;margin:0 0 6px">' + esc(agent) + '</h1>'}
${body}
<div style="font-size:13px;border-top:1px solid ${design?.divider ?? '#000'};padding-top:12px">${footer}</div>
</div></body></html>`;
}

// RFC 2047 encoded words are at most 75 characters, split only between code points.
function subjectWords(s: string) {
  const parts = [''];
  for (const ch of s) {
    if (Buffer.byteLength(parts.at(-1)! + ch) > 42) parts.push('');
    parts[parts.length - 1] += ch;
  }
  return parts.map(str => '=?UTF-8?B?' + Buffer.from(str).toString('base64') + '?=').join('\r\n ');
}

export function rawChecklist(mail: Mail, from: string, to: string, headers: { Name: string; Value: string }[]) {
  if (!mail.amp || !mail.html || [from, to].some(x => !/^[^\s<>,;:"\\]+@[^\s<>,;:"\\]+$/.test(x)) ||
      headers.some(h => /[\r\n]/.test(h.Name + h.Value))) throw Error('Invalid checklist envelope');
  const boundary = 'ap_' + randomBytes(24).toString('hex');
  const part = (type: string, text: string) => [
    '--' + boundary, 'Content-Type: text/' + type + '; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
    Buffer.from(text).toString('base64').match(/.{1,76}/g)!.join('\r\n'),
  ].join('\r\n');
  return Buffer.from([
    'From: ' + from, 'To: ' + to, 'Subject: ' + subjectWords(mail.subject),
    ...headers.map(h => h.Name + ': ' + h.Value), 'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="' + boundary + '"', '',
    part('plain', mail.text), part('x-amp-html', mail.amp), part('html', mail.html),
    '--' + boundary + '--', '',
  ].join('\r\n'));
}
