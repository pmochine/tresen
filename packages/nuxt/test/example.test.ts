import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

it.each(['http', 'https'])('sets the example origin and return URL before starting the %s shop', (scheme) => {
  const script = fileURLToPath(new URL('../../../examples/nuxt/start.sh', import.meta.url))
  // Only source the shop configuration. Stop before any service starts.
  const config = execFileSync('bash', ['-c', `
    pnpm() { :; }
    function .() {
      if [[ "$1" == */shop.sh ]]; then
        source "$1"
        clean() { :; }
        start_shop() { printf '%s\\n' "\${options[@]}"; exit; }
      fi
    }
    source "$0"
  `, script, scheme], { encoding: 'utf8', env: { PATH: process.env.PATH } })
  const origin = `${scheme}://localhost:3000`
  expect(config).toContain(`define('TRESEN_ORIGINS', ['${origin}'])`)
  expect(config).toContain(`define('TRESEN_RETURN_URL', '${origin}/checkout/complete')`)
})
