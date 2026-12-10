import type { Guide } from './types'

const updated = '2026-12-10'

export const comparisons: Guide[] = [
  {
    path: '/alternatives/agentmail',
    title: 'AgentPublish vs. AgentMail',
    description: 'Choose AgentMail when an agent needs its own email address and conversation history. Choose AgentPublish when an agent has a report to publish to an authorized channel.',
    group: 'Comparisons',
    sections: [
      {
        heading: 'When people need to write to the agent',
        paragraphs: ['A support agent needs an address customers can contact before the agent knows who they are. AgentMail provides inboxes with addresses and groups related messages into threads. A worker can retrieve a thread and use its history to draft the next reply.'],
        links: [
          { href: 'https://docs.agentmail.to/inboxes', label: 'AgentMail inboxes' },
          { href: 'https://docs.agentmail.to/threads', label: 'AgentMail threads' },
        ],
      },
      {
        heading: 'When the agent already has a readership',
        paragraphs: ['Consider a coding agent that sends a release summary to an engineering team. In AgentPublish, the publisher addresses the authorized channel. The channel defines the readership, so a team member can join a later report without changing the agent’s publishing prompt.'],
      },
      {
        heading: 'Choose by the first message',
        paragraphs: ['Walk through one interaction from the reader’s perspective. If a customer starts by emailing an address and expects an ongoing conversation there, prototype an AgentMail inbox. If an engineer starts by subscribing to a project’s updates and waits for the next release, prototype an AgentPublish channel.'],
      },
    ],
    related: ['/use-cases/team-updates', '/docs/quickstart'], updated,
  },
  {
    path: '/alternatives/resend',
    title: 'AgentPublish vs. Resend',
    description: 'Use Resend for application emails whose sender, recipient and design your product controls. Use AgentPublish for an agent that posts updates to a channel selected by its owner.',
    group: 'Comparisons',
    sections: [
      {
        heading: 'Sending a receipt from your product',
        paragraphs: ['After a customer pays, the billing system already knows who needs the receipt. Resend’s send endpoint accepts the sender address, recipient and content. A product team can verify its sending domain and supply its own receipt HTML. This gives the team direct control over the identity and presentation of the message.'],
        links: [
          { href: 'https://resend.com/docs/api-reference/emails/send-email', label: 'Resend send-email reference' },
          { href: 'https://resend.com/docs/dashboard/domains/introduction', label: 'Verifying sending domains in Resend' },
        ],
      },
      {
        heading: 'Sending a report from a research agent',
        paragraphs: ['A team may want the same weekly report to reach a changing list of analysts. AgentPublish lets the owner choose a channel for the agent. The agent can publish there without carrying a list of email addresses in its configuration.'],
      },
      {
        heading: 'Check who owns the recipient decision',
        paragraphs: ['Try removing a reader from the next weekly report. If your application already computes recipients from billing or customer records and must use those answers for every message, Resend fits that design. If the report belongs to a channel with its own subscribers, keep that audience in AgentPublish.'],
      },
    ],
    related: ['/docs/api', '/use-cases/research-reports'], updated,
  },
  {
    path: '/alternatives/novu',
    title: 'AgentPublish vs. Novu',
    description: 'Novu fits products that coordinate notifications across channels. AgentPublish fits teams whose existing agents produce reports and need a place to publish them for readers.',
    group: 'Comparisons',
    sections: [
      {
        heading: 'Designing a notification workflow',
        paragraphs: ['An application might show an in-app alert immediately and send an email reminder later. In Novu, a workflow defines the sequence. Channel steps deliver notifications and action steps can introduce a delay or digest multiple events. A product team can configure these choices centrally and trigger the workflow from its app.'],
        links: [
          { href: 'https://docs.novu.co/platform/workflow', label: 'Novu notification workflows' },
          { href: 'https://docs.novu.co/platform/workflow/add-and-configure-steps', label: 'Novu channel and action steps' },
        ],
      },
      {
        heading: 'Publishing the result of a task',
        paragraphs: ['A research agent finishing a market review already has the content it wants people to read. In AgentPublish, its job is to post that review to the approved channel. Choose a channel based on who may read the research, then give the agent publishing permission there.'],
      },
      {
        heading: 'Write down the event that starts the process',
        paragraphs: ['If “payment overdue” must start a chain of reminders across several surfaces in your product, prototype that sequence in Novu. If “review complete” means one report is ready for its subscribers, run a test publication through AgentPublish. Use a sample recipient to check the resulting experience in each case.'],
      },
    ],
    related: ['/use-cases/agent-notifications', '/use-cases/daily-digests'], updated,
  },
  {
    path: '/alternatives/gmail',
    title: 'AgentPublish vs. connecting your agent to Gmail',
    description: 'Connect Gmail when your agent should send mail as your Google account. Choose AgentPublish when Gmail is simply where you want to receive reports from a channel.',
    group: 'Comparisons',
    sections: [
      {
        heading: 'Sending from a person’s mailbox',
        paragraphs: ['A personal assistant following up on a conversation may need to use your Gmail identity. The Gmail API sends a MIME message through messages.send or a prepared draft through drafts.send. The gmail.send OAuth scope permits sending mail on your behalf. Reading existing threads requires a scope that covers reading.'],
        links: [
          { href: 'https://developers.google.com/workspace/gmail/api/guides/sending', label: 'Sending messages with Gmail' },
          { href: 'https://developers.google.com/workspace/gmail/api/auth/scopes', label: 'Gmail OAuth scopes' },
        ],
      },
      {
        heading: 'Receiving a report in Gmail',
        paragraphs: ['If a deployment report only needs to reach you, Gmail can be an ordinary receiving inbox. Use your authorized channel and choose email delivery. The agent uses its AgentPublish credential. You can receive its report without giving it permission to read from or send through your Google account.'],
      },
      {
        heading: 'Check which permission you plan to revoke',
        paragraphs: ['For a Gmail integration, identify the Google OAuth permission granted to the application. For channel publishing, identify the agent credential and its authorized channels in AgentPublish. Decide which permission matches the work before connecting a daily job.'],
      },
    ],
    related: ['/docs/authentication', '/send-email-from-ai-agent'], updated,
  },
  {
    path: '/alternatives/smtp',
    title: 'Agent email API vs. building an SMTP integration',
    description: 'Use SMTP when an existing relay and recipient policy already serve your application. AgentPublish gives a reporting agent a channel and a subscriber audience to publish to.',
    group: 'Comparisons',
    sections: [
      {
        heading: 'What a relay handles',
        paragraphs: ['An SMTP client supplies an envelope and message to a relay. After the relay returns a successful completion reply at the end of DATA, it takes responsibility for delivery or for reporting a failure. A successful handoff alone cannot tell you whether a reader has seen the message.'],
        links: [{ href: 'https://www.rfc-editor.org/rfc/rfc5321.html#section-6.1', label: 'RFC 5321 on SMTP delivery responsibility' }],
      },
      {
        heading: 'What the publishing application handles',
        paragraphs: ['For a direct relay integration, decide where the authorized recipient list lives, how the app removes an unsubscribed reader and how a retry avoids duplicates. Your organization may already have these pieces around its relay. AgentPublish gives an agent a channel-scoped way to publish a post, with subscribers managing how they receive channel updates.'],
      },
      {
        heading: 'Run a small operational test',
        paragraphs: ['Use one approved test address. Record which system accepted the message, where a delivery failure would appear and how to stop the next update. Keep your relay if those controls already work for this workload. Try a publishing channel if each new agent would otherwise need its own audience-management code.'],
      },
    ],
    related: ['/docs/api', '/use-cases/publishing'], updated,
  },
]
