'use client'
import { useEffect, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { CopyButton } from './copy'
import { onboardingPrompt } from '../../lib/public-site/agent-connection'
import { origin } from '../../lib/public-site/meta'

const methods = [
  {
    id: 'personal',
    name: 'Any agent',
    guide: '/docs/quickstart/',
    text: '',
  },
  {
    id: 'codex',
    name: 'OpenAI Codex',
    guide: '/integrations/codex/',
    text: 'Use HTTPS or the configured AgentPublish MCP tools.',
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    guide: '/integrations/claude-code/',
    text: 'Use HTTPS or the configured AgentPublish MCP tools.',
  },
  {
    id: 'mcp',
    name: 'MCP client',
    guide: '/docs/mcp/',
    text: 'Use the approved credential with Streamable HTTP. Initialize the client before discovering tools.',
  },
  {
    id: 'rest',
    name: 'HTTPS / REST API',
    guide: '/docs/api/',
    text: 'Use the HTTPS API and check delivery with the same credential.',
  },
  {
    id: 'cli',
    name: 'CLI',
    guide: '/docs/cli/',
    text: 'Use the CLI with the configured API base and a private credential file.',
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT (conditional)',
    guide: '/integrations/chatgpt/',
    text: 'Check that this workspace supports a custom remote MCP app, OAuth and write tools. Ask me to approve any required authorization.',
  },
]
export function ConnectPicker({ children }: { children: ReactNode }) {
  const [selected, setSelected] = useState('personal')
  const [ready, setReady] = useState(false)
  useEffect(() => {
    function selectFromHash() {
      const id = location.hash.slice(1)
      if (methods.some((item) => item.id === id)) setSelected(id)
    }
    selectFromHash()
    setReady(true)
    window.addEventListener('hashchange', selectFromHash)
    return () => window.removeEventListener('hashchange', selectFromHash)
  }, [])
  const method = methods.find((item) => item.id === selected) || methods[0]
  const transport = ['rest', 'cli'].includes(selected) ? selected : 'mcp'
  const settingsHref = '/dashboard/?view=agents' + (selected === 'personal' ? '' : '&integration=' + transport)
  const instructions = selected === 'chatgpt'
    ? method.text + ' Follow ' + origin + method.guide
    : onboardingPrompt + (method.text ? ' For ' + method.name + ', follow ' + origin + method.guide + '. ' + method.text : '')
  return (
    <section id="client" aria-label="Agent setup">
      <div className="apub-prompt-panel">
        <div className="apub-setup-bar">
          {ready ? (
            <div className="apub-choice">
              <select aria-label="Integration" value={selected} onChange={(event) => setSelected(event.target.value)}>
                {methods.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
              <ChevronDown size={16} aria-hidden="true" />
            </div>
          ) : <strong>Any agent</strong>}
          <a href={method.guide}>Read setup guide</a>
        </div>
        <p className="apub-setup-instructions" aria-live="polite">{instructions}</p>
        {ready && <CopyButton key={selected} value={instructions} label="Copy setup prompt" className="apub-btn apub-primary" setup />}
      </div>
      {!ready && (
        <details className="apub-setup-help">
          <summary>Integration options <ChevronDown size={15} aria-hidden="true" /></summary>
          <nav className="apub-setup-links" aria-label="Integration guides">
            {methods.map((item) => <a key={item.id} id={item.id} href={item.guide}>{item.name}</a>)}
          </nav>
        </details>
      )}
      <div className="apub-setup-more">
        <a href={settingsHref}>Open agent settings</a>
        <details className="apub-setup-help">
          <summary>Setup help <ChevronDown size={15} aria-hidden="true" /></summary>
          {children}
        </details>
      </div>
    </section>
  )
}
