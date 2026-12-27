import { createShop } from '@tresen/browser'

export const BACKEND = 'http://localhost:8787'

/** The page has one shop. All other files import it from here. */
export const shop = createShop({ backend: BACKEND })
