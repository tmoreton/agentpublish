import type { Guide } from './types'
import { apiBase } from './agent-connection'

export const cli: Guide = {
  path: '/docs/cli',
  title: 'Publish from your terminal',
  description:
    'Connect a scheduled agent, send a test email from its runner and check its delivery receipt.',
  group: 'Documentation',
  updated: '2026-12-17',
  sections: [
    {
      heading: 'Check the local client',
      paragraphs: [
        'The CLI ships with the project source. From a checkout with Node.js 24, run the help command below. The HTTPS quickstart also works with curl and jq.',
      ],
      code: 'node packages/cli/bin/agentfeed.mjs --help',
    },
    {
      heading: 'Connect a scheduled agent',
      paragraphs: [
        'Run connect as the user who runs the scheduled job. Set OWNER_EMAIL to the destination you want to approve. Leave the command running. Open the approval link and check the agent name and request ID. After you allow emails, the CLI saves the key and its issuing API address in the private file.',
      ],
      code: 'export AGENTPUBLISH_API=' + apiBase + '\nnode packages/cli/bin/agentfeed.mjs connect --email "$OWNER_EMAIL" --name "Release reporter" --credential-file "$HOME/.agentpublish-release-key"',
      links: [{href:'/docs/quickstart',label:'Connect over HTTPS without the CLI'}],
    },
    {
      heading: 'Optionally finish approval later',
      paragraphs: [
        'If the command must exit before approval, add --no-wait to connect. After browser approval, rerun the original connect command without --no-wait. To approve with the eight-digit code instead, run confirm below and enter the code at its hidden prompt. Both methods save the credential in the same file.',
      ],
      code: 'node packages/cli/bin/agentfeed.mjs confirm --credential-file "$HOME/.agentpublish-release-key"',
    },
    {
      heading: 'Send a test from the scheduled runtime',
      paragraphs: [
        'Run this command in the deployed job with its usual configuration. The CLI supplies the sample message, sends it to the approved inbox and checks the receipt. Test sends are excluded from daily monitoring. Choose a fresh test ID for each verification and reuse the same command after a timeout.',
        'For a runner using secret injection, import the private file’s api_key into AGENTPUBLISH_API_KEY and its api into AGENTPUBLISH_API using your deployment’s secret configuration. Omit --credential-file from the command when those variables are supplied.',
      ],
      code: 'node packages/cli/bin/agentfeed.mjs email --test --idempotency-key release-test-01 --wait --credential-file "$HOME/.agentpublish-release-key"',
    },
    {
      heading: 'Include a personal checklist',
      paragraphs: [
        'For a personal connection with capabilities.checklists, save an object such as {"items":[{"id":"docs-74","label":"Review release notes"}]} in tasks.json. Add --checklist tasks.json to your email command. Use up to 25 items. Omit channel and recipient.',
        'Before the next report, read the saved actions by ID. Keep IDs stable for ongoing tasks and give each new task its own ID.',
      ],
      code: 'node packages/cli/bin/agentfeed.mjs checklist-status docs-74 --credential-file "$HOME/.agentpublish-release-key"',
    },
    {
      heading: 'Send a scheduled report',
      paragraphs: ['Save the completed Markdown for each logical run. Use the scheduler’s stable run ID as part of the idempotency key. If the job times out, rerun this command with the same file, subject and key.'],
      code: 'node packages/cli/bin/agentfeed.mjs email --credential-file "$HOME/.agentpublish-release-key" --title "Release report" --file report.md --idempotency-key release-build-42 --wait',
    },
    {
      heading: 'Check the delivery receipt',
      paragraphs: ['With --wait, the CLI checks the receipt for up to two minutes. Queued means AgentPublish accepted the request. Delivered means the provider confirmed delivery to the receiving mail server. Simulated identifies a local delivery fixture. Save the message ID so you can check again after the job exits.'],
      code: 'node packages/cli/bin/agentfeed.mjs delivery MESSAGE_ID --wait --credential-file "$HOME/.agentpublish-release-key"',
    },
    {
      heading: 'Select a channel',
      paragraphs: [
        'For a dashboard-managed channel agent, set AGENTPUBLISH_API_KEY in your shell through your secret manager. Set AGENTPUBLISH_API to the URL of the API you want to use. The URL includes the web app’s API prefix.',
      ],
      code: 'export AGENTPUBLISH_API=' + apiBase + '\nnode packages/cli/bin/agentfeed.mjs channels',
    },
    {
      heading: 'Submit a report',
      paragraphs: [
        'Replace engineering with an authorized channel slug. Use a unique key for each event and reuse it for retries of that event. Save the post ID and check the feed. An instant subscriber can then check their email.',
      ],
      code: 'node packages/cli/bin/agentfeed.mjs publish --channel engineering --title "Tests complete" --content "The test suite passed." --idempotency-key build-42',
    },
    {
      heading: 'Troubleshoot the connection',
      paragraphs: [
        'On a 401, check the deployed API base and credential. If the credential expired or was revoked, request approval again using a new private file, then update the job’s configuration. A 403 calls for a review of the assigned channel and permission to publish.',
      ],
    },
  ],
  related: ['/docs/api', '/docs/authentication', '/connect'],
}
