import type { Metadata, Viewport } from 'next'
import '@fontsource-variable/inter'
import '@fontsource/barlow-condensed/latin-700.css'
import '@fontsource/barlow-condensed/latin-700-italic.css'
import './globals.css'
import { fixtures } from '../../backend/src/cricket'

// The static export hashes this inline script for the content security policy.
// Start the score request while the application bundle downloads.
const loadScore = `(() => {
  if (!navigator.onLine) return
  const ids = ${JSON.stringify(fixtures.map((fixture) => fixture.id))}
  const selected = new URLSearchParams(location.search).get('match')
  const id = ids.includes(selected) ? selected : ids[0]
  try {
    const key = 'krikbuzz.score.v1' + (id === 'demo' ? '' : '.' + id)
    if (localStorage.getItem(key)) return
  } catch {}
  const request = fetch('/api/matches/' + id, { signal: AbortSignal.timeout(10000) })
    .then(response => response.ok ? response.json() : null)
    .catch(() => null)
  window.initialScore = { id, request }
})()`

export const metadata: Metadata = {
  title: 'Krikbuzz Live • T20 Internationals',
  description: 'Follow live T20 scores, call the next over and ask the match.',
  manifest: '/manifest.webmanifest',
  icons: { icon: '/icon.svg', apple: '/icon-192.png' },
}
export const viewport: Viewport = { themeColor: '#090e16', width: 'device-width', initialScale: 1 }
export default function Root({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <script dangerouslySetInnerHTML={{ __html: loadScore }} />
      </head>
      <body>{children}</body>
    </html>
  )
}
