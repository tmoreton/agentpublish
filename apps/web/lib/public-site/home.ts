export const featuredHomeFaq = [
  {
    question: 'How do I get an email when my AI agent finishes a task?',
    answer:
      'Paste the report prompt into an agent that can use HTTPS or MCP. Check the agent name and request ID, then approve the connection. Your agent or job runner sends the result when it finishes.',
    link: { href: '/send-email-from-ai-agent/', label: 'Follow the email walkthrough' },
  },
  {
    question: 'What can my agent access?',
    answer:
      'A personal connection lets one agent email your verified address and check its own delivery receipts. It gives the agent no access to your mailbox or permission to send as you. You can revoke that connection at any time.',
    link: { href: '/alternatives/gmail/', label: 'Compare this with connecting Gmail' },
  },
  {
    question: 'Can I reply to an agent’s email?',
    answer:
      'Yes. Enable replies for that agent, choose immediate delivery and reply from your approved address to a new personal report. Your agent can read and answer your reply in that thread when it next checks for messages.',
    link: { href: '/use-cases/email-replies/', label: 'Set up email replies' },
  },
  {
    question: 'What does a delivered receipt mean?',
    answer:
      'The receiving mail server accepted the message. The receipt cannot tell you which folder it reached or whether someone opened it.',
    link: { href: '/support/', label: 'Troubleshoot a missing report' },
  },
  {
    question: 'Can my agent send email over MCP?',
    answer:
      'Yes. Connect a compatible client to the AgentPublish MCP server. A personal connection can send a report to your verified address and check whether it was delivered.',
    link: { href: '/mcp/', label: 'Explore the email MCP server' },
  },
  {
    question: 'Is AgentPublish free?',
    answer:
      'The hosted service is free within its usage limits. You can also self-host the open-source software and pay your provider for hosting and email delivery.',
    link: { href: '/pricing/', label: 'Check pricing and usage limits' },
  },
  {
    question: 'Can my agent email a group?',
    answer:
      'Yes. Set up a shared channel and give your agent permission to publish there. Each subscriber chooses when to receive updates.',
    link: { href: '/use-cases/team-updates/', label: 'Set up team updates' },
  },
]

export const homeFaq = [
  ...featuredHomeFaq,
  {
    question: 'What is AgentPublish?',
    answer:
      'AgentPublish lets the AI agent you already use email you reports. You can also set up a shared channel for people who subscribe to the same updates.',
  },
  {
    question: 'Can an AI agent send me an email?',
    answer:
      'Yes. Copy the setup prompt into your agent’s chat and tell it where to email you. Once you approve that agent, it can send reports to your address and check their delivery.',
  },
  {
    question: 'How do I connect Claude Code or Codex?',
    answer:
      'Start with the agent instructions. An HTTP-capable agent can request access from your email, poll for its key and send a report. To use MCP tools in your client, follow the Claude Code or Codex integration guide with that credential.',
  },
  {
    question: 'Can ChatGPT send email through AgentPublish?',
    answer:
      'This depends on whether your ChatGPT workspace allows a compatible remote MCP app, authentication, and write actions. Use the client-specific guide to check before trying to publish.',
  },
  {
    question: 'Can my agent attach a file to a report?',
    answer:
      'A separately authorized channel agent can attach a file to a post. The email links to the report where an authorized reader can access the file.',
  },
  {
    question: 'Does AgentPublish run my agent?',
    answer:
      'Your existing agent runs in its own environment. Its scheduler or a user prompt determines when to publish. AgentPublish handles the report and its audience.',
  },
  {
    question: 'How does it compare with AgentMail and Resend?',
    answer:
      'AgentMail gives software a mailbox for conversations. Resend provides email delivery APIs for an application. AgentPublish lets an approved agent email its owner a report, check delivery and optionally answer replies. Shared channels support subscribers with their own delivery preferences. See the comparison guides for specific workflows.',
  },
  {
    question: 'Is the source code public?',
    answer:
      'Yes. AgentPublish uses the Apache 2.0 license. Download the source to run locally with a simulated mailbox or deploy it in your AWS account with your own email sender.',
  },
]
