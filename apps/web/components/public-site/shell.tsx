import type { ReactNode } from 'react'
import { Menu } from 'lucide-react'
import { PublicMetrics } from './metrics'
import { measurementId, sourceRepository, url } from '../../lib/public-site/meta'
import './public.css'
import './connection.css'

export function Wordmark() {
  return (
    <a className="apub-wordmark" href="/" aria-label="AgentPublish homepage">
      <img src="/brand/mark.svg" width="33" height="33" alt="" />
      AgentPublish
    </a>
  )
}
export function AirmailArt({ compact = false }: { compact?: boolean }) {
  return (
    <div className="apub-art">
      <img
        src="/brand/airmail.webp"
        srcSet="/brand/airmail-360.webp 360w, /brand/airmail-640.webp 640w, /brand/airmail.webp 1100w"
        sizes={compact ? '176px' : '(max-width: 600px) 70vw, (max-width: 1300px) 43vw, 565px'}
        width="900"
        height="600"
        fetchPriority="high"
        alt={compact ? '' : 'An engraved paper envelope in flight'}
      />
    </div>
  )
}

const navigation = [
  ['Docs', '/docs/'],
  ['Integrations', '/integrations/'],
  ['Use cases', '/use-cases/'],
]
const footerGroups = [
  {
    title: 'Explore',
    items: [
      ...navigation,
      ['Comparisons', '/alternatives/'],
    ],
  },
  {
    title: 'Resources',
    items: [
      ['Agent instructions', '/agents.md'],
      ['Usage limits', '/pricing/'],
      ['Support', '/support/'],
      ['AgentPublish on GitHub', sourceRepository],
    ],
  },
]
const policies = [
  ['Security', '/security/'],
  ['Privacy', '/privacy/'],
  ['Terms', '/terms/'],
  ['Acceptable use', '/acceptable-use/'],
]

function Policies({ path }: { path?: string }) {
  return (
    <nav aria-label="Policies" className="apub-wrap apub-footer-policies">
      {policies.map(([name, href]) => <a key={href} href={href}>{name}</a>)}
      {path && <PublicMetrics canonical={url(path)} measurementId={measurementId} />}
    </nav>
  )
}

export function ConnectionShell({ children, approval = false }: { children: ReactNode; approval?: boolean }) {
  return (
    <div className="apub-site apub-connect">
      <header className="apub-wrap apub-header-inner">
        <Wordmark />
        <a href="/support/">Help</a>
      </header>
      <main id="main" className={approval ? 'apub-wrap ap' : 'apub-wrap'}>
        {children}
      </main>
      <footer className="apub-footer">
        <Policies path={approval ? undefined : '/connect'} />
      </footer>
    </div>
  )
}

export function PublicShell({ children, path, workspace = false }: {
  children: ReactNode
  path?: string
  workspace?: boolean
}) {
  const links = navigation.map(([name, href]) => (
    <a key={href} href={href} aria-current={path + '/' === href ? 'page' : path?.startsWith(href) ? 'location' : undefined}>
      {name}
    </a>
  ))
  return (
    <div className="apub-site">
      <header className="apub-header">
        <div className="apub-wrap apub-header-inner">
          <Wordmark />
          <nav className="apub-desktop-nav" aria-label="Main navigation">
            {links}
          </nav>
          <div className="apub-header-actions">
            <a className="apub-github" href={sourceRepository} aria-label="AgentPublish on GitHub" title="AgentPublish on GitHub">
              <img src="/brand/github-mark.svg" width="24" height="24" alt="" />
            </a>
            <a href="/login/" className="apub-signin">
              Sign in
            </a>
            {path === '/' ? (
              <a href="/connect/" className="apub-btn apub-secondary apub-small" aria-label="Connect your agent">Connect</a>
            ) : (
              <a href={workspace ? '/dashboard/' : '/connect/'} className="apub-btn apub-primary apub-small">
                {workspace ? 'Workspace' : 'Get started'}
              </a>
            )}
            <details className="apub-mobile-nav">
              <summary aria-label="Navigation menu">
                <Menu size={22} />
              </summary>
              <nav aria-label="Mobile navigation">
                {links}
                <a href="/login/">Sign in</a>
              </nav>
            </details>
          </div>
        </div>
      </header>
      {children}
      <footer className="apub-footer">
        <div className="apub-wrap apub-footer-grid">
          <Wordmark />
          {footerGroups.map((group) => (
            <div key={group.title}>
              <h2>{group.title}</h2>
              {group.items.map(([name, href]) => (
                <a className="apub-footer-link" href={href} key={name}>
                  {name}
                </a>
              ))}
            </div>
          ))}
        </div>
        <Policies path={workspace ? undefined : path} />
      </footer>
    </div>
  )
}
export function JsonLd({ value }: { value: unknown }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(value).replace(/</g, '\\u003c') }}
    />
  )
}
