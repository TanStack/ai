import { describe, expect, it } from 'vitest'
import {
  generateTypeStubs,
  jsonSchemaToTypeScript,
} from '../src/type-generator/json-schema-to-ts'

describe('jsonSchemaToTypeScript', () => {
  it('handles string type', () => {
    const result = jsonSchemaToTypeScript({ type: 'string' }, 'MyType')
    expect(result.name).toBe('string')
    expect(result.declaration).toBe('')
  })

  it('handles number type', () => {
    const result = jsonSchemaToTypeScript({ type: 'number' }, 'MyType')
    expect(result.name).toBe('number')
  })

  it('handles integer type as number', () => {
    const result = jsonSchemaToTypeScript({ type: 'integer' }, 'MyType')
    expect(result.name).toBe('number')
  })

  it('handles boolean type', () => {
    const result = jsonSchemaToTypeScript({ type: 'boolean' }, 'MyType')
    expect(result.name).toBe('boolean')
  })

  it('handles null type', () => {
    const result = jsonSchemaToTypeScript({ type: 'null' }, 'MyType')
    expect(result.name).toBe('null')
  })

  it('generates interface for objects with properties', () => {
    const schema = {
      type: 'object',
      properties: {
        name: { type: 'string' },
        age: { type: 'number' },
      },
      required: ['name'],
    }
    const result = jsonSchemaToTypeScript(schema, 'Person')
    expect(result.name).toBe('Person')
    expect(result.declaration).toContain('interface Person')
    expect(result.declaration).toContain('name: string;')
    expect(result.declaration).toContain('age?: number;')
  })

  it('marks optional vs required properties', () => {
    const schema = {
      type: 'object',
      properties: {
        required: { type: 'string' },
        optional: { type: 'string' },
      },
      required: ['required'],
    }
    const result = jsonSchemaToTypeScript(schema, 'Test')
    expect(result.declaration).toContain('required: string;')
    expect(result.declaration).toContain('optional?: string;')
  })

  it('handles nested objects as inline types', () => {
    const schema = {
      type: 'object',
      properties: {
        address: {
          type: 'object',
          properties: {
            street: { type: 'string' },
          },
        },
      },
    }
    const result = jsonSchemaToTypeScript(schema, 'User')
    expect(result.declaration).toContain('address?:')
    expect(result.declaration).toContain('street')
  })

  it('handles arrays with items', () => {
    const schema = {
      type: 'array',
      items: { type: 'string' },
    }
    const result = jsonSchemaToTypeScript(schema, 'List')
    expect(result.name).toBe('Array<string>')
  })

  it('handles arrays without items', () => {
    const schema = { type: 'array' }
    const result = jsonSchemaToTypeScript(schema, 'List')
    expect(result.name).toBe('Array<unknown>')
  })

  it('handles enums as union types', () => {
    const schema = { enum: ['red', 'green', 'blue'] }
    const result = jsonSchemaToTypeScript(schema, 'Color')
    expect(result.name).toBe('"red" | "green" | "blue"')
  })

  it('keeps enums and consts on typed schemas', () => {
    const schema = {
      type: 'object',
      properties: {
        aggregation: { type: 'string', enum: ['sum', 'none'] },
        mode: { type: 'string', const: 'auto' },
        scope: { type: 'string', enum: ['all', 'one'], const: 'one' },
      },
    }
    const result = jsonSchemaToTypeScript(schema, 'Measure')
    expect(result.declaration).toContain('aggregation?: "sum" | "none";')
    expect(result.declaration).toContain('mode?: "auto";')
    expect(result.declaration).toContain('scope?: "one";')
  })

  it('keeps an enum or const on an object schema as a literal type', () => {
    const properties = { id: { type: 'string' } }
    const withEnum = jsonSchemaToTypeScript(
      { type: 'object', properties, enum: [{ id: 'a' }] },
      'Choice',
    )
    expect(withEnum).toEqual({ name: '{"id":"a"}', declaration: '' })
    const withConst = jsonSchemaToTypeScript(
      { type: 'object', properties, const: { id: 'b' } },
      'Choice',
    )
    expect(withConst).toEqual({ name: '{"id":"b"}', declaration: '' })
  })

  it('emits property descriptions as JSDoc unless disabled', () => {
    const schema = {
      type: 'object',
      properties: {
        unit: { type: 'string', description: 'ISO currency or %, e.g. */EUR' },
      },
    }
    expect(jsonSchemaToTypeScript(schema, 'Measure').declaration).toBe(
      'interface Measure {\n  /** ISO currency or %, e.g. *\\/EUR */\n  unit?: string;\n}',
    )
    expect(
      jsonSchemaToTypeScript(schema, 'Measure', false).declaration,
    ).not.toContain('/**')
  })

  it('handles anyOf as union', () => {
    const schema = {
      anyOf: [{ type: 'string' }, { type: 'number' }],
    }
    const result = jsonSchemaToTypeScript(schema, 'Union')
    expect(result.name).toBe('string | number')
  })

  it('handles oneOf as union', () => {
    const schema = {
      oneOf: [{ type: 'boolean' }, { type: 'null' }],
    }
    const result = jsonSchemaToTypeScript(schema, 'Union')
    expect(result.name).toBe('boolean | null')
  })

  it('handles type arrays as union', () => {
    const schema = { type: ['string', 'null'] }
    const result = jsonSchemaToTypeScript(schema, 'Nullable')
    expect(result.name).toBe('string | null')
    const limited = { ...schema, allOf: [{ minLength: 1 }] }
    expect(jsonSchemaToTypeScript(limited, 'Limited').name).toBe(
      'string | null',
    )
  })

  it('declares each type that references point to once', () => {
    const schema = {
      type: 'object',
      properties: {
        shipping: { $ref: '#/$defs/Address' },
        billing: {
          description: 'Defaults to shipping',
          allOf: [{ $ref: '#/$defs/Address' }],
        },
        pickup: { anyOf: [{ $ref: '#/$defs/Address' }, { type: 'null' }] },
        tags: { type: 'array', items: { $ref: '#/$defs/shop.Tag' } },
      },
      required: ['shipping'],
      $defs: {
        Address: {
          type: 'object',
          properties: { zip: { type: 'string', description: 'Five digits' } },
        },
        'shop.Tag': { type: 'string', enum: ['gift', 'express'] },
      },
    }
    expect(jsonSchemaToTypeScript(schema, 'Order').declaration).toBe(
      `interface Order {
  shipping: Order_Address;
  /** Defaults to shipping */
  billing?: Order_Address;
  pickup?: Order_Address | null;
  tags?: Array<Order_shop_Tag>;
}

type Order_Address = {
  /** Five digits */
  zip?: string;
}

type Order_shop_Tag = "gift" | "express"`,
    )
    const plain = jsonSchemaToTypeScript(schema, 'Order', false)
    expect(plain.declaration).not.toContain('/**')
  })

  it('keeps colliding references distinct and reuses recursive names', () => {
    const node = { $ref: '#/$defs/a_b' }
    const schema = {
      type: 'object',
      properties: {
        label: { $ref: '#/$defs/a.b' },
        node,
        legacy: { $ref: '#/definitions/a_b' },
      },
      $defs: {
        'a.b': { type: 'string' },
        a_b: { type: 'object', properties: { next: node } },
      },
      definitions: { a_b: { type: 'number' } },
    }
    const { declaration } = jsonSchemaToTypeScript(schema, 'Tree')
    expect(declaration).toContain('label?: Tree_a_b;')
    expect(declaration).toContain('type Tree_a_b = string')
    expect(declaration).toContain('node?: Tree_a_b_2;')
    expect(declaration).toContain('type Tree_a_b_2 = {\n  next?: Tree_a_b_2;')
    expect(declaration).toContain('legacy?: Tree_a_b_3;')
    expect(declaration).toContain('type Tree_a_b_3 = number')
  })

  it('escapes property names in referenced objects', () => {
    const schema = {
      $ref: '#/$defs/Row',
      $defs: {
        Row: {
          type: 'object',
          properties: { 'x"y\\z\n': { type: 'string' } },
        },
      },
    }
    expect(jsonSchemaToTypeScript(schema, 'Data').declaration).toContain(
      '"x\\"y\\\\z\\n"?: string;',
    )
  })

  it('names a type inside itself', () => {
    const list = {
      type: 'object',
      properties: { next: { $ref: '#' } },
    }
    expect(jsonSchemaToTypeScript(list, 'List').declaration).toBe(
      'interface List {\n  next?: List;\n}',
    )
    const tree = {
      $ref: '#/definitions/Folder',
      definitions: {
        Folder: {
          type: 'object',
          properties: {
            folders: { type: 'array', items: { $ref: '#/definitions/Folder' } },
          },
        },
      },
    }
    expect(jsonSchemaToTypeScript(tree, 'Tree')).toEqual({
      name: 'Tree_Folder',
      declaration: 'type Tree_Folder = {\n  folders?: Array<Tree_Folder>;\n}',
    })
    const rows = {
      type: 'object',
      anyOf: [{ type: 'array', items: { $ref: '#' } }],
    }
    expect(jsonSchemaToTypeScript(rows, 'Rows').name).toBe('Array<unknown>')
  })

  it('returns unknown for empty/unknown schemas', () => {
    const result = jsonSchemaToTypeScript({}, 'Mystery')
    expect(result.name).toBe('unknown')
    const missing = jsonSchemaToTypeScript({ $ref: '#/$defs/No' }, 'Mystery')
    expect(missing.name).toBe('unknown')
    const both = {
      allOf: [{ $ref: '#/$defs/A' }, { $ref: '#/$defs/B' }],
      $defs: { A: { type: 'string' }, B: { type: 'string' } },
    }
    expect(jsonSchemaToTypeScript(both, 'Mystery').name).toBe('unknown')
  })
})

describe('generateTypeStubs', () => {
  it('reserves the input and output names of later tools before naming references', () => {
    const inputSchema = {
      type: 'object',
      properties: { id: { type: 'number' } },
    }
    const tool = { description: '', execute: async () => ({}), inputSchema }
    const stubs = generateTypeStubs({
      foo: {
        ...tool,
        name: 'foo',
        outputSchema: {
          anyOf: [{ $ref: '#/$defs/BarInput' }, { $ref: '#/$defs/BarOutput' }],
          $defs: {
            BarInput: { type: 'string' },
            BarOutput: { type: 'number' },
          },
        },
      },
      fooOutput_Bar: {
        ...tool,
        name: 'fooOutput_Bar',
        outputSchema: inputSchema,
      },
    })
    expect(stubs).toContain('interface FooOutput_BarInput {')
    expect(stubs).toContain('interface FooOutput_BarOutput {')
    expect(stubs).toContain('type FooOutput_BarInput_2 = string')
    expect(stubs).toContain('type FooOutput_BarOutput_2 = number')
    expect(stubs).toContain(
      'Promise<FooOutput_BarInput_2 | FooOutput_BarOutput_2>',
    )
  })

  it('generates full declarations with function signatures and JSDoc', () => {
    const bindings = {
      external_fetch: {
        name: 'external_fetch',
        description: 'Fetch data from API',
        inputSchema: {
          type: 'object',
          properties: { url: { type: 'string' } },
          required: ['url'],
        },
        execute: async () => ({}),
      },
    }

    const stubs = generateTypeStubs(bindings)
    expect(stubs).toContain('interface External_fetchInput')
    expect(stubs).toContain('url: string')
    expect(stubs).toContain(
      'declare function external_fetch(input: External_fetchInput)',
    )
    expect(stubs).toContain('/** Fetch data from API */')
  })

  it('omits JSDoc when includeDescriptions is false', () => {
    const bindings = {
      external_fetch: {
        name: 'external_fetch',
        description: 'Fetch data from API',
        inputSchema: {
          type: 'object',
          properties: { url: { type: 'string', description: 'Target URL' } },
        },
        outputSchema: {
          type: 'object',
          properties: { body: { type: 'string', description: 'Raw body' } },
        },
        execute: async () => ({}),
      },
    }

    const stubs = generateTypeStubs(bindings, { includeDescriptions: false })
    expect(stubs).not.toContain('/**')
    expect(stubs).toContain('declare function external_fetch')
  })

  it('includes output type when outputSchema is present', () => {
    const bindings = {
      external_fetch: {
        name: 'external_fetch',
        description: 'Fetch data',
        inputSchema: {
          type: 'object',
          properties: { q: { type: 'string' } },
        },
        outputSchema: {
          type: 'object',
          properties: { data: { type: 'string' } },
        },
        execute: async () => ({}),
      },
    }

    const stubs = generateTypeStubs(bindings)
    expect(stubs).toContain('External_fetchOutput')
    expect(stubs).toContain('Promise<External_fetchOutput>')
  })
})
