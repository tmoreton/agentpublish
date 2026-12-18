import type { Nodes } from 'mdast';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { z } from 'zod';
import type { blocks } from './posts.js';
import type { Row } from './store.js';
import { emailUrl, escapeEmailHtml as escape, linkStyle } from './email-frame.js';

type Part = { html: string; text: string };
type ReportBlock = z.output<typeof blocks>[number];
const markdown = unified().use(remarkParse).use(remarkGfm);
const empty: Part = { html: '', text: '' };
const literal = (value: string | number): Part => ({ html: escape(value), text: String(value) });

function join(parts: Part[], separator: string): Part {
  return {
    html: parts.map((part) => part.html).join(''),
    text: parts.map((part) => part.text).filter(Boolean).join(separator),
  };
}

type Link = (label: Part, href: string) => Part;
const reportLink = (accent: string): Link => (label, href) => {
  const url = emailUrl(href);
  if (!url) return label;
  return {
    html: `<a href="${escape(url)}" style="${linkStyle(accent)};font-weight:bold">${label.html || escape(url)}</a>`,
    text: label.text && label.text !== href ? `${label.text} (${url})` : url,
  };
};

function wrap(tag: string, body: Part, style = ''): Part {
  return { html: `<${tag}${style ? ` style="${style}"` : ''}>${body.html}</${tag}>`, text: body.text };
}
const para = (part: Part) => wrap('p', part, 'margin:0 0 14px');
const preserved = (part: Part) => ({ ...part, html: part.html.replace(/\r\n|\r|\n/g, '<br>') });

function table(rows: Part[][]): Part {
  // A wide matrix cannot scroll reliably in mail clients. Keep each record
  // together with its column labels instead of shrinking its text to fit.
  if (rows[0]?.length > 4) {
    const [labels, ...records] = rows;
    if (!records.length) return para({
      html: labels.map((label) => label.html).join(' · '),
      text: labels.map((label) => label.text).join(' | '),
    });
    return join(records.map((cells) => ({
      html: '<dl style="margin:12px 0;padding:8px 12px;border-left:2px solid #ddd">' +
        labels.map((label, i) => `<dt style="font-size:13px;color:#555">${label.html}</dt><dd style="margin:0 0 6px">${cells[i]?.html ?? ''}</dd>`).join('') + '</dl>',
      text: labels.map((label, i) => label.text + ': ' + (cells[i]?.text ?? '')).join('\n'),
    })), '\n\n');
  }
  const html = rows.map((row, index) => {
    const tag = index === 0 ? 'th' : 'td';
    const header = index === 0 ? ' scope="col"' : '';
    return '<tr>' + row.map((cell) => `<${tag}${header} align="left" style="padding:6px 8px;border-bottom:1px solid #ddd;vertical-align:top;word-break:break-word">${cell.html}</${tag}>`).join('') + '</tr>';
  });
  return {
    html: `<table width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;margin:8px 0 18px;font-size:14px"><thead style="background:#f4f4f4">${html[0] || ''}</thead><tbody>${html.slice(1).join('')}</tbody></table>`,
    text: rows.map((row) => row.map((cell) => cell.text).join(' | ')).join('\n'),
  };
}

// Only these semantic Markdown nodes can produce markup. Link targets are
// checked after Markdown decoding, and images never generate remote requests.
function markdownParts(source: string, link: Link): Part[] {
  const root = markdown.parse(source);
  const urls = new Map<string, string>();
  const pending: Nodes[] = [root];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.type === 'definition' && !urls.has(node.identifier)) urls.set(node.identifier, node.url);
    if ('children' in node) for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i]);
  }

  function render(node: Nodes, depth = 0): Part {
    if (depth > 48) return literal('…');
    const child = (item: Nodes) => render(item, depth + 1);
    const children = (separator = '') => join('children' in node ? node.children.map(child) : [], separator);
    switch (node.type) {
      case 'paragraph': return para(children());
      case 'text': return literal(node.value);
      case 'strong': return wrap('strong', children());
      case 'emphasis': return wrap('em', children());
      case 'delete': return wrap('del', children());
      case 'heading': return wrap('h' + Math.min(6, node.depth + 1), children(), 'margin:22px 0 8px;line-height:1.25');
      case 'inlineCode': return wrap('code', literal(node.value), 'font-family:monospace;background:#f4f4f4');
      case 'code': return wrap('pre', wrap('code', literal(node.value)), 'white-space:pre-wrap;word-break:break-word;background:#f4f4f4;padding:12px;font-size:14px');
      case 'blockquote': {
        const content = wrap('blockquote', children('\n\n'), 'margin:12px 0;padding-left:14px;border-left:3px solid #bbb;color:#444');
        return { ...content, text: content.text.replace(/^/gm, '> ') };
      }
      case 'link': return link(children(), node.url);
      case 'linkReference': return link(children(), urls.get(node.identifier) ?? '');
      case 'image':
      case 'imageReference': return literal(node.alt ?? '');
      case 'break': return { html: '<br>', text: '\n' };
      case 'thematicBreak': return { html: '<hr style="border:0;border-top:1px solid #ddd">', text: '—' };
      case 'list': {
        const tag = node.ordered ? 'ol' : 'ul';
        const start = node.start ?? 1;
        const items = node.children.map((item) => {
          const content = join(item.children.map(child), '\n');
          const check = item.checked == null ? '' : item.checked ? '[x] ' : '[ ] ';
          return { html: `<li>${check}${content.html}</li>`, text: check + content.text };
        });
        return {
          html: `<${tag}${node.ordered ? ` start="${start}"` : ''} style="margin:8px 0 16px;padding-left:24px">${items.map((item) => item.html).join('')}</${tag}>`,
          text: items.map((item, i) => (node.ordered ? (i + start) + '. ' : '• ') + item.text).join('\n'),
        };
      }
      case 'table': return table(node.children.map((row) => row.children.map((cell) => join(cell.children.map(child), ''))));
      case 'footnoteReference': return literal('[' + (node.label ?? node.identifier) + ']');
      case 'footnoteDefinition': return para(join([literal('[' + (node.label ?? node.identifier) + '] '), children('\n')], ''));
      default: return empty;
    }
  }
  return root.children.map((node) => render(node));
}

function renderBlock(block: ReportBlock, postUrl: string, link: Link): Part {
  switch (block.type) {
    case 'metric': {
      const change = block.change ? ' · ' + block.change : '';
      return {
        html: `<p style="margin:12px 0"><span style="font-size:13px;color:#555">${escape(block.label)}</span><br><strong style="font-size:20px">${escape(block.value)}</strong>${escape(change)}</p>`,
        text: block.label + ' ' + block.value + change,
      };
    }
    case 'metric_group': return join(block.metrics.map((item) => renderBlock({ ...item, type: 'metric' }, postUrl, link)), '\n');
    case 'table': return table([block.columns, ...block.rows].map((row) => row.map(literal)));
    case 'line_chart':
    case 'bar_chart': return join([
      para(wrap('strong', literal(block.label || 'Chart data'))),
      table([['Label', 'Value'], ...block.labels.map((label, i) => [label, block.values[i]])].map((row) => row.map(literal))),
    ], '\n');
    case 'link': return para(link(literal(block.label), block.url));
    case 'attachment': return para(link(literal(block.label || 'View attachment in report'), postUrl));
    default: return empty;
  }
}

export function renderReportContent(post: Row, postUrl: string, accent = '#000000') {
  const link = reportLink(accent);
  const source = String(post.content ?? '');
  // Leave room in the message for its heading, report link and delivery controls.
  const content = source.slice(0, 16000);
  const parts = post.content_format === 'text'
    ? [wrap('p', preserved(literal(content)), 'white-space:pre-wrap;margin:0 0 14px')]
    : markdownParts(content, link);
  for (const block of post.blocks ?? []) parts.push(renderBlock(block, postUrl, link));
  for (const file of post.attachments ?? []) parts.push(para(link(literal(file.name || 'View attachment in report'), postUrl)));
  for (const item of post.links ?? []) parts.push(para(link(literal(item.label || item.url), item.url)));
  const included: Part[] = [];
  let remaining = 68000;
  let clipped = source.length > content.length;
  for (const part of parts) {
    const size = Buffer.byteLength(part.html);
    if (size > remaining) {
      // Truncate text, never HTML. Account for worst-case entity expansion.
      const excerpt = part.text.slice(0, Math.floor(remaining / 12));
      if (excerpt) included.push(para(preserved(literal(excerpt + '…'))));
      clipped = true;
      break;
    }
    included.push(part);
    remaining -= size;
  }
  if (clipped) included.push(para(literal('Open the report to read the full update.')));
  return { ...join(included, '\n\n'), clipped };
}
