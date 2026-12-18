import { z } from 'zod';
import { escapeEmailHtml as esc } from './email-frame.js';

// Only presentation data crosses the API. Keep the HTML, actions and URLs in
// the renderer. Check persisted data too, including older posts.
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const label = z.string().trim().min(1).max(64).regex(/^[^<>\p{Cc}]+$/u);
function luminance(hex: string) {
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const c = parseInt(hex.slice(i * 2 + 1, i * 2 + 3), 16) / 255;
    return sum + weight * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0);
}
export const designInput = z.strictObject({
  brand: label,
  tagline: label.optional(),
  accent: color.optional(),
  background: color.optional(),
  ink: color.optional(),
  divider: color.optional(),
  heading_font: z.enum(['serif', 'sans']).optional(),
}).refine(({ background = '#ffffff', accent = '#000000', ink = '#000000' }) =>
  [accent, ink].every(c => (luminance(background) + 0.05) / (luminance(c) + 0.05) >= 4.5),
  'Choose dark text and accent colors that contrast with a light background.').describe('Optional design for one personal report. Use six-digit hex colors. No HTML or external assets.');
export type Design = z.infer<typeof designInput>;

export function reportDesign(input: unknown) {
  if (!input) return;
  const d = designInput.safeParse(input).data;
  if (!d) return;
  const { accent = '#000000', background = '#ffffff', ink = '#000000', divider = '#cccccc' } = d;
  const face = d.heading_font === 'serif' ? 'Georgia,serif' : 'Arial,sans-serif';
  const style = `background:${background};color:${ink}`;
  const css = `body{${style}}a{color:${accent}}
    .row,footer{border-color:${divider}}select{border-color:${divider};color:${ink}}
    button{background:${accent};border-color:${accent};border-radius:18px}
    .row{padding:14px 0}.pending{padding:14px 216px 14px 30px}
    footer{padding-top:18px}.intro{margin-bottom:24px}
    @media(max-width:480px){main{padding:12px}.pending{padding:14px 182px 14px 25px}}`;
  const heading = (title: string) => {
    // A trailing ISO date is metadata. Keep it off the headline on small screens.
    const match = /^(.+) · (\d{4}-\d{2}-\d{2})$/u.exec(title);
    const date = match && new Date(match[2] + 'T00:00:00Z');
    const dated = date && Number.isFinite(+date) && date.toISOString().startsWith(match![2]);
    const stamp = dated ? date.toLocaleDateString('en-US', {
      weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
    }) : '';
    return `<div style="padding:14px 0 22px;border-bottom:1px solid ${divider};text-align:center;color:${accent}">
<div style="font:normal 33px/1 ${face};letter-spacing:-1px;text-transform:uppercase">${esc(d.brand)}</div>
${d.tagline ? `<div style="font:bold 10px/1.6 Arial,sans-serif;letter-spacing:4px;text-transform:uppercase">${esc(d.tagline)}</div>` : ''}
</div>
${stamp ? `<div style="font:bold 11px/1.5 Arial,sans-serif;text-transform:uppercase;letter-spacing:1.3px;color:${accent};margin-top:22px">${esc(stamp)}</div>` : ''}
<h1 style="font:bold 32px/1.15 ${face};letter-spacing:-0.8px;margin:${stamp ? 5 : 24}px 0 10px;color:${ink}">${esc(stamp ? match![1] : title)}</h1>`;
  };
  return { style, css, heading, accent, divider };
}
export type ReportDesign = ReturnType<typeof reportDesign>;
