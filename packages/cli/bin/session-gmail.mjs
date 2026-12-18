// Only consume Gmail's full, decoded representation of one message. A search
// hit or thread can include mail sent by other people or by the agent itself.
export const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);

export function isSentMessage(message) {
  const labels = message?.label_ids;
  return validId(message?.id) && validId(message.thread_id) &&
    Array.isArray(labels) && labels.includes('SENT') &&
    !labels.some(label => ['DRAFT', 'SPAM', 'TRASH'].includes(label));
}

function singleAddress(value, expected) {
  if (!value || value.length > 998 || !expected) return false;
  // Accept a bare mailbox or one display name, never a list or group.
  const named = /^(?:"[^"<>]*"\s*|[^"@,;:<>]*)<([^<>\s]+)>$/.exec(value);
  return (named?.[1] ?? value).toLowerCase() === expected;
}

function readHeaders(headers, owner, address) {
  if (!Array.isArray(headers) || owner === address) return;
  const fields = new Map();
  for (const header of headers) {
    if (typeof header?.name !== 'string' || typeof header.value !== 'string') return;
    const name = header.name.trim().toLowerCase(), value = header.value.trim();
    if (/^(cc$|bcc$|resent-|list-|x-auto|x-ses-auto-reply$)/.test(name) ||
        (name === 'auto-submitted' && value.toLowerCase() !== 'no') ||
        (name === 'precedence' && /^(bulk|list|junk)\b/i.test(value)) ||
        (name === 'return-path' && value === '<>') ||
        (name === 'content-type' && /^multipart\/report\b/i.test(value))) return;
    if (!['from', 'sender', 'reply-to', 'to', 'subject', 'message-id'].includes(name)) continue;
    if (fields.has(name) || /[\r\n\0]/.test(header.value)) return;
    fields.set(name, value);
  }
  if (!singleAddress(fields.get('from'), owner) || !singleAddress(fields.get('to'), address)) return;
  for (const name of ['sender', 'reply-to']) {
    if (fields.has(name) && !singleAddress(fields.get(name), owner)) return;
  }
  const subject = fields.get('subject');
  if (subject && subject.length <= 998) return subject;
}

// HTML-only fallback for Gmail's simple formatting. Reject unfamiliar markup
// rather than forwarding hidden text, links, scripts or styles to the session.
function simpleHtml(html) {
  const stop = html.search(/<blockquote\b|<(?:div|span)\b[^>]*\bclass=["']gmail_(?:quote|signature|attr)\b/i);
  const text = (stop < 0 ? html : html.slice(0, stop))
    .replace(/<\/?(?:br|p|div|li)\b(?: dir="(?:ltr|rtl|auto)")?\s*\/?>/gi, '\n')
    .replace(/<\/?(?:b|strong|em|i|u|span|code|pre|ul|ol)>/gi, '');
  if (/[<>]/.test(text)) return;
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' };
  return text.replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/g, (_, key) => entities[key]);
}

function messageBody(part, depth = 0) {
  if (typeof part?.mime_type !== 'string' || depth > 8 || part.filename || part.body?.attachment_id) return;
  const headers = part.headers ?? [];
  if (!Array.isArray(headers)) return;
  for (const header of headers) {
    if (typeof header?.name !== 'string' || typeof header.value !== 'string') return;
    const name = header.name.trim().toLowerCase();
    if (name === 'content-disposition' && !/^inline\s*$/i.test(header.value.trim())) return;
    if (name === 'content-type' && /;\s*name\s*[*=]/i.test(header.value)) return;
  }
  const type = part.mime_type.toLowerCase();
  if (type === 'text/plain' || type === 'text/html') {
    const content = part.body?.content;
    if (typeof content === 'string' && content.length <= 128_000) return { type, content };
    return;
  }
  if (!['multipart/alternative', 'multipart/mixed', 'multipart/related'].includes(type) ||
      !Array.isArray(part.parts) || part.parts.length > 100) return;
  const bodies = part.parts.map(child => messageBody(child, depth + 1)).filter(Boolean);
  if (bodies.length === 1) return bodies[0];
  if (type === 'multipart/alternative' && bodies.length === 2 && bodies[0].type !== bodies[1].type)
    return bodies.find(body => body.type === 'text/plain');
}

function topPost(body) {
  if (!body || body.includes('\0')) return;
  const text = body.replace(/\r\n?/g, '\n').split(
    /^[ \t]*(?:>|On .{1,998}(?:\n.{1,998}){0,2} wrote:[ \t]*$|-{2,} *(?:Original Message|Forwarded message) *-{2,}|From:.*\nSent:|(?:_{5,}|--|Sent from my (?:iPhone|iPad))[ \t]*$)/im,
    1,
  )[0].trim();
  if (text && text.length <= 8000) return text;
}

export function readOwnerMessage(message, { owner, address, createdAt }) {
  if (!isSentMessage(message)) return;
  const { id, thread_id: threadId, internal_date: date, payload } = message;
  if (!(typeof date === 'string' && /^\d+$/.test(date)) && !Number.isSafeInteger(date)) return;
  const timestamp = Number(date);
  if (!Number.isSafeInteger(createdAt) || !Number.isSafeInteger(timestamp) ||
      timestamp < createdAt || timestamp > Date.now() + 60_000) return;
  const subject = readHeaders(payload?.headers, owner, address);
  if (!subject) return;
  const body = messageBody(payload);
  if (!body) return;
  const text = topPost(body.type === 'text/html' ? simpleHtml(body.content) : body.content);
  if (text) return { id, threadId, subject, text, timestamp };
}
