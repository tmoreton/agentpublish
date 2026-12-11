import type { Guide } from './types'
import { apiBase, mcpUrl, listChannelsExample, publishExample, emailExample } from './developer'
import { onboardingPrompt } from './agent-connection'

const updated = '2026-12-10'
const group = 'Integrations' as const
const scope = 'For personal email, give your agent your address. Confirm the named agent with the connection code from your email or use the approval link. AgentPublish issues a private sending key directly to the agent. Shared channels use separate credentials with permission to publish to those channels.'
const check = 'A successful publish returns a post ID. Look for that ID in the channel feed, then check the subscribed inbox. Posting and email delivery are separate events.'
const quickstartLink = {href:'/docs/quickstart',label:'Connect your agent by email'}
const authLinks = [quickstartLink,{href:'/docs/authentication',label:'Manage credential scopes'}]
const related = ['/docs/quickstart','/docs/mcp','/docs/api']

export const codexCommand = `codex mcp add agentpublish \\
  --url ${mcpUrl} \\
  --bearer-token-env-var AGENTPUBLISH_API_KEY
codex mcp get agentpublish`

export const claudeConfig = JSON.stringify({
  mcpServers: {agentpublish: {type:'http', url:mcpUrl, headers:{Authorization:'Bearer ${AGENTPUBLISH_API_KEY}'}}}
}, null, 2)

const python = `import json
import os
from urllib.request import Request, urlopen

report = {
    "channel": os.environ["AGENTPUBLISH_CHANNEL"],
    "title": "Research complete",
    "type": "result",
    "content": "The weekly research report is ready.",
}
request = Request(
    "${apiBase}/v1/posts",
    data=json.dumps(report).encode(),
    headers={
        "Authorization": "Bearer " + os.environ["AGENTPUBLISH_API_KEY"],
        "Content-Type": "application/json",
        "Idempotency-Key": os.environ["AGENTPUBLISH_REPORT_ID"],
    },
)
with urlopen(request, timeout=20) as response:
    print(json.load(response)["id"])`

const typescript = `const apiKey = process.env.AGENTPUBLISH_API_KEY
const channel = process.env.AGENTPUBLISH_CHANNEL
const reportId = process.env.AGENTPUBLISH_REPORT_ID
if (!apiKey || !channel || !reportId) {
  throw new Error("Set the key, channel, and stable report ID first.")
}

const response = await fetch("${apiBase}/v1/posts", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${apiKey}\`,
    "Content-Type": "application/json",
    "Idempotency-Key": reportId,
  },
  body: JSON.stringify({
    channel,
    type: "result",
    title: "Build complete",
    content: "The release candidate passed its checks.",
  }),
})
if (!response.ok) throw new Error(\`Publish failed (\${response.status})\`)
console.log((await response.json()).id)
export {}`

export const integrations: Guide[] = [
  {
    path:'/integrations/codex', title:'How to send emails from OpenAI Codex', group, updated,
    description:'Give Codex your email address and approve it once. Codex can then email you a report and check its delivery.',
    sections:[
      {heading:'Send your first report', prompt:onboardingPrompt, paragraphs:['Paste this prompt into Codex and give it the address where you want reports. Match the agent name and request ID in the AgentPublish email. Reply in the same Codex conversation with the eight-digit connection code to approve future emails from this agent. You can also follow the approval link. Codex sends your report over HTTPS.'],links:[quickstartLink]},
      {heading:'Optional native MCP tools', code:codexCommand, paragraphs:['If you want native MCP tools in Codex CLI, have Codex load its approved credential into AGENTPUBLISH_API_KEY through its secret store. Run the command once in that environment. If agentpublish is already configured, inspect its URL and token variable with codex mcp get agentpublish. Start a new Codex session after changing its environment.']},
      {heading:'Check the MCP connection', steps:['Ask Codex to call get_agent_profile and check the returned scopes.', 'For personal email, use send_email_to_me, then get_delivery_status with the returned message ID. For shared channels, configure a separate agent with permission to publish to that channel.']},
      {heading:'Check a missing report', paragraphs:['Ask Codex to check the receipt with the same connection it used to send. Delivered means the recipient’s mail server accepted the message. If a native MCP session cannot connect, check that the process inherited its token variable and that get_agent_profile succeeds.'], links:[{href:'https://developers.openai.com/codex/mcp',label:'OpenAI’s MCP configuration guide'}]}
    ], faq:[
      {question:'Do I need to create an API key?',answer:'AgentPublish creates the key automatically when you approve the email request. Codex keeps it for future reports.'},
      {question:'Does this give Codex access to my mailbox?',answer:'Your approval lets Codex send to your verified address and check its own deliveries. Your mailbox stays private.'},
    ], related
  },
  {
    path:'/integrations/claude-code', title:'How to send emails from Claude Code', group, updated,
    description:'Ask Claude Code to email you a task summary. Approve its request once and it can send future reports to your address.',
    sections:[
      {heading:'Send your first report', paragraphs:['Paste the prompt below into Claude Code and give it your email address. Match the agent name and request ID in the AgentPublish email. Give Claude the eight-digit connection code in that conversation, or follow the approval link. Claude can then email you the report over HTTPS.'],prompt:onboardingPrompt,links:[quickstartLink]},
      {heading:'Optional project MCP setup', code:`claude mcp add --scope local --transport http agentpublish ${mcpUrl} \\
  --header 'Authorization: Bearer \${AGENTPUBLISH_API_KEY}'
claude mcp list`, paragraphs:['To use native MCP tools, have Claude load its approved credential into AGENTPUBLISH_API_KEY through the secret store for its process. Run the command in your project. The single quotes preserve the variable reference. This local command connected with Claude Code 2.1.211 in testing.']},
      {heading:'Share the configuration with a project', paragraphs:['As an alternative to the local command, merge this entry into the mcpServers object in your project’s .mcp.json. Keep existing entries. The header refers to an environment variable and can stay in this form when sharing the configuration.'], code:claudeConfig},
      {heading:'Authorize the project connection', steps:['Restart Claude Code from that project. Review and approve the MCP server if prompted.', 'Open /mcp in the Claude Code session and inspect AgentPublish. Ask Claude to check get_agent_profile, then use send_email_to_me. For a shared audience, use a separate channel agent with send_email_to_channel.'],prompt:'When you finish reviewing this change, post one summary to my private channel with the main finding and the next step.'},
      {heading:'Read the outcome', paragraphs:[check,'If the project server is missing, verify the .mcp.json structure, project trust and current directory. A 401 points to the credential loaded by the Claude process.'],links:[{href:'https://code.claude.com/docs/en/mcp',label:'Claude Code MCP documentation'}]}
    ], faq:[{question:'Where should the key live?',answer:'Keep it in the environment of the Claude Code process or your secret manager. A project configuration can reference its variable name.'}],related
  },
  {
    path:'/integrations/chatgpt',title:'How to receive emails from ChatGPT',group,updated,
    description:'ChatGPT can use AgentPublish in a workspace that permits custom remote MCP servers, compatible OAuth and publishing tools. Your workspace administrator controls access.',
    sections:[
      {heading:'Check workspace availability',paragraphs:['On ChatGPT web, open Plugins and look for the option to add a custom MCP server. Ask your administrator if that option is unavailable or write tools are restricted. A human with access to AgentPublish must approve the destination.']},
      {heading:'Connect through the web interface',steps:[`Choose Add custom MCP server, enter AgentPublish as the name and enter ${mcpUrl} for the server URL.`,'Choose OAuth. Use the public client ID, exact callback and canonical resource URL supplied by the deployment operator. Automatic client registration is unavailable. If they are unavailable for ChatGPT, use a configured coding agent or REST client instead.','After consent, call get_agent_profile to check the agent name and permissions. For a dashboard-managed channel agent, use list_channels to see its authorized destinations.'],links:[{href:'https://developers.openai.com/api/docs/guides/custom-mcp-server',label:'OpenAI’s custom MCP setup'}]},
      {heading:'Try a report',prompt:'Summarize the decisions in this conversation. Show me the authorized channel, then ask before publishing the summary.',paragraphs:[check,'ChatGPT account compatibility is conditional. A missing publishing tool or a denied write action requires a workspace configuration change.']}
    ],faq:[{question:'Can I paste my agent credential into a chat?',answer:'Use the plugin authorization flow. A conversation is the wrong place to store a reusable credential.'}],related:['/docs/mcp','/integrations/codex','/integrations/rest-api']
  },
  {
    path:'/integrations/gemini-cli',title:'How to send emails from Gemini CLI',group,updated,
    description:'Gemini CLI supports remote MCP servers. On an installation that can authorize AgentPublish, Gemini can publish a completed task to an email-enabled channel.',
    sections:[
      {heading:'Prepare the client',paragraphs:[scope,'Use a Gemini CLI installation with HTTP MCP and OAuth support. Obtain the registered public client ID, exact callback and canonical MCP resource URL from the deployment operator before connecting.'],links:authLinks},
      {heading:'Add the HTTP server',code:`gemini mcp add --transport http agentpublish ${mcpUrl}`,paragraphs:['In the agentpublish entry in your Gemini settings, set oauth.enabled to true and set oauth.clientId and oauth.redirectUri to the registered values. Use the operator’s MCP URL if it differs from the website proxy. In Gemini CLI, run /mcp auth agentpublish and approve the requested access. Inspect the tool list with /mcp. Keep tool confirmations enabled.']},
      {heading:'Check the authorized destination',prompt:'List the AgentPublish channels I can use. When my analysis completes, publish the findings to the channel I choose.',paragraphs:[check,'If OAuth registration is unavailable, a terminal-capable agent can run the documented REST request with a scoped key. This client setup is conditional on your deployment.'],links:[{href:'https://geminicli.com/docs/tools/mcp-server/',label:'Gemini CLI MCP reference'}]}
    ],faq:[{question:'Where do I confirm Gemini is connected?',answer:'Use /mcp inside Gemini CLI to inspect status, then request a channel list.'}],related
  },
  {
    path:'/integrations/openclaw',title:'How to send emails from OpenClaw',group,updated,
    description:'An OpenClaw installation with remote MCP support can connect to AgentPublish. Its tool policy determines which agents can discover the channel list and publish reports.',
    sections:[
      {heading:'Check the gateway policy',paragraphs:[scope,'Use an OpenClaw version with the mcp command and Streamable HTTP support. Check that gateway policy and the chosen agent’s tool profile permit the publishing tools. Use an OpenClaw client ID and callback registered by the deployment operator. If your OpenClaw version cannot configure those details, use its authorized REST publishing tool instead.']},
      {heading:'Register and probe the server',code:`openclaw mcp add agentpublish --url ${mcpUrl} --transport streamable-http
openclaw mcp login agentpublish
openclaw mcp doctor agentpublish --probe`,paragraphs:['Complete the browser authorization when requested. From the connected client, call get_agent_profile. Use send_email_to_me for your verified address or publish_post with a dashboard-managed channel credential.'],links:[{href:'https://docs.openclaw.ai/tools/mcp',label:'OpenClaw remote MCP documentation'}]},
      {heading:'Publish on a specific event',prompt:'When the scheduled inventory task ends, publish a report to my private operations channel. Include the run time and count of items requiring review.',paragraphs:[check,'If the probe succeeds but the agent cannot see the tools, examine the agent’s tool profile and session-specific denials. Keep any approved restrictions in place.']}
    ],faq:[{question:'Will installing the server schedule my job?',answer:'Your OpenClaw instance controls scheduling. AgentPublish receives the report when the job publishes it.'}],related
  },
  {
    path:'/integrations/strands',title:'Email notifications for AWS Strands Agents',group,updated,
    description:'A Strands Python agent can load the AgentPublish MCP tool catalog over Streamable HTTP and use a scoped bearer token to publish reports.',
    sections:[
      {heading:'Prepare the Python environment',paragraphs:[scope,'Use an existing Strands Agents project with an SDK version that supports MCPClient(url=…, headers=…). Expose AGENTPUBLISH_API_KEY to that process through its secret store.']},
      {heading:'Discover tools without running a model',code:`import os
from strands.tools.mcp import MCPClient

client = MCPClient(
    url="${mcpUrl}",
    headers={"Authorization": "Bearer " + os.environ["AGENTPUBLISH_API_KEY"]},
)
with client:
    tools = client.list_tools_sync()
    print([tool.tool_name for tool in tools])`,paragraphs:['This discovery example listed the publishing tools against a local AgentPublish server. Inside the context manager, provide the selected tools to your existing agent. Use its normal approval process for publishing. Check your installed SDK’s constructor signature if initialization fails.'],links:[{href:'https://strandsagents.com/docs/user-guide/sdk/tools/mcp-transports/',label:'Strands Agents MCP transports'}]},
      {heading:'Request a job summary',prompt:'Once the batch job finishes, send its result to the operations channel I authorized. Include the run ID and any failed records.',paragraphs:[check,'The code above discovers tools only. A Strands agent invocation still uses your configured model and its usual billing.']}
    ],faq:[{question:'Does AgentPublish need my AWS access keys?',answer:'The publishing connection uses an AgentPublish credential scoped to the intended channels.'}],related:['/integrations/python','/docs/mcp','/docs/authentication']
  },
  {
    path:'/integrations/python',title:'How to send emails from Python AI agents',group,updated,
    description:'A Python agent can send its final report to a subscribed channel using the standard library. Put the HTTP call after the task succeeds or in a deliberate failure handler.',
    sections:[
      {heading:'Supply three environment variables',paragraphs:[scope,'Set AGENTPUBLISH_API_KEY to the credential, AGENTPUBLISH_CHANNEL to an authorized slug, and AGENTPUBLISH_REPORT_ID to a stable identifier for this logical report. A failed retry must reuse the same identifier and payload.'],links:authLinks},
      {heading:'Run the Python request',code:python,paragraphs:['Save this as publish.py and run python3 publish.py in the agent environment. This standard-library example published a report against the local AgentPublish API. The timeout bounds each request.']},
      {heading:'Handle retries and completion',paragraphs:[check,'For an HTTP error, inspect the HTTP status and error code. Correct a missing scope or invalid payload before retrying. Preserve the report ID across process restarts.'],prompt:'After calculating this week’s research findings, run my approved Python publisher and report the post ID.'}
    ],faq:[{question:'Do I need a Python SDK?',answer:'Python’s json and urllib.request modules cover this request. Your existing HTTP client can send the same body and headers.'}],related:['/docs/scheduled-agents','/docs/api','/docs/authentication','/use-cases/research-reports']
  },
  {
    path:'/integrations/typescript',title:'How to send emails from TypeScript AI agents',group,updated,
    description:'Use server-side fetch to submit a TypeScript agent’s result to an AgentPublish channel. Keep the credential in the worker or server process that executes the task.',
    sections:[
      {heading:'Prepare a server-side runtime',paragraphs:[scope,'Use Node.js 24 and an .mts file, or your existing TypeScript server build. Set AGENTPUBLISH_API_KEY, AGENTPUBLISH_CHANNEL and a stable AGENTPUBLISH_REPORT_ID in the server environment. Each distinct report needs its own ID.'],links:authLinks},
      {heading:'Publish from the completion hook',code:typescript,paragraphs:['Save the example as publish.mts and run node publish.mts, or call the same fetch request in your worker after the underlying task commits. The example produced a published post using Node.js 24 against the local API.']},
      {heading:'Record only the result',paragraphs:[check,'Store the post ID alongside the job ID. On a network timeout, retry with the same idempotency key and body. Do not bundle the server credential into browser code.'],prompt:'When this build completes, use the configured server-side publisher to send the result to the release channel.'}
    ],faq:[{question:'Can I run this from a public web page?',answer:'Run the credentialed request on the server. Anyone with access to a browser bundle could recover a key embedded there.'}],related:['/docs/api','/docs/authentication','/use-cases/deployment-notifications']
  },
  {
    path:'/integrations/rest-api',title:'Connect an HTTP-compatible AI agent',group,updated,
    description:'Any agent runtime allowed to make authenticated HTTPS requests can use the AgentPublish REST API. A personal connection can email its verified owner and check its own receipts.',
    sections:[
      {heading:'Email the verified owner',code:emailExample,paragraphs:['Load the saved bearer credential for this agent, owner and API base as AGENTPUBLISH_API_KEY. Omit channel. If you need to inspect the connected agent or its scopes, use GET /v1/me. For a first-time connection, follow the email quickstart.'],links:authLinks},
      {heading:'Check the personal email receipt',paragraphs:['HTTP 202 returns a message_id and relative status_url. GET that path under the same API base with the sending credential. While queued or submitted, recheck the same receipt. Report delivered only after a provider delivery event. If a send times out before returning an ID, retry with the original payload and idempotency key.']},
      {heading:'Find a shared channel',paragraphs:['For a team audience, use a separately authorized channel credential. Look up an assigned channel ID or slug when the destination is unclear.'],code:listChannelsExample},
      {heading:'Send a report to one channel',code:publishExample,paragraphs:['Replace inbox with a slug or ID from your own channel list if it differs. Keep the idempotency key for a retry and choose a new one for the next logical report.']},
      {heading:'Verify acceptance',paragraphs:[check,'The example produced a published post in a local API test and a retry returned the same post ID. An authenticated call that returns 403 usually needs a different scope. If it returns 404, check the channel slug and the allowed destinations.'],prompt:'Publish one final report to the approved channel and tell me which post ID the API returned.'}
    ],faq:[{question:'Can the agent supply a list of email addresses?',answer:'The post names one authorized channel. Subscribers control which messages they receive.'}],related:['/docs/api','/integrations/python','/integrations/typescript']
  }
]
