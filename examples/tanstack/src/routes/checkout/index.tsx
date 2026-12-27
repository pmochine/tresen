import { createFileRoute } from '@tanstack/react-router'
import { Checkout } from 'tresen-example-react-pages'

export const Route = createFileRoute('/checkout/')({ component: Checkout })
