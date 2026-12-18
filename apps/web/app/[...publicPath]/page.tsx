import { notFound } from 'next/navigation'
import { BookOpen, ChevronDown, ChevronRight } from 'lucide-react'
import { AirmailArt, ConnectionShell, PublicShell, JsonLd } from '../../components/public-site/shell'
import { CodeBlock, CopyButton } from '../../components/public-site/copy'
import { ConnectPicker } from '../../components/public-site/connect'
import { firstEmailSteps, isSetupPrompt, onboardingPrompt } from '../../lib/public-site/agent-connection'
import { directories, guideAt, guides, sectionHome } from '../../lib/public-site/registry'
import { publicMeta, url } from '../../lib/public-site/meta'
import type { Guide } from '../../lib/public-site/types'
import './docs.css'

type PageProps = { params: Promise<{ publicPath: string[] }> }
export const dynamicParams = false
export const generateStaticParams = () =>
  guides.map((guide) => ({ publicPath: guide.path.slice(1).split('/') }))
export async function generateMetadata({ params }: PageProps) {
  const guide = guideAt('/' + (await params).publicPath.join('/'))
  if (!guide) notFound()
  return publicMeta(guide.path, guide.title, guide.description)
}
function href(path: string) {
  if (!path.startsWith('/') || path.includes('#') || path.includes('?') || /\.[a-z]+$/i.test(path))
    return path
  return path.replace(/\/$/, '') + '/'
}
type DocLink = { label: string; href: string }

function SectionNav({ guide, isDirectory }: { guide: Guide; isDirectory: boolean }) {
  const parent = sectionHome[guide.group]
  const links: DocLink[] = isDirectory
    ? directories.filter((entry) => entry.path !== guide.path).map((entry) => ({ label: entry.group, href: href(entry.path) }))
    : [
        ...(guide.path === '/docs/quickstart' ? [
          { label: 'Prompt for your agent', href: '#agent-prompt' },
          { label: 'Your first email', href: '#first-email' },
          { label: 'Connect a scheduled agent', href: '#scheduled-agent' },
          { label: 'HTTP walkthrough', href: '#http-walkthrough' },
        ] : guide.sections.map((section, i) => ({ label: section.heading, href: '#' + (section.id ?? 'section-' + (i + 1)) }))),
        ...(guide.faq?.length ? [{ label: 'Frequently asked questions', href: '#questions' }] : []),
        ...(guide.related.length ? [{ label: 'Related guides', href: '#related' }] : []),
      ]
  const label = isDirectory ? 'More guides' : 'On this page'
  const navigation = (
    <nav aria-label={label}>
      <ul className="docs-nav-links">
        {links.map((link) => (
          <li key={link.href}>
            <a href={link.href}>{link.label}</a>
          </li>
        ))}
      </ul>
      <div className="docs-nav-extra">
        {isDirectory ? (
          <>
            <a href="/connect/">Connect your agent</a>
            <a href="/agents.md">Agent instructions (Markdown)</a>
          </>
        ) : (
          <a href={href(parent)}>
            {guideAt(parent)?.group ?? 'Documentation'} overview
          </a>
        )}
      </div>
    </nav>
  )
  return (
    <>
      <aside className="docs-sidebar">
        <div className="docs-nav-label">{label}</div>
        {navigation}
      </aside>
      <details className="docs-mobile-nav">
        <summary>{label}<ChevronDown aria-hidden="true" size={16} /></summary>
        {navigation}
      </details>
    </>
  )
}

const directoryLinkTitles: Record<string, string> = {
  '/docs/api': 'REST API',
  '/docs/mcp': 'MCP setup',
  '/docs/agents': 'Agent instructions',
  '/docs/authentication': 'Permissions',
  '/docs/cli': 'CLI',
  '/mcp': 'MCP server',
  '/send-email-from-ai-agent': 'Sending email',
  '/pricing': 'Pricing and limits',
  '/integrations': 'All integrations',
  '/integrations/codex': 'OpenAI Codex',
  '/integrations/claude-code': 'Claude Code',
  '/integrations/chatgpt': 'ChatGPT',
  '/integrations/gemini-cli': 'Gemini CLI',
  '/integrations/openclaw': 'OpenClaw',
  '/integrations/strands': 'AWS Strands Agents',
  '/integrations/python': 'Python',
  '/integrations/typescript': 'TypeScript',
  '/integrations/rest-api': 'HTTP / REST',
  '/use-cases/agent-notifications': 'Agent notifications',
  '/use-cases/task-completion': 'Task completion',
  '/use-cases/email-replies': 'Email replies',
  '/use-cases/daily-digests': 'Daily digests',
  '/use-cases/client-reporting': 'Client reports',
  '/use-cases/team-updates': 'Team updates',
  '/use-cases/research-reports': 'Research reports',
  '/use-cases/deployment-notifications': 'Deployment notifications',
  '/use-cases/multiple-agents': 'Updates from multiple agents',
  '/use-cases/publishing': 'Publishing to subscribers',
  '/use-cases/email-attachments': 'Email attachments',
  '/alternatives/agentmail': 'AgentMail',
  '/alternatives/resend': 'Resend',
  '/alternatives/novu': 'Novu',
  '/alternatives/gmail': 'Gmail',
  '/alternatives/smtp': 'Direct SMTP',
}

function DirectoryBody({ guide }: { guide: Guide }) {
  const quickstart = guide.path === '/docs' ? guideAt('/docs/quickstart') : undefined
  return (
    <>
      {quickstart && (
        <a className="docs-quickstart" href={href(quickstart.path)}>
          <span className="docs-quickstart-icon"><BookOpen aria-hidden="true" size={23} strokeWidth={1.6} /></span>
          <span>
            <span className="docs-nav-label">Quickstart</span>
            <strong>Send your first email</strong>
          </span>
        </a>
      )}
      {guide.sections.map((section, i) => (
        <section key={section.heading} id={section.id ?? 'section-' + (i + 1)} className="docs-directory-section">
          {guide.sections.length > 1 && <h2>{section.heading === 'Documentation' ? 'Reference' : section.heading}</h2>}
          <ul className="docs-link-grid">
            {section.links?.filter((link) => link.href !== quickstart?.path).map((link) => (
              <li key={link.href}>
                <a href={href(link.href)}>{directoryLinkTitles[link.href] ?? link.label}</a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  )
}

function GuideSections({ guide }: { guide: Guide }) {
  return guide.sections.map((section, i) => (
    <section key={section.heading} id={section.id ?? 'section-' + (i + 1)}>
      <h2>{section.heading}</h2>
      {section.paragraphs?.map((text) => <p key={text}>{text}</p>)}
      {section.steps && <ol>{section.steps.map((step) => <li key={step}>{step}</li>)}</ol>}
      {section.code && <CodeBlock code={section.code} label={guide.path === '/docs/quickstart' ? 'Shell' : undefined} />}
      {section.prompt && (
        <figure className="docs-prompt">
          <figcaption>Example prompt for your agent</figcaption>
          <blockquote>{section.prompt}</blockquote>
          {isSetupPrompt(section.prompt) || guide.path === '/docs/scheduled-agents'
            ? <CopyButton value={section.prompt} label="Copy setup prompt" setup />
            : <CopyButton value={section.prompt} label="Copy prompt" />}
        </figure>
      )}
      {!!section.links?.length && (
        <ul className="docs-inline-links">
          {section.links.map((link) => (
            <li key={link.href}><a href={href(link.href)}>{link.label}</a></li>
          ))}
        </ul>
      )}
    </section>
  ))
}

function GuideBody({ guide }: { guide: Guide }) {
  return (
    <>
      {guide.path === '/docs/quickstart' ? (
        <>
          <section id="agent-prompt" className="docs-agent-prompt">
            <h2>Prompt for your agent</h2>
            <blockquote>{onboardingPrompt}</blockquote>
            <CopyButton value={onboardingPrompt} label="Copy setup prompt" setup />
          </section>
          <section id="first-email">
            <h2>Your first email</h2>
            <ol>{firstEmailSteps.map((step) => <li key={step}>{step}</li>)}</ol>
          </section>
          <section id="scheduled-agent">
            <h2>Connect a scheduled agent</h2>
            <p>Give your existing agent instructions to send a test from the job that prepares your report. You can also connect from a terminal.</p>
            <ul className="docs-inline-links">
              <li><a href="/dashboard/?view=agents&amp;connect=scheduled">Connect a scheduled agent in the dashboard</a></li>
              <li><a href="/docs/scheduled-agents/">Follow the scheduled sender quickstart</a></li>
            </ul>
          </section>
          <details id="http-walkthrough" className="docs-protocol">
            <summary>HTTP walkthrough for developers<ChevronDown aria-hidden="true" size={16} /></summary>
            <GuideSections guide={guide} />
          </details>
        </>
      ) : <GuideSections guide={guide} />}
      {!!guide.faq?.length && (
        <section id="questions" className="docs-faq">
          <h2>Frequently asked questions</h2>
          {guide.faq.map((item) => (
            <details key={item.question}>
              <summary>{item.question}<ChevronDown aria-hidden="true" size={16} /></summary>
              <p>{item.answer}</p>
            </details>
          ))}
        </section>
      )}
      {guide.related.length > 0 && (
        <section id="related">
          <h2>Related guides</h2>
          <ul className="docs-related">
            {guide.related.map((path) => (
              <li key={path}><a href={href(path)}>{guideAt(path)?.title ?? path}</a></li>
            ))}
          </ul>
        </section>
      )}
      <footer className="docs-review">
        Guide reviewed <time dateTime={guide.updated}>{new Date(guide.updated).toLocaleDateString('en-US', {
          month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
        })}</time>
      </footer>
    </>
  )
}

export default async function PublicPage({ params }: PageProps) {
  const guide = guideAt('/' + (await params).publicPath.join('/'))
  if (!guide) notFound()
  const isDirectory = directories.some((entry) => entry.path === guide.path)
  const parent = sectionHome[guide.group]
  const crumbs = [
    { label: 'Home', path: '/' },
    ...(!isDirectory && parent !== guide.path && guide.path !== '/connect'
      ? [{ label: guideAt(parent)?.title ?? guide.group, path: parent }]
      : []),
    { label: guide.title, path: guide.path },
  ]
  const structured = [
    {
      '@type':
        ['Documentation', 'Integrations'].includes(guide.group) && !isDirectory
          ? 'TechArticle'
          : 'WebPage',
      headline: guide.title,
      name: guide.title,
      description: guide.description,
      url: url(guide.path),
      dateModified: guide.updated,
      publisher: { '@type': 'Organization', name: 'AgentPublish' },
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement: crumbs.map((item, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        name: item.label,
        item: url(item.path),
      })),
    },
    ...(guide.faq?.length
      ? [
          {
            '@type': 'FAQPage',
            mainEntity: guide.faq.map((item) => ({
              '@type': 'Question',
              name: item.question,
              acceptedAnswer: { '@type': 'Answer', text: item.answer },
            })),
          },
        ]
      : []),
  ]
  const metadata = <JsonLd value={{ '@context': 'https://schema.org', '@graph': structured }} />
  if (guide.path === '/connect') {
    return (
      <ConnectionShell>
        {metadata}
        <header className="apub-connect-heading">
          <AirmailArt compact />
          <h1>Connect your agent <em>to email</em></h1>
          <p>{guide.description}</p>
        </header>
        <ConnectPicker>
          <GuideSections guide={guide} />
          <nav id="related" className="apub-setup-links" aria-label="Related guides">
            <a href="/agents.md">Agent instructions</a>
            {guide.related.map(path => (
              <a key={path} href={href(path)}>{directoryLinkTitles[path] ?? guideAt(path)?.title ?? path}</a>
            ))}
          </nav>
        </ConnectPicker>
      </ConnectionShell>
    )
  }
  const section = guideAt(parent)
  return (
    <PublicShell path={guide.path}>
      {metadata}
      <main id="main" className={isDirectory ? 'apub-wrap docs-page docs-index' : 'apub-wrap docs-page'}>
        {!isDirectory && <nav aria-label="Breadcrumb" className="docs-breadcrumbs">
          <ol>
            <li><a href="/">Home</a></li>
            {section && (
              <li><ChevronRight aria-hidden="true" size={13} /><a href={href(parent)}>{section.group}</a></li>
            )}
          </ol>
        </nav>}
        <article className="docs-layout" aria-labelledby="guide-title">
          <header className="docs-header">
            <h1 id="guide-title">{guide.title}</h1>
            <p>{guide.description}</p>
          </header>
          <SectionNav guide={guide} isDirectory={isDirectory} />
          <div className={isDirectory ? 'docs-directory' : 'docs-article'}>
            {isDirectory ? <DirectoryBody guide={guide} /> : <GuideBody guide={guide} />}
          </div>
        </article>
      </main>
    </PublicShell>
  )
}
