import type { NextConfig } from 'next'

export default {
  // The example reads the other parts of this repository as TypeScript.
  transpilePackages: ['tresen-example-react-pages', 'tresen-example-shared'],
} satisfies NextConfig
