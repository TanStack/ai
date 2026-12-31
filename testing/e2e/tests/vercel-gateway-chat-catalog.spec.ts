import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { VERCEL_GATEWAY_CHAT_MODELS } from '@tanstack/ai-vercel-gateway'

interface CatalogRow {
  id: string
  type?: string
}

const CATALOG_URL = new URL(
  '../../../scripts/vercel-gateway.models.json',
  import.meta.url,
)

test('VERCEL_GATEWAY_CHAT_MODELS includes declared language models and excludes explicit non-chat catalog types', () => {
  const catalog: Array<CatalogRow> = JSON.parse(
    readFileSync(CATALOG_URL, 'utf-8'),
  )
  const chatModels = new Set<string>(VERCEL_GATEWAY_CHAT_MODELS)

  const normalizedType = (type: unknown) =>
    typeof type === 'string' ? type.trim().toLowerCase() : ''

  const declaredChat = catalog.filter((row) =>
    ['language', 'chat'].includes(normalizedType(row.type)),
  )
  const explicitNonChat = catalog.filter((row) => {
    const type = normalizedType(row.type)
    return type.length > 0 && !['language', 'chat'].includes(type)
  })

  expect(declaredChat.length).toBeGreaterThan(0)
  expect(explicitNonChat.length).toBeGreaterThan(0)
  expect(declaredChat.filter((row) => !chatModels.has(row.id))).toEqual([])
  expect(
    explicitNonChat
      .filter((row) => chatModels.has(row.id))
      .map((row) => row.id),
  ).toEqual([])
})
