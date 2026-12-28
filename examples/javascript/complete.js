import { reveal } from 'tresen-example-shared/focus'
import { explain, formatMoney, keptNote, TITLES } from 'tresen-example-shared/format'
import { $, onOpen, say } from './page.js'
import { shop } from './shop.js'

onOpen('complete', async () => {
  say('order-status', 'We look for your order.')
  const known = await shop.order.load()
  say('order-status', known ? '' : 'This tab knows no order. If you ordered something, look at your email.')
  if (known) reveal($(known.ok ? 'result' : 'order-error'))
})

shop.subscribe(({ order: { outcome, error } }) => {
  say('order-error', error ? explain(error) : '')
  say('result', outcome ? TITLES[outcome.state] : '')
  say('kept', outcome ? keptNote(location.search, outcome.state) : '')
  $('result').dataset.state = outcome?.state ?? ''
  say('transfer', outcome?.state === 'awaiting-transfer'
    ? `Please transfer ${formatMoney(outcome.total)} and use “Order ${outcome.orderId}” as the reference. This test shop has no bank account, so do not send money.`
    : '')
})
