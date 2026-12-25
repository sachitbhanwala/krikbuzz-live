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
  const teams = ${JSON.stringify(Object.fromEntries(fixtures.map((f) => [f.id, f.sides.map((s) => s.code)])))}
  const selected = new URLSearchParams(location.search).get('match')
  const id = Object.hasOwn(teams, selected) ? selected : 'demo'
  const path = '/api/matches/' + id
  if (window.EventSource) {
    const stream = new EventSource(path + '/preview')
    const stop = () => {
      stream.close()
      clearTimeout(timer)
      document.getElementById('live-preview')?.replaceChildren()
      window.scorePreview = undefined
    }
    const timer = setTimeout(stop, 10000)
    window.scorePreview = { id, stop, seq: -1 }
    stream.onerror = stop
    stream.onmessage = event => {
      const score = JSON.parse(event.data)
      const preview = window.scorePreview
      if (!preview || score.id !== id || score.seq <= preview.seq) return
      const box = document.getElementById('live-preview')
      if (!box) {
        document.addEventListener('DOMContentLoaded', () => stream.onmessage?.(event), {once: true})
        return
      }
      preview.seq = score.seq
      const label = document.createElement('strong')
      label.textContent = '● LIVE'
      const lines = teams[id].map((code, i) => {
        const card = i ? score.second : score.first
        const line = document.createElement('span')
        line.textContent = code + (card ? ' ' + card.score + '/' + card.wickets +
          ' (' + Math.floor(card.legalBalls / 6) + '.' + (card.legalBalls % 6) + ')' : ' · Yet to bat')
        return line
      })
      box.replaceChildren(label, ...lines)
    }
  }
  try {
    const key = 'krikbuzz.score.v1' + (id === 'demo' ? '' : '.' + id)
    if (localStorage.getItem(key)) return
  } catch {}
  const request = fetch(path, { signal: AbortSignal.timeout(10000) })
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
        <script id="score-bootstrap" dangerouslySetInnerHTML={{ __html: loadScore }} />
      </head>
      <body>
        <div
          id="live-preview"
          role="status"
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: '' }}
        />
        {children}
      </body>
    </html>
  )
}
