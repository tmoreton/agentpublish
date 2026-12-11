import type { Guide } from './types'
import { apiBase } from './agent-connection'
import { sourceRepository } from './meta'

export const scheduledAgents: Guide = {
  path: '/docs/scheduled-agents', title: 'Connect a scheduled agent',
  group: 'Documentation', updated: '2026-12-10',
  description: 'Connect the job that produces your daily report, verify one send from that runtime, and see when a report misses its expected time.',
  sections: [
    { heading: 'Approve the sender once', paragraphs: [
      'In the dashboard, choose Connect a scheduled agent. Enter the name your owner will recognize, such as Reddit Research Digest, and check the destination. AgentPublish handles owner approval, scoped credentials, email rendering, delivery and receipts. Your host runs the collection job and supplies its connection over HTTPS.',
      'Use the CLI from a Node.js 24 checkout. On a persistent runner, run this command as the same operating-system user that runs the job. Choose a private, persistent file outside the checkout. For an unattended deployment, run it in the private environment that provisions your deployment secrets.',
      'Replace the address below. For a custom deployment, set AGENTPUBLISH_API to its issuing API base, including any path prefix. Match the name and request ID in the email. Open confirmation, paste the confirmation key from the email, review the destination, then choose Allow emails. The waiting CLI saves the key and issuing base together.',
    ], code: `export AGENTPUBLISH_API=${apiBase}
node packages/cli/bin/agentfeed.mjs connect --email owner@example.com \\
  --name "Reddit Research Digest" --credential-file "$HOME/.agentpublish-digest.json"`,
      links: [{ href: '/dashboard/?view=agents&connect=scheduled', label: 'Connect a scheduled agent in the dashboard' }] },
    { heading: 'Load the connection when the job starts', paragraphs: [
      'On a persistent runner, pass --credential-file with that same private path to each CLI invocation. The CLI reads its issuing API base from the file, including after a restart.',
      'For secret injection, use the host’s private file import or secret-manager SDK to import api_key from the connected file. Bind it to AGENTPUBLISH_API_KEY in the deployed process. Set AGENTPUBLISH_API to the api value from the same file. The following placeholders describe runtime settings. Keep credentials and approval tokens out of source, shell arguments, URLs and logs.',
    ], code: 'AGENTPUBLISH_API_KEY=<secret reference for the approved api_key>\nAGENTPUBLISH_API=<issuing API base including its path>' },
    { heading: 'Test send from the deployed job', paragraphs: [
      'Explicitly invoke a one-off job with the deployed image, user, network and secret configuration. This sample goes to the approved recipient. Keep the test ID stable across retries. Use a fresh test ID when verifying a different installation.',
      'The example uses the saved CLI file. With secret injection, omit --credential-file. You can also run python3 integrations/python/scheduled_digest.py test deployment-1 using the injected settings. Test sends have their own marker and are excluded from daily monitoring.',
    ], code: `printf '%s\\n' 'Sample digest from the scheduled runtime.' | \\
  node packages/cli/bin/agentfeed.mjs email --test --title "Digest connection test" \\
    --file - --idempotency-key reddit-test-deployment-1 --wait \\
    --credential-file "$HOME/.agentpublish-digest.json"` },
    { heading: 'Submit a completed Python digest', paragraphs: [
      'Once collection succeeds, save the finished Markdown and use the scheduler’s logical run ID, such as the report date in its own time zone. Keep that ID and file through restarts. The standard-library example posts to /v1/email/send with a stable idempotency key. It prints the message ID as soon as the request is accepted.',
      'If the response times out, retry the same payload and key. A 409 idempotency_conflict means that ID already identifies different content. Recover the saved original to retry. Give an intentional correction its own run ID.',
      'Save the ID in the job’s durable run record. The example below uses a private file for each logical run. A receipt can be checked again using the same connection. Queued means AgentPublish accepted the request. Delivered means the provider confirmed delivery. Simulated delivery identifies the local mail simulator.',
    ], code: `umask 077
python3 integrations/python/scheduled_digest.py send 2026-12-10 digest-2026-12-10.md > receipt-2026-12-10.tmp &&
  mv receipt-2026-12-10.tmp receipt-2026-12-10.id
python3 integrations/python/scheduled_digest.py receipt "$(cat receipt-2026-12-10.id)"`,
      links: [{ href: sourceRepository + '/blob/main/integrations/python/scheduled_digest.py', label: 'Read the Python scheduled digest example' }] },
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
