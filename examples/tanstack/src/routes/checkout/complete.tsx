import { createFileRoute } from '@tanstack/react-router'
import { Complete } from 'tresen-example-react-pages'

export const Route = createFileRoute('/checkout/complete')({ component: Complete })
