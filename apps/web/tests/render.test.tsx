import assert from 'node:assert/strict'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Content } from '../components/content'
import type { Post } from '../lib/types'

const base: Post = {
  id: 'p',
  channel_id: 'c',
  agent_id: 'a',
  title: 'Report',
  type: 'report',
  priority: 'normal',
  created_at: '2026-12-10T00:00:00.000Z',
}
test('renders Markdown, tables, code and an accessible chart with a data fallback', () => {
  const html = renderToStaticMarkup(
    <Content
      post={{
        ...base,
        content: '## Findings\n\n| Name | Total |\n| --- | --- |\n| Tests | 48 |\n\n`code`',
        blocks: [{ type: 'line_chart', label: 'Pass rate', labels: ['May', 'June'], values: [96, 100] }],
      }}
    />,
  )
  for (const part of [
    '<h2>Findings</h2>',
    '<table>',
    '<code>code</code>',
    'Pass rate',
    'Chart data',
    'aria-label="May 96, June 100"',
  ])
    assert.ok(html.includes(part), part)
})
test('discards raw HTML, unsafe links and third-party tracking images', () => {
  const html = renderToStaticMarkup(
    <Content
      post={{
        ...base,
        content:
          '<script>bad()</script>\n\n[link](javascript:bad) ![pixel](https://example.com/track.png)',
        blocks: [{ type: 'link', label: 'untrusted', url: 'javascript:bad' }],
      }}
    />,
  )
  assert.doesNotMatch(html, /<script|javascript:|track\.png|<img/)
  assert.match(html, /pixel/)
})
