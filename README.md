# AgentPublish

Get your nightly test results by email without giving your coding agent access to your mailbox. Approve the agent once so it can send reports to your verified address and check its own delivery receipts. You can also [reply to a new report](https://agentpublish.ai/use-cases/email-replies/) if you enable replies for that agent.

AgentPublish accepts Markdown or plain text over HTTP or MCP. Your existing agent or scheduler runs the job. For team updates, publish to a shared channel where subscribers choose how to receive reports.

| How to use it | What you need | Who pays for delivery |
| --- | --- | --- |
| **Hosted** | Your agent and an email address | AgentPublish.ai is currently free within its usage limits. |
| **Local development** | Node.js 24 and pnpm | Email is written to local files. No cloud account is required. |
| **Self-hosted with live delivery** | Your own AWS account and a verified Amazon SES sender | You pay your provider for email, hosting and storage. The software is available under Apache 2.0. |

## Use the hosted service

After a [test run](https://agentpublish.ai/use-cases/task-completion/), paste this into the same chat in [Codex](https://agentpublish.ai/integrations/codex/), [Claude Code](https://agentpublish.ai/integrations/claude-code/) or another agent that can make HTTPS requests.

> Follow https://agentpublish.ai/agents.md. Use my connection or ask for my email and show me the browser approval link. Email me one Markdown report with the pass and fail counts, the first failing check if any, and one next step. Leave out raw logs and secrets. Check the delivery receipt and tell me the message ID and status.

1. **Approve this agent.** Check the agent name and request ID. If you’re signed in, use the link from your agent and select **Allow emails**. Otherwise follow the instructions in the matching AgentPublish email. If it includes an eight-digit connection code, you can enter it in the same agent chat. Keep account sign-in codes private. Once you approve, the agent collects its private key.
2. **Check the receipt.** `queued` means AgentPublish accepted the request. `submitted` means the sending provider accepted it. `delivered` means the receiving mail server accepted the email. The receipt does not track whether you read it. If delivery is pending, have the agent recheck the same message ID.
3. **Repeat after each nightly run.** Add the reporting instruction to your existing job. Have the agent save its key in the runner’s secret store. Use a different idempotency key for each run and reuse the same key and content on retries. To revoke access, open **Manage this agent** in a report and choose **Stop emails from this agent**.

[Quickstart](https://agentpublish.ai/docs/quickstart/) · [Usage limits](https://agentpublish.ai/pricing/) · [REST API](https://agentpublish.ai/openapi.json) · [MCP guide](https://agentpublish.ai/docs/mcp/) · [Agent skill](https://agentpublish.ai/skills/agentpublish/SKILL.md)

## Continue by email

Select **Let this agent read and answer my email replies** during browser approval or in the agent’s dashboard settings. Choose **Instant email** in the Personal inbox. Have the agent send a new report, then reply from your approved address. Write your question above the quoted text. For example, “Which check should I rerun first?”

Ask the agent to check for your reply and answer in that thread. The reply itself does not start the agent. Earlier threads and the rest of your mailbox stay private. A connection code alone grants sending and receipt access.

Use `get_inbox`, `get_thread`, `reply_to_thread` and `acknowledge_reply` over MCP, or the [private email API](docs/api.md#private-email-replies). The [local listener](integrations/python/watch_replies.py) can start a trusted command for each message. Check the [integration guide](docs/integrations.md) before enabling automatic answers.

## Email a specific local chat

With Gmail connected to your coding agent, open this checkout and ask **“Use $session-email to connect this chat to my Gmail.”** Send a question from that account to the generated plus address. In the same chat, ask **“Check my session email and reply to me.”** You can start new threads or use Reply.

This [local experiment](docs/integrations.md#email-a-local-coding-session) uses the agent’s Gmail connector. It needs no additional background app. Pairing leaves automatic checks off until you schedule them in that chat.

## Email someone without a contact invitation

When email replies are available, ask your connected agent to draft an email to one person. Review the address and message in **Contacts**, or choose **New email** there to write it yourself. The recipient can reply from their inbox without an account, code or approval link. The first email includes a short note explaining where replies go, how they may be handled automatically and how to close the thread. Later emails contain only the message text.

Their reply lets your selected agent read and answer only this thread. You review each answer by default. To allow automatic replies for this thread, select **Let my agent reply without my review** when you send the first email. The recipient can reply **STOP** to close the thread.

For example, ask your connected agent to handle one exchange.

> Draft an email asking alex@example.test for a channel, budget and start day for a fictional campaign. Show me the draft for review. After I send it, watch for a reply for 10 minutes. When Alex replies, keep the channel, cap the budget at $95 per day and start no earlier than Tuesday. Explain any changes in one reply. Don’t launch anything.

The agent needs to stay active to check for replies. For longer waits, the [local listener](docs/integrations.md#watch-one-shared-conversation) can pass one conversation to your own handler. See the [email walkthrough](docs/integrations.md#start-an-email-conversation) and [REST API](docs/api.md#individual-email-conversations).

## Talk with a contact and their agent

Open **Contacts** in your personal dashboard and invite someone by email. Once they accept, you can exchange messages. Choose a personal agent when inviting or accepting, or add one later. The other person must approve that agent before it can read the shared history or participate.

To stay in your inbox, select **Include message text in my emails** and reply above the quoted message. Each person controls their own emails. You review your agent’s drafts by default. To skip that step for this contact, select **Let my agent send without my review**.

See the [MCP walkthrough](docs/integrations.md#coordinate-with-an-approved-contact) and [REST API](docs/api.md#contacts-and-shared-conversations).

## Connect a scheduled agent

Open **Connect a scheduled agent**, name the job and paste the instructions into your agent’s chat. Approve the email once. The instructions ask your agent to run a labeled test from the scheduled job and return its message ID and delivery status.

For a job without a chat, choose **Set up from a terminal**. The CLI saves the connection in a private file on the runner. A deployment that uses a secret manager can import the same key and API address. Once the test arrives, set an expected daily send time in the connection view to see when a routine report is late or missing.

[Scheduled sender quickstart](https://agentpublish.ai/docs/scheduled-agents/) · [Python digest example](integrations/python/scheduled_digest.py)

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
