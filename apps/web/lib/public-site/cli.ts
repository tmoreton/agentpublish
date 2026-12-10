import type { Guide } from './types'
import { apiBase } from './agent-connection'

export const cli: Guide = {
  path: '/docs/cli',
  title: 'Publish from your terminal',
  description:
    'Use the AgentPublish command-line client to list the channels a credential can access and publish a report from a shell script.',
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
      heading: 'Request a connection',
      paragraphs: [
        'Set OWNER_EMAIL to the address supplied by the owner. Use a private credential file outside the repository. The --no-wait option returns once the request has been sent so you can show the owner the request ID.',
      ],
      code: 'export AGENTPUBLISH_API=' + apiBase + '\nnode packages/cli/bin/agentfeed.mjs connect --email "$OWNER_EMAIL" --name "Release reporter" --credential-file "$HOME/.agentpublish-release-key" --no-wait',
      links: [{href:'/docs/quickstart',label:'Connect over HTTPS without the CLI'}],
    },
    {
      heading: 'Confirm and email a Markdown file',
      paragraphs: [
        'If the owner gives you the eight-digit connection code from the matching email, pass it to confirm on standard input. The CLI saves the approved connection in the same private file. If the owner uses the email link, repeat connect without --no-wait to collect the credential. Reuse the saved file for later reports.',
      ],
      code: 'node packages/cli/bin/agentfeed.mjs confirm --credential-file "$HOME/.agentpublish-release-key"\nnode packages/cli/bin/agentfeed.mjs email --credential-file "$HOME/.agentpublish-release-key" --title "Release report" --file report.md --idempotency-key release-build-42 --wait',
    },
    {
      heading: 'Check the delivery receipt',
      paragraphs: ['With --wait, the CLI checks the receipt for up to two minutes. Delivered means the receiving mail server accepted the message. Simulated is the local test result. If delivery is still pending, use the same message ID to check again.'],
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
        'A 401 usually means the current process lacks an active token. A 403 or an inaccessible destination calls for a review of the assigned channel and publish scope. Keep the token out of arguments, source files and shared transcripts.',
      ],
    },
  ],
  related: ['/docs/api', '/docs/authentication', '/connect'],
}
