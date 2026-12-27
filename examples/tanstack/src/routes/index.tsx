import { createFileRoute } from '@tanstack/react-router'
import { Products, type Product } from 'tresen-example-react-pages'

export const Route = createFileRoute('/')({
  loader: async (): Promise<Product[]> => (await fetch('http://localhost:8787/wp-json/wc/store/v1/products')).json(),
  component: () => <Products products={Route.useLoaderData()} />,
})
