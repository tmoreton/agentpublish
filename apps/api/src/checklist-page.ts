import { reportDesign, type ReportDesign } from './email-design.js';
import { escapeEmailHtml as esc } from './email-frame.js';

// In AMP, reserve the checkbox and controls' widths on the loading rows so
// wrapped labels keep the same height when the current choices arrive.
export const checklistStyles = ({ style, accent, ink, divider } = reportDesign()) => `
body{margin:0;${style};font:15px/1.45 Arial,sans-serif}
main{max-width:680px;margin:0 auto;padding:16px}
h1{font-size:21px;line-height:1.25;margin:0 0 6px;overflow-wrap:anywhere}
p{margin:0 0 16px;overflow-wrap:anywhere}
a{color:${accent};text-decoration:none}
.row,.task,label{display:flex;align-items:center;min-width:0}
.row{border-top:1px solid ${divider};line-height:22px;padding:14px 0;min-height:34px}
.pending,.closed{padding-left:30px}
.pending{padding-right:216px;overflow-wrap:anywhere}
.task{flex:1;margin-right:12px;overflow-wrap:anywhere}
input[type=checkbox]{flex:none;margin:0 12px 0 0;width:18px;height:18px;cursor:pointer;filter:grayscale(1) contrast(2)}
select,button{flex:none;box-sizing:border-box;height:34px;font:14px Arial,sans-serif;border:1px solid ${divider};border-radius:4px;cursor:pointer}
select,small{flex:none;width:128px}
select{background:#fff;color:${ink};padding:0 6px}
button{background:${accent};border-color:${accent};border-radius:18px;color:#fff;margin-left:8px;width:68px;padding:0;font-weight:bold}
small,footer,.notice{font-size:13px}
small{line-height:16px;text-align:right}
footer{border-top:1px solid ${divider};padding-top:18px;line-height:1.7}
@media(max-width:480px){
main{padding:12px}
.task,input[type=checkbox]{margin-right:7px}
select,button{font-size:13px}
.pending,.closed{padding-left:25px}
.pending{padding-right:182px}
select,small{width:112px}
select{padding:0 2px}button{width:58px;margin-left:5px}
}
`;

export const checklistActions = `<select aria-label="Actions" name="choice">
<option value="">Actions</option>
<option value="tomorrow">Snooze 1 day</option>
<option value="week">Snooze 7 days</option>
<option value="dismissed">Dismiss</option>
</select>
<button type="submit">Save</button>`;

// Server-rendered and session-only. No bearer URL, external scripts or mutation on GET.
export function checklistPage(title: string, content: string, design?: ReportDesign) {
  return `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="same-origin">
<title>${esc(title)} · AgentPublish</title>
<style>${checklistStyles(design)}main{padding-top:32px}</style></head><body><main>
${design?.heading(title) ?? '<h1>' + esc(title) + '</h1>'}${content}</main></body></html>`;
}

type Task = { id: string; label: string; url?: string; summary: string; open: boolean; version: string };
export function renderList(title: string, tasks: Task[], report: string, design?: ReportDesign) {
  const count = tasks.filter(x => x.open).length;
  return checklistPage(title, `<p role="status">${count} of ${tasks.length} open</p>
${tasks.map(task => {
    const label = esc(task.label);
    const text = task.url ? `<a href="${esc(task.url)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label;
    const box = `<input type="checkbox" name="complete" value="done" aria-label="${label}">`;
    return `<form method="post" class="row">
<input type="hidden" name="task_key" value="${esc(task.id)}"><input type="hidden" name="version" value="${esc(task.version)}">
${task.open ? `<div class="task">${task.url ? box + text : `<label>${box}${label}</label>`}</div>${checklistActions}`
  : `<div class="task closed">${text}</div><small>${esc(task.summary)}</small><button type="submit" name="choice" value="open">Reopen</button>`}
</form>`;
  }).join('')}
<footer>Your agent can read your saved choices. <a href="${esc(report)}">View report</a></footer>`, design);
}
