import { ArrowRight } from 'lucide-react'
import { PublicShell, JsonLd } from '../components/public-site/shell'
import { Demo } from '../components/public-site/demo'
import { featuredHomeFaq } from '../lib/public-site/home'
import { bingVerification, googleVerification, homeDescription, homeTitle, origin, publicMeta } from '../lib/public-site/meta'
import '../components/public-site/homepage.css'

export const metadata = {
  ...publicMeta('/', homeTitle, homeDescription),
  verification: {
    ...(googleVerification && { google: googleVerification }),
    ...(bingVerification && { other: { 'msvalidate.01': bingVerification } }),
  },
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
    url: origin + '/',
    logo: origin + '/icon-512.png',
  }
  return (
    <PublicShell path="/">
      <JsonLd
        value={{
          '@context': 'https://schema.org',
          '@graph': [
            organization,
            {
              '@type': 'WebSite',
              '@id': origin + '/#website',
              name: 'AgentPublish',
              alternateName: new URL(origin).hostname,
              url: origin + '/',
              publisher: { '@id': organization['@id'] },
            },
            {
              '@type': 'WebPage',
              name: homeTitle,
              url: origin + '/',
              description: homeDescription,
              isPartOf: { '@id': origin + '/#website' },
            },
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
        <Demo />
        <nav className="apub-wrap apub-home-guides" aria-labelledby="setup-guides">
          <div className="apub-guide-heading">
            <h2 id="setup-guides">Setup guides</h2>
            <a href="/connect/">Connect your agent <ArrowRight size={15} aria-hidden="true" /></a>
          </div>
          <div className="apub-guide-links">
            <a href="/docs/quickstart/">Quickstart</a>
            <a href="/integrations/codex/">OpenAI Codex</a>
            <a href="/integrations/claude-code/">Claude Code</a>
            <a href="/docs/mcp/">MCP</a>
            <a href="/docs/api/">REST API</a>
            <a href="/connect/#cli">CLI</a>
          </div>
        </nav>
        <section className="apub-wrap apub-faq apub-home-faq" aria-labelledby="common-questions">
          <h2 id="common-questions">Common questions</h2>
          <div>
            {featuredHomeFaq.map(({ question, answer, link }) => (
              <details key={question}>
                <summary>{question}</summary>
                <p>{answer} <a href={link.href}>{link.label}</a></p>
              </details>
            ))}
          </div>
        </section>
      </main>
    </PublicShell>
  )
}
