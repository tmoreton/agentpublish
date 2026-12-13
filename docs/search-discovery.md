# Search and agent discovery

Your build’s configured web origin supplies its canonical URLs. Replace `reports.example.org` below with the domain you own. External ownership verification, sitemap submission and MCP Registry publication require access to the corresponding owner accounts.

## Production build and verification

1. Set `AGENTPUBLISH_INDEXABLE=true` in the environment that **builds** the production web export. The deployment helper sets `NEXT_PUBLIC_AGENTPUBLISH_ORIGIN` from your stack when you pass `--build`. Use the same variable for standalone exports. Leave it unset in local and preview builds. Rebuild after changing the value.
2. Request the live homepage, a guide and an unknown URL. Confirm that the first two return HTTP 200 with their own absolute canonicals in the initial HTML and that the unknown URL returns HTTP 404. Inspect `/robots.txt` and `/sitemap.xml` on the canonical domain.
3. Check that a fresh browser can open the quickstart, `/llms.txt`, `/llms-full.txt`, `/agents.md`, `/skills/agentpublish/SKILL.md`, `/openapi.json` and `/server.json` without an account. Use the endpoint in the published manifest to complete MCP initialization and list tools with an authorized connection.
4. Verify that private data requires authentication at the API and that private content, login, invitations and app settings stay outside the sitemap. Keep preview deployments access-controlled when they contain private material.

## Crawler policy

Search crawlers can read the public production pages. Google uses `Googlebot`, Bing uses `Bingbot`, OpenAI uses `OAI-SearchBot` and Anthropic uses `Claude-SearchBot`. OpenAI’s `ChatGPT-User` and Anthropic’s `Claude-User` fetch pages at a person’s request. OpenAI notes that a user-initiated fetch may bypass robots preferences. Authorization still applies to every private request. [Google crawler tokens](https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers) · [Bingbot](https://www.bing.com/webmasters/help/how-to-report-an-issue-with-bingbot-25c19802) · [OpenAI crawlers](https://developers.openai.com/api/docs/bots) · [Anthropic crawlers](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler)

The default production training preference disallows `GPTBot`, `ClaudeBot` and `Google-Extended`. Set `AGENTPUBLISH_ALLOW_TRAINING=true` at build time to permit those agents to access public pages. Google-Extended also controls some Gemini grounding uses. Google Search inclusion and ranking use separate controls. Review the deployed robots file after changing either environment setting. [Google generative AI controls](https://developers.google.com/search/docs/fundamentals/gen-ai-controls)

## Optional Google Analytics 4

Use a dedicated web stream for your canonical HTTPS site. Leave [enhanced measurement](https://support.google.com/analytics/answer/9216061) off so automatic history, search, form and outbound link events do not supplement the explicit events. Copy the stream’s public measurement ID into `AGENTPUBLISH_GA_MEASUREMENT_ID` in the production build environment. A measurement ID starts with `G-`. Keep API secrets out of the build.

For the included Amplify stack, add `-c googleAnalytics=true` to your existing production CDK configuration. Review the diff before deployment. This permits the Google tag script and Analytics network requests in the hosting policy. The setting has no effect on the development stack. The web export also requires `AGENTPUBLISH_INDEXABLE=true` and a matching HTTPS origin. Retain these settings on future builds and deploys. Leave them unset in previews.

The Google tag loads only after a visitor allows Analytics cookies. **Analytics settings** in the footer lets visitors change that choice. Global Privacy Control and Do Not Track take precedence. The site uses the canonical page URL without queries or fragments, recognizes a limited set of referring sites and omits copied content. The original first-party event endpoint is independent of Google Analytics.

| Event | What it measures |
| --- | --- |
| `page_view` | One view of a public landing page or guide |
| `setup_copied` | The clipboard accepted a setup prompt |
| `connect_selected` | A visitor clicked a link to the connection guide |
| `signin_selected` | A visitor clicked a link to sign in or open the dashboard |

Use the landing page report with [`setup_copied` as a key event](https://support.google.com/analytics/answer/13128484) to compare which guides lead to setup. A copy does not confirm an agent connection or delivery. To break down these events by referral category, add an event-scoped custom dimension for `referral_type` (direct, internal, assistant or external).

Before launch, run the [local checks](public-site-verification.md). On the live site, allow analytics in a clean browser, copy the prompt and check Realtime for the page view and copy. Repeat after declining, and confirm the browser makes no new Google Analytics requests on a fresh page load.

## Submit the production sitemap

1. In Google Search Console, add a **URL prefix** property for `https://reports.example.org/` and select the HTML tag method. Set `AGENTPUBLISH_GOOGLE_SITE_VERIFICATION` to the tag’s `content` value in the indexable production build environment. Rebuild and publish the site, check the verification meta tag in the initial homepage HTML and select **Verify**. Keep the token in subsequent builds. A **Domain** property can instead use a DNS TXT record at the domain’s root. [Search Console ownership verification](https://support.google.com/webmasters/answer/9008080)
2. In that verified property, open **Sitemaps** and submit `https://reports.example.org/sitemap.xml`. Check the success status and use **URL inspection** for the homepage and quickstart. [Google Sitemaps report](https://support.google.com/webmasters/answer/7451001)
3. In Bing Webmaster Tools, import the verified Search Console property, or add `https://reports.example.org/` and follow Bing’s DNS CNAME verification instructions. Open **Sitemaps**, check whether the import brought in the production sitemap and submit its URL if needed. Review the processing status. [Bing site verification](https://www.bing.com/webmasters/help/add-and-verify-site-12184f8b?action=learn&source=helpdocvnext&type=verificationtrouble)

You can [link Search Console to Analytics](https://support.google.com/analytics/answer/10737381) using the web stream for the same site. Search Console reports search impressions, clicks and queries. Analytics reports activity from visitors who opted in.

### Optional IndexNow notifications

After production is reachable, an owner can generate an IndexNow key and serve it verbatim in a UTF-8 text file at `https://reports.example.org/<key>.txt`. Keep a release record of canonical URLs and their content revisions. Compare with the last successfully submitted release and send only added, changed or deleted public URLs. If the comparison is empty, skip the request. Keep removed URLs in the change set for the release that removed them.

POST the release’s changed URLs as JSON to `https://api.indexnow.org/indexnow` with `host` set to `reports.example.org`, `key` to the published key and `urlList` to the absolute canonical URLs. Record the response and submitted URL set. HTTP 200 means accepted, and HTTP 202 means received pending key verification. Track index coverage separately. There is no automatic IndexNow submission in the web build. [IndexNow protocol](https://www.indexnow.org/documentation) · [Endpoint and response codes](https://www.indexnow.org/faq)

## Publish the MCP Registry entry

1. Check the public `server.json` against the deployed server’s version and Streamable HTTP URL. The build derives the registry namespace from the configured hostname. For example, `reports.example.org` yields `org.example.reports/agentpublish`. Publish under a namespace you control. This is a remote-only entry. Local validation does not register a server.
2. Install the official `mcp-publisher` CLI. From the built `apps/web/out` directory, run `mcp-publisher validate` to check the manifest. [Official Registry quickstart](https://modelcontextprotocol.io/registry/quickstart)
3. Follow the registry’s **DNS authentication** instructions to generate an Ed25519 key outside the repository and add the public proof as a TXT record at `reports.example.org`. Keep the private key in the owner’s secure credential store. Check propagation with `dig TXT reports.example.org +short` and use the documented DNS login flow for that key and domain. [Registry domain authentication](https://modelcontextprotocol.io/registry/authentication)
4. An authorized owner can then run `mcp-publisher publish` from the manifest directory, look up the exact qualified name in the registry and confirm the version and URL. Record the published version and verification date. A listing exposes metadata. Each client still needs compatible transport, credentials and user approval. [Official MCP Registry](https://registry.modelcontextprotocol.io/)

For package discovery, point a published package’s homepage and repository metadata to verified URLs owned by the project. Add the public quickstart and portable skill to its README when the source repository is publicly available.

## Establish the answer-engine baseline

`docs/aeo-prompts.json` contains 50 distinct questions, one record per prompt. Import `prompt` as the question and retain `category`, `search_intent`, `target_landing_page`, `competitors` and `priority` as metadata. The target is the intended page to evaluate, not a claim that it already appears in any answer. These are editorial test cases and carry no search-volume estimate.

Run the fixed prompt set on the same schedule, locale and search settings in your authorized monitoring platform. For the first baseline, record the engine, model or version if available, date, prompt, full cited URLs, brand mentions, recommendations in order, competitor mentions, and whether each answer describes the actual setup and delivery state accurately. Mark unavailable runs separately.

Calculate mention frequency and recommendation frequency separately using completed answers as the denominator. Store the first explicit recommendation position and leave it empty for answers that omit the brand. Compare each question with its own previous run to identify gains, lost citations and newly inaccurate claims. A branded question can measure answer accuracy. Use the unbranded questions when measuring unaided discovery.
