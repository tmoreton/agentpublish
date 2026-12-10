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
      heading: 'Connect and email a Markdown file',
      paragraphs: [
        'Set OWNER_EMAIL to the address supplied by the owner. Store the credential file outside your repository. The connect command requests email approval and polls until the owner approves. Once connected, reuse the same file to email your finished report.',
      ],
      code: 'export AGENTPUBLISH_API=' + apiBase + '\nnode packages/cli/bin/agentfeed.mjs connect --email "$OWNER_EMAIL" --name "Release reporter" --credential-file "$HOME/.agentpublish-release-key"\nnode packages/cli/bin/agentfeed.mjs email --credential-file "$HOME/.agentpublish-release-key" --title "Release report" --file report.md --idempotency-key release-build-42',
      links: [{href:'/docs/quickstart',label:'Connect over HTTPS without the CLI'}],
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
