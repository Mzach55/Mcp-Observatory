import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js'

export class InputError extends Error {}

export type ObjectValue = Record<string, unknown>
export type Schema = ObjectValue & {
  properties?: Record<string, ObjectValue | boolean>
  required?: string[]
  additionalProperties?: boolean
}
export interface Tool {
  input: Schema
  validate?: ValidateFunction
  output?: ObjectValue
  metadata: ObjectValue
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
const simple = new Set(['type', 'title', 'description', 'minimum', 'maximum', 'exclusiveMinimum',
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
function supported(schema: unknown, root = false): boolean {
  if (typeof schema === 'boolean') return true
  if (!object(schema)) return false
  if (Array.isArray(schema.required)) schema.required.sort()
  return Object.entries(schema).every(([key, value]) => {
    if (simple.has(key)) return true
    switch (key) {
      case '$schema': return root && value === dialect
      case 'pattern': return value === '\\S'
      case 'additionalProperties': return typeof value === 'boolean'
      case 'items': return supported(value)
      case 'properties': return object(value) && Object.entries(value).every(([field, sub]) =>
        field !== '__proto__' && supported(sub))
      case 'required': return Array.isArray(value) && value.every(v => typeof v === 'string' && v.length <= 128)
      case 'const': return !object(value) && !Array.isArray(value)
      case 'enum': return Array.isArray(value) && value.length <= 128 &&
        value.every(v => !object(v) && !Array.isArray(v))
      default: return false
    }
  })
}

export function readCatalog(raw: unknown, label: string) {
  const data = normalize(raw, label)
  const list = object(data) && !('nextCursor' in data) ? data.tools : data
  if (!Array.isArray(list) || list.length > 128) throw new InputError(label + ' needs a complete array of up to 128 tools')
  const tools = new Map<string, Tool>()
  const ajv = new Ajv2020({
    logger: false, ownProperties: true, strict: false, validateFormats: false, addUsedSchema: false,
  })
  for (const [index, item] of list.entries()) {
    const where = label + ' tool #' + (index + 1)
    if (!object(item) || !name(item.name)) throw new InputError(where + ' needs a name')
    if (tools.has(item.name)) throw new InputError(where + ' has a duplicate name')
    const { inputSchema, outputSchema, ...metadata } = item
    function check(value: unknown, key: string): ObjectValue {
      if (!object(value) || value.type !== 'object') throw new InputError(where + ' needs an object ' + key)
      limitSchema(value, where + ' ' + key)
      if (typeof value.$schema === 'string' && value.$schema !== dialect) return value
      if (!ajv.validateSchema(value)) throw new InputError(where + ' has invalid ' + key + ' (' + ajv.errors?.[0]?.keyword + ')')
      return value
    }
    const input = check(inputSchema, 'inputSchema')
    const output = outputSchema === undefined ? undefined : check(outputSchema, 'outputSchema')
    let validate: ValidateFunction | undefined
    if (supported(input, true)) {
      try {
        validate = ajv.compile(input)
      } catch {
        throw new InputError(where + ' inputSchema could not be compiled')
      }
    }
    tools.set(item.name, { input, output, validate, metadata })
  }
  return tools
}
