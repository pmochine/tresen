import { createRootRoute, HeadContent, Link, Outlet, Scripts, useNavigate } from '@tanstack/react-router'
import { Site, type LinkProps } from 'tresen-example-react-pages'
import css from 'tresen-example-shared/shop.css?url'

export const Route = createRootRoute({
  head: () => ({
    meta: [{ charSet: 'utf-8' }, { name: 'viewport', content: 'width=device-width, initial-scale=1' }, { title: 'Tresen example shop' }],
    links: [{ rel: 'stylesheet', href: css }],
  }),
  component: Root,
})

const SiteLink = ({ href, ...props }: LinkProps) => <Link to={href} {...props} />

function Root() {
  const navigate = useNavigate()
  return (
    <html lang="en">
      <head><HeadContent /></head>
      <body>
        <Site backend="http://localhost:8787" stripeKey={import.meta.env.VITE_STRIPE_KEY ?? ''} Link={SiteLink} go={(href) => { void navigate({ href }) }}>
          <Outlet />
        </Site>
        <Scripts />
      </body>
    </html>
  )
}
