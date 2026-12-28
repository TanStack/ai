import { fileURLToPath } from 'node:url'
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
    include: ['tests/**/*.test.ts'],
    alias: {
      '#aws-sdk-loaders': fileURLToPath(
        new URL('./src/utils/aws-sdk-loaders.dynamic.ts', import.meta.url),
      ),
    },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html', 'lcov'],
      exclude: [
        'node_modules/',
        'dist/',
        'tests/',
        '**/*.test.ts',
        '**/*.config.ts',
        '**/types.ts',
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
      './src/byok.ts',
      './src/utils/aws-sdk-loaders.dynamic.ts',
      './src/utils/aws-sdk-loaders.bundle.ts',
    ],
    srcDir: './src',
    cjs: false,
    externalDeps: ['#aws-sdk-loaders'],
  }),
)
