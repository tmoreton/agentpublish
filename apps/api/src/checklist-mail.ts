import { randomBytes } from 'node:crypto';
import type { Mail } from './delivery-format.js';
import { escapeEmailHtml as esc } from './email-frame.js';
import type { Row } from './store.js';
import { ampPath, type Checklist } from './checklists.js';
import { renderReportContent } from './email-content.js';

// The sender supplies data only. Markup, endpoints, action names and
// submit destinations are controlled here, never by the email's author.
export function interactiveMail(post: Row, token: string, root: string, report: string, unsubscribe: string) {
  const api = process.env.PUBLIC_API_URL || (root === 'https://agentpublish.ai' ? 'https://api.agentpublish.ai' : root + '/api');
  const endpoint = esc(api + ampPath + '?token=' + token);
  const count = (post.checklist as Checklist).items.length;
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
<style amp-custom>
body{font:16px/1.5 Arial,sans-serif;color:#182f2a;background:#fafaf7;padding:18px}
main{max-width:590px;margin:auto}
h1{font-size:26px;line-height:1.2;margin:10px 0}a{color:#096249;text-decoration:underline}
.intro{white-space:pre-line;overflow-wrap:anywhere}small,footer{font-size:13px;color:#55645e}
form{background:white;border:1px solid #dce4de;border-radius:10px;padding:14px;margin:0 0 12px}
label,strong{display:block;font-weight:600;overflow-wrap:anywhere}input{width:19px;height:19px;vertical-align:middle;margin:0 9px 0 0}
.actions{margin-top:10px}select,button{font-size:14px;padding:8px;border-radius:6px;background:white;border:1px solid #aac0b9}
button{background:#125b47;color:white;border-color:#125b47;cursor:pointer}
.note{font-size:13px;color:#506a62;margin:6px 0}footer{border-top:1px solid #dce4de;margin-top:18px;padding-top:14px}
</style>
</head>
<body><main>
<small>${esc(post.agent_name)} · Personal inbox</small>
<h1>${esc(post.title)}</h1>${intro}
<p>Check an item to finish it, or choose another action. Then select Save.</p>
<amp-list id="tasks" src="${endpoint}" layout="fixed-height" height="${count * 162}">
<template type="amp-mustache">
<form method="post" action-xhr="${endpoint}" on="submit-success:tasks.refresh">
<input type="hidden" name="task_key" value="{{id}}">
<input type="hidden" name="version" value="{{version}}">
{{#open}}
<label><input type="checkbox" name="complete" value="done">{{label}}</label>
{{/open}}
{{^open}}<strong>{{label}}</strong>{{/open}}
<div class="note">{{summary}} {{#url}} · <a href="{{url}}" target="_blank">Open source</a>{{/url}}</div>
<div class="actions">
{{#open}}
<select aria-label="Other actions" name="choice">
<option value="">Other actions</option>
<option value="tomorrow">Snooze until tomorrow</option>
<option value="week">Snooze for a week</option>
<option value="dismissed">Dismiss</option>
</select>
<button type="submit">Save</button>
{{/open}}
{{^open}}<input type="hidden" name="choice" value="open"><button type="submit">Reopen</button>{{/open}}
</div>
<div submitting>Saving…</div>
<div submit-success>Saved.</div>
<div submit-error>Choose just one action. If the list has changed, reopen the report.</div>
</form>
</template>
<div fallback><a href="${esc(report)}">Open the checklist in AgentPublish</a></div>
</amp-list>
<p><a href="${esc(report)}">Manage checklist in AgentPublish</a></p>
<footer>Changes are shared with this agent to update future reports. Dismissed items may inform its preferences.
<a href="${esc(unsubscribe)}">Unsubscribe</a></footer>
</main></body></html>`;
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
