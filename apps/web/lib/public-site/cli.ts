import type { Guide } from './types'
import { apiBase } from './agent-connection'

export const cli: Guide = {
  path: '/docs/cli',
  title: 'Publish from your terminal',
  description:
    'Connect a scheduled agent, send a test email from its runner and check its delivery receipt.',
  group: 'Documentation',
  updated: '2026-12-10',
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
        'On a persistent runner, run connect as the same operating-system user that runs the scheduled job. Set OWNER_EMAIL to the destination the owner approved for setup. The CLI creates a private file outside the repository and saves the issuing API base. The --no-wait option returns a request ID for the owner to match in the approval email.',
      ],
      code: 'export AGENTPUBLISH_API=' + apiBase + '\nnode packages/cli/bin/agentfeed.mjs connect --email "$OWNER_EMAIL" --name "Release reporter" --credential-file "$HOME/.agentpublish-release-key" --no-wait',
      links: [{href:'/docs/quickstart',label:'Connect over HTTPS without the CLI'}],
    },
    {
      heading: 'Save the approved connection',
      paragraphs: [
        'When the owner follows the email instructions to approve in their browser, repeat connect without --no-wait to collect the credential. Alternatively, enter the matching eight-digit code in the hidden confirm prompt. The CLI replaces the pending request with the credential in the same file.',
      ],
      code: 'node packages/cli/bin/agentfeed.mjs confirm --credential-file "$HOME/.agentpublish-release-key"',
    },
    {
      heading: 'Send a test from the scheduled runtime',
      paragraphs: [
        'Invoke this command in the deployed job with its normal configuration. It sends sample text to the approved inbox. The receipt shows whether AgentPublish received the request. The --test flag keeps it separate from the daily schedule. Choose a new test ID for each verification and reuse it for a retry.',
        'For a runner using secret injection, import the private file’s api_key into AGENTPUBLISH_API_KEY and its api into AGENTPUBLISH_API using your deployment’s secret configuration. Omit --credential-file from the command when those variables are supplied.',
      ],
      code: 'printf "%s\\n" "Sample digest from the scheduled runner." |\n  node packages/cli/bin/agentfeed.mjs email --test --credential-file "$HOME/.agentpublish-release-key" --title "Connection test" --file - --idempotency-key release-test-01 --wait',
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
