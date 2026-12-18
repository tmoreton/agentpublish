import { rawChecklist } from './checklist-mail.js';
import { mailFrom } from './email-frame.js';
import type { Mail } from './delivery-format.js';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { SQSClient, SendMessageBatchCommand } from '@aws-sdk/client-sqs';
import type { DynamoDBRecord, SQSRecord, SNSEventRecord } from 'aws-lambda';
import { createStore, type Store } from './store.js';
import { Delivery, suppressKey, type Job } from './delivery.js';
import { digest, mark, type Status } from './delivery-receipts.js';
import { sendPush } from './delivery-push.js';

const ses = new SESv2Client({}),
  sqs = new SQSClient({});
let instance: Delivery;
export function mailRouting(mail: Mail) {
  const headers = mail.unsubscribe
    ? [
        { Name: 'List-Unsubscribe', Value: '<' + mail.unsubscribe + '>' },
        { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
      ]
    : [];
  const configuration = mail.thread ? process.env.SES_REPLIES_CONFIG_SET : process.env.SES_CONFIG_SET;
  if (mail.thread && !configuration) throw new Error('Missing reply configuration');
  if (mail.thread?.inReplyTo && mail.thread.references && mail.thread.conversationId) {
    headers.push(
      { Name: 'In-Reply-To', Value: mail.thread.inReplyTo },
      { Name: 'References', Value: mail.thread.references },
      { Name: 'X-SES-CONVERSATION-ID', Value: mail.thread.conversationId },
    );
  }
  return { headers, configuration };
}
export async function sendReport(email: string, mail: Mail, id: string, client = ses) {
  const from = process.env.SES_FROM;
  if (!from) throw new Error('SES sender unavailable');
  const senderName = process.env.SES_FROM_NAME;
  const { headers, configuration } = mailRouting(mail);
  const to = process.env.EMAIL_MODE === 'live' ? email : 'success@simulator.amazonses.com';
  const envelope = {
    FromEmailAddress: mailFrom(from, senderName),
    Destination: { ToAddresses: [to] },
    ConfigurationSetName: configuration,
    EmailTags: [{ Name: 'dispatch', Value: digest(id) }],
  };
  if (mail.amp) {
    const raw = rawChecklist(mail, from, to, headers, senderName);
    try {
      return await client.send(new SendEmailCommand({ ...envelope, Content: { Raw: { Data: raw } } }));
    } catch (error) {
      // Only a definite permission refusal is safe to retry as the same linked report.
      // Never retry a timeout or a general SES rejection in a different format.
      if (!(error instanceof Error) || error.name !== 'AccessDeniedException' ||
          !/ses:SendRawEmail\b/i.test(error.message)) throw error;
      console.warn('SES denied SendRawEmail. Using the static email.');
    }
  }
  return client.send(new SendEmailCommand({
    ...envelope,
    Content: {
      Simple: {
        Subject: { Charset: 'UTF-8', Data: mail.subject },
        Headers: headers,
        Body: {
          Text: { Charset: 'UTF-8', Data: mail.text },
          Html: mail.html ? { Charset: 'UTF-8', Data: mail.html } : undefined,
        },
      },
    },
  }));
}
function runtime() {
  if (instance) return instance;
  const store = createStore();
  return (instance = new Delivery(store, {
    now: Date.now,
    simulated: process.env.EMAIL_MODE !== 'live',
    async enqueue(jobs) {
      for (let start = 0; start < jobs.length; start += 10) {
        const entries = jobs
          .slice(start, start + 10)
          .map((job, i) => ({ Id: String(i), MessageBody: JSON.stringify(job) }));
        const response = await sqs.send(
          new SendMessageBatchCommand({ QueueUrl: process.env.QUEUE_URL, Entries: entries }),
        );
        if (response.Failed?.length) throw new Error('Partial queue failure');
      }
    },
    async mail(email, mail, id) {
      const sent = await sendReport(email, mail, id);
      return {
        status: process.env.EMAIL_MODE === 'live' ? 'submitted' : 'simulated',
        messageId: sent.MessageId,
      };
    },
    push: (user, post) => sendPush(store, user, post),
  }));
}
export async function suppressFeedback(
  store: Store,
  event: {
    mail?: { messageId?: string; tags?: Record<string, string[]> };
    eventType?: string;
    notificationType?: string;
    bounce?: { bounceType?: string; bouncedRecipients?: { emailAddress?: string }[] };
    complaint?: { complainedRecipients?: { emailAddress?: string }[] };
  },
) {
  const type = event.eventType ?? event.notificationType;
  const dispatch = event.mail?.tags?.dispatch?.[0],
    messageId = event.mail?.messageId;
  const correlation = dispatch
    ? await store.get('mail:' + dispatch, 'meta')
    : messageId
      ? await store.get('mail:' + digest(messageId), 'meta')
      : undefined;
  const status: Status | undefined =
    type === 'Complaint'
      ? 'suppressed'
      : type === 'Bounce'
        ? 'bounced'
        : type === 'Delivery'
          ? 'delivered'
          : type === 'Reject' || type === 'Rendering Failure'
            ? 'failed'
            : undefined;
  if (correlation && status && !correlation.simulated)
    await mark(store, correlation.refs, status, Date.now(), true);
  const affected =
    type === 'Complaint'
      ? event.complaint?.complainedRecipients
      : type === 'Bounce' && event.bounce?.bounceType === 'Permanent'
        ? event.bounce?.bouncedRecipients
        : [];
  for (const recipient of affected ?? []) {
    if (recipient.emailAddress)
      await store.write([
        {
          put: {
            pk: suppressKey(recipient.emailAddress),
            sk: 'meta',
            reason: type,
            created_at: new Date().toISOString(),
          },
        },
      ]);
  }
}
type RecordEvent = { Records?: Array<DynamoDBRecord | SQSRecord | SNSEventRecord>; source?: string };
export async function handler(event: RecordEvent) {
  const worker = runtime();
  if (event.source === 'agentfeed.timer') {
    await worker.dispatch();
    return;
  }
  const batchItemFailures: { itemIdentifier: string }[] = [];
  for (const record of event.Records ?? []) {
    if ('Sns' in record) {
      await suppressFeedback(worker.store, JSON.parse(record.Sns.Message));
      continue;
    }
    if ('body' in record) {
      try {
        await worker.run(JSON.parse(record.body) as Job);
      } catch {
        batchItemFailures.push({ itemIdentifier: record.messageId });
      }
    } else if (record.eventName === 'INSERT' && record.dynamodb?.Keys?.pk?.S === 'outbox') {
      try {
        await worker.io.enqueue([{ kind: 'outbox', id: record.dynamodb.Keys.sk!.S! }]);
      } catch {
        batchItemFailures.push({ itemIdentifier: record.dynamodb.SequenceNumber! });
      }
    }
  }
  // A partial failure response is still a successful Lambda invocation. The
  // source retains failed items until retry or redrive, and logs contain counts.
  if (batchItemFailures.length) console.warn('Delivery batch retry', { failed: batchItemFailures.length });
  return { batchItemFailures };
}
