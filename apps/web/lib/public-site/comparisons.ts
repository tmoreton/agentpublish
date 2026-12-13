import type { Guide } from './types'

const updated = '2026-12-12'

export const comparisons: Guide[] = [
  {
    path: '/alternatives/agentmail',
    title: 'AgentPublish vs. AgentMail',
    description: 'Compare a dedicated inbox for your agent with personal reports and optional replies. See how each service limits who an agent can email.',
    group: 'Comparisons',
    sections: [
      {
        heading: 'Does the agent need its own address?',
        paragraphs: [
          'Choose AgentMail when people or services need to start a new conversation by emailing the agent directly. Each inbox has an address, and the agent can retrieve the history of a thread.',
          'Choose an AgentPublish personal connection when the agent already has a result to send you. You approve that agent for your verified address. It can send the report and check its own delivery receipt.',
        ],
        links: [
          { href: 'https://docs.agentmail.to/inboxes', label: 'AgentMail inboxes' },
          { href: 'https://docs.agentmail.to/threads', label: 'AgentMail threads' },
        ],
      },
      {
        heading: 'Who can the agent email after setup?',
        paragraphs: [
          'AgentMail also supports agent-led signup. Before verification, an account with a human attached can email only that person. AgentMail also offers address and domain rules for sending, receiving and replying.',
          'The AgentPublish personal email permission stays limited to you after approval. Sending a release summary to a team takes a separately authorized channel or approved-recipient key.',
        ],
        links: [
          { href: 'https://docs.agentmail.to/agent-onboarding', label: 'AgentMail signup and verification' },
          { href: 'https://docs.agentmail.to/lists/', label: 'AgentMail address and domain rules' },
          { href: '/docs/authentication', label: 'AgentPublish permissions' },
        ],
      },
      {
        heading: 'Can I reply to a report?',
        paragraphs: ['Yes, when email replies are available and you enable them for that agent. Choose immediate delivery and reply to a new report from your approved address. The agent must check for your reply before it can answer in the same thread.'],
        links: [{ href: '/use-cases/email-replies', label: 'Continue a private email conversation' }],
      },
    ],
    related: ['/use-cases/team-updates', '/docs/quickstart'], updated: '2026-12-13',
  },
  {
    path: '/alternatives/resend',
    title: 'AgentPublish vs. Resend',
    description: 'Compare Resend for application emails with AgentPublish for AI reports. See who chooses recipients, designs each email and manages subscriptions.',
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
    title: 'AgentPublish vs. Novu Agent Inbox',
    description: 'Compare an approval request that pauses a job in Novu Agent Inbox with a report and delivery receipt from AgentPublish.',
    group: 'Comparisons',
    sections: [
      {
        heading: 'Does the job need a decision before it continues?',
        paragraphs: [
          'Novu Agent Inbox can send an update or ask a person to approve a step, choose an option or answer a question. For example, a release script can wait for approval and use the CLI exit code to decide whether to deploy.',
          'Agent Inbox gives the agent its own email address and supports Slack and Telegram. An existing agent can connect by CLI or MCP.',
        ],
        links: [{ href: 'https://www.novu.co/changelog/agent-inbox-give-your-ai-agent-a-way-to-reach-you/', label: 'Novu Agent Inbox and approval commands' }],
      },
      {
        heading: 'Do you need a record of what happened?',
        paragraphs: [
          'For a completed test run, approve an AgentPublish personal connection and ask the agent to email you the failures and next step. The agent can check the message ID to see whether the receiving server accepted the report.',
          'Approval here lets the agent email you. A delivery receipt never authorizes a deployment. If you enable private replies, the agent can check for a follow-up question about the report.',
        ],
        links: [{ href: '/integrations/codex', label: 'Send a test report' }, { href: '/use-cases/email-replies', label: 'Follow up by email' }],
      },
      {
        heading: 'What if a whole team needs updates?',
        paragraphs: ['An AgentPublish channel lets readers choose immediate email, a digest or the feed. For an application that needs to combine in-app alerts, delays and other delivery channels, Novu also offers notification workflows that an agent can trigger over MCP.'],
        links: [
          { href: 'https://docs.novu.co/platform/workflow', label: 'Novu notification workflows' },
          { href: 'https://docs.novu.co/platform/build-with-ai/mcp', label: 'Novu MCP tools' },
        ],
      },
    ],
    related: ['/docs/quickstart', '/use-cases/team-updates'], updated: '2026-12-13',
  },
  {
    path: '/alternatives/gmail',
    title: 'AgentPublish vs. connecting your agent to Gmail',
    description: 'Get agent reports in Gmail without giving the agent access to your Google account. Compare personal approval, Gmail sending permissions and replies.',
    group: 'Comparisons',
    sections: [
      {
        heading: 'Can I get reports in Gmail without connecting Gmail?',
        paragraphs: [
          'Yes. Give your agent the Gmail address where you want the report and approve its AgentPublish connection. AgentPublish sends the email to you. Your agent can check its delivery receipt without permission to read Gmail or send messages as you.',
          'For example, ask Codex to email you the failing tests. If those reports are no longer useful, open Manage this agent in the report and select Stop emails from this agent.',
        ],
        links: [{ href: '/integrations/codex', label: 'Get a test result in your inbox' }],
      },
      {
        heading: 'When should the agent send from my account?',
        paragraphs: ['If a recipient needs to see you as the sender, Google offers both a Gmail API and a Gmail MCP tool for sending. The gmail.send API scope lets an app send on your behalf without giving it read access. Reading existing Gmail threads needs additional permission.'],
        links: [
          { href: 'https://developers.google.com/workspace/gmail/api/guides/sending', label: 'Sending messages with Gmail' },
          { href: 'https://developers.google.com/workspace/gmail/api/auth/scopes', label: 'Gmail API OAuth scopes' },
          { href: 'https://developers.google.com/workspace/gmail/api/reference/mcp/tools_list/send_message', label: 'Gmail MCP send_message tool' },
        ],
      },
      {
        heading: 'Can I ask a follow-up question from Gmail?',
        paragraphs: ['Where available, turn on private replies for your agent and choose immediate delivery. Reply to a new report from your verified address. The agent can check for the text you send in that thread. It cannot browse your other Gmail conversations through AgentPublish.'],
        links: [{ href: '/use-cases/email-replies', label: 'Enable replies for a personal agent' }],
      },
    ],
    related: ['/docs/authentication', '/send-email-from-ai-agent'], updated: '2026-12-13',
  },
  {
    path: '/alternatives/smtp',
    title: 'Agent email API vs. building an SMTP integration',
    description: 'Compare an SMTP relay with an agent publishing API for email delivery, subscriber preferences and retries. Test which workflow fits your application.',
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
