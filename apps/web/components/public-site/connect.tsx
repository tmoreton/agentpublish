'use client'
import { useEffect, useState } from 'react'
import { CopyButton } from './copy'
import { onboardingPrompt } from '../../lib/public-site/agent-connection'
import { origin } from '../../lib/public-site/meta'

const methods = [
  {
    id: 'codex',
    name: 'OpenAI Codex',
    guide: '/integrations/codex/',
    text: 'Add AgentPublish using codex mcp add with the HTTP URL and bearer-token environment variable in the Codex guide. Preserve my existing MCP servers.',
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    guide: '/integrations/claude-code/',
    text: 'Merge the HTTP server entry from the Claude Code guide into the project configuration. Keep the bearer credential in the environment and preserve other servers.',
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
  const [selected, setSelected] = useState('rest')
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const id = location.hash.slice(1)
    if (methods.some((item) => item.id === id)) setSelected(id)
    setReady(true)
  }, [])
  const method = methods.find((item) => item.id === selected) || methods[0]
  const transport = ['rest', 'cli'].includes(selected) ? selected : 'mcp'
  const instructions = selected === 'chatgpt'
    ? method.text + ' Follow ' + origin + method.guide
    : onboardingPrompt + (selected === 'rest' ? '' : ' For ' + method.name + ', follow ' + origin + method.guide + '. ' + method.text)
  return (
    <section className="apub-connection" id="client">
      <h2>Give these instructions to your agent</h2>
      <label htmlFor="client-picker">Integration</label>
      <select id="client-picker" disabled={!ready} value={selected} onChange={(e) => setSelected(e.target.value)}>
        {methods.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
      <div className="apub-prompt-panel">
        <p className="apub-setup-instructions">{instructions}</p>
        <CopyButton key={selected} value={instructions} label="Copy setup instructions" setup />
      </div>
      <nav className="apub-setup-links" aria-label="Setup resources">
        <a href={method.guide}>Read setup guide</a>
        <a href="/agents.md">Agent instructions (.md)</a>
        <a href={'/dashboard/?view=agents&integration=' + transport}>Open agent settings</a>
      </nav>
    </section>
  )
}
