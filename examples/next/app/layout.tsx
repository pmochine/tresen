import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import 'tresen-example-shared/shop.css'
import { Shell } from './shell.tsx'

export const metadata: Metadata = { title: 'Tresen example shop' }

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body><Shell>{children}</Shell></body>
    </html>
  )
}
