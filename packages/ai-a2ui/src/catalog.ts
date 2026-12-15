import type { A2uiAdapterOptions, A2uiCatalog } from './types'

export const BASIC_CATALOG_ID =
  'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'

/** Minimal structural metadata for the A2UI 1.0 Basic Catalog. */
export const basicCatalog: A2uiCatalog = {
  catalogId: BASIC_CATALOG_ID,
  title: 'A2UI Basic Catalog',
  instructions: `For layout, use Row and Column to organize components.
1. String interpolation: use { "@call": "formatString", "args": { "value": "Hello \${/user/name}" } }.
2. Strict hierarchy: nest children by component id inside the parent container.
3. Validation checks: attach "@checks" directly on input components.`,
  components: {
    Text: {
      properties: {
        text: {},
        variant: { enum: ['h1', 'h2', 'h3', 'h4', 'h5', 'caption', 'body'] },
        weight: {},
      },
      required: ['text'],
    },
    Image: {
      properties: {
        url: {},
        description: {},
        fit: { enum: ['contain', 'cover', 'fill', 'none', 'scaleDown'] },
        variant: {
          enum: [
            'icon',
            'avatar',
            'smallFeature',
            'mediumFeature',
            'largeFeature',
            'header',
          ],
        },
        weight: {},
      },
      required: ['url'],
    },
    Icon: {
      properties: { name: {}, weight: {} },
      required: ['name'],
    },
    Video: {
      properties: { url: {}, posterUrl: {}, weight: {} },
      required: ['url'],
    },
    AudioPlayer: {
      properties: { url: {}, description: {}, weight: {} },
      required: ['url'],
    },
    Row: {
      properties: {
        children: { childKind: 'many' },
        justify: {
          enum: [
            'center',
            'end',
            'spaceAround',
            'spaceBetween',
            'spaceEvenly',
            'start',
            'stretch',
          ],
        },
        align: { enum: ['start', 'center', 'end', 'stretch'] },
        weight: {},
      },
      required: ['children'],
    },
    Column: {
      properties: {
        children: { childKind: 'many' },
        justify: {
          enum: [
            'start',
            'center',
            'end',
            'spaceBetween',
            'spaceAround',
            'spaceEvenly',
            'stretch',
          ],
        },
        align: { enum: ['center', 'end', 'start', 'stretch'] },
        weight: {},
      },
      required: ['children'],
    },
    List: {
      properties: {
        children: { childKind: 'many' },
        direction: { enum: ['vertical', 'horizontal'] },
        align: { enum: ['start', 'center', 'end', 'stretch'] },
        weight: {},
      },
      required: ['children'],
    },
    Card: {
      properties: {
        child: { childKind: 'one' },
        weight: {},
      },
      required: ['child'],
    },
    Tabs: {
      properties: {
        tabs: { nestedChildPath: 'tabs/[]/child' },
        tabItems: { nestedChildPath: 'tabItems/[]/child' },
        weight: {},
      },
    },
    Modal: {
      properties: {
        trigger: { childKind: 'one' },
        content: { childKind: 'one' },
        entryPointChildId: { childKind: 'one' },
        contentChildId: { childKind: 'one' },
        weight: {},
      },
    },
    Divider: {
      properties: {
        axis: { enum: ['horizontal', 'vertical'] },
        weight: {},
      },
    },
    Button: {
      checkable: true,
      properties: {
        child: { childKind: 'one' },
        variant: { enum: ['default', 'primary', 'borderless'] },
        action: { isAction: true },
        weight: {},
      },
      required: ['child', 'action'],
    },
    TextField: {
      checkable: true,
      properties: {
        label: {},
        value: {},
        placeholder: {},
        variant: { enum: ['longText', 'number', 'shortText', 'obscured'] },
        weight: {},
      },
      required: ['label', 'value'],
    },
    CheckBox: {
      checkable: true,
      properties: {
        label: {},
        value: {},
        weight: {},
      },
      required: ['label', 'value'],
    },
    ChoicePicker: {
      checkable: true,
      properties: {
        label: {},
        variant: { enum: ['multipleSelection', 'mutuallyExclusive'] },
        options: {},
        value: {},
        displayStyle: { enum: ['checkbox', 'chips'] },
        filterable: { type: 'boolean' },
        weight: {},
      },
      required: ['options', 'value'],
    },
    Slider: {
      checkable: true,
      properties: {
        label: {},
        min: { type: 'number' },
        max: { type: 'number' },
        value: {},
        steps: { type: 'integer' },
        weight: {},
      },
      required: ['value', 'max'],
    },
    DateTimeInput: {
      checkable: true,
      properties: {
        value: {},
        enableDate: { type: 'boolean' },
        enableTime: { type: 'boolean' },
        min: {},
        max: {},
        label: {},
        weight: {},
      },
      required: ['value'],
    },
  },
  functions: {
    required: {},
    regex: {},
    length: {},
    numeric: {},
    email: {},
    formatString: {},
    formatNumber: {},
    formatCurrency: {},
    formatDate: {},
    pluralize: {},
    openUrl: {},
  },
}

/** Minimal structural metadata for the A2UI v0.9 Basic Catalog. */
const basicCatalogV09: A2uiCatalog = {
  catalogId: 'basic',
  title: 'A2UI v0.9 Basic Catalog',
  components: {
    ...basicCatalog.components,
    Button: {
      checkable: true,
      properties: {
        child: { childKind: 'one' },
        variant: {
          enum: ['default', 'primary', 'borderless', 'secondary', 'danger'],
        },
        action: { isAction: true },
        weight: {},
      },
      required: ['child'],
    },
    TextField: {
      checkable: true,
      properties: {
        label: {},
        value: {},
        placeholder: {},
        variant: { enum: ['longText', 'number', 'shortText', 'obscured'] },
        weight: {},
      },
      required: ['label'],
    },
    CheckBox: {
      checkable: true,
      properties: {
        label: {},
        value: {},
        weight: {},
      },
      required: ['label'],
    },
    Slider: {
      checkable: true,
      properties: {
        label: {},
        min: { type: 'number' },
        max: { type: 'number' },
        minValue: { type: 'number' },
        maxValue: { type: 'number' },
        value: {},
        steps: { type: 'integer' },
        weight: {},
      },
    },
  },
}

const V1_PROTOCOL = `You build and update user interfaces using A2UI 1.0 messages.

## Output
Call the render tool with { "messages": [...] }. Every message has "version": "1.0" and exactly one of:
- "createSurface": { "surfaceId", "catalogId"?, "sendDataModel"?, "dataModel"?, "components"? }
- "updateComponents": { "surfaceId", "components": [...] }
- "updateDataModel": { "surfaceId", "path"?, "value" } (omit "path" or use "/" to replace root; set "value": null to delete a key)
- "deleteSurface": { "surfaceId" }

## Components
- "components" is a flat list; each component has "id", "component", and props.
- Exactly one component has "id": "root".
- Containers reference children by id ("child": "id", "children": ["a", "b"], or template { "componentId": "row", "path": "/items" }).

## Values & Actions
- { "@path": "/user/name" } binds to the data model (relative paths inside templates).
- Input components ("TextField", "CheckBox", "ChoicePicker", "Slider", "DateTimeInput") bind two-way on "value".
- { "@call": "formatString", "args": { "value": "Hello \${/user/name}" } } calls a catalog function.
- "@checks": [{ "condition": { "@call": ..., "args": ... }, "message": "..." }] validates checkable components.
- "action": { "event": { "name": "submit", "context": { ... } } } or { "functionCall": { "@call": "openUrl", "args": { "url": "..." } } }.
- "@accessibility": { "label", "description", "live", "hidden" }.`

const V09_PROTOCOL = `You build and update user interfaces using A2UI v0.9 operations.

## Output
Call the render tool with { "operations": [...] }. Every operation has "version": "v0.9" and one of:
- "createSurface": { "surfaceId", "catalogId", "root" }
- "updateComponents": { "surfaceId", "components": [...] }
- "updateDataModel": { "surfaceId", "path", "value" }
- "deleteSurface": { "surfaceId" }

## Components & Bindings
- Each component is a flat object with "id", "component", and props.
- Bindings use { "path": "/pointer" } against the surface data model.
- Containers reference children by id ("child", "children", or "tabItems": [{ "title", "child" }]).`

export function resolveCatalogs(
  options?: A2uiAdapterOptions,
): ReadonlyArray<A2uiCatalog> {
  if (options?.catalogs && options.catalogs.length > 0) {
    return options.catalogs
  }
  return options?.version === 'v0.9' ? [basicCatalogV09] : [basicCatalog]
}

export function buildA2uiInstructions(options?: A2uiAdapterOptions): string {
  const version = options?.version ?? '1.0'
  const catalogs = resolveCatalogs(options)
  if (version === 'v0.9') {
    const lines = [V09_PROTOCOL]
    if (options?.catalogs?.length) {
      lines.push(
        '',
        '## Catalogs',
        ...catalogs.map(
          (c) =>
            `- "${c.catalogId}": ${Object.keys(c.components ?? {}).join(', ')}`,
        ),
      )
    }
    return lines.join('\n')
  }

  const defaultCatalog = catalogs[0] ?? basicCatalog
  const lines = [
    V1_PROTOCOL,
    '',
    '## Catalog',
    `Default "catalogId": "${defaultCatalog.catalogId}".`,
  ]
  for (const catalog of catalogs) {
    if (catalog.instructions) {
      lines.push('', catalog.instructions.trim())
    }
    const compNames = Object.keys(catalog.components ?? {})
    if (compNames.length > 0) {
      lines.push(
        '',
        `### Components (${catalog.catalogId})`,
        ...compNames.map((name) => {
          const def = catalog.components?.[name] as
            | { properties?: Record<string, unknown>; required?: Array<string> }
            | undefined
          const props = Object.keys(def?.properties ?? {})
          const req = new Set(def?.required ?? [])
          const formatted = props.map((p) => (req.has(p) ? p : `${p}?`))
          return `- ${name}(${formatted.join(', ')})`
        }),
      )
    }
    const fnNames = Object.keys(catalog.functions ?? {})
    if (fnNames.length > 0) {
      lines.push('', `### Functions: ${fnNames.join(', ')}`)
    }
  }
  return lines.join('\n')
}

/**
 * Provider-portable JSON Schema for the A2UI render tool.
 * Deliberately avoids Unicode property escapes (`\\p{...}`) rejected by OpenAI.
 */
export function buildA2uiToolSchema(
  options?: A2uiAdapterOptions,
): Record<string, unknown> {
  const version = options?.version ?? '1.0'
  if (version === 'v0.9') {
    return {
      type: 'object',
      properties: {
        operations: {
          type: 'array',
          description: 'Ordered A2UI v0.9 operations.',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              version: { type: 'string', enum: ['v0.9'] },
              createSurface: {
                type: 'object',
                properties: {
                  surfaceId: { type: 'string' },
                  catalogId: { type: 'string' },
                  root: { type: 'string' },
                },
                required: ['surfaceId', 'catalogId'],
              },
              updateComponents: {
                type: 'object',
                properties: {
                  surfaceId: { type: 'string' },
                  components: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        id: { type: 'string' },
                        component: { type: 'string' },
                      },
                      required: ['id', 'component'],
                    },
                  },
                },
                required: ['surfaceId', 'components'],
              },
              updateDataModel: {
                type: 'object',
                properties: {
                  surfaceId: { type: 'string' },
                  path: { type: 'string' },
                  value: {},
                },
                required: ['surfaceId', 'path', 'value'],
              },
              deleteSurface: {
                type: 'object',
                properties: { surfaceId: { type: 'string' } },
                required: ['surfaceId'],
              },
            },
            required: ['version'],
          },
        },
      },
      required: ['operations'],
    }
  }

  return {
    type: 'object',
    properties: {
      messages: {
        type: 'array',
        description: 'Ordered A2UI 1.0 messages.',
        minItems: 1,
        items: {
          type: 'object',
          properties: {
            version: { type: 'string', enum: ['1.0'] },
            createSurface: {
              type: 'object',
              properties: {
                surfaceId: { type: 'string' },
                catalogId: { type: 'string' },
                sendDataModel: { type: 'boolean' },
                components: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      id: { type: 'string' },
                      component: { type: 'string' },
                    },
                    required: ['id', 'component'],
                  },
                },
                dataModel: { type: 'object' },
                metadata: { type: 'object' },
              },
              required: ['surfaceId'],
            },
            updateComponents: {
              type: 'object',
              properties: {
                surfaceId: { type: 'string' },
                components: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      id: { type: 'string' },
                      component: { type: 'string' },
                    },
                    required: ['id', 'component'],
                  },
                },
              },
              required: ['surfaceId', 'components'],
            },
            updateDataModel: {
              type: 'object',
              properties: {
                surfaceId: { type: 'string' },
                path: { type: 'string' },
                value: {},
              },
              required: ['surfaceId', 'value'],
            },
            deleteSurface: {
              type: 'object',
              properties: { surfaceId: { type: 'string' } },
              required: ['surfaceId'],
            },
            callRendererFunction: {
              type: 'object',
              properties: {
                surfaceId: { type: 'string' },
                functionCallId: { type: 'string' },
                callFunction: { type: 'object' },
              },
              required: ['functionCallId', 'callFunction'],
            },
            agentFunctionResponse: {
              type: 'object',
              properties: {
                functionCallId: { type: 'string' },
                value: {},
                error: { type: 'object' },
              },
              required: ['functionCallId'],
            },
          },
          required: ['version'],
        },
      },
    },
    required: ['messages'],
  }
}
