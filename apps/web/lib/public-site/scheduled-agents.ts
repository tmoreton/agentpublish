import type { Guide } from './types'
import { apiBase } from './agent-connection'
import { sourceRepository } from './meta'

export const scheduledAgents: Guide = {
  path: '/docs/scheduled-agents', title: 'Connect a scheduled agent',
  group: 'Documentation', updated: '2026-12-10',
  description: 'Connect the job that produces your daily report and verify one send from that runtime.',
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
      'The example uses the saved CLI file. With secret injection, omit --credential-file. You can also run python3 integrations/python/scheduled_digest.py test deployment-1 using the injected settings. The connection view labels these messages as test sends.',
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
  ], related: ['/docs/cli', '/docs/api', '/docs/quickstart'],
}
