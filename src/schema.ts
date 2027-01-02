import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js'

export class InputError extends Error {}

export type ObjectValue = Record<string, unknown>
export type Schema = ObjectValue & {
  type?: string | string[]
  properties?: Record<string, Schema | boolean>
  items?: Schema | boolean
  enum?: unknown[]
  minimum?: number
  maximum?: number
  exclusiveMinimum?: number
  exclusiveMaximum?: number
  minItems?: number
  maxItems?: number
  minLength?: number
  maxLength?: number
  required?: string[]
  additionalProperties?: boolean
}
export interface Tool {
  input: Schema
  validate?: ValidateFunction
  output?: Schema
  validateOutput?: ValidateFunction
  metadata: ObjectValue
  documentation: Map<string, string>
}

export function object(value: unknown): value is ObjectValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function segment(key: string) {
  return '/' + key.replaceAll('~', '~0').replaceAll('/', '~1')
}

export function name(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 128
}

export function validLabel(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value)
}

// Sort a copy so Ajv's first diagnostic is independent of JSON member order.
export function normalize(data: unknown, label: string) {
  let budget = 20000
  function visit(value: unknown, depth: number): unknown {
    if (--budget < 0 || depth > 24) throw new InputError(label + ' exceeds the size or nesting limit')
    if (Array.isArray(value)) return value.map(v => visit(v, depth + 1))
    if (object(value)) {
      return Object.fromEntries(Object.keys(value).sort().map(key => {
        if (key.length > 128) throw new InputError(label + ' contains a long key')
        return [key, visit(value[key], depth + 1)]
      }))
    }
    if (value === null || typeof value === 'boolean' ||
        (typeof value === 'string' && value.length <= 8192) ||
        (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER)) return value
    throw new InputError(label + ' contains an unsupported value')
  }
  return visit(data, 0)
}

const dialect = 'https://json-schema.org/draft/2020-12/schema'
const simple = new Set(['type', 'minimum', 'maximum', 'exclusiveMinimum',
  'exclusiveMaximum', 'minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties', 'maxProperties'])

function limitSchema(schema: ObjectValue, where: string) {
  let remaining = 1024
  function visit(node: unknown) {
    const children = object(node) || Array.isArray(node) ? Object.values(node) : []
    if (--remaining < 0 || children.length > 128) {
      throw new InputError(where + ' exceeds the schema complexity limit')
    }
    for (const child of children) visit(child)
  }
  visit(schema)
}

// Only compile a bounded vocabulary. In particular, never run user-supplied regexes.
function prepare(schema: unknown, path: string, docs: Map<string, string>, root = false): boolean {
  if (typeof schema === 'boolean') return true
  if (!object(schema)) return false
  if (schema.$schema !== undefined) {
    if (!root || schema.$schema !== dialect) return false
    delete schema.$schema
  }
  // Work on normalize's private copy. Field names in a properties map are never annotations.
  for (const key of ['title', 'description']) {
    if (typeof schema[key] === 'string') {
      docs.set(path + segment(key), schema[key])
      delete schema[key]
    }
  }
  if (Array.isArray(schema.required)) schema.required.sort()
  if (Array.isArray(schema.type)) schema.type.sort()
  if (Array.isArray(schema.enum)) {
    schema.enum.sort((x, y) => JSON.stringify(x) < JSON.stringify(y) ? -1 : JSON.stringify(x) > JSON.stringify(y) ? 1 : 0)
  }
  return Object.entries(schema).every(([key, value]) => {
    if (simple.has(key)) return true
    switch (key) {
      case 'pattern': return value === '\\S'
      case 'additionalProperties': return typeof value === 'boolean'
      case 'items': return prepare(value, path + '/items', docs)
      case 'properties': return object(value) && Object.entries(value).every(([field, sub]) =>
        field !== '__proto__' && prepare(sub, path + '/properties' + segment(field), docs))
      case 'required': return Array.isArray(value) && value.every(v => typeof v === 'string' && v.length <= 128)
      case 'const': return !object(value) && !Array.isArray(value)
      case 'enum': return Array.isArray(value) && value.length <= 128 &&
        value.every(v => !object(v) && !Array.isArray(v))
      default: return false
    }
  })
}

export function validators() {
  // Ajv's inline required check treats an empty property name as falsy.
  const ajv = new Ajv2020({
    logger: false, ownProperties: true, strict: false, validateFormats: false, addUsedSchema: false,
    loopRequired: 1,
  })
  const cache = new Map<string, ValidateFunction>()
  function compile(schema: Schema | boolean) {
    const key = JSON.stringify(schema)
    const cached = cache.get(key)
    if (cached) return cached
    if (cache.size >= 1024) throw new InputError('Comparison exceeds the validator limit')
    try {
      const validate = ajv.compile(schema)
      cache.set(key, validate)
      return validate
    } catch {
      throw new InputError('Schema could not be compiled safely')
    }
  }
  return { ajv, compile }
}

export function readCatalog(raw: unknown, label: string, { ajv, compile }: ReturnType<typeof validators>) {
  const data = normalize(raw, label)
  const list = object(data) && !('nextCursor' in data) ? data.tools : data
  if (!Array.isArray(list) || list.length > 128) throw new InputError(label + ' needs a complete array of up to 128 tools')
  const tools = new Map<string, Tool>()
  for (const [index, item] of list.entries()) {
    const where = label + ' tool #' + (index + 1)
    if (!object(item) || !name(item.name)) throw new InputError(where + ' needs a name')
    if (tools.has(item.name)) throw new InputError(where + ' has a duplicate name')
    const { inputSchema, outputSchema, ...metadata } = item
    function check(value: unknown, key: string): Schema {
      if (!object(value) || (key === 'inputSchema' && value.type !== 'object')) throw new InputError(where + ' needs an object ' + key)
      limitSchema(value, where + ' ' + key)
      if (value.$schema !== undefined && typeof value.$schema !== 'string') throw new InputError(where + ' has invalid dialect')
      if (typeof value.$schema === 'string' && value.$schema !== dialect) return value
      if (!ajv.validateSchema(value)) throw new InputError(where + ' has invalid ' + key + ' (' + ajv.errors?.[0]?.keyword + ')')
      return value
    }
    const input = check(inputSchema, 'inputSchema')
    const output = outputSchema === undefined ? undefined : check(outputSchema, 'outputSchema')
    const documentation = new Map<string, string>()
    const validate = prepare(input, '/inputSchema', documentation, true) ? compile(input) : undefined
    const validateOutput = output && prepare(output, '/outputSchema', documentation, true) ? compile(output) : undefined
    tools.set(item.name, { input, output, validate, validateOutput, metadata, documentation })
  }
  return tools
}
