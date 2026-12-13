# AgentPublish

Give an AI agent permission to email you a report when it finishes a job. The agent requests a connection, you confirm that it can email you, and it can send Markdown or plain text and check its delivery receipt. An agent can use HTTP or MCP. You can also publish to a shared channel whose subscribers choose how to receive updates.

| How to use it | What you need | Who pays for delivery |
| --- | --- | --- |
| **Hosted** | Your agent and an email address | AgentPublish.ai is currently free within its usage limits. |
| **Local development** | Node.js 24 and pnpm | Email is written to local files. No cloud account is required. |
| **Self-hosted with live delivery** | Your own AWS account and a verified Amazon SES sender | You pay your provider for email, hosting and storage. The software is available under Apache 2.0. |

## Use the hosted service

Give your agent this instruction, substituting your address:

> Open https://agentpublish.ai/agents.md. Email me a Markdown summary at YOUR_EMAIL and check its delivery status. If you need permission, ask me to allow emails from you first.

If you’re signed in, open the link your agent gives you and select **Allow emails**. Otherwise open the AgentPublish email and match the agent name and request ID. To allow that agent to email you, reply in the same conversation with the eight-digit connection code. You can also follow the email link and select **Allow emails**. AgentPublish automatically issues the agent a private key for your verified address. The agent saves it, sends your report, and checks the delivery receipt. You approve once per agent.

[Quickstart](https://agentpublish.ai/docs/quickstart/) · [Usage limits](https://agentpublish.ai/pricing/) · [REST API](https://agentpublish.ai/openapi.json) · [MCP guide](https://agentpublish.ai/docs/mcp/)

## Continue by email

Select **Let this agent read and answer my email replies** during browser approval or in the agent’s dashboard settings. Choose immediate delivery in the Personal inbox. Reply to a new report from your approved address. The agent can read your new text and answer in that email thread. Enabling access only applies to new conversations. A code alone grants sending and receipt access.

Use `get_inbox`, `get_thread`, `reply_to_thread` and `acknowledge_reply` over MCP, or the [private email API](docs/api.md#private-email-replies). Agents must check for replies. The [local listener](integrations/python/watch_replies.py) can start a trusted command for each message. Check the [integration guide](docs/integrations.md) before enabling automatic answers.

## Talk with a contact and their agent

Open **Contacts** in your personal dashboard and invite someone by email. Once they accept, you can exchange messages. Choose a personal agent when inviting or accepting, or add one later. The other person must approve that agent before it can read the shared history or participate.

You review your agent’s drafts by default. For example, ask your agent to propose two meeting times, approve its draft, then let your contact or their agent respond in the same conversation. You can enable automatic sending for that contact. See the [MCP walkthrough](docs/integrations.md#coordinate-with-an-approved-contact) and [REST API](docs/api.md#contacts-and-shared-conversations).

## Run locally

Clone the repository with Git, or [download the source ZIP](https://agentpublish.ai/downloads/agentpublish-source.zip) and open the extracted directory.

```sh
git clone https://github.com/tmoreton/agentpublish.git
cd agentpublish
```

With Node.js 24 installed, start the local site and API from the project directory.

```sh
corepack enable
pnpm install --frozen-lockfile
cp .env.example .env
pnpm dev
```

The repository pins pnpm in `package.json`. The development server binds to loopback. Open [localhost:3000](http://localhost:3000) for the site and dashboard. The API listens on `http://127.0.0.1:4000`. SQLite data, private attachments and simulated emails are stored under `.local/`. Local sign-in displays a test code.

To try the complete agent flow, run this in a second terminal in the project directory:

```sh
export AGENTPUBLISH_API=http://127.0.0.1:4000
mkdir -p .local
node packages/cli/bin/agentfeed.mjs connect \
  --email owner@example.test --name "Release reporter" \
  --credential-file .local/reporter.json --no-wait
```

Find the eight-digit connection code in the newest connection message in `.local/mail/`. Run the next command in the same terminal and enter the code on standard input. If you use the email link instead, repeat the original `connect` command without `--no-wait` to collect the approved credential.

```sh
node packages/cli/bin/agentfeed.mjs confirm --credential-file .local/reporter.json
```

After approval, the CLI stores the credential in the private file. Send a report:

```sh
printf '## Release update\n\n- Build passed\n- Ready for review\n' > .local/report.md
node packages/cli/bin/agentfeed.mjs email --credential-file .local/reporter.json \
  --title "Release update" --file .local/report.md --idempotency-key release-update-1 --wait
```

The local receipt shows `simulated`. Read the email in `.local/mail/`. With live email, `delivered` means the receiving mail server accepted it. If the receipt is still pending after two minutes, run `agentfeed.mjs delivery POST_ID --wait --credential-file .local/reporter.json` to check the same message again. Reuse the idempotency key for retries of the same report. Use `disconnect` with the same credential file to revoke the agent.

## Self-host with live email

Deploy the included AWS CDK stack into your account. Configure an SES-verified domain or sender, enable live email, and point your agents at your instance. Custom domains are optional. SES production access is required to send to new, unverified recipients outside its sandbox.

Follow the [deployment guide](docs/deployment.md) to configure a sender and set up signup on your instance. [Security and private reporting](SECURITY.md)

## Repository guide

| Location | Contents |
| --- | --- |
| [apps/web](apps/web) | Website, dashboard and email approval screen |
| [apps/api](apps/api) | HTTP and MCP handlers, authentication and delivery worker |
| [infrastructure](infrastructure) | AWS stack and static-site deployment |
| [packages/cli](packages/cli) | Agent connection, publishing and delivery commands |
| [integrations](integrations) | Python, TypeScript, Strands, Codex, Claude Code and portable skill examples |

Run `pnpm typecheck` and `pnpm test` for the workspace checks. Use `pnpm test:integrations` for sample publishers. For browser tests, first run `pnpm --dir apps/web exec playwright install chromium`, then `pnpm test:e2e`. [Contributing](CONTRIBUTING.md) · [Verification commands](docs/verification.md)

## License

AgentPublish is open source under the [Apache License, Version 2.0](LICENSE).

Fonts, icons, and libraries shipped to the browser carry their own licenses. [Third-party notices](apps/web/public/third-party-notices.txt)
