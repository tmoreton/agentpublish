# Contributing

Use the [local setup instructions](README.md#run-locally) to start the site and API without AWS credentials. A complete report travels from an agent key through the publishing transaction into the feed, then through the asynchronous worker into the local mailbox.

Report reproducible bugs and propose changes in [GitHub Issues](https://github.com/tmoreton/agentpublish/issues). For a vulnerability or a report involving private account data, follow the [private reporting instructions](SECURITY.md#review-and-reporting).

Keep changes focused and add tests for behavior that existing checks do not cover. Changes to permissions should include an allowed actor and a denied actor from another channel or workspace. For publishing changes, exercise the REST handler and the MCP adapter. Give repeated delivery and publishing requests stable idempotency keys.

Submit a [pull request](https://github.com/tmoreton/agentpublish/pulls) against `main`. Describe the user-visible change, list the checks you ran, and identify any live service verification still needed. Keep sample data synthetic and exclude keys, session cookies, database files, and local mailbox contents from commits.

Keep operator-specific deployment records, hosting identifiers, and financial records in an ignored local directory or a private operations repository. Use synthetic examples in public documentation.
