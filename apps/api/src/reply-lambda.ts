import { Parser } from 'htmlparser2';
import PostalMime, { addressParser, type Header } from 'postal-mime';
import { z } from 'zod';
import { receiveReply, type IncomingReply } from './email-threads.js';
import { contactReplyTarget } from './contact-mail.js';
import { receiveContactReply } from './conversations.js';
import { createStore, type Store } from './store.js';

// Mail Manager's Reply action sends one message with raw MIME.
// Only the SES receipt supplies authentication verdicts.
const verdict = z.object({ status: z.string() }).optional();
function verdictLabel(result?: { status: string }) {
  if (!result) return 'absent';
  return ['PASS', 'FAIL', 'GRAY', 'DISABLED', 'PROCESSING_FAILED'].includes(result.status) ? result.status : 'other';
}
const message = z.object({
  mail: z.object({
    source: z.string().trim().min(1),
    commonHeaders: z.object({ from: z.array(z.string()).optional() }).optional(),
  }),
  receipt: z.object({
    action: z.object({
      type: z.literal('Reply'), engineType: z.literal('Lambda'), engineArn: z.string().min(1),
    }).optional(),
    recipients: z.array(z.string()).optional(),
    dmarcVerdict: verdict, dkimVerdict: verdict, spfVerdict: verdict,
    spamVerdict: verdict, virusVerdict: verdict,
  }),
  content: z.string().min(1),
});
const eventSchema = z.object({
  Records: z.tuple([z.object({ eventSource: z.literal('aws:ses'), ses: message })]),
});

function sender(value: string) {
  const addresses = addressParser(value);
  if (addresses.length !== 1) return;
  return z.email().max(254).safeParse(addresses[0].address?.toLowerCase()).data;
}

function authenticated({ mail, receipt }: z.infer<typeof message>, from: string) {
  const reported = mail.commonHeaders?.from;
  if (reported && (reported.length !== 1 || sender(reported[0]) !== from)) return false;
  // The authenticated Reply action can omit all three verdicts. SES skips
  // invocation for unauthenticated mail. Never use this fallback for partial
  // verdicts or a generic receiving event. Only Mail Manager may invoke this function.
  // https://docs.aws.amazon.com/ses/latest/dg/eb-rules-actions.html#eb-rules-actions-reply-engine-request
  if (!receipt.dmarcVerdict && !receipt.dkimVerdict && !receipt.spfVerdict)
    return Boolean(receipt.action && receipt.recipients?.length && reported);
  const dmarc = receipt.dmarcVerdict?.status;
  if (dmarc === 'PASS') return true;
  if (dmarc !== 'GRAY') return false;
  // GRAY includes domains without a DMARC policy. SES marks unmatched DKIM
  // domains GRAY. SPF alone authenticates the envelope, so require alignment.
  return receipt.dkimVerdict?.status === 'PASS' ||
    (receipt.spfVerdict?.status === 'PASS' &&
      mail.source.toLowerCase().endsWith(from.slice(from.lastIndexOf('@'))));
}

function automatic({ key, value }: Header) {
  if (key === 'auto-submitted') return value.toLowerCase() !== 'no';
  if (key === 'precedence') return /^(bulk|list|junk)\b/i.test(value);
  if (key === 'return-path') return value === '<>';
  if (key === 'content-type') return /^multipart\/report\b/i.test(value);
  return ['list-id', 'list-unsubscribe', 'list-post', 'x-auto-response-suppress',
    'x-autoreply', 'x-autorespond', 'x-ses-auto-reply'].includes(key);
}

// Extract text without rendering HTML, resolving links or fetching resources.
function htmlText(html: string) {
  const block = /^(?:p|div|br|li|tr|td|h[1-6]|pre|hr)$/;
  const parts: string[] = [];
  let skip = 0;
  const parser = new Parser({
    onopentag(tag, attrs) {
      if (skip || ['head', 'style', 'script', 'noscript', 'template'].includes(tag) ||
          attrs.hidden !== undefined) {
        skip++;
        return;
      }
      if (tag === 'blockquote' || /^(?:x_)?divRplyFwdMsg$/i.test(attrs.id ?? '') ||
          /\b(?:gmail_quote|gmail_signature|yahoo_quoted|moz-cite-prefix|moz-signature)\b/i.test(attrs.class ?? '')) {
        parser.pause();
        return;
      }
      if (block.test(tag)) parts.push('\n');
    },
    onclosetag(tag) {
      if (skip) skip--;
      else if (block.test(tag)) parts.push('\n');
    },
    ontext(value) {
      if (!skip) parts.push(value.replace(/\s+/g, ' '));
    },
  });
  parser.end(html);
  return parts.join('').split('\n').map(line => line.trim()).filter(Boolean).join('\n');
}

// Top-posted replies only. Common clients wrap the attribution across lines.
const dividers = [
  /^[ \t]*>/m,
  /^[ \t]*On [^\n]{1,998}(?:\n[^\n]{1,998}){0,2} wrote:[ \t]*$/im,
  /^[ \t]*-{2,} *(?:Original Message|Forwarded message) *-{2,}/im,
  /^[ \t]*From:[^\n]*\nSent:/im,
  /^[ \t]*(?:_{5,}|--|Sent from my (?:iPhone|iPad))[ \t]*$/im,
];
function unquoted(body: string) {
  let text = body.replace(/\r\n?/g, '\n');
  for (const divider of dividers) {
    const end = text.search(divider);
    if (end >= 0) text = text.slice(0, end);
  }
  return text.trim();
}

// Only safe, bracketed message identifiers may flow back into outbound headers.
const rfcId = /^<[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+>$/;
const validId = (id: string) => id.length <= 512 && rfcId.test(id);

// Only fixed reasons and schema paths reach logs. Never log MIME, headers,
// tokens, addresses, event values or validation error messages.
export async function parseReply(event: unknown, ignore: (reason: string) => undefined = () => undefined): Promise<IncomingReply | undefined> {
  const parsed = eventSchema.safeParse(event);
  if (!parsed.success) return ignore('event_shape:' + parsed.error.issues.map(issue =>
    issue.path.slice(2).join('.') + '/' + issue.code).slice(0, 5).join(','));
  const ses = parsed.data.Records[0].ses;
  if (ses.mail.source === '<>' || Buffer.byteLength(ses.content) > 4.5 * 1024 * 1024) return ignore('envelope_or_size');
  // Mail Manager can return indeterminate scans on a verified Reply action.
  // Keep definitive failures blocked. Only process text after the independent
  // sender, subscription and thread checks. Attachments never reach the agent.
  const { spamVerdict, virusVerdict, action } = ses.receipt;
  for (const [kind, result] of Object.entries({ spam: spamVerdict, virus: virusVerdict })) {
    if (!result || result.status === 'PASS') continue;
    if (action && ['GRAY', 'DISABLED'].includes(result.status)) continue;
    return ignore(kind + '_' + verdictLabel(result));
  }
  const mail = await PostalMime.parse(ses.content, {
    forceRfc822Attachments: true, maxHeadersSize: 128 * 1024, maxNestingDepth: 20, maxPartCount: 100,
  }).catch(() => undefined);
  if (!mail) return ignore('invalid_mime');
  if (mail.headers.some(automatic)) return ignore('automated_or_bulk');
  const single = (key: string) => {
    const fields = mail.headers.filter(h => h.key === key);
    return fields.length === 1 ? fields[0].value.trim() : '';
  };
  // SES replaces sender-supplied conversation headers. The stored mapping and
  // approved recipient still have to match before the reply can be persisted.
  const conversationId = single('x-ses-conversation-id');
  const messageId = single('message-id');
  if (!/^[A-Za-z0-9._:/+=-]{1,256}$/.test(conversationId)) return ignore(conversationId ? 'invalid_conversation' : 'missing_conversation');
  if (!validId(messageId)) return ignore('invalid_message_id');
  const from = sender(single('from'));
  if (!from) return ignore('invalid_sender');
  if (!authenticated(ses, from)) {
    if (!ses.mail.commonHeaders?.from) return ignore('missing_sender_metadata');
    if (!ses.receipt.action) return ignore('missing_action');
    if (!ses.receipt.recipients?.length) return ignore('missing_recipients');
    return ignore('authentication_' + [ses.receipt.dmarcVerdict, ses.receipt.dkimVerdict, ses.receipt.spfVerdict].map(verdictLabel).join('_'));
  }
  const text = unquoted(mail.text?.trim() || htmlText(mail.html ?? ''));
  if (!text || text.length > 8000) return ignore('empty_or_too_long');
  const ids = [single('references'), single('in-reply-to')].join(' ').match(/<[^<>\s]+>/g) ?? [];
  // In-Reply-To is the immediate parent and frequently repeats the last reference.
  const references = [...new Set(ids.reverse().filter(id => validId(id) && id !== messageId))].slice(0, 32).reverse();
  return { conversationId, messageId, from, text, references };
}

export async function routeReply(store: Store, reply: IncomingReply) {
  const target = await contactReplyTarget(store, reply);
  if (target === 'personal') return receiveReply(store, reply);
  if (target) return receiveContactReply(store, target);
}

let store: Store;
export async function handler(event: unknown) {
  let outcome = 'ignored';
  const reply = await parseReply(event, reason => { outcome = reason; return undefined; });
  // Let storage errors reach SES for retry. The agent answers asynchronously.
  if (reply) {
    const accepted = await routeReply(store ??= createStore(), reply);
    outcome = accepted ? 'accepted' : reply.references.length ? 'duplicate_or_unmatched' : 'no_references';
  }
  console.info('reply_event', outcome);
  return { disposition: 'NO_REPLY' };
}
