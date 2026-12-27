import 'tresen-example-shared/shop.css'
import './products.js'
import './checkout.js'
import './complete.js'
import { show } from './page.js'
import { shop } from './shop.js'

show()
// Reads the saved cart and follows the other tabs.
shop.start()
