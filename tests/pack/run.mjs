import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

// This installs the packages as a shop does and compiles the code of the documentation against them.
const pnpm = (cwd, ...args) => execFileSync('pnpm', args, { cwd, stdio: 'inherit' })
const PACKAGES = ['core', 'browser', 'nuxt', 'react']

function example(page, file) {
  const text = readFileSync(page, 'utf8')
  const section = text.split('`' + file + '`').at(1)
  const code = section?.match(/^\s*```(?:ts|tsx|js|vue)\r?\n([\s\S]*?)\r?\n```/)
  if (!code) throw new Error(`Missing example in ${page}: ${file}`)
  return code[1]
}

function put(app, file, content) {
  const path = join(app, file)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
}

/** Creates a shop outside this repository that uses the packed packages. */
function createApp(name, packages, dependencies, devDependencies) {
  const app = join(root, name)
  const files = Object.fromEntries(packages.map((part) => [`@tresen/${part}`, `file:../${part}.tgz`]))
  put(app, 'package.json', { private: true, type: 'module', dependencies: { ...dependencies, ...files }, devDependencies })
  // The packages depend on each other, and these versions are not on npm yet.
  const overrides = PACKAGES.map((part) => `  '@tresen/${part}': file:../${part}.tgz\n`).join('')
  put(app, 'pnpm-workspace.yaml', `overrides:\n${overrides}allowBuilds:\n  esbuild: false\n  sharp: false\n`)
  return app
}

const root = mkdtempSync(join(tmpdir(), 'tresen-pack-'))
process.env.NUXT_TELEMETRY_DISABLED = '1'
process.env.NEXT_TELEMETRY_DISABLED = '1'
try {
  for (const name of PACKAGES) pnpm(`packages/${name}`, 'pack', '--silent', '--out', join(root, `${name}.tgz`))

  const nuxt = createApp('nuxt', ['core', 'nuxt'], { nuxt: '^4.7.1', vue: '^3.5.40' }, { typescript: '~6.0.3', 'vue-tsc': '^3.4.0' })
  copyFileSync('examples/nuxt/tsconfig.json', join(nuxt, 'tsconfig.json'))
  for (const file of ['nuxt.config.ts', 'app/pages/checkout/index.vue', 'app/pages/checkout/complete.vue']) {
    put(nuxt, file, example('docs/getting-started.md', file))
  }
  put(nuxt, 'app/pages/payments.vue', readFileSync('tests/pack/payments.vue', 'utf8'))
  put(nuxt, 'app/core-example.ts', example('packages/core/README.md', 'checkout.ts'))
  put(nuxt, 'app/components/OrderButton.vue', example('README.md', 'app/components/OrderButton.vue'))
  pnpm(nuxt, 'install', '--no-frozen-lockfile')
  pnpm(nuxt, 'exec', 'nuxt', 'typecheck')
  pnpm(nuxt, 'exec', 'nuxt', 'build')

  const next = createApp('next', ['core', 'browser', 'react'], { next: '^16.5.0', react: '^19.2.0', 'react-dom': '^19.2.0' },
    { '@types/node': '^26.6.12', '@types/react': '^19.2.0', '@types/react-dom': '^19.2.0', typescript: '~6.0.3' })
  copyFileSync('examples/next/tsconfig.json', join(next, 'tsconfig.json'))
  for (const file of ['app/layout.tsx', 'app/checkout/page.tsx', 'app/checkout/complete/page.tsx']) {
    put(next, file, example('docs/react.md', file))
  }
  put(next, 'app/payments/page.tsx', readFileSync('tests/pack/payments.tsx', 'utf8'))
  put(next, 'components/order-button.tsx', example('README.md', 'components/order-button.tsx'))
  put(next, 'plain/order.js', example('docs/javascript.md', 'order.js'))
  put(next, 'plain/order-button.js', example('README.md', 'order-button.js'))
  put(next, 'plain/tsconfig.json', {
    compilerOptions: { target: 'ES2023', module: 'ESNext', moduleResolution: 'bundler', allowJs: true, checkJs: true, strict: false, noEmit: true, skipLibCheck: true, types: [] },
    include: ['*.js'],
  })
  pnpm(next, 'install', '--no-frozen-lockfile')
  pnpm(next, 'exec', 'next', 'build')
  pnpm(next, 'exec', 'tsc', '--project', 'plain')
} finally {
  rmSync(root, { recursive: true, force: true })
}
