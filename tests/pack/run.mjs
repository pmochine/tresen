import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const pnpm = (cwd, ...args) => execFileSync('pnpm', args, { cwd, stdio: 'inherit' })

function example(page, file) {
  const text = readFileSync(page, 'utf8')
  const section = text.split('`' + file + '`').at(1)
  const code = section?.match(/^\s*```(?:ts|vue)\r?\n([\s\S]*?)\r?\n```/)
  if (!code) throw new Error(`Missing example in ${page}: ${file}`)
  return code[1]
}

const app = mkdtempSync(join(tmpdir(), 'tresen-pack-'))
try {
  for (const name of ['core', 'nuxt']) {
    pnpm(`packages/${name}`, 'pack', '--silent', '--out', join(app, `${name}.tgz`))
  }

  const dependencies = {
    nuxt: '^4.7.1',
    vue: '^3.5.40',
    '@tresen/nuxt': 'file:nuxt.tgz',
    '@tresen/core': 'file:core.tgz',
  }
  writeFileSync(join(app, 'package.json'), JSON.stringify({
    private: true, type: 'module', dependencies,
    devDependencies: { typescript: '~6.0.3', 'vue-tsc': '^3.4.0' },
  }))
  // The packed module depends on a version of core that is not on npm yet.
  writeFileSync(join(app, 'pnpm-workspace.yaml'), `overrides:
  '@tresen/nuxt>@tresen/core': file:core.tgz
allowBuilds:
  esbuild: false
`)
  copyFileSync('examples/nuxt/tsconfig.json', join(app, 'tsconfig.json'))
  mkdirSync(join(app, 'app/pages/checkout'), { recursive: true })
  copyFileSync('tests/pack/payments.vue', join(app, 'app/pages/payments.vue'))

  // Compile the actual quick start against the packages a shop would install.
  for (const file of ['nuxt.config.ts', 'app/pages/checkout/index.vue', 'app/pages/checkout/complete.vue']) {
    writeFileSync(join(app, file), example('docs/getting-started.md', file))
  }
  writeFileSync(join(app, 'app/core-example.ts'), example('packages/core/README.md', 'checkout.ts'))
  mkdirSync(join(app, 'app/components'))
  writeFileSync(join(app, 'app/components/OrderButton.vue'), example('README.md', 'app/components/OrderButton.vue'))

  process.env.NUXT_TELEMETRY_DISABLED = '1'
  pnpm(app, 'install', '--no-frozen-lockfile')
  pnpm(app, 'exec', 'nuxt', 'typecheck')
  pnpm(app, 'exec', 'nuxt', 'build')
} finally {
  rmSync(app, { recursive: true, force: true })
}
