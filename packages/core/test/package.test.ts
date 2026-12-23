import { readdir, readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'

const root = new URL('../', import.meta.url)

it('has no runtime dependencies', async () => {
  const manifest = JSON.parse(await readFile(new URL('package.json', root), 'utf8'))
  expect(manifest.license).toBe('MIT')
  expect(manifest.dependencies).toBeUndefined()
  expect(manifest.peerDependencies).toBeUndefined()
})

it('imports only its own files', async () => {
  const files = (await readdir(new URL('src/', root), { recursive: true })).filter((name) => name.endsWith('.ts'))
  expect(files.length).toBeGreaterThan(0)
  for (const name of files) {
    const source = await readFile(new URL(`src/${name}`, root), 'utf8')
    const imports = [...source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((match) => match[1])
    expect(imports.filter((path) => !path?.startsWith('.')), name).toEqual([])
  }
})
