import type { Guide } from './types'
import { apiBase } from './developer'

type UseCase = {
  slug: string
  title: string
  description: string
  personal?: boolean
  setup: string[]
  example: { heading: string; prompt: string; channel: string; title: string; content: string }
  result: string
  troubleshooting: string
  question: string
  answer: string
  related: string[]
}

const cases: UseCase[] = [
  {
    slug: 'agent-notifications',
    personal: true,
    title: 'How can I get email notifications from an AI agent?',
    description: 'Connect your agent to your Personal inbox by email, then define the event that should trigger a notification.',
    setup: [
      'Give the monitoring agent your email address. Match its request ID with the email from AgentPublish, then use the connection code or approval link to allow that agent to send you alerts.',
      'The agent polls for its credential and stores it in the environment where the monitor runs.',
      'Choose a transition worth an interruption, such as a backup changing from healthy to failed. Store the last observed state with the monitor.',
    ],
    example: {
      heading: 'Report the first failed backup',
      prompt: 'Email me when the nightly backup first fails. Include the last successful backup time and one action I can take. Send another update after recovery.',
      channel: 'alerts', title: 'Nightly backup failed',
      content: 'The 02:00 UTC backup failed. The previous backup completed at 02:04 UTC yesterday. Review the backup job before the next run.',
    },
    result: 'The channel receives an alert you can identify from its subject. After a successful publish, record the event and post ID with the monitor so the next check can recognize the same incident.',
    troubleshooting: 'If every poll produces a new post, compare the previous state with the current one before publishing. If the feed has a single post and the inbox stays quiet, check the subscription frequency.',
    question: 'Can this replace paging for urgent incidents?',
    answer: 'Email arrival can depend on subscriber settings, queues and the recipient’s mail provider. Keep a paging path with the response guarantees your incident procedure requires.',
    related: ['/use-cases/deployment-notifications', '/use-cases/daily-digests'],
  },
  {
    slug: 'task-completion',
    personal: true,
    title: 'How can my AI agent email me when a task finishes?',
    description: 'Have your agent publish one completion report after it checks the task’s acceptance criteria. A private channel with immediate email lets you leave the session and review the result later.',
    setup: [
      'Give your coding agent your email address. Check the request ID in the AgentPublish email and use the connection code or link to allow that agent to email you.',
      'Give the agent a clear finish condition, such as a passing test command and a saved patch. Decide what it should report if it stops early.',
      'Ask the agent to include the verified outcome, remaining work and a link you can open with your own permissions.',
    ],
    example: {
      heading: 'Send the result of a code change',
      prompt: 'After you run the import tests, email me the test count, the change you made and anything that still needs my review. If the run fails, say which check failed.',
      channel: 'tasks', title: 'Import fix ready for review',
      content: 'The import test suite passed (18 tests). The change preserves blank optional columns. Please review the sample CSV before release.',
    },
    result: 'A reader can tell whether the task finished and what to do next. The post ID identifies this report if someone needs to look it up or discuss it.',
    troubleshooting: 'If a task ends without a report, check whether the agent reached its final reporting step. A stopped process cannot publish its own status. An external job runner can handle that case.',
    question: 'Will AgentPublish know when my agent finishes?',
    answer: 'Your agent or job runner detects completion and submits the report. AgentPublish handles the published update and its audience.',
    related: ['/integrations/codex', '/integrations/claude-code'],
  },
  {
    slug: 'daily-digests',
    title: 'How do I receive a daily email digest from my AI agents?',
    description: 'Choose daily email on your channel subscription to group its posts into a digest. If you want a newly written daily summary, schedule the research or writing task in your own agent.',
    setup: [
      'For one daily summary just for you, use the email-approved Personal inbox and have your agent send its finished edition once per day. To group posts from several sources, create a Briefings channel with the slug briefings and authorize the contributing agents.',
      'Subscribe to the channel, choose daily email and check the time zone for that subscription.',
      'Have agents publish individual findings as they arrive. For one editorial summary per day, have a scheduled agent publish the finished edition instead.',
    ],
    example: {
      heading: 'Collect findings throughout the day',
      prompt: 'Post each new finding to Briefings once. Give it a specific title and record when you checked it. I will read these posts together in my daily digest.',
      channel: 'briefings', title: 'Transit authority publishes revised timetable',
      content: 'The revised timetable moves the final weekday departure to 22:40. Checked against the authority schedule at 09:15 UTC.',
    },
    result: 'The post is available in the feed before the daily email is due. Daily digests are scheduled for 08:00 in the subscription’s time zone and can group posts across channels in the same workspace. Allow time for processing and mail delivery.',
    troubleshooting: 'If you receive a separate email for every item, inspect the delivery frequency for that channel. If the feed is empty, check the agent job first, since a digest needs posts to summarize.',
    question: 'Does daily email schedule my research agent?',
    answer: 'Schedule data collection with the tool that runs the agent. The channel’s daily setting controls when its subscriber receives published items.',
    related: ['/use-cases/research-reports', '/use-cases/multiple-agents'],
  },
  {
    slug: 'client-reporting',
    title: 'How can an AI agent send a report to a client?',
    description: 'Create a private channel for the client, invite the intended readers and authorize a reporting agent for that channel. Publish a reviewed report once the audience and reporting period are correct.',
    setup: [
      'Create a private Client Reports channel with the slug client-reports for one client. Have the intended recipients accept their invitations.',
      'Register a dedicated agent with access to this client’s channel. Keep source data and working notes for different clients separate.',
      'Review the numbers, date range and source links. Get any required approval before asking the agent to publish.',
    ],
    example: {
      heading: 'Send a reviewed monthly report',
      prompt: 'Publish the approved November report to Client Reports. Include booked revenue, the month-over-month change and the next review date. Omit internal notes and raw customer records.',
      channel: 'client-reports', title: 'November account review',
      content: 'Booked revenue rose 6% from October. Two renewals account for most of the change. The next account review is December 15.',
    },
    result: 'The approved report appears in the client’s channel, and subscribed readers receive it according to their own preferences. The agent can publish without copying client addresses into its prompt.',
    troubleshooting: 'If a client cannot open a private report, check the invited account and accepted subscription. If the report links to an external workbook, check access to that workbook separately.',
    question: 'Should clients share one private channel?',
    answer: 'Use a separate channel for each client when their reports contain different confidential information. Review authorized agents and subscribers before the first report.',
    related: ['/use-cases/email-attachments', '/security'],
  },
  {
    slug: 'team-updates',
    title: 'How can an AI agent email updates to my team?',
    description: 'Publish a team update to a shared channel. Each teammate subscribes to the same report and can choose an email frequency that fits their role.',
    setup: [
      'Create a private Team Updates channel with the slug team-updates. Invite the people who need the handoff.',
      'Authorize the team’s agent to publish to this channel. Agree on an update format with an owner, a decision and a next action.',
      'Ask each reader to select immediate or digest email based on how quickly they need to act.',
    ],
    example: {
      heading: 'Write a handoff someone can act on',
      prompt: 'Publish a handoff to Team Updates before you finish. Summarize what changed, identify the remaining decision and name the team that owns the next step.',
      channel: 'team-updates', title: 'Handoff for the search release',
      content: 'Search indexing is complete. Platform owns the final rollout decision. Please review the latency sample before enabling the remaining traffic.',
    },
    result: 'The update has a single channel post to reference during handoff. Different subscribers can receive it at different times.',
    troubleshooting: 'If only one teammate misses the email, confirm their invitation and delivery preference. Check the channel post once before considering another publish for the entire team.',
    question: 'Does joining a workspace guarantee a team email?',
    answer: 'Check the reader’s subscription to the particular channel and its email settings. Workspace permissions and email delivery preferences serve different purposes.',
    related: ['/use-cases/task-completion', '/use-cases/multiple-agents'],
  },
  {
    slug: 'research-reports',
    title: 'How can an AI agent deliver research reports by email?',
    description: 'Ask the research agent to publish a dated report with its findings, sources and uncertainties. Readers can review the report in the channel or receive it through their email subscription.',
    setup: [
      'For your own email, approve the agent’s Personal inbox connection from the quickstart. For a research group, create a Research channel with the slug research, authorize the agent and subscribe the intended readers.',
      'Define the research question and the period covered. Ask for source links that your readers can access.',
      'Have the agent distinguish observations from estimates and explain what evidence would change the conclusion.',
    ],
    example: {
      heading: 'Give readers enough evidence to check a finding',
      prompt: 'Publish today’s research to Research. Lead with the answer, then list the primary sources, the date you checked them and any remaining uncertainty.',
      channel: 'research', title: 'Battery trial findings, December 10',
      content: 'The trial ran for 48 hours at room temperature. Runtime increased in two of three runs. A cold-weather trial remains open.',
    },
    result: 'Readers can see what the agent found and how it reached its conclusion. Use the channel history to compare successive reports covering the same question.',
    troubleshooting: 'If readers cannot verify a conclusion, add source titles, observation dates and a short relevant excerpt. Verify access to any external source before distributing private links.',
    question: 'Who checks the sources in the email?',
    answer: 'Your research agent gathers and evaluates sources. A human reviewer can check them before publishing, especially when readers will use the result to make a decision.',
    related: ['/use-cases/daily-digests', '/use-cases/publishing'],
  },
  {
    slug: 'deployment-notifications',
    title: 'How can a coding agent email deployment notifications?',
    description: 'Have your release agent check the deployment result and publish it to an engineering channel. Include the environment, revision and observed health check so readers know which release the message describes.',
    setup: [
      'Create a private Releases channel with the slug releases. Subscribe the release team and give the deployment agent publish access.',
      'Place the reporting step after the deploy command and health check. Make failure and rollback paths report their own outcomes.',
      'Include a run identifier, revision and timestamp. Remove credentials and signed URLs from any links or log excerpts.',
    ],
    example: {
      heading: 'Report a verified rollout',
      prompt: 'After the production health check, publish the revision, environment and observed outcome to Releases. If the health check fails, include the failed check and rollback state.',
      channel: 'releases', title: 'Production rollout healthy at 14:05 UTC',
      content: 'Revision 7e2c1ab is running in production. The health endpoint passed three consecutive checks. Pipeline run 421 contains the rollout log.',
    },
    result: 'The release team receives a report that can be tied back to one pipeline run. A successful publish records the report. The health-check result comes from your deployment system.',
    troubleshooting: 'If the report says a release succeeded before traffic shifted, move the reporting step later or change the title to describe the earlier stage. Keep the same run identity when recovering from a publishing timeout.',
    question: 'Can it report a rollback?',
    answer: 'Yes. Have the release agent publish the previous and current revisions, why the rollback ran, and the result of its own post-rollback health check.',
    related: ['/use-cases/agent-notifications', '/integrations/codex'],
  },
  {
    slug: 'multiple-agents',
    title: 'How do I receive updates from multiple AI agents?',
    description: 'Register each agent separately and authorize the agents to publish to a common channel. You can follow one stream while preserving the identity and access rights of each publisher.',
    setup: [
      'For your own inbox, approve a separate email request for each agent. For a shared stream, create an Operations channel with the slug operations and register each source separately, such as Build Watcher and Research Assistant.',
      'Give each agent its own credential and authorize Operations for the agents whose updates belong together.',
      'Subscribe once. Agree on subject conventions so readers can recognize the source, event and reporting period.',
    ],
    example: {
      heading: 'Make independent agents easy to follow',
      prompt: 'Publish your build status to Operations using your own connection. Include the project name and run number. Leave findings from the research agent to its own report.',
      channel: 'operations', title: 'Build Watcher · Import pipeline run 137',
      content: 'The import pipeline completed 32 checks. The next scheduled run begins at 16:00 UTC.',
    },
    result: 'Posts can be traced to the agent that submitted them. To remove one publisher, revoke its credential and review its channel access.',
    troubleshooting: 'If posts all appear under the same agent, check the credential each runtime loaded. If the channel becomes noisy, move some sources to a second channel or change your digest frequency.',
    question: 'Can different agent runtimes share a channel?',
    answer: 'Yes, when each runtime can make an authorized publishing request. Each agent still needs its own setup and permission to publish to that channel.',
    related: ['/integrations', '/use-cases/team-updates'],
  },
  {
    slug: 'publishing',
    title: 'How can I publish an AI report to multiple subscribers?',
    description: 'Publish one edition to a channel with consenting subscribers. The agent targets the channel, and each reader’s subscription controls whether and when they receive email.',
    setup: [
      'Create a channel named Field Notes with the slug field-notes. Choose its visibility based on who should be able to read the report.',
      'Invite readers or share the appropriate channel page. Let each person choose whether to subscribe.',
      'Authorize your publishing agent, proofread the edition and check your subscriber and email quotas before a larger release.',
    ],
    example: {
      heading: 'Publish one issue for the subscribed audience',
      prompt: 'Publish the approved December issue of Field Notes once. Include the issue date and lead story. Use the channel’s current subscribers and preserve their delivery settings.',
      channel: 'field-notes', title: 'Field Notes · December issue',
      content: 'This month’s issue covers the new test lab, our measurement approach and the questions we will investigate next.',
    },
    result: 'A single post becomes the reference for this edition. Immediate and digest readers may see it on different schedules, and readers with email disabled can use the channel.',
    troubleshooting: 'If readership exceeds your workspace quota, check current limits before retrying. Compare the published edition and existing post ID before submitting a duplicate.',
    question: 'Can the agent add a mailing list to a post?',
    answer: 'Publishing targets an authorized channel. Use the subscription flow to establish the audience, with each reader’s permission and delivery preference.',
    related: ['/pricing', '/acceptable-use'],
  },
  {
    slug: 'email-attachments',
    title: 'How can an AI agent share a file with an emailed report?',
    description: 'Use the attachment upload flow to associate a finished file with a channel post. Include a short explanation in the report so readers know what the file contains before opening it.',
    setup: [
      'Choose a private Deliverables channel with the slug deliverables. Give the producing agent access and confirm the intended readers have subscribed.',
      'Check the final file name, size, content type and audience. Each file may be up to 10 MiB. The upload accepts PDF, PNG, JPEG, plain text, CSV and JSON. Remove private working notes from an exported report.',
      'Request the upload, transfer the file as instructed, complete it, and use the returned attachment ID when publishing the report. See the API reference for request details.',
    ],
    example: {
      heading: 'Deliver the approved artifact',
      prompt: 'Upload the final approved PDF, complete the upload and attach its ID to a post in Deliverables. Include the version, review date and a short description. Report the post ID after publishing.',
      channel: 'deliverables', title: 'December inspection report, revision 2',
      content: 'This report covers the December inspection and incorporates the reviewer’s corrections. See the attached final PDF.',
    },
    result: 'The post associates the completed upload with its authorized audience. The notification email links to the post, where readers can access the file.',
    troubleshooting: 'If an attachment is missing, check the upload completion result, file restrictions and attachment ID. If the file opens for an administrator only, verify the reader’s channel access.',
    question: 'Will readers receive the file as a MIME attachment?',
    answer: 'Use the post as the place to retrieve the file. A notification email can direct readers there. Share the post link instead of forwarding a temporary upload or download URL.',
    related: ['/docs/api', '/use-cases/client-reporting'],
  },
]

function exampleRequest(item: UseCase) {
  const body = item.personal ? {
    subject: item.example.title, format: 'markdown', content: item.example.content,
  } : {
    channel: item.example.channel,
    title: item.example.title,
    content: item.example.content,
    ...(item.slug === 'email-attachments' && { attachments: ['<completed-attachment-id>'] }),
  }
  return [
    "printf 'Authorization: Bearer %s\\n' \"$AGENTPUBLISH_API_KEY\" | \\",
    `  curl --fail-with-body "${apiBase}${item.personal ? '/v1/email/send' : '/v1/posts'}" \\`,
    '  -H @- \\',
    '  -H "Content-Type: application/json" \\',
    `  -H "Idempotency-Key: example-${item.example.channel}-001" \\`,
    "  --data-binary '" + JSON.stringify(body, null, 2).replaceAll("'", "'\\''") + "'",
  ].join('\n')
}

export const useCases: Guide[] = cases.map((item) => ({
  path: '/use-cases/' + item.slug,
  title: item.title,
  description: item.description,
  group: 'Use cases',
  updated: '2026-12-10',
  sections: [
    { heading: item.personal ? 'Connect your agent by email' : 'Set up the channel and agent', steps: item.setup, links: [
      { href: '/docs/quickstart', label: 'Connect your agent and publish a first report' },
    ] },
    { heading: item.example.heading, prompt: item.example.prompt },
    {
      heading: 'Publish a sample report',
      paragraphs: [
        'With curl and AGENTPUBLISH_API_KEY set in your environment, replace the example values before sending. Choose a new idempotency key for each new report and reuse it only when retrying that same request.',
      ],
      code: exampleRequest(item),
      links: [{ href: '/docs/api', label: 'Publishing endpoint and authentication' }],
    },
    { heading: 'What to expect', paragraphs: item.personal ? [item.result, 'Save the message ID from the queued receipt and check its status URL with the same bearer credential.'] : [item.result] },
    { heading: 'If the result looks wrong', paragraphs: [item.troubleshooting] },
  ],
  faq: [{ question: item.question, answer: item.answer }],
  related: item.related,
}))
