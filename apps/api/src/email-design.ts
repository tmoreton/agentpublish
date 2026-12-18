import { z } from 'zod';
import { escapeEmailHtml as esc } from './email-frame.js';

// Only presentation data crosses the API. Check persisted designs too.
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const label = z.string().trim().min(1).max(64).regex(/^[^<>\p{Cc}]+$/u);
const logo = z.url({ protocol: /^https$/, hostname: z.regexes.domain }).max(1024)
  .regex(/^https:\/\/[a-zA-Z0-9.-]+\/[^\s?#<>"'\\]+\.(?:png|jpe?g|webp)$/i)
  .describe('Public HTTPS logo (PNG, JPEG or WebP) without credentials, query or fragment. Use brand for alt text.');
function luminance(hex: string) {
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const c = parseInt(hex.slice(i * 2 + 1, i * 2 + 3), 16) / 255;
    return sum + weight * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0);
}
export const designInput = z.strictObject({
  brand: label.optional(),
  logo_url: logo.optional(),
  tagline: label.optional(),
  accent: color.optional(),
  background: color.optional(),
  ink: color.optional(),
  divider: color.optional(),
  heading_font: z.enum(['serif', 'sans']).optional(),
}).refine(({ background = '#ffffff', accent = '#000000', ink = '#000000' }) =>
  [accent, ink].every(c => (luminance(background) + 0.05) / (luminance(c) + 0.05) >= 4.5),
  'Choose dark text and accent colors that contrast with a light background.').describe('Optional personal report design. The default is black and white with the AgentPublish logo. Set logo_url, accent (#RRGGBB) or both.');
export type Design = z.infer<typeof designInput>;

function logoImage(src: string, alt: string, amp: boolean, native = false) {
  const attrs = `src="${esc(src)}" alt="${esc(alt)}"`;
  const style = 'vertical-align:middle;' + (native ? 'margin-right:8px;border-radius:8px' : 'max-width:200px;max-height:52px');
  if (amp) return `<amp-img ${attrs} width="${native ? 34 : 200}" height="${native ? 34 : 52}" style="${style}"></amp-img>`;
  return `<img ${attrs}${native ? ' width="34" height="34"' : ''} style="${style}">`;
}

// Only email uses remote images. The signed-in page keeps the text wordmark.
export function reportDesign(input?: unknown, emailOrigin?: string) {
  const d = designInput.safeParse(input ?? {}).data ?? {};
  const { accent = '#000000', background = '#ffffff', ink = '#000000', divider = '#cccccc' } = d;
  const face = d.heading_font === 'sans' ? 'Arial,sans-serif' : 'Georgia,serif';
  const style = `background:${background};color:${ink}`;
  const wordmark = (amp: boolean) => {
    if (emailOrigin && d.logo_url) return logoImage(d.logo_url, d.brand ?? '', amp);
    if (d.brand)
      return `<div style="font:normal 33px/1 ${face};letter-spacing:-1px;text-transform:uppercase">${esc(d.brand)}</div>`;
    const mark = emailOrigin?.startsWith('https://') ? logoImage(emailOrigin + '/icon-192.png', '', amp, true) : '';
    return `<div style="font:bold 25px/1.35 Arial,sans-serif;letter-spacing:-1.2px">${mark}<span style="vertical-align:middle">AgentPublish</span></div>`;
  };
  const heading = (title: string, amp = false) => {
    // A trailing ISO date is metadata. Keep it off the headline on small screens.
    const match = /^(.+) · (\d{4}-\d{2}-\d{2})$/u.exec(title);
    const date = match && new Date(match[2] + 'T00:00:00Z');
    const dated = date && Number.isFinite(+date) && date.toISOString().startsWith(match![2]);
    const stamp = dated ? date.toLocaleDateString('en-US', {
      weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
    }) : '';
    return `<div style="padding:14px 0 22px;border-bottom:1px solid ${divider};text-align:center;color:${accent}">
${wordmark(amp)}
${d.tagline ? `<div style="font:bold 10px/1.6 Arial,sans-serif;letter-spacing:4px;text-transform:uppercase">${esc(d.tagline)}</div>` : ''}
</div>
${stamp ? `<div style="font:bold 11px/1.5 Arial,sans-serif;text-transform:uppercase;letter-spacing:1.3px;color:${accent};margin-top:22px">${esc(stamp)}</div>` : ''}
<h1 style="font:bold 32px/1.15 ${face};letter-spacing:-0.8px;margin:${stamp ? 5 : 24}px 0 10px;color:${ink}">${esc(stamp ? match![1] : title)}</h1>`;
  };
  return { style, heading, accent, ink, divider };
}
export type ReportDesign = ReturnType<typeof reportDesign>;

export function reportHtml(title: string, context: string, body: string, footer: string, design: ReportDesign) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title></head>
<body style="margin:0;${design.style};font:15px/1.45 Arial,sans-serif">
<div style="max-width:680px;margin:0 auto;padding:16px;overflow-wrap:anywhere">
${design.heading(title)}
${context ? `<p style="font-size:13px;margin:0 0 16px">${esc(context)}</p>` : ''}
${body}
<div style="font-size:13px;border-top:1px solid ${design.divider};padding-top:18px">${footer}</div>
</div></body></html>`;
}
