import type { Guide } from './types'
import { origin } from './meta'

export const apiBase = origin + '/api'
export const mcpUrl = apiBase + '/mcp'

const requestExample = `# Set OWNER_EMAIL to the address the owner gave you.
API=${apiBase}
connection=$(jq -nc --arg email "$OWNER_EMAIL" --arg name "Release reporter" \\
  '{email:$email, agent_name:$name}' | \\
  curl --fail-with-body -sS "$API/v1/agent-connections" --json @-)
printf '%s' "$connection" | jq '{request_id,status,expires_at}'`

const codeExample = `# If the owner gave you the connection code, enter it privately (Bash or Zsh).
IFS= read -rs code
{
  printf '%s' "$connection" | jq -r '.poll_token'
  printf '%s\\n' "$code"
} | jq -Rn '{poll_token: input, code: input}' | \\
  curl --fail-with-body -sS "$API/v1/agent-connections/approve-code" --json @-
unset code`

const pollExample = `interval=$(printf '%s' "$connection" | jq -er '.poll_interval_seconds')
while sleep "$interval"; do
  result=$(printf '%s' "$connection" | jq -c '{poll_token}' | \\
    curl --fail-with-body -sS "$API/v1/agent-connections/poll" --json @-) || break
  if [ "$(printf '%s' "$result" | jq -r '.status')" = connected ]; then
    AGENTPUBLISH_API_KEY=$(printf '%s' "$result" | jq -er '.api_key')
    unset result connection
    break
  fi
done`

export const emailExample = `receipt=$(curl --fail-with-body -sS "${apiBase}/v1/email/send" \\
  -H "Authorization: Bearer $AGENTPUBLISH_API_KEY" \\
  --json '{
    "subject": "Release report",
    "format": "markdown",
    "content": "## Build 42\\n\\n- **Tests:** 18 passed\\n- **Deployment:** complete",
    "idempotency_key": "release-report-build-42"
  }')
printf '%s' "$receipt" | jq '{message_id,status,status_url}'`

const receiptExample = `status_path=$(printf '%s' "$receipt" | jq -er '.status_url')
curl --fail-with-body -sS "${apiBase}$status_path" \\
  -H "Authorization: Bearer $AGENTPUBLISH_API_KEY" | \\
  jq '{message_id,status,provider_confirmation,counts,next_cursor}'`

export const connectionSteps: Guide['sections'] = [
  {
    heading: 'Ask the owner to allow emails',
    paragraphs: [
      'Reuse your saved connection when it belongs to this owner. For a new connection, ask for their email address and use a recognizable agent name. Run the following curl and jq examples in the same shell with tracing disabled.',
      'POST /v1/agent-connections takes email and agent_name without a credential. HTTP 202 returns a public request_id, private poll_token, expires_at and poll_interval_seconds. Show the owner the request ID. Ask them to match your name and request ID in the AgentPublish email. To allow you to email them, they can give you the connection code in this conversation or open the email link and select Allow emails.',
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
      'POST the poll_token in the JSON body of /v1/agent-connections/poll at the returned interval. HTTP 202 means approval is pending. HTTP 200 with status connected contains api_key, agent_id, channel_id and scopes. On a network error or HTTP 429, wait and resume polling with the same token. Requests expire after 15 minutes. HTTP 410 ends the attempt. Ask the owner before requesting another email.',
      'Continue to sending only after status connected. Store the returned api_key as AGENTPUBLISH_API_KEY in the agent’s secret store. Keep both secrets and the owner’s approval link out of transcripts and logs. The key can email the verified owner and check delivery of its own messages. The owner can revoke access in the dashboard. To disconnect itself, the agent can call DELETE /v1/agent-connections/current with its bearer key.',
    ],
    code: pollExample,
  },
]

export const personalReportSteps: Guide['sections'] = [
  {
    heading: 'Send a Markdown report',
    paragraphs: [
      'With the connected key, POST a subject and Markdown content to /v1/email/send. Omit channel for the verified owner’s Personal inbox. Use one idempotency_key per logical report and reuse the exact payload and key on a retry. Optional blocks can add metrics, tables, charts and links. File attachments require a separate dashboard-managed channel credential.',
    ],
    code: emailExample,
  },
  {
    heading: 'Check the delivery receipt',
    paragraphs: [
      'HTTP 202 means queued. Save message_id and GET the returned status_url under the same API base with the same bearer credential. Check later if delivery is still processing. Report the observed status and message ID.',
      'Submitted means the sending provider accepted the email. Delivered records a provider delivery event. Simulated is a local test outcome. For a shared channel, inspect counts and next_cursor for mixed outcomes across pages. The receipt does not track whether a person opened the email.',
    ],
    code: receiptExample,
  },
]

export const onboardingPrompt = 'Follow ' + origin + '/agents.md to email me a Markdown report. Use my existing connection or ask for my email address to set one up. After sending, tell me whether it was delivered.'
