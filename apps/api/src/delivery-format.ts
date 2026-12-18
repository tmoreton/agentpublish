import { reportDesign, reportHtml } from './email-design.js';
import { interactiveMail } from './checklist-mail.js';
import { personalItem, type Checklist } from './checklists.js';
import type { ThreadHeaders } from './email-threads.js';
import { emailLink, escapeEmailHtml as escape, mailSubject } from './email-frame.js';
import { renderReportContent } from './email-content.js';
import type { Row } from './store.js';

export type Mail = { subject: string; text: string; html?: string; amp?: string; unsubscribe?: string; thread?: ThreadHeaders };
export type Item = { post: Row; channel: Row; sub: Row };
export const origin = () => (process.env.PUBLIC_ORIGIN || 'http://localhost:3000').replace(/\/$/, '');

export function formatMail(items: Item[], frequency: string, unsubscribe: string, thread?: ThreadHeaders, token?: string): Mail {
  const first = items[0];
  const instant = frequency === 'instant';
  const subject = instant
    ? String(first.post.title)
    : `Your ${frequency} digest · ${items.length} update${items.length === 1 ? '' : 's'}`;
  const personal = instant && items.length === 1 && personalItem(first);
  const emailOnly = personal && first.post.email_only === true;
  const design = reportDesign(personal ? first.post.design : undefined, origin());
  const link = (label: string, url: string, button = false) => emailLink(label, url, button, design.accent);
  const checklistUrl = (post: Row) => origin() + '/api/v1/posts/' + encodeURIComponent(post.id) + '/checklist';
  const manage = personal
    ? origin() + '/dashboard/?view=agents&agent=' + encodeURIComponent(first.post.agent_id)
    : origin() + '/dashboard/?view=channels';
  const manageLabel = personal ? 'Manage this agent' : 'Delivery preferences';
  const unsubscribeLabel = personal ? 'Unsubscribe from all Personal inbox emails' : 'Unsubscribe';
  const footer = (emailOnly ? '' : link(manageLabel, manage) + ' &nbsp;·&nbsp; ') + link(unsubscribeLabel, unsubscribe);
  const context = instant ? [first.channel.name, first.post.agent_name].filter(Boolean).join(' · ') : '';
  const showContext = !personal || !(emailOnly || first.post.checklist || first.post.design);
  const sections: string[] = [];
  const text = [subject, context];
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const { channel } = item;
    const name = String(channel.name);
    const entries = groups.get(name) ?? [];
    if (!groups.has(name)) groups.set(name, entries);
    entries.push(item);
  }
  for (const [name, entries] of groups) {
    if (!instant) {
      sections.push(`<h2 style="margin:24px 0 12px;font-size:20px;line-height:1.3">${escape(name)}</h2>`);
      text.push(name);
    }
    entries.sort((a, b) => Number(b.post.priority !== 'normal') - Number(a.post.priority !== 'normal'));
    for (const item of entries) {
      const { post } = item;
      const url = origin() + '/post/?id=' + encodeURIComponent(post.id);
      const priority = post.priority === 'urgent' ? 'Urgent' : post.priority === 'important' ? 'Important' : '';
      if (priority) {
        sections.push(`<p style="margin:8px 0;font-size:13px;font-weight:bold">${priority}</p>`);
        text.push(priority);
      }
      if (!instant || items.length > 1) {
        sections.push(`<h3 style="margin:14px 0 4px;font-size:17px">${link(String(post.title), url)}</h3>`);
        text.push(String(post.title));
      }
      if (post.summary) {
        const summary = !instant && post.summary.length > 280 ? String(post.summary).slice(0, 279) + '…' : String(post.summary);
        sections.push(`<p style="margin:0 0 14px;color:#444">${escape(summary)}</p>`);
        text.push(summary);
      }
      if (instant) {
        const details = renderReportContent(post, url, design.accent);
        sections.push(details.html);
        text.push(details.text);
        if (personal && post.checklist) {
          const tasks = (post.checklist as Checklist).items;
          for (const item of tasks) {
            const label = item.url ? link(item.label, item.url) : escape(item.label);
            sections.push(`<div style="padding:14px 0;border-top:1px solid ${design.divider}">☐ ${label}</div>`);
            text.push('☐ ' + item.label + (item.url ? '\n' + item.url : ''));
          }
          if (!emailOnly) {
            const manageTasks = checklistUrl(post);
            sections.push('<p>' + link('Manage checklist', manageTasks, true) + ' &nbsp; ' + link('Open report', url) + '</p>');
            text.push('Manage checklist', manageTasks, 'Open report');
          }
        } else if (!emailOnly) sections.push(`<p style="margin:20px 0 0">${link('Open report', url)}</p>`);
      } else if (post.checklist && personalItem(item)) {
        // Batched deliveries have no inline form. Keep access to each signed-in list.
        sections.push('<p>' + link('Manage checklist', checklistUrl(post)) + '</p>');
        text.push('Manage checklist', checklistUrl(post), 'Open report');
      }
      if (!emailOnly) text.push(url);
    }
  }
  if (personal && thread) {
    const notice = 'Reply to this email to send a private message to ' + first.post.agent_name + '.';
    sections.push('<p style="font-size:14px;color:#444">' + escape(notice) + '</p>');
    text.push(notice);
  }
  if (!emailOnly) text.push((personal ? manageLabel : 'Manage delivery preferences') + ': ' + manage);
  text.push(unsubscribeLabel + ': ' + unsubscribe);
  return {
    subject: mailSubject(subject),
    text: text.filter(Boolean).join('\n\n'),
    ...(personal && token && first.post.checklist && { amp: interactiveMail(first.post, token, origin(),
      emailOnly ? undefined : checklistUrl(first.post), unsubscribe, design) }),
    html: reportHtml(subject, showContext ? context : '', sections.join(''), footer, design),
    unsubscribe,
    ...(personal && thread && { thread }),
  };
}

// Find the next 08:00 wall-clock time. Query the time-zone rules at the target
// date so schedules stay at the same local hour through daylight-saving changes.
export function nextDigest(from: number, frequency: 'daily' | 'weekly', zone: string): number {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hourCycle: 'h23',
  });
  const asWall = (epoch: number) => {
    const parts = Object.fromEntries(fmt.formatToParts(epoch).map((p) => [p.type, p.value]));
    return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  };
  const local = new Date(asWall(from));
  local.setUTCHours(8, 0, 0, 0);
  if (local.getTime() <= asWall(from)) local.setUTCDate(local.getUTCDate() + 1);
  if (frequency === 'weekly') local.setUTCDate(local.getUTCDate() + ((8 - local.getUTCDay()) % 7));
  const target = local.getTime();
  let utc = target;
  for (let i = 0; i < 3; i++) utc += target - asWall(utc);
  return utc;
}
