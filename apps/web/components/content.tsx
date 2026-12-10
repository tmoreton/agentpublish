import React from 'react'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import { FileText, Link as LinkIcon } from 'lucide-react'
import type { Block, Metric, Post } from '../lib/types'
import { safeExternal } from '../lib/api'

function MetricValue({ metric }: { metric: Metric }) {
  return (
    <div className="ap-metric">
      <span>{metric.label}</span>
      <strong>{metric.value}</strong>
      {metric.change && <small>{metric.change}</small>}
    </div>
  )
}
function Attachment({ id, label, share }: { id: string; label?: string; share?: string }) {
  return (
    <a
      className="ap-attachment"
      href={
        '/api/v1/attachments/' +
        encodeURIComponent(id) +
        '/download' +
        (share ? '?share_id=' + encodeURIComponent(share) : '')
      }
    >
      <FileText size={17} />
      {label || 'Download attachment'}
    </a>
  )
}
function Chart({ block }: { block: Extract<Block, { values: number[] }> }) {
  const min = Math.min(0, ...block.values),
    max = Math.max(1, ...block.values),
    range = max - min
  const y = (value: number) => 98 - ((value - min) / range) * 94
  const x = (index: number) => 6 + (index * 288) / Math.max(1, block.values.length - 1)
  return (
    <figure className="ap-chart">
      <figcaption>{block.label || 'Chart'}</figcaption>
      <svg
        viewBox="0 0 300 104"
        role="img"
        aria-label={block.labels.map((s, i) => s + ' ' + block.values[i]).join(', ')}
      >
        <path d={'M0 ' + y(0) + 'H300'} stroke="currentColor" opacity=".25" />
        {block.type === 'line_chart' ? (
          <polyline
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            points={block.values.map((v, i) => x(i) + ',' + y(v)).join(' ')}
          />
        ) : (
          block.values.map((v, i) => (
            <rect
              key={i}
              fill="currentColor"
              x={(300 * i) / block.values.length}
              y={Math.min(y(0), y(v))}
              width={220 / block.values.length}
              height={Math.max(1, Math.abs(y(0) - y(v)))}
            />
          ))
        )}
      </svg>
      <details>
        <summary>Chart data</summary>
        <dl>
          {block.labels.map((s, i) => (
            <React.Fragment key={i}>
              <dt>{s}</dt>
              <dd>{block.values[i]}</dd>
            </React.Fragment>
          ))}
        </dl>
      </details>
    </figure>
  )
}
export function ReportBlock({ block, share }: { block: Block; share?: string }) {
  switch (block.type) {
    case 'metric':
      return <MetricValue metric={block} />
    case 'metric_group':
      return (
        <div className="ap-metrics">
          {block.metrics.map((m, i) => (
            <MetricValue key={i} metric={m} />
          ))}
        </div>
      )
    case 'table':
      return (
        <div className="ap-scroll">
          <table>
            <thead>
              <tr>
                {block.columns.map((c, i) => (
                  <th key={i}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((c, j) => (
                    <td key={j}>{c}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'line_chart':
    case 'bar_chart':
      return <Chart block={block} />
    case 'link': {
      const href = safeExternal(block.url)
      return href ? (
        <a className="ap-attachment" href={href} rel="noreferrer">
          <LinkIcon size={16} />
          {block.label}
        </a>
      ) : null
    }
    case 'attachment':
      return <Attachment id={block.attachment_id} label={block.label} share={share} />
  }
}
export function Content({ post, share }: { post: Post; share?: string }) {
  return (
    <div className="ap-content">
      {post.content_format === 'text' ? (
        <p style={{ whiteSpace: 'pre-wrap' }}>{post.content}</p>
      ) : (
        post.content && (
          <Markdown
            remarkPlugins={[gfm]}
            skipHtml
            components={{
              img: ({ src, alt }) =>
                typeof src === 'string' &&
                /^\/api\/v1\/attachments\/[a-zA-Z0-9_-]+\/download$/.test(src) ? (
                  <img
                    src={src + (share ? '?share_id=' + encodeURIComponent(share) : '')}
                    alt={alt || ''}
                    loading="lazy"
                  />
                ) : (
                  <span>{alt}</span>
                ),
              a: ({ href, children }) => (
                <a href={href && safeExternal(href)} rel="noreferrer">
                  {children}
                </a>
              ),
              table: ({ children }) => (
                <div className="ap-scroll">
                  <table>{children}</table>
                </div>
              ),
            }}
          >
            {post.content}
          </Markdown>
        )
      )}
      {post.blocks?.map((b, i) => (
        <ReportBlock key={i} block={b} share={share} />
      ))}
      {post.attachments?.map((a, i) => (
        <Attachment
          key={i}
          share={share}
          id={typeof a === 'string' ? a : a.id}
          label={typeof a === 'string' ? undefined : a.name}
        />
      ))}
      {post.links?.map((l, i) => (
        <ReportBlock key={i} block={{ type: 'link', label: l.label || l.url, url: l.url }} />
      ))}
    </div>
  )
}
