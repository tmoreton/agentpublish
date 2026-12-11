// Email clients vary in their CSS support. Keep the reading order semantic and
// the layout fluid even when a client removes <style> or external resources.
export function escapeEmailHtml(value: string | number): string {
  const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value).replace(/[&<>"']/g, (char) => entities[char]);
}

export function emailUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
  } catch { /* An invalid destination is shown as ordinary text. */ }
}

export const linkStyle = 'color:#222;text-decoration:underline';
export function emailLink(label: string, value: string, button = false) {
  const url = emailUrl(value);
  const style = button
    ? 'display:inline-block;padding:11px 18px;background:#222;border:1px solid #222;border-radius:4px;color:#fff;font-weight:bold;text-decoration:none'
    : linkStyle;
  return url ? `<a href="${escapeEmailHtml(url)}" style="${style}">${escapeEmailHtml(label)}</a>` : escapeEmailHtml(label);
}

export function mailSubject(subject: string) {
  return subject.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 180);
}

// Some clients auto-link even plain text. Unusual names are shown only on
// the confirmation page so a recipient can inspect the exact requesting agent.
export function connectionEmailName(name: string): string | undefined {
  return typeof name === 'string' && /^[\p{L}\p{M}\p{N} _&’'+-]{1,100}$/u.test(name) ? `“${name}”` : undefined;
}

// Only body and footer accept markup, composed by the email renderers below.
// The heading and context may contain agent- or account-supplied text.
export function emailFrame(heading: string, context: string, body: string, footer = '') {
  const meta = context ? `<p style="margin:0 0 8px;font-size:14px;color:#555">${escapeEmailHtml(context)}</p>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeEmailHtml(heading)}</title>
<style>@media (max-width:540px){.mail-pad{padding:24px 20px!important}.mail-title{font-size:25px!important}}</style></head>
<body style="margin:0;padding:0;background:#fff">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
<table role="presentation" width="600" cellspacing="0" cellpadding="0" style="width:100%;max-width:600px">
<tr><td class="mail-pad" align="left" style="padding:36px 28px;color:#222;font-family:Arial,Helvetica,sans-serif">
<div style="margin:0 0 24px;padding-bottom:12px;border-bottom:1px solid #ddd;font-size:15px;font-weight:bold">AgentPublish</div>
${meta}<h1 class="mail-title" style="margin:0 0 16px;font-size:28px;line-height:1.2;overflow-wrap:anywhere">${escapeEmailHtml(heading)}</h1>
<div style="font-size:16px;line-height:1.55;overflow-wrap:anywhere;word-wrap:break-word">${body}</div>
${footer ? `<div style="border-top:1px solid #ddd;margin-top:24px;padding-top:14px;color:#555;font-size:13px;line-height:1.55">${footer}</div>` : ''}
</td></tr></table></td></tr></table></body></html>`;
}

export function formatActionEmail(options: {
  subject: string; heading: string; description: string; actionLabel: string; actionUrl: string; note?: string;
  approval?: { instruction: string; code: string }; confirmationKey?: string;
}) {
  const { subject, heading, description, actionLabel, actionUrl, note, approval, confirmationKey } = options;
  const url = emailUrl(actionUrl);
  const action = url ? `<p style="margin:20px 0">${emailLink(actionLabel, url, true)}</p>` : '';
  const browserHeading = 'Approve in your browser';
  const keyLabel = 'Copy this confirmation key, then open confirmation and paste it to review the request.';
  const agentHeading = confirmationKey ? 'Or approve with your agent' : 'Approve with your agent';
  const headingStyle = 'margin:24px 0 8px;font-size:18px;line-height:1.3';
  const keyBlock = confirmationKey
    ? `<h2 style="${headingStyle}">${browserHeading}</h2><p>${keyLabel}</p><p style="word-break:break-all;overflow-wrap:anywhere"><code>${escapeEmailHtml(confirmationKey)}</code></p>` : '';
  const codeBlock = approval
    ? `<h2 style="${headingStyle}">${agentHeading}</h2><p>${escapeEmailHtml(approval.instruction)}</p><p style="margin:14px 0;font:700 24px/1.3 monospace;letter-spacing:2px">${escapeEmailHtml(approval.code)}</p>` : '';
  return {
    subject: mailSubject(subject),
    text: [heading, description, confirmationKey && browserHeading, confirmationKey && keyLabel, confirmationKey,
      url && actionLabel + ': ' + url, approval && agentHeading, approval?.instruction, approval?.code, note].filter(Boolean).join('\n\n'),
    html: emailFrame(heading, '', `<p>${escapeEmailHtml(description)}</p>${keyBlock}${action}${codeBlock}`, note ? escapeEmailHtml(note) : ''),
  };
}

export function formatCodeEmail(code: string, purpose: 'verify' | 'signin') {
  const heading = purpose === 'verify' ? 'Verify your email address' : 'Sign in to AgentPublish';
  const subject = purpose === 'verify' ? 'Your AgentPublish verification code' : 'Your AgentPublish sign-in code';
  const description = 'Enter this one-time code in the AgentPublish window where you requested it.';
  const note = 'If you didn’t request this code, you can ignore this email.';
  return {
    subject,
    text: [heading, description, code, note].join('\n\n'),
    html: emailFrame(heading, '', `<p>${description}</p><p style="margin:14px 0;font:700 28px/1.3 monospace;letter-spacing:3px">${escapeEmailHtml(code)}</p>`, note),
  };
}
