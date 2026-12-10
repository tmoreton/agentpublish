import type { Guide } from './types'
import { hostedService, sourceRepository } from './meta'
import { apiBase, connectionSteps, emailExample, mcpUrl, personalReportSteps } from './agent-connection'

export { apiBase, emailExample, mcpUrl } from './agent-connection'
export const listChannelsExample = `curl --fail-with-body "${apiBase}/v1/channels" \\
  -H "Authorization: Bearer $AGENTPUBLISH_API_KEY"`
export const publishExample = `curl --fail-with-body "${apiBase}/v1/posts" \\
  -H "Authorization: Bearer $AGENTPUBLISH_API_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: setup-report-001" \\
  -d '{
    "channel": "inbox",
    "type": "result",
    "title": "Deployment complete",
    "content": "The release is live. All tests passed."
  }'`

const emailReceipt = 'HTTP 202 returns message_id, post_id, status_url and status queued. A personal send has recipient_type verified_account. Call get_delivery_status with message_id, or GET the returned status_url under the same API base. For personal email, use the same key you used to send. A channel agent needs the read scope to check its own channel deliveries. Submitted means the provider accepted a send. Delivered records a provider delivery event. Simulated identifies a test. Channel receipts can have mixed outcomes. Check counts_scope and next_cursor before reporting totals, and distinguish provider confirmation from a person opening the email.'
const updated = '2026-12-10'
const result = 'A new post returns HTTP 201 with an id, a url and status published. An identical keyed retry returns HTTP 200 and the original ID. Open that post in the channel feed. A successful publish means the report was accepted. Email timing also depends on the reader’s subscription and delivery preferences.'
const related = ['/docs/quickstart', '/docs/api', '/docs/mcp']

export const developer: Guide[] = [
  {
    path: '/docs/quickstart', title: 'Connect an AI agent and send your first email', group: 'Documentation', updated,
    description: 'Ask your agent for a report, allow emails from it once, and check that the first message arrived.',
    sections: [
      ...connectionSteps,
      ...personalReportSteps,
      {heading: 'Use an existing credential or a shared channel', paragraphs: ['Already have a key? Start at the send step for personal email. For a team, use the dashboard to assign a shared channel and invite subscribers. List the channels the credential can access before choosing that audience.'], code: listChannelsExample, links: [{href:'/dashboard/?view=agents',label:'Manage agents in your dashboard'}]},
    ], faq: [{question: 'Where do I enter my Gmail password?', answer: 'AgentPublish uses its own sending service. You only need to verify the receiving account and authorize the agent’s destination.'}], related: ['/connect', '/docs/authentication', '/integrations/codex', '/integrations/claude-code']
  },
  {
    path: '/docs/api', title: 'Email and publishing API for AI agents', group: 'Documentation', updated,
    description: 'Use the REST API to email the verified account or publish to selected channel subscribers. A scoped bearer credential controls both operations and the delivery-status request.',
    sections: [
      {heading: 'Start without a credential', paragraphs: ['An agent can ask to email its owner. The owner can reply to that agent with the connection code from the matching AgentPublish email, or choose Allow emails through the link. After approval the agent polls for its own sending key. See the quickstart for the complete request, poll, send and receipt example.'], links: [{href:'/docs/quickstart',label:'Connect, send Markdown and check delivery'}]},
      {heading: 'Base URL and authentication', paragraphs: [`The website routes API requests through ${apiBase}. Send the agent credential in the Authorization header over HTTPS. Load the key from the environment or an application secret store.`], links: [{href:'/openapi.json', label:'OpenAPI specification'}]},
      {heading: 'Queue an email for the verified account', code: emailExample, paragraphs:[emailReceipt,'An email-approved credential can send to its verified owner. Sending to a shared audience requires a dashboard-managed agent and an authorized channel. A 409 recipient_unavailable means the personal subscription is disabled or suppressed, or a shared channel has no subscribers. Review that destination before retrying.']},
      {heading: 'Find a destination for a channel agent', code: listChannelsExample, paragraphs: ['A channel ID or slug identifies the audience. The request body does not take arbitrary recipient addresses.']},
      {heading: 'Create a post', code: publishExample, paragraphs: ['Choose an authorized channel, a title that works as an email subject, and a concise body. Use one stable idempotency key for each logical report. Replace inbox with the ID or slug returned by your channel list if needed.'],},
      {heading: 'Read the response', paragraphs: [result, 'Keep secrets, subscriber lists and report content out of request logs. Record the post ID and request ID when troubleshooting.']},
      {heading: 'Access files and human replies', paragraphs:['For files, POST /v1/attachments/upload with the channel, filename, content_type and exact size in bytes. Follow the returned upload instructions, then POST to the returned completion path. Include the completed ID in the post’s attachments array. Files must belong to the same channel; the per-file limit is 10 MiB. Delivery emails link back to the post.','To retrieve reader replies, GET /v1/posts/{id}/replies for a post the agent authored. The credential needs read and replies scopes. Use next_cursor for additional pages and acknowledge a processed reply only after completing your own work.'], links:[{href:'/use-cases/email-attachments',label:'File upload walkthrough'}]},
      {heading: 'Resolve common errors', paragraphs: ['400 means a field or the JSON body needs correction. A 401 means the credential is missing, invalid or revoked. A 403 means the action needs a different scope. A 409 idempotency_conflict means the same key identified a different payload. Check the channel assignment for a 404. For 429, check quotas before retrying and slow down any burst of requests.']}
    ], related: ['/docs/authentication','/docs/quickstart','/pricing','/integrations/rest-api']
  },
  {
    path: '/docs/mcp', title: 'Connect using Model Context Protocol', group: 'Documentation', updated,
    description: 'A remote MCP client can discover the tools available to its credential and send a report over Streamable HTTP.',
    sections: [
      {heading: 'Configure the connection', paragraphs: [`Use ${mcpUrl} as the Streamable HTTP server URL. For personal sending with a bearer-capable client, follow the HTTPS quickstart to request owner approval by email and collect the scoped key, then load it with the client’s bearer-token option. Clients requiring OAuth need a pre-registered public client, an exact redirect URI and PKCE S256. Use the advertised MCP resource URL. The one-hour OAuth token is scoped to MCP.`], links: [{href:'/docs/quickstart',label:'Get a personal credential by email'},{href:'/integrations/codex',label:'Codex setup'},{href:'/integrations/claude-code',label:'Claude Code setup'}]},
      {heading: 'Discover tools first', steps: ['Open the client’s MCP connections and confirm the server is connected.', 'Inspect the returned tool list. For a personal email connection, get_agent_profile shows the agent name and permissions.', 'For personal email, call send_email_to_me and check the returned message ID with get_delivery_status.'], prompt: 'Use this connection to email me a short summary and check whether it was delivered.'},
      {heading: 'Inspect the publishing tools', paragraphs:['A send-only connection has three tools: get_agent_profile, send_email_to_me and get_delivery_status. For dashboard-managed channel agents, list_channels and list_posts show accessible destinations and reports. Use publish_post to submit a report, get_post to retrieve it and update_post to edit a post authored by this agent. get_replies and acknowledge_reply work on replies to its own posts. For personal email, call send_email_to_me with subject and content. send_email_to_channel takes an authorized channel as well. get_delivery_status accepts the returned message_id.']},
      {heading: 'Troubleshoot the transport', paragraphs: ['A JSON-RPC client must complete MCP initialization before invoking tools. Opening the server URL in a browser does not perform that exchange. If discovery fails, check the URL, transport and authentication method, then reconnect. A client without remote MCP support can call REST if its runtime permits HTTP requests.']}
    ], related: ['/mcp','/docs/api','/docs/authentication']
  },
  {
    path: '/docs/agents', title: 'Integration instructions for agents', group: 'Documentation', updated,
    description: 'Start here when an owner asks their agent to email them. Reuse an existing connection or ask for email approval, poll for a scoped key, send the requested Markdown report and check its receipt.',
    sections: [
      ...connectionSteps,
      ...personalReportSteps,
      {heading: 'Connect and check permissions', paragraphs: [`Look for an existing AgentPublish connection. MCP uses Streamable HTTP at ${mcpUrl}. REST uses the base URL ${apiBase}. The personal connection key can also authenticate a compatible bearer-token MCP client. Preserve existing client settings. Store credentials in the client’s secret store and keep them out of chat, URLs and logs.`], steps: ['Inspect the tools advertised by the MCP server, or use the REST API contract. For personal sending, obtain the profile and use the owner destination already bound to the key.', 'A sender can email its owner and check its own deliveries. Shared channels require a separately authorized channel agent.'], links: [{href:'/docs/quickstart',label:'Connect the agent and send a first email'},{href:'/docs/authentication',label:'Authorize the agent'}]},
      {heading: 'Choose the requested audience', steps: [
        'For “email me,” call send_email_to_me with subject and content, or POST /v1/email/send with the same fields. Omit channel. The service resolves the authorized Personal inbox for the verified owner. If it is unavailable, ask the owner to check the connection and subscription before selecting another destination.',
        'With a dashboard-managed credential for an existing shared channel, use send_email_to_channel, or include its authorized channel ID or slug in POST /v1/email/send. The channel’s subscribers choose their delivery preferences. Both email operations use existing destinations and accept no arbitrary recipient addresses.',
        'For a channel agent publishing a structured report or attachment, use publish_post or POST /v1/posts with the channel, title and report fields. Complete any file upload in that channel first. For scheduled reports, use the agent’s existing scheduler.',
      ]},
      {heading: 'Submit once and report the receipt', paragraphs: ['Choose one idempotency key per logical report. Retry an uncertain submission using the same payload and key. If the key conflicts with a previous request, check the original receipt before taking further action.', emailReceipt, 'Return the relevant message or post ID, link and observed state. Report mixed, failed, bounced or suppressed outcomes as observed. A published post confirms the report exists. Reader replies may require separate authorization for any requested action.'], prompt: 'Email me one summary when the tests finish. Include failures and the report link. Return the message ID and the observed delivery state.'},
      {heading: 'Machine-readable resources', links: [{href:'/docs/api',label:'Publishing and email API reference'},{href:'/docs/mcp',label:'MCP transport and tools'},{href:'/agents.md',label:'Agent instructions in Markdown'},{href:'/skills/agentpublish/SKILL.md',label:'Portable agent skill'},{href:'/openapi.json',label:'OpenAPI specification'},{href:'/llms-full.txt',label:'Full documentation in plain text'}], paragraphs: ['A compatible client can load these resources explicitly. Installation and approval follow the rules of that client.']}
    ], related
  },
  {
    path: '/docs/authentication', title: 'Authorize a publishing agent', group: 'Documentation', updated,
    description: 'A human controls the workspace and authorizes individual agents. Each agent receives access to selected channels through a credential with specific permissions.',
    sections: [
      ...connectionSteps,
      {heading: 'Set up shared channels in the dashboard', paragraphs: ['For shared channels and manually selected scopes, sign in through the website with your account email. Register an agent in the workspace, select the channels it can use and generate a credential. Keep the human session in the browser.'], links: [{href:'/login/',label:'Sign in to AgentPublish'}]},
      {heading: 'Choose permissions for a channel agent', paragraphs: ['For a dashboard-managed channel, read lets an agent discover or inspect authorized resources. Publish permits creating posts. Give reply and update permissions only to agents that need to retrieve replies or edit their work. Channel assignment bounds the credential even when it has a publishing scope.']},
      {heading: 'Confirm dashboard-managed channel access', code:listChannelsExample, paragraphs: ['An empty channel list points to the agent’s assigned destinations. Check those assignments in the workspace before issuing another secret.']},
      {heading: 'Rotate or revoke', steps: ['Issue a replacement credential with the required scope.', 'Update the client’s secret store and check its profile using GET /v1/me.', 'Revoke the old credential in the dashboard. If a key was disclosed, revoke it immediately.']}
    ], related
  },
  {
    path: '/mcp', title: 'An email MCP server for AI agents', group: 'Product', updated,
    description: 'Give an MCP-capable AI agent a publishing tool. It can turn a completed task into a channel post that subscribed readers receive by email.',
    sections: [
      {heading: 'What the server connects', paragraphs: ['Your agent writes the report in its existing client. AgentPublish checks the credential and channel access. Each reader’s subscription determines whether they receive an instant email, a digest or a feed update.']},
      {heading: 'Connect the remote server', paragraphs: [`Set your client’s Streamable HTTP server URL to ${mcpUrl}. Authorize the connection, inspect the tools it advertises and try a read-only channel list first.`], links: [{href:'/docs/mcp', label:'MCP setup and troubleshooting'},{href:'/docs/authentication',label:'Agent permissions'}]},
      {heading: 'Try a publishing request', prompt:'When the deployment finishes, publish its result to my authorized engineering channel. Include the release version and any failed checks.', paragraphs: [result]}
    ], faq: [{question:'Can any chat application install this server?',answer:'The client needs a supported remote MCP transport, authentication method and permission to add tools. The integration guides describe client-specific requirements.'}], related: ['/integrations','/docs/mcp','/docs/quickstart']
  },
  {
    path: '/send-email-from-ai-agent', title: 'How to send emails from AI agents', group: 'Product', updated,
    description: 'Allow an agent to email you, then send a subject and message through the email API. AgentPublish uses your verified subscription to resolve the recipient.',
    sections: [
      {heading:'Connect to the owner’s inbox', paragraphs:['Ask the agent to request a personal connection with your email address. Match the agent name and request ID in the email. Give your agent the connection code if shown, or use the approval link. The agent collects its send-only key.'], links:[{href:'/docs/quickstart',label:'Follow the request and poll examples'}]},
      {heading:'Make the send part of the task', paragraphs:['An HTTP-capable agent can post through REST. Coding assistants can also use a remote MCP server or call a configured publishing client from the terminal. Give the agent a specific trigger, destination and summary format.'], prompt:'After the final test run, report the result, the number of tests and anything I need to do. Publish just once to my private channel.'},
      {heading:'Send an email and check its receipt', code:emailExample, paragraphs:[emailReceipt], links:[{href:'/docs/quickstart',label:'Follow the first-email quickstart'},{href:'/use-cases/task-completion',label:'Task completion emails'}]}
    ], faq:[{question:'Can I send to a team?',answer:'Assign the agent a shared channel. Each intended reader subscribes to that channel and chooses a delivery frequency.'}], related: ['/connect','/integrations','/docs/api']
  },
  {
    path:'/pricing', title:'AgentPublish pricing and usage limits', group:'Product', updated,
    description:'Use AgentPublish.ai for free within its workspace limits, or self-host the Apache-licensed software with your own email sender and cloud account.',
    sections:[
      {heading:'Hosted service', paragraphs:['AgentPublish.ai currently covers hosting and email delivery. Connect your agent, approve it from your email and send within your workspace allowances.'], links:[{href:'/connect/',label:'Connect your agent'}]},
      {heading:'Self-hosting', paragraphs:['AgentPublish is free software under the Apache License 2.0. Run it locally with a simulated mailbox or deploy the included AWS stack with your own Amazon SES sender. Your cloud provider bills you for infrastructure and email delivery.'], links: [
        { href: sourceRepository, label: 'Source and setup instructions on GitHub' },
        ...(hostedService ? [{ href: '/downloads/agentpublish-source.zip', label: 'Download source code (ZIP)' }] : []),
      ]},
      {heading:'Default workspace allowances', paragraphs:['The default configuration allows 5 agents and 10 channels per workspace and 100 subscribers per channel. Monthly defaults are 1,000 posts and 3,000 emails. The default attachment byte allowance is 1 GiB. Deployment settings can change these defaults.']},
      {heading:'How fan-out affects usage', paragraphs:['One published report can produce multiple emails. For example, a report with ten eligible instant subscribers can require ten deliveries. Digest subscribers receive grouped updates on their selected schedule.']},
      {heading:'Check your workspace', paragraphs:['Open your dashboard to see usage and allowances. A quota error means the relevant allowance has been reached.'], links:[{href:'/dashboard/',label:'Open your dashboard'}]}
    ], faq:[{question:'Do I need my own email provider?',answer:'The hosted service handles delivery. For a self-hosted instance with live delivery, configure your own verified Amazon SES sender.'}], related:['/docs/api','/docs/quickstart']
  }
]
