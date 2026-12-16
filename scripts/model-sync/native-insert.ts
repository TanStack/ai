/**
 * File-mutation helpers for `sync-provider-models.ts`.
 *
 * Kept here so the insert path (chat array + type maps) can be unit-tested
 * without running the full modelschemas fetch.
 */

export type ArrayRef = '.name' | '.id'

export function insertConstants(
  content: string,
  constants: Array<string>,
): string {
  const block = '\n' + constants.join('\n\n') + '\n'
  const exportIndex = content.indexOf('\nexport ')
  if (exportIndex === -1) {
    return content + block
  }
  // Insert above the export's JSDoc, so the comment stays on its export.
  const doc = /\n\/\*\*(?:(?!\*\/)[\s\S])*\*\/\s*$/.exec(
    content.slice(0, exportIndex),
  )
  const at = doc ? doc.index : exportIndex
  return content.slice(0, at) + block + content.slice(at)
}

/**
 * Insert entries immediately AFTER the opening bracket. Each inserted line
 * carries its own trailing comma so the existing body does not need a
 * comma-guess. See the grok-4.5 single-line array breakage.
 *
 * Every insert helper throws when its anchor is missing: the constants are
 * already in the file, and nothing would reference them.
 */
function addToArray(
  content: string,
  arrayName: string,
  entries: Array<string>,
  arrayRef: string,
): string {
  // The name can have a type, as in `export const X: ReadonlySet<string> = `.
  const decl = new RegExp(`export const ${arrayName}(?:: [^=\\n]+)? = `).exec(
    content,
  )
  const afterDecl = decl ? decl.index + decl[0].length : -1
  const bracket = afterDecl === -1 ? -1 : content.indexOf('[', afterDecl)
  if (bracket === -1 || bracket - afterDecl > 40) {
    throw new Error(`Could not find array '${arrayName}' in file`)
  }

  const newEntries = entries
    .map((constName) => `  ${constName}${arrayRef},`)
    .join('\n')
  const insertAt = bracket + 1
  return `${content.slice(0, insertAt)}\n${newEntries}${content.slice(insertAt)}`
}

function addToTypeMap(
  content: string,
  typeName: string,
  entries: Array<string>,
): string {
  const pattern = new RegExp(
    `(export type ${typeName} = \\{[\\s\\S]*?)(\\n\\})`,
  )
  const match = pattern.exec(content)
  if (!match) {
    throw new Error(`Could not find type map '${typeName}' in file`)
  }

  const newEntries = entries.join('\n')
  return content.replace(pattern, () => `${match[1]}\n${newEntries}${match[2]}`)
}

function addToObjectMap(
  content: string,
  mapName: string,
  entries: Array<string>,
): string {
  const pattern = new RegExp(
    `(const ${mapName}: Record<string, number> = \\{[\\s\\S]*?)(\\n\\})`,
  )
  const match = pattern.exec(content)
  if (!match) {
    throw new Error(`Could not find object map '${mapName}' in file`)
  }

  const newEntries = entries.join('\n')
  return content.replace(pattern, () => `${match[1]}\n${newEntries}${match[2]}`)
}

function addToConstMap(
  content: string,
  mapName: string,
  entries: Array<string>,
): string {
  const pattern = new RegExp(`(\\nconst ${mapName} = \\{[\\s\\S]*?)(\\n\\})`)
  const match = pattern.exec(content)
  if (!match) {
    throw new Error(`Could not find map '${mapName}'`)
  }
  return content.replace(
    pattern,
    () => `${match[1]}\n${entries.join('\n')}${match[2]}`,
  )
}

/**
 * Append entries to the runtime map that ends with `} satisfies <typeName>`.
 * A file without that map is left as it is.
 */
function addToSatisfyingMap(
  content: string,
  typeName: string,
  entries: Array<string>,
): string {
  // ponytail: found by its `satisfies` tail, so the sync config needs no map name.
  const pattern = new RegExp(`\\n\\} satisfies ${typeName}\\b`)
  return content.replace(pattern, (close) => `\n${entries.join('\n')}${close}`)
}

interface ChatModelInsert {
  constName: string
  providerOptionsEntry: string
  hasMaxOutputTokens: boolean
  /** The constant has a `reasoning` field. */
  reasons?: boolean
  /** Anthropic: add to the combined tools + output_config.format set. */
  acceptsCombinedToolsAndSchema?: boolean
}

interface ChatModelCatalogInsertConfig {
  chatArrayName: string
  arrayRef: ArrayRef
  providerOptionsTypeName: string
  inputModalitiesTypeName: string
  toolCapabilitiesTypeName?: string
  maxOutputTokensMapName?: string
  combinedToolsAndSchemaSetName?: string
  /** Anthropic: the set of models that take no sampling options. */
  samplingRejectingSetName?: string
  /** The `const X = { [M.name]: M.reasoning }` map the reasoning types come from. */
  reasoningMapName?: string
  providerOptionsIsMappedType: boolean
}

/**
 * Write a new chat model into the catalog tables the adapter types read:
 * the exported id array, provider-options map, input-modalities type map and
 * its runtime map (when the file has one), tool-capabilities map and its
 * runtime map (when the file has one), and (Anthropic) max-output-tokens
 * object.
 */
export function applyChatModelCatalogInserts(
  content: string,
  config: ChatModelCatalogInsertConfig,
  chatModels: Array<ChatModelInsert>,
): string {
  if (chatModels.length === 0) return content

  let next = addToArray(
    content,
    config.chatArrayName,
    chatModels.map(({ constName }) => constName),
    config.arrayRef,
  )

  if (!config.providerOptionsIsMappedType) {
    next = addToTypeMap(
      next,
      config.providerOptionsTypeName,
      chatModels.map(
        ({ constName, providerOptionsEntry }) =>
          `  [${constName}${config.arrayRef}]: ${providerOptionsEntry}`,
      ),
    )
  }

  next = addToTypeMap(
    next,
    config.inputModalitiesTypeName,
    chatModels.map(
      ({ constName }) =>
        `  [${constName}${config.arrayRef}]: typeof ${constName}.supports.input`,
    ),
  )
  next = addToSatisfyingMap(
    next,
    config.inputModalitiesTypeName,
    chatModels.map(
      ({ constName }) =>
        `  [${constName}${config.arrayRef}]: ${constName}.supports.input,`,
    ),
  )

  if (config.toolCapabilitiesTypeName) {
    next = addToTypeMap(
      next,
      config.toolCapabilitiesTypeName,
      chatModels.map(
        ({ constName }) =>
          `  [${constName}${config.arrayRef}]: typeof ${constName}.supports.tools`,
      ),
    )
    next = addToSatisfyingMap(
      next,
      config.toolCapabilitiesTypeName,
      chatModels.map(
        ({ constName }) =>
          `  [${constName}${config.arrayRef}]: ${constName}.supports.tools,`,
      ),
    )
  }

  if (config.combinedToolsAndSchemaSetName) {
    const combined = chatModels.filter(
      ({ acceptsCombinedToolsAndSchema }) => acceptsCombinedToolsAndSchema,
    )
    if (combined.length > 0) {
      next = addToArray(
        next,
        config.combinedToolsAndSchemaSetName,
        combined.map(({ constName }) => constName),
        config.arrayRef,
      )
    }
  }

  if (config.samplingRejectingSetName) {
    // The options entry already says if the model takes sampling options.
    const rejecting = chatModels.filter(
      ({ providerOptionsEntry }) =>
        !providerOptionsEntry.includes('AnthropicSamplingOptions'),
    )
    if (rejecting.length > 0) {
      next = addToArray(
        next,
        config.samplingRejectingSetName,
        rejecting.map(({ constName }) => constName),
        config.arrayRef,
      )
    }
  }

  if (config.reasoningMapName) {
    const reasoningEntries = chatModels
      .filter(({ reasons }) => reasons)
      .map(
        ({ constName }) =>
          `  [${constName}${config.arrayRef}]: ${constName}.reasoning,`,
      )
    if (reasoningEntries.length > 0) {
      next = addToConstMap(next, config.reasoningMapName, reasoningEntries)
    }
  }

  if (config.maxOutputTokensMapName) {
    const maxOutputEntries = chatModels
      .filter(({ hasMaxOutputTokens }) => hasMaxOutputTokens)
      .map(
        ({ constName }) =>
          `  [${constName}${config.arrayRef}]: ${constName}.max_output_tokens,`,
      )
    if (maxOutputEntries.length > 0) {
      next = addToObjectMap(
        next,
        config.maxOutputTokensMapName,
        maxOutputEntries,
      )
    }
  }

  return next
}
