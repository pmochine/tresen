'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type { ReactNode } from 'react'
import { Site } from 'tresen-example-react-pages'

export function Shell({ children }: { children: ReactNode }) {
  const router = useRouter()
  return (
    <Site backend="http://localhost:8787" stripeKey={process.env.NEXT_PUBLIC_STRIPE_KEY ?? ''} Link={Link} go={(path) => router.push(path)}>
      {children}
    </Site>
  )
}
