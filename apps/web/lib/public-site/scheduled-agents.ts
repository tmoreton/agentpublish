import type { Guide } from './types'
import { apiBase, scheduledAgentPrompt } from './agent-connection'
import { sourceRepository } from './meta'

export const scheduledAgents: Guide = {
  path: '/docs/scheduled-agents', title: 'Connect a scheduled agent',
  group: 'Documentation', updated: '2026-12-10',
  description: 'Connect the job that produces your daily report, verify one send from that runtime, and see when a report misses its expected time.',
  sections: [
    { heading: 'Ask your agent to connect', paragraphs: [
      'Paste this prompt into the chat for the agent that prepares your report. The dashboard can fill in the agent name and destination for you. For a job without a chat, use the terminal steps below.',
    ], prompt: scheduledAgentPrompt(),
      links: [
        { href: '/dashboard/?view=agents&connect=scheduled', label: 'Get instructions for my agent' },
        { href: '/docs/quickstart/#http-walkthrough', label: 'Connect directly over HTTPS' },
      ] },
    { heading: 'Connect from a terminal', paragraphs: [
      'On the computer that runs the job, open a Node.js 24 checkout as the job’s user. Replace the sample name and email below. Keep the private file outside the checkout. If your deployment uses a secret manager, run the command where you can import that file.',
      'Leave the command running. Match the agent name and request ID in the approval email. Copy the browser confirmation key, open confirmation, and choose Allow emails after reviewing the destination. The CLI saves the approved connection and its API address.',
    ], code: `export AGENTPUBLISH_API=${apiBase}
node packages/cli/bin/agentfeed.mjs connect --email owner@example.com \\
  --name "Reddit Research Digest" --credential-file "$HOME/.agentpublish-digest.json"` },
    { heading: 'Send a test from the scheduled job', paragraphs: [
      'Invoke this once on the deployed job using the file you just saved. It sends a sample to the approved recipient, even when there is no new research to report. Keep the command to retry with the same test ID. Use a fresh ID for a later verification.',
      'Queued means AgentPublish accepted the request. Delivered means the provider confirmed delivery. Local development shows Simulated delivery. A test never counts toward the daily schedule.',
    ], code: `node packages/cli/bin/agentfeed.mjs email --test --wait \\
  --idempotency-key reddit-test-deployment-1 --credential-file "$HOME/.agentpublish-digest.json"` },
    { heading: 'Send a report using the saved file', paragraphs: [
      'After collection succeeds, use the same connection to send the finished Markdown. Replace the example date with the logical run ID from your scheduler. Save the message ID returned by the CLI in the job’s run record.',
      'After a timeout, repeat the command with the original file, title and run ID. A 409 conflict means that ID already identifies different content. Give an intentional correction its own ID.',
    ], code: `node packages/cli/bin/agentfeed.mjs email --title "Reddit Research Digest" \\
  --file digest-2026-12-10.md --idempotency-key reddit-daily-2026-12-10 \\
  --credential-file "$HOME/.agentpublish-digest.json" --wait` },
    { heading: 'Use deployment secrets', paragraphs: [
      'Use your host’s private import to read api_key and api from the approved connection file. Map them to the settings below. Preserve the issuing API address, including its path on custom deployments. Keep the key out of source, command arguments and logs.',
      'With these settings in the deployed job, the same CLI commands work when you omit --credential-file. Python jobs can use the standard-library example below.',
    ], code: 'AGENTPUBLISH_API_KEY=<secret reference for api_key>\nAGENTPUBLISH_API=<issuing API base from api>' },
    { heading: 'Send from Python with injected settings', paragraphs: [
      'Run the test subcommand once to verify this Python deployment. For each routine send, keep the finished Markdown and run ID through retries. The send command prints the message ID. Save it before looking up the receipt.',
    ], code: `python3 integrations/python/scheduled_digest.py test deployment-1

umask 077
python3 integrations/python/scheduled_digest.py send 2026-12-10 digest-2026-12-10.md > receipt-2026-12-10.tmp &&
  mv receipt-2026-12-10.tmp receipt-2026-12-10.id
python3 integrations/python/scheduled_digest.py receipt "$(cat receipt-2026-12-10.id)"`,
      links: [{ href: sourceRepository + '/blob/main/integrations/python/scheduled_digest.py', label: 'Read the Python digest example' }] },
    { heading: 'Set the expected daily send', paragraphs: [
      'Open the connection in the dashboard and select Set expected send time. Choose the job’s local time, IANA time zone and grace period. Monitoring begins at the next occurrence after you save a new schedule. Your scheduler continues to run the job.',
      'From each expected time, the dashboard looks for the first routine request accepted by AgentPublish. An on-time request shows its current delivery receipt. After grace expires, a late arrival is labeled alongside the missed deadline until the next daily window. Replays keep their original acceptance time. Older messages sent before test labeling remain visible in connection history. Monitoring uses sends recorded with the new classification. A repeated clock hour uses its first occurrence. A skipped clock time moves forward by the size of the daylight-saving gap.',
    ] },
    { id: 'troubleshooting', heading: 'Troubleshoot a missing send', paragraphs: [
      '“No send request received” means AgentPublish saw no accepted routine submission within the expected window. Check the last accepted send, the next expected time and the following steps on the deployed runtime.',
    ], steps: [
      'Check collection first. During the Reddit Research Digest cutover, Apify hit its monthly cap before the send step. Restore the upstream data source and retry with the saved logical run ID and report when available.',
      'Check whether the job ran under the expected time zone and reached the send step. Inspect its exit status and network access. Keep credentials and message contents out of logs.',
      'For HTTP 401, verify the job loaded the scoped credential and its issuing API base. For an expired approval or revoked credential, start a fresh connection, approve it and update the deployed secret or file.',
      'If there is a message ID, open its delivery detail. A queued or submitted receipt is still waiting for a provider outcome. A failure, bounce, suppression or delivery limit is recorded on the receipt.',
    ] },
  ], related: ['/docs/cli', '/docs/api', '/docs/quickstart'],
}
