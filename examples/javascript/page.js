export const $ = (id) => document.getElementById(id)

/** Creates an element. Texts from the server stay texts, so they can never become HTML. */
export function create(tag, properties = {}, ...children) {
  const { data, ...rest } = properties
  const element = Object.assign(document.createElement(tag), rest)
  for (const [name, value] of Object.entries(data ?? {})) element.dataset[name] = value
  element.append(...children)
  return element
}

/** Shows a text, or hides the element if there is none. */
export function say(id, text) {
  $(id).textContent = text
  $(id).hidden = !text
}

/** Draws new elements. The focus stays on the control with the same ID, or it goes to `next` if that is gone. */
export function keepFocus(draw, next) {
  const { id } = document.activeElement
  draw()
  if (id && document.activeElement.id !== id) ($(id) ?? next)?.focus()
}

const PAGES = { '/': 'products', '/checkout': 'checkout', '/checkout/complete': 'complete' }
const openers = {}

/** Runs `open` every time when the customer comes to this page. */
export function onOpen(page, open) {
  openers[page] = open
}

export function show() {
  const page = PAGES[location.pathname] ?? 'products'
  for (const id of Object.values(PAGES)) $(id).hidden = id !== page
  openers[page]?.()
}

export function go(path) {
  history.pushState(null, '', path)
  show()
}

// Links change the page without a reload.
document.addEventListener('click', (event) => {
  const link = event.target.closest?.('a')
  if (!link || link.origin !== location.origin || event.metaKey || event.ctrlKey || event.shiftKey) return
  event.preventDefault()
  go(link.pathname)
})
addEventListener('popstate', show)
