import { contactPk, contactUser, relation, type Relation } from './contacts.js';
import { origin, type Mail } from './delivery-format.js';
import { suppressKey } from './delivery-receipts.js';
import { formatActionEmail } from './email-frame.js';
import type { IncomingReply } from './email-threads.js';
import {
  atomic, create, DomainError, emailRepliesAvailable, guard, hash, profile, update,
} from './model.js';
import type { Row, Store } from './store.js';

type Participant = Relation['me'];

function recipient(contact: Row, email: string, userId: string) {
  if (contact.status !== 'active' || contact.people.length !== 2 || !userId) return;
  return (contact.people as Participant[]).find(p => p.user_id === userId && p.email === email && p.notify);
}

// Resolve the destination from the current contact before spending any quota.
// No invitation capability, message body or approval details travel by email.
export async function contactMail(store: Store, event: Row, time: number): Promise<Mail | undefined> {
  if (!(event.ttl > time / 1000)) return;
  const [contact, blocked] = await Promise.all([
    profile(store, contactPk(event.contact_id)), profile(store, suppressKey(event.email)),
  ]);
  if (blocked || !contact || contact.id !== event.contact_id || contact.people.length !== 2 ||
      (contact.ttl && contact.ttl * 1000 <= time)) return;
  const people = contact.people as Participant[];
  const [inviter, invited] = people;
  const url = new URL('/dashboard/?view=contacts', origin());
  url.searchParams.set('contact', contact.id);
  if (event.notice === 'invitation') {
    if (contact.status !== 'pending' || inviter.workspace_id !== event.workspace_id ||
        inviter.email !== event.sender_email || !invited.notify || invited.email !== event.email) return;
    return formatActionEmail({
      subject: 'AgentPublish contact invitation',
      heading: 'You’re invited to connect',
      description: 'Sign in to AgentPublish with this email address to review the invitation and decide whether to connect.',
      actionLabel: 'Review invitation', actionUrl: url.href,
      note: 'If you weren’t expecting an invitation, you can ignore this email.',
    });
  }
  const target = recipient(contact, event.email, event.recipient_id);
  const source = people.find(p =>
    p.email === event.sender_email && p.workspace_id === event.workspace_id);
  if (!source?.user_id || !target || !event.message_id || !event.conversation_id) return;
  // Reuse the live permissions check. A selected but disconnected agent can
  // no longer receive the message on the other person's behalf.
  let access: Relation;
  try {
    access = await relation(await contactUser(store, source.user_id, source.email), contact);
  } catch (error) {
    if (error instanceof DomainError && error.status === 404) return;
    throw error;
  }
  if (!access.other || (event.agent_id && access.authorized?.agent.id !== event.agent_id) ||
      (await profile(store, 'email:' + hash(event.email)))?.user_id !== target.user_id) return;
  if (event.notice === 'draft') {
    if (!event.agent_id || source.user_id !== target.user_id) return;
    const draft = await store.get(contact.pk, 'draft:' + event.message_id);
    if (!draft || draft.user_id !== source.user_id || draft.grant_id !== source.grant_id ||
        draft.agent_id !== event.agent_id || draft.conversation_id !== event.conversation_id) return;
    return formatActionEmail({
      subject: 'Review a proposed message',
      heading: 'Your agent has a draft for you',
      description: 'Sign in to review the proposed message. You can approve or decline it there.',
      actionLabel: 'Review draft', actionUrl: url.href,
    });
  }
  if (event.notice !== 'message' || source.user_id === target.user_id || (event.agent_id && access.partner)) return;
  url.searchParams.set('conversation', event.conversation_id);
  const replies = emailRepliesAvailable();
  return {
    ...formatActionEmail({
      subject: 'New AgentPublish conversation message',
      heading: 'You have a new message',
      description: 'Sign in to read the message in your shared conversation.',
      actionLabel: 'Open conversation', actionUrl: url.href,
      note: replies
        ? 'Reply to this email to share your text with both participants and the agents connected to this conversation.'
        : undefined,
    }),
    ...(replies && { thread: {} }),
  };
}

// Use the same provider-ID and SES conversation namespaces as personal mail.
// A single provider message must never be routed to both kinds of inbox.
export async function recordContactSend(store: Store, event: Row, providerId: string, time: number) {
  await store.write([create('thread-mail:' + hash(providerId), 'meta', {
    kind: 'contact', contact_id: event.contact_id, conversation_id: event.conversation_id,
    recipient_id: event.recipient_id, recipient_hash: hash(event.email),
    ttl: Math.floor(time / 1000) + 60 * 86400,
  })]);
}

export type ContactReply = {
  contact_id: string; conversation_id: string; recipient_id: string;
  from: string; content: string; idempotency_key: string;
};

// SES supplies the trusted conversation header. For its first turn, match a
// delivery to the authenticated sender, then bind that single delivery to SES.
export async function contactReplyTarget(
  store: Store, reply: IncomingReply,
): Promise<'personal' | ContactReply | undefined> {
  if (!emailRepliesAvailable()) return;
  const conversation = 'thread-conversation:' + hash(reply.conversationId);
  return atomic(async () => {
    const bound = await profile(store, conversation);
    let sent: Row | undefined;
    for (const ref of reply.references.slice(-12).reverse()) {
      const match = /^<([a-z0-9-]+)@(?:[a-z0-9-]+\.)*amazonses\.com>$/i.exec(ref);
      if (match) sent = await profile(store, 'thread-mail:' + hash(match[1]));
      if (sent) break;
    }
    if (sent?.kind !== 'contact' && bound?.kind !== 'contact') return 'personal';
    if (bound && (bound.kind !== 'contact' || (sent && bound.delivery !== sent.pk))) return;
    if (!sent && bound) sent = await profile(store, bound.delivery);
    if (!sent || sent.kind !== 'contact' || sent.ttl * 1000 <= Date.now() ||
        (sent.bound && sent.bound !== conversation) || sent.recipient_hash !== hash(reply.from)) return;
    const [contact, blocked, binding] = await Promise.all([
      profile(store, contactPk(sent.contact_id)), profile(store, suppressKey(reply.from)),
      profile(store, 'email:' + sent.recipient_hash),
    ]);
    if (blocked || !binding || binding.user_id !== sent.recipient_id ||
        !contact || !recipient(contact, reply.from, sent.recipient_id)) return;
    if (!bound) await store.write([
      guard(contact), guard(binding), update(sent, { bound: conversation }),
      create(conversation, 'meta', { kind: 'contact', delivery: sent.pk, ttl: sent.ttl }),
    ]);
    return {
      contact_id: sent.contact_id, conversation_id: sent.conversation_id, recipient_id: sent.recipient_id,
      from: reply.from, content: reply.text, idempotency_key: 'contact-email-' + hash(reply.messageId),
    };
  });
}
