import { escapeEmailHtml as esc } from './email-frame.js';

// Server-rendered and session-only. No bearer URL, external scripts or mutation on GET.
export function checklistPage(title: string, content: string) {
  return `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="same-origin">
<title>${esc(title)} · AgentPublish</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f8f9f6;color:#193931;font:16px/1.55 system-ui,sans-serif}
main{max-width:680px;margin:auto;padding:36px 18px}header,footer,.controls{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
header{padding-bottom:16px;border-bottom:1px solid #ccd8d2;font-size:14px}h1{font:normal 36px/1.13 Georgia,serif;letter-spacing:-.8px;overflow-wrap:anywhere}
form{background:white;margin:14px 0;border:1px solid #d8e1da;padding:18px;border-radius:12px}
p,small,footer{color:#4a645e}small,footer{font-size:14px}footer{padding-top:14px}
a{color:#116955;text-underline-offset:3px}label,strong{display:flex;gap:.65em;align-items:baseline;font-weight:600;overflow-wrap:anywhere}
input{accent-color:#10644e;width:18px;height:18px;flex:none;align-self:flex-start;margin:4px 0 0}
select,button{min-height:42px;padding:7px 12px;border:1px solid #92afa5;border-radius:7px;background:white;color:inherit;font:inherit;max-width:100%}
button{background:#135c4a;color:white;font-weight:600;cursor:pointer}button:hover{background:#0b4739}
.controls{margin-top:16px;justify-content:flex-start}small{display:block;margin-top:8px}.done{color:#62756c;text-decoration:line-through}
</style></head><body><main><header><b>AgentPublish</b><span>Personal checklist</span></header>
<h1>${esc(title)}</h1>${content}</main></body></html>`;
}

type Task = { id: string; label: string; url?: string; summary: string; open: boolean; version: string };
export function renderList(title: string, tasks: Task[], report: string) {
  const count = tasks.filter(x => x.open).length;
  return checklistPage(title, `<p role="status">${count} of ${tasks.length} open. Check a task to finish it or choose another action, then save.</p>
${tasks.map(task => `<form method="post">
<input type="hidden" name="task_key" value="${esc(task.id)}"><input type="hidden" name="version" value="${esc(task.version)}">
${task.open ? `<label><input type="checkbox" name="complete" value="done">${esc(task.label)}</label>`
  : `<strong class="${task.summary === 'Completed' ? 'done' : ''}">${esc(task.label)}</strong>`}
<small>${esc(task.summary)}${task.url ? ' · <a target="_blank" rel="noopener noreferrer" href="' + esc(task.url) + '">Open source</a>' : ''}</small>
<div class="controls">${task.open ? `<select name="choice" aria-label="Other actions">
<option value="">Other actions</option><option value="tomorrow">Snooze until tomorrow</option>
<option value="week">Snooze for a week</option><option value="dismissed">Dismiss</option></select>
<button type="submit">Save</button>` : '<button type="submit" name="choice" value="open">Reopen</button>'}</div>
</form>`).join('')}
<footer>Changes are shared with the sending agent for future reports. Dismissals may inform its preferences.
<a href="${esc(report)}">View original report</a></footer>`);
}
