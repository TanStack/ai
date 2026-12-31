import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PROVIDER_MAP } from '../sync-provider-models'
import { applyChatModelCatalogInserts } from './native-insert'

describe('PROVIDER_MAP', () => {
  it.each(Object.entries(PROVIDER_MAP))(
    "names tables that exist in %s's model-meta.ts",
    (_provider, config) => {
      const content = readFileSync(config.metaFile, 'utf-8')
      const next = applyChatModelCatalogInserts(content, config, [
        {
          constName: 'SYNC_TEST_MODEL',
          providerOptionsEntry: config.referenceProviderOptionsEntry,
          hasMaxOutputTokens: true,
          reasons: true,
          acceptsCombinedToolsAndSchema: true,
        },
      ])
      expect(next).toContain(`SYNC_TEST_MODEL${config.arrayRef},`)
    },
  )
})
