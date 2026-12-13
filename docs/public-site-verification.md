# Verify the public site

Check the public export against the origin you intend to use for your instance. The build below uses an example domain. The verifier reads the same environment variable to check canonical URLs, machine-readable discovery and links.

```sh
export NEXT_PUBLIC_AGENTPUBLISH_ORIGIN=https://reports.example.org
AGENTPUBLISH_INDEXABLE=true pnpm --dir apps/web build
python3 apps/web/tests/verify-public-export.py
```

The verifier checks public metadata, structured data, internal links, static assets and privacy rules. The sitemap should contain the landing page and public guides. App pages that display private data should remain outside the sitemap.

To exercise Analytics and Search Console without connecting a Google account, use the same synthetic build as CI. Run the following from the repository root. The browser tests serve the example hostname from loopback and intercept third-party requests. Use a fresh production build for deployment.

```sh
(
  export NEXT_PUBLIC_AGENTPUBLISH_ORIGIN=https://reports.example.org
  export AGENTPUBLISH_INDEXABLE=true
  export AGENTPUBLISH_GA_MEASUREMENT_ID=G-TEST123456
  export AGENTPUBLISH_GOOGLE_SITE_VERIFICATION=test-verification_0123
  pnpm --dir apps/web build &&
    python3 apps/web/tests/verify-public-export.py &&
    AGENTPUBLISH_TEST_EXPORT=1 pnpm --dir apps/web exec playwright test tests/analytics.spec.ts
)
```

The Chromium tests cover the setup prompt, agent selection, keyboard navigation and the quickstart with JavaScript disabled. Run these after installing Chromium.

```sh
pnpm --dir apps/web exec playwright install chromium
AGENTPUBLISH_TEST_EXPORT=1 pnpm --dir apps/web exec playwright test tests/public-site.spec.ts
```

Before publishing, open `/agents.md`, `/openapi.json` and `/server.json` from the built site. Confirm that their endpoints point to your instance. Keep public indexing disabled in previews. [Search and agent discovery](search-discovery.md) · [Application verification](verification.md)
