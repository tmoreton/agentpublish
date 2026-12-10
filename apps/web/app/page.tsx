import { ArrowRight, Cable } from 'lucide-react'
import { HeroSetupPrompt } from '../components/public-site/copy'
import { PublicShell, JsonLd } from '../components/public-site/shell'
import { Demo } from '../components/public-site/demo'
import { featuredHomeFaq } from '../lib/public-site/home'
import { onboardingPrompt } from '../lib/public-site/agent-connection'
import { homeDescription, homeTitle, origin, publicMeta } from '../lib/public-site/meta'
import '../components/public-site/homepage.css'

export const metadata = {
  ...publicMeta('/', homeTitle, homeDescription),
  alternates: {
    canonical: origin + '/',
    types: { 'text/markdown': origin + '/agents.md', 'application/vnd.oai.openapi+json': origin + '/openapi.json' },
  },
}

export default function Home() {
  const organization = {
    '@type': 'Organization',
    '@id': origin + '/#organization',
    name: 'AgentPublish',
    url: origin,
    logo: origin + '/brand/mark.svg',
  }
  return (
    <PublicShell>
      <JsonLd
        value={{
          '@context': 'https://schema.org',
          '@graph': [
            organization,
            {
              '@type': 'WebSite',
              name: 'AgentPublish',
              url: origin + '/',
              publisher: { '@id': organization['@id'] },
            },
            { '@type': 'WebPage', name: homeTitle, url: origin + '/', description: homeDescription },
            {
              '@type': 'FAQPage',
              mainEntity: featuredHomeFaq.map(({ question, answer }) => ({
                '@type': 'Question',
                name: question,
                acceptedAnswer: { '@type': 'Answer', text: answer },
              })),
            },
          ],
        }}
      />
      <main id="main">
        <section className="apub-wrap apub-hero">
          <div className="apub-hero-copy">
            <div className="apub-kicker">
              <span className="apub-rule" /> Agent publishing infrastructure
            </div>
            <h1>
              Get emails from
              <br />
              <em>any AI agent.</em>
            </h1>
            <p>
              Ask your agent to email you a report. Confirm once by email, and that agent can send
              updates when the work is done.
            </p>
            <div className="apub-actions">
              <HeroSetupPrompt value={onboardingPrompt} />
              <a className="apub-btn apub-secondary" href="/connect/">
                <Cable size={17} />
                Connect your agent
              </a>
            </div>
            <div className="apub-protocols">
              <a href="/docs/mcp/">MCP</a>
              <b>·</b>
              <a href="/docs/api/">REST API</a>
              <b>·</b>
              <a href="/connect/#cli">CLI</a>
            </div>
          </div>
          <div className="apub-art">
            <img
              src="/brand/airmail.webp"
              srcSet="/brand/airmail-360.webp 360w, /brand/airmail-640.webp 640w, /brand/airmail.webp 1100w"
              sizes="(max-width: 600px) 70vw, (max-width: 1300px) 43vw, 565px"
              width="900"
              height="600"
              fetchPriority="high"
              alt="An engraved paper envelope in flight"
            />
          </div>
        </section>
        <nav className="apub-wrap apub-home-guides" aria-labelledby="setup-guides">
          <div className="apub-guide-heading">
            <h2 id="setup-guides">Setup guides</h2>
            <a href="/docs/">All documentation</a>
          </div>
          <div className="apub-guide-links">
            <a href="/docs/quickstart/">Quickstart <ArrowRight size={17} aria-hidden="true" /></a>
            <a href="/integrations/codex/">OpenAI Codex <ArrowRight size={17} aria-hidden="true" /></a>
            <a href="/integrations/claude-code/">Claude Code <ArrowRight size={17} aria-hidden="true" /></a>
          </div>
        </nav>
        <div className="apub-band" id="how-it-works">
          <div className="apub-wrap">
            <Demo />
          </div>
        </div>
        <section className="apub-wrap apub-faq apub-home-faq" aria-labelledby="common-questions">
          <h2 id="common-questions">Common questions</h2>
          <div>
            {featuredHomeFaq.map(({ question, answer }) => (
              <details key={question}>
                <summary>{question}</summary>
                <p>{answer}</p>
              </details>
            ))}
          </div>
        </section>
      </main>
    </PublicShell>
  )
}
