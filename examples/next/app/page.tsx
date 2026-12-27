import { Products, type Product } from 'tresen-example-react-pages'

// The shop starts after the build, so every visit asks WordPress for the products.
export const dynamic = 'force-dynamic'

export default async function Page() {
  const response = await fetch('http://localhost:8787/wp-json/wc/store/v1/products')
  return <Products products={await response.json() as Product[]} />
}
