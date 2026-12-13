// Run from the repository root with pnpm --dir apps/web exec tsx scripts/render-social-cards.mts
// after installing Playwright Chromium. The static export uses the checked-in PNGs directly.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { socialCards, socialCaption } from '../lib/public-site/meta'

const resolve = createRequire(import.meta.url).resolve
const brand = (file: string) => fileURLToPath(new URL('../public/brand/' + file, import.meta.url))
const data = (type: string, file: string) => 'data:' + type + ';base64,' + readFileSync(file).toString('base64')
const inter = data('font/woff2', resolve('@fontsource-variable/inter/files/inter-latin-wght-normal.woff2'))
const serif = data('font/woff2', resolve('@fontsource/instrument-serif/files/instrument-serif-latin-400-italic.woff2'))

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 })
  await page.setContent(`<!doctype html>
    <style>
      @font-face { font-family: Inter; src: url(${inter}); font-weight: 100 900 }
      @font-face { font-family: Instrument; src: url(${serif}); font-style: italic }
      body { margin: 0; color: #191a19; background: white; font-family: Inter; -webkit-font-smoothing: antialiased }
      header { display: flex; align-items: center; gap: 13px; margin: 60px 65px; font-size: 34px;
               font-weight: 640; letter-spacing: -.068em }
      main { position: absolute; top: 218px; left: 65px; white-space: nowrap }
      h1 { margin: 0; font-size: 78px; line-height: 1.08; font-weight: 540; letter-spacing: -.06em }
      em { display: block; font: italic 82px/1.05 Instrument; letter-spacing: -.022em }
      p { margin: 32px 0 0; font-size: 31px; color: #545651; letter-spacing: -.022em }
      .airmail { position: absolute; width: 540px; right: 42px; top: 163px }
    </style>
    <header><img width="50" height="50" src="${data('image/svg+xml', brand('mark.svg'))}">AgentPublish</header>
    <img class="airmail" src="${data('image/webp', brand('airmail.webp'))}">
    <main><h1><span></span><em></em></h1><p>${socialCaption}</p></main>`)
  for (const card of socialCards) {
    await page.evaluate(async ({ title, accent }) => {
      document.querySelector('span')!.textContent = title
      document.querySelector('em')!.textContent = accent
      await Promise.all(Array.from(document.images, image => image.decode()))
      await document.fonts.ready
      if (Array.from(document.fonts).some(font => font.status !== 'loaded')) throw Error('Font unavailable')
      const text = document.querySelector('main')!.getBoundingClientRect()
      const art = document.querySelector('.airmail')!.getBoundingClientRect()
      if (text.right + 20 > art.left || text.bottom > innerHeight) throw Error('Preview text exceeds its bounds')
    }, card)
    await page.screenshot({ path: brand(card.file) })
  }
} finally {
  await browser.close()
}
