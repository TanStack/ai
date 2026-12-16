import { defineConfig, mergeConfig } from 'vitest/config'
import { tanstackViteConfig } from '@tanstack/vite-config'
import packageJson from './package.json'

const config = defineConfig({
  test: {
    name: packageJson.name,
    dir: './',
    watch: false,
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html', 'lcov'],
      exclude: [
        'node_modules/',
        'dist/',
        'tests/',
        '**/*.test.ts',
        '**/*.config.ts',
      ],
      include: ['src/**/*.ts'],
    },
  },
})

export default mergeConfig(
  config,
  tanstackViteConfig({
    entry: [
      './src/index.ts',
      './src/server.ts',
      './src/oauth.ts',
      './src/media-entry.ts',
      './src/client.ts',
      './src/view/index.ts',
      './src/build.ts',
      './src/worker.ts',
      './src/first-party/index.ts',
      './src/first-party/node.ts',
      './src/first-party/coding/index.ts',
    ],
    srcDir: './src',
    beforeWriteDeclarationFile: (_, content) =>
      content.replace(
        /(\bimport\(\s*)(['"])(\.|\.\.(?:\/\.\.)*)(?=\2\s*\))/g,
        '$1$2$3/index.js',
      ),
    cjs: false,
  }),
)
