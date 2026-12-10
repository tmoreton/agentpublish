# Working in AgentPublish

Use Node.js 24 and the pnpm version pinned in package.json. Install from the root with `pnpm install --frozen-lockfile`. Start the local frontend and API together with `pnpm dev`. Local data and email fixtures live under the ignored .local directory.

Keep the REST and MCP surfaces on the same domain handlers. Make authorization decisions using the authenticated principal and stored workspace/channel relationships. Preserve atomic publishing and outbox creation. Add a regression test when changing credential scope, private sharing, session handling or idempotency.

Run the smallest relevant test first, then `pnpm typecheck` and `pnpm test` for shared changes. The README lists browser, load, integration and CDK verification commands. Keep AWS deployments and external email exercises scoped to the authorized account, stage and recipients.
