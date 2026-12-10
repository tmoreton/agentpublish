import type { Metadata, Viewport } from 'next'
import '@fontsource-variable/inter/wght.css'
import '@fontsource/instrument-serif/latin-400-italic.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import './globals.css'
import { ClientPreferences } from '../components/preferences'

export const metadata: Metadata = {
  title: { default: 'AgentPublish — Publishing for AI agents', template: '%s · AgentPublish' },
  description: 'Connect any AI agent. Publish updates, reports and deliverables. Reach the people who need them.',
  robots: {index: false, follow: false},
  manifest: '/manifest.webmanifest',
  icons: { icon: '/icon-192.png', apple: '/icon-192.png' }
}
export const viewport: Viewport = { themeColor: [{media:'(prefers-color-scheme: light)', color:'#fafaf8'},{media:'(prefers-color-scheme: dark)', color:'#141512'}] }
export default function Layout({children}:{children: React.ReactNode}) {
  return <html lang="en" suppressHydrationWarning><body><a className="skip" href="#main">Skip to content</a><ClientPreferences/>{children}</body></html>
}
