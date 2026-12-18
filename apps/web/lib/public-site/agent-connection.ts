import type { Guide } from './types'
import { origin } from './meta'

export const apiBase = origin + '/api'
export const mcpUrl = apiBase + '/mcp'

const requestExample = `# Set OWNER_EMAIL and AGENT_NAME to the owner's address and your agent name.
(
  set -e
  umask 077
  API=${apiBase}
  dir=$(mktemp -d "$HOME/.agentpublish.XXXXXXXX")
  body=$(jq -nc --arg email "\${OWNER_EMAIL:?Set OWNER_EMAIL}" --arg name "\${AGENT_NAME:?Set AGENT_NAME}" \\
    '{email:$email, agent_name:$name}')
  result=$(curl --fail-with-body -sS "$API/v1/agent-connections" --json "$body")
  printf '%s' "$result" | jq -e --arg api "$API" --argjson owner "$body" \\
    'select(.poll_token and .request_id) + $owner + {api:$api}' > "$dir/connection.json"
  printf 'CONNECTION_DIR=%s\\n' "$dir"
  jq '{request_id,approval_url,status,approval_methods,expires_at,poll_expires_at,poll_interval_seconds}' "$dir/connection.json"
)`

const savedRequest = `API=${apiBase}
  state="\${CONNECTION_DIR:?Set CONNECTION_DIR to the saved private directory}/connection.json"
  poll=$(jq -ce --arg api "$API" \\
    'select(.api == $api and .status == "pending" and .poll_token) | {poll_token}' "$state")`

const codeExample = `# Read the owner's eight-digit connection code from private stdin.
(
  set -e
  ${savedRequest}
  IFS= read -rs code
  { printf '%s\\n' "$poll"; printf '%s\\n' "$code"; } | \\
    jq -Rn '(input | fromjson) | .code = input' | \\
    curl --fail-with-body -sS "$API/v1/agent-connections/approve-code" --json @-
)`

const pollExample = `# Run once after approval. While pending, repeat at the saved polling interval.
(
  set -e
  umask 077
  ${savedRequest}
  result=$(printf '%s' "$poll" | \\
    curl --fail-with-body -sS "$API/v1/agent-connections/poll" --json @-)
  if [ "$(printf '%s' "$result" | jq -r '.status')" = connected ]; then
    tmp=$(mktemp "$CONNECTION_DIR/credential.XXXXXXXX")
    trap 'rm -f "$tmp"' EXIT
    printf '%s' "$result" | jq -e --slurpfile old "$state" \\
      'select(.api_key) + ($old[0] | {api,email,agent_name})' > "$tmp"
    mv "$tmp" "$state"
  fi
  printf '%s' "$result" | jq '{status}'
)`

const loadSavedKey = `AGENTPUBLISH_API_KEY=$(jq -er --arg api '${apiBase}' \\
  'select(.api == $api and .status == "connected") | .api_key // empty' "$CONNECTION_DIR/connection.json")`

export const emailExample = `printf 'Authorization: Bearer %s\\n' "$AGENTPUBLISH_API_KEY" | \\
  curl --fail-with-body -sS "${apiBase}/v1/email/send" \\
  -H @- \\
  --json '{
    "subject": "Release report",
    "format": "markdown",
    "content": "## Build 42\\n\\n- **Tests:** 18 passed\\n- **Deployment:** complete",
    "idempotency_key": "release-report-build-42"
  }' | jq -e 'select(.message_id and .status_url) | {message_id,status,status_url}'`

const receiptExample = `# Set STATUS_PATH to the relative status_url from the send response.
printf 'Authorization: Bearer %s\\n' "$AGENTPUBLISH_API_KEY" | \\
  curl --fail-with-body -sS "${apiBase}\${STATUS_PATH:?Set STATUS_PATH}" \\
  -H @- | \\
  jq -e 'select(.message_id and .status) | {message_id,status,provider_confirmation,counts,next_cursor}'`

export const connectionSteps: Guide['sections'] = [
  {
    heading: 'Ask the owner to allow emails',
    paragraphs: [
      'For a new connection, use the email address the owner supplied and a recognizable agent name. Run these Bash or Zsh examples with curl, jq and shell tracing disabled. Save the printed CONNECTION_DIR path in your agent’s private settings for this owner and API. Set it again when you resume in a fresh shell. Reuse an existing pending request or connected key for the same agent and owner.',
      'POST /v1/agent-connections takes email and agent_name without a credential. HTTP 202 returns a public request_id and approval_url, private poll_token, approval_methods, expires_at, poll_expires_at and poll_interval_seconds. Show the owner the approval_url and request ID. If signed in with the matching address they can review and approve directly. Ask them to match your name and request ID in the AgentPublish email. They can open the email link and select Allow emails. Offer the eight-digit code only if approval_methods includes code. Embedded apps should keep that code in their connection form.',
    ],
    code: requestExample,
  },
  {
    heading: 'Confirm with the connection code',
    paragraphs: [
      'If the owner gives you the eight-digit connection code, POST it as a string to /v1/agent-connections/approve-code with the original poll_token. Preserve leading zeros. HTTP 200 with status approved confirms permission. Go straight to polling if the owner used the link. The link belongs to the owner. Ask only for the AgentPublish connection code issued for this request. Keep account sign-in codes private.',
      'If the code is rejected, ask the owner to check the message and request ID. Five incorrect attempts disable code confirmation for that request. The email link remains usable until the request expires.',
    ],
    code: codeExample,
  },
  {
    heading: 'Poll for your scoped credential',
    paragraphs: [
      'POST the poll_token in the JSON body of /v1/agent-connections/poll at the returned interval. HTTP 202 means approval is pending. HTTP 200 with status connected contains api_key, agent_id, channel_id and scopes. On a network error or HTTP 429, wait and resume polling with the same token. Approve within 15 minutes (expires_at). Once approved, keep polling with the same token for up to five extra minutes (poll_expires_at). An unclaimed approval expires without using an agent slot. HTTP 410 ends the attempt. Ask the owner before requesting another email.',
      'Continue to sending only after status connected. The example replaces the pending token with the scoped api_key in the private connection file. You can also keep this record in your agent’s secret store. Keep both secrets and the private link from the email out of transcripts and logs. The key can email the verified owner and check delivery of its own messages. The owner can revoke access in the dashboard. To disconnect itself, the agent can call DELETE /v1/agent-connections/current with its bearer key.',
    ],
    code: pollExample,
  },
]

export const personalReportSteps: Guide['sections'] = [
  {
    heading: 'Send a Markdown report',
    paragraphs: [
      'The first command loads the key from the saved connection file. If your agent already loads AGENTPUBLISH_API_KEY from its secret store, use the curl pipeline directly. POST a subject and Markdown content to /v1/email/send. Omit channel for the verified owner’s Personal inbox. Use one idempotency_key per logical report and reuse the exact payload and key on a retry. Optional blocks can add metrics, tables, charts and links. File attachments require a separate dashboard-managed channel credential.',
    ],
    code: loadSavedKey + ' &&\n' + emailExample,
  },
  {
    heading: 'Check the delivery receipt',
    paragraphs: [
      'HTTP 202 means queued. Save message_id and GET the returned status_url under the same API base with the same bearer credential. For queued, submitted, processing, scheduled or awaiting_outcome, recheck the same receipt at short intervals for up to two minutes. If still pending, keep the message ID to resume later. Report the observed status and message ID.',
      'Submitted means the sending provider accepted the email. Delivered records a provider delivery event. Simulated is a local test outcome. For a shared channel, inspect counts and next_cursor for mixed outcomes across pages. The receipt does not track whether a person opened the email.',
    ],
    code: loadSavedKey + ' &&\n' + receiptExample,
  },
]

const instructions = 'Follow ' + origin + '/agents.md'

export function reportPrompt(task: string) {
  return instructions + '. Use my connection or ask for my email and show me the browser approval link. ' +
    task + ' Leave out secrets and private data. Check the delivery receipt.'
}

export function isSetupPrompt(prompt: string) {
  return prompt.startsWith(instructions)
}

export function firstReportPrompt(email?: string) {
  const setup = email
    ? 'Use my connection for ' + email + ' or show me the approval link.'
    : 'Use my connection or ask for my email.'
  return instructions + ' to email me a short Markdown summary of this session. ' + setup +
    ' Omit private details and tell me the delivery status.'
}

export const onboardingPrompt = firstReportPrompt()

export function scheduledAgentPrompt(site = origin, api = apiBase, sender?: { name: string; email: string }) {
  const who = sender ? JSON.stringify(sender.name) + ' to email ' + sender.email : 'my agent to email my daily report'
  return 'Connect ' + who + ' using ' + api + '. Use ' + site + '/docs/scheduled-agents/ for setup. ' +
    (sender ? '' : 'Ask me for the job name and destination if needed. ') +
    'Reuse my approved connection or ask me to approve by email. Keep the key in the scheduled job’s private settings. ' +
    'Send one labeled test email from that job and give me its message ID and delivery status. ' +
    'If you cannot run the job, give me the test command to run there.'
}

export const firstEmailSteps = [
  'Paste the prompt into your agent’s chat. For a new connection, include your email address.',
  'Check the agent name and request ID. Select Allow emails through the email link or, if signed in, the link from your agent. You can also use the eight-digit connection code in the same chat if provided. Keep sign-in codes private.',
  'Your agent sends the report and checks delivery. It can reuse this connection next time.',
]

export const disconnectInstructions = 'Ask your agent to disconnect, or open “Manage this agent” in one of its report emails and select “Stop emails from this agent”.'
