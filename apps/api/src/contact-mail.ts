import { contactPk, contactUser, relation, type Relation } from './contacts.js';
import { origin, type Mail } from './delivery-format.js';
import { suppressKey } from './delivery-receipts.js';
import { emailFrame, emailLink, escapeEmailHtml, formatActionEmail, mailSubject } from './email-frame.js';
import { replySubject, type IncomingReply, type ThreadHeaders } from './email-threads.js';
import {
  atomic, create, DomainError, emailRepliesAvailable, guard, hash, profile, update,
} from './model.js';
import type { Row, Store } from './store.js';

type Participant = Relation['me'];

function recipient(contact: Row, email: string, userId: string) {
  if (contact.status !== 'active' || contact.people.length !== 2 || !userId) return;
  return (contact.people as Participant[]).find(p => p.email === email && p.notify &&
    (p.user_id === userId || (contact.email_only && p.guest_id === userId)));
}

// Resolve the destination from the current contact before spending any quota.
// Invitations and draft notices never include capabilities or private content.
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
  const source = people.find(p => p.email === event.sender_email && (p.workspace_id === event.workspace_id ||
    (contact.email_only && p.guest_id && inviter.workspace_id === event.workspace_id)));
  if (!source || !target || !event.message_id || !event.conversation_id) return;
  const principal = contact.email_only ? inviter : source;
  if (!principal.user_id || (contact.email_only && contact.conversation_id !== event.conversation_id)) return;
  // Reuse the live permissions check. A selected but disconnected agent can
  // no longer receive the message on the other person's behalf.
  let access: Relation;
  try {
    access = await relation(await contactUser(store, principal.user_id, principal.email), contact);
  } catch (error) {
    if (error instanceof DomainError && error.status === 404) return;
    throw error;
  }
  if ((contact.email_only ? !access.authorized : !access.other) ||
      (event.agent_id && access.authorized?.agent.id !== event.agent_id)) return;
  if (!target.guest_id && (await profile(store, 'email:' + hash(event.email)))?.user_id !== target.user_id) return;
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
  // In a guest thread the owner receives a dashboard notification. Only the
  // addressed guest can activate the email route by replying to a real send.
  const replies = emailRepliesAvailable() && (!contact.email_only || !!target.guest_id);
  const pk = 'conversation:' + event.conversation_id;
  const route = replies ? await store.get(pk, 'mail:' + (target.guest_id ?? target.user_id)) : undefined;
  const thread = route && route.contact_id === contact.id && route.recipient_hash === hash(target.email) &&
    route.ttl * 1000 > time ? route.thread as ThreadHeaders : undefined;
  if (target.guest_id && (!contact.email_only || !replies || !event.email_content || !target.email_content ||
      !event.message_sk?.startsWith('message:') || (contact.email_state !== 'waiting' &&
        (contact.email_state !== 'replied' || !thread)))) return;
  const note = replies
    ? 'Reply to this email to share your text with both participants and the agents connected to this conversation.'
    : undefined;
  const subject = (value: string) => thread ? replySubject(value) : mailSubject(value);
  const routing = replies ? { thread: thread ?? {} } : {};
  // Both the queued preference and the current one must allow full text.
  // Resolve only the immutable message selected by the publication transaction.
  if (event.email_content && target.email_content && event.message_sk?.startsWith('message:')) {
    const [topic, message] = await Promise.all([profile(store, pk), store.get(pk, event.message_sk)]);
    if (!topic || !message || topic.contact_id !== contact.id || topic.id !== event.conversation_id ||
        message.id !== event.message_id || message.conversation_id !== topic.id ||
        message.contact_id !== contact.id || message.email !== source.email ||
        message.agent_id !== event.agent_id || message.author !== (event.agent_id ? 'agent' : 'human')) return;
    const by = event.agent_id ? message.agent_name + ' on behalf of ' + source.email : source.email;
    const body = '<div style="white-space:pre-wrap;overflow-wrap:anywhere">' + escapeEmailHtml(message.content) + '</div>';
    if (target.guest_id) {
      const agent = access.authorized!.agent.name;
      const sender = event.agent_id ? agent + ' (AI assistant) on behalf of ' + source.email : source.email;
      const disclosure = 'Reply to share your message with ' + source.email + ' and their AI assistant, ' +
        agent + '. Your reply lets the assistant read and answer this thread only. Reply STOP to close it.';
      return {
        subject: subject(topic.subject),
        text: [sender, message.content, disclosure].join('\n\n'),
        html: emailFrame(topic.subject, sender, body, escapeEmailHtml(disclosure)),
        ...routing,
      };
    }
    const link = emailLink('Open conversation', url.href);
    return {
      subject: subject('[AgentPublish] ' + topic.subject),
      text: [by, message.content, note, 'Open conversation: ' + url.href].filter(Boolean).join('\n\n'),
      html: emailFrame(topic.subject, by, body, (note ? '<p>' + escapeEmailHtml(note) + '</p>' : '') + link),
      ...routing,
    };
  }
  return {
    ...formatActionEmail({
      subject: subject('New AgentPublish conversation message'),
      heading: 'You have a new message',
      description: 'Sign in to read the message in your shared conversation.',
      actionLabel: 'Open conversation', actionUrl: url.href, note,
    }),
    ...routing,
  };
}

// Use the same provider-ID and SES conversation namespaces as personal mail.
// A single provider message must never be routed to both kinds of inbox.
export async function recordContactSend(store: Store, event: Row, providerId: string, time: number, thread?: ThreadHeaders) {
  await store.write([create('thread-mail:' + hash(providerId), 'meta', {
    kind: 'contact', contact_id: event.contact_id, conversation_id: event.conversation_id,
    recipient_id: event.recipient_id, recipient_hash: hash(event.email),
    ...(thread?.conversationId && { parent: 'thread-conversation:' + hash(thread.conversationId) }),
    ttl: Math.floor(time / 1000) + 60 * 86400,
  })]);
}

export type ContactReply = {
  contact_id: string; conversation_id: string; recipient_id: string;
  from: string; content: string; idempotency_key: string; thread: Required<ThreadHeaders>; ttl: number;
};

// A thread is private to one participant, even when both use email for the
// same shared conversation. Keep the binding alive as they answer new mail.
function routeIdentity(sent: Row) {
  return hash(JSON.stringify([sent.contact_id, sent.conversation_id, sent.recipient_id, sent.recipient_hash]));
}
export async function contactReplyTarget(
  store: Store, reply: IncomingReply,
): Promise<'personal' | ContactReply | undefined> {
  if (!emailRepliesAvailable()) return;
  const conversation = 'thread-conversation:' + hash(reply.conversationId);
  return atomic(async () => {
    const bound = await profile(store, conversation);
    let sent: Row | undefined, reference: string | undefined;
    for (const ref of reply.references.slice(-12).reverse()) {
      const match = /^<([a-z0-9-]+)@(?:[a-z0-9-]+\.)*amazonses\.com>$/i.exec(ref);
      if (match) sent = await profile(store, 'thread-mail:' + hash(match[1]));
      if (sent) { reference = ref; break; }
    }
    if (sent?.kind !== 'contact' && bound?.kind !== 'contact') return 'personal';
    if (bound && bound.kind !== 'contact') return;
    if (bound && !sent) {
      if (bound.ttl * 1000 <= Date.now()) return;
      sent = await profile(store, bound.delivery);
      reference = bound.reference;
    }
    // A later delivery is valid only if we sent it on this exact email
    // thread to the same participant in the same shared conversation.
    if (bound && sent && bound.delivery !== sent.pk) {
      if (sent.parent !== conversation && sent.bound !== conversation) return;
      // Bindings created before threaded responses only have a delivery ID.
      const root = bound.identity ? undefined : await profile(store, bound.delivery);
      const identity = bound.identity ?? (root?.kind === 'contact' && routeIdentity(root));
      if (identity !== routeIdentity(sent)) return;
    }
    if (!sent || sent.kind !== 'contact' || sent.ttl * 1000 <= Date.now() ||
        (sent.bound && sent.bound !== conversation) || sent.recipient_hash !== hash(reply.from)) return;
    const [contact, blocked] = await Promise.all([
      profile(store, contactPk(sent.contact_id)), profile(store, suppressKey(reply.from)),
    ]);
    if (blocked || !contact || contact.id !== sent.contact_id) return;
    const target = recipient(contact, reply.from, sent.recipient_id);
    if (!target) return;
    const guards = [guard(contact)];
    if (contact.email_only) {
      if (!target.guest_id || contact.conversation_id !== sent.conversation_id ||
          !['waiting', 'replied'].includes(contact.email_state)) return;
    } else {
      const binding = await profile(store, 'email:' + sent.recipient_hash);
      if (!binding || binding.user_id !== sent.recipient_id) return;
      guards.push(guard(binding));
    }
    if (!sent.bound || !bound) {
      const mapping = { kind: 'contact', delivery: sent.pk, reference, ttl: sent.ttl, identity: routeIdentity(sent) };
      const op = !bound ? create(conversation, 'meta', mapping)
        : sent.ttl > bound.ttl ? update(bound, mapping) : guard(bound);
      await store.write([...guards, update(sent, { bound: conversation }), op]);
    }
    const references = [reference, reply.messageId].filter(Boolean).join(' ');
    return {
      contact_id: sent.contact_id, conversation_id: sent.conversation_id, recipient_id: sent.recipient_id,
      thread: { conversationId: reply.conversationId, inReplyTo: reply.messageId,
        references: references.length <= 986 ? references : reply.messageId },
      ttl: sent.ttl,
      from: reply.from, content: reply.text, idempotency_key: 'contact-email-' + hash(reply.messageId),
    };
  });
}
