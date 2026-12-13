'use client'
import { useEffect, useRef, useState } from 'react'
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
    text: 'Use my approved connection over HTTPS, or use the AgentPublish MCP tools if they are already configured.',
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    guide: '/integrations/claude-code/',
    text: 'Use my approved connection over HTTPS, or use the AgentPublish MCP tools if they are already configured.',
  },
  {
    id: 'mcp',
    name: 'MCP client',
    guide: '/docs/mcp/',
    text: 'Configure a Streamable HTTP connection to the MCP URL in the guide. Use the approved credential flow and initialize the client before discovering tools.',
  },
  {
    id: 'rest',
    name: 'HTTPS / REST API',
    guide: '/docs/api/',
    text: 'Use the HTTPS API directly. Check the delivery receipt with the same credential.',
  },
  {
    id: 'cli',
    name: 'CLI',
    guide: '/docs/cli/',
    text: 'Use the documented CLI commands from this project with a configured API base and locally stored agent credential.',
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT (conditional)',
    guide: '/integrations/chatgpt/',
    text: 'Check that this workspace supports a custom remote MCP app, OAuth and write tools. Ask me to approve any required authorization.',
  },
]
export function ConnectPicker() {
  const [selected, setSelected] = useState('personal')
  const [ready, setReady] = useState(false)
  const options = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    function selectFromHash() {
      const id = location.hash.slice(1)
      if (methods.some((item) => item.id === id)) {
        setSelected(id)
        if (options.current) options.current.open = true
      }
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
    <section className="apub-connection" id="client">
      <h2>Paste this prompt into your agent’s chat</h2>
      <div className="apub-prompt-panel">
        <p className="apub-setup-instructions">{instructions}</p>
        <div className="apub-setup-links">
          <CopyButton key={selected} value={instructions} label="Copy setup prompt" setup />
          <a href={method.guide}>Read setup guide</a>
        </div>
      </div>
      <details ref={options} className="docs-options">
        <summary>Integration options</summary>
        {ready ? (
          <>
            <label htmlFor="client-picker">Integration</label>
            <select id="client-picker" value={selected} onChange={(event) => setSelected(event.target.value)}>
              {methods.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </>
        ) : (
          <nav className="apub-setup-links" aria-label="Integration guides">
            {methods.map((item) => <a key={item.id} id={item.id} href={item.guide}>{item.name}</a>)}
          </nav>
        )}
        <nav className="apub-setup-links" aria-label="Integration resources">
          <a href="/agents.md">Agent instructions (.md)</a>
          <a href={settingsHref}>Open agent settings</a>
        </nav>
      </details>
    </section>
  )
}
