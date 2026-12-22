import type { Metadata, Viewport } from 'next'
import '@fontsource-variable/inter'
import '@fontsource/barlow-condensed/latin-700.css'
import '@fontsource/barlow-condensed/latin-700-italic.css'
import './globals.css'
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
      <body>{children}</body>
    </html>
  )
}
