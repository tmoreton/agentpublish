'use client'
import { useEffect } from 'react'
export function ClientPreferences() {
  useEffect(() => {
    try {
      const theme = localStorage.getItem('agentfeed.theme')
      if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme
    } catch {
      /* Storage can be disabled. */
    }
    if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => {})
  }, [])
  return null
}
