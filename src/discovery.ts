import { z } from 'zod'
import { fileLimit } from './json.ts'
import { InputError, name, normalize, object, readCatalog, validators } from './schema.ts'

export const protocolVersion = '2026-07-28'
export const listings = {
  tools: { method: 'tools/list', capability: 'tools', key: 'tools' },
  prompts: { method: 'prompts/list', capability: 'prompts', key: 'prompts' },
  resources: { method: 'resources/list', capability: 'resources', key: 'resources' },
  templates: { method: 'resources/templates/list', capability: 'resources', key: 'resourceTemplates' },
} as const
export type Kind = keyof typeof listings
type ListPage = (cursor?: string) => Promise<unknown>

// Treat expression variables as placeholders for syntax checks only. Never resolve a resource.
function locator(value: string, template = false) {
  if (value.length > 8192 || !/^[a-z][a-z0-9+.-]*:\/\//i.test(value) || /%(?![\da-f]{2})/i.test(value)) return false
  const literal = template ? value.replace(/\{[+#./;?&]?([^{}]*)\}/g, (raw, variables: string) => {
    const valid = variables.split(',').every(v => /^[\w%](?:\.?[\w%])*(?:\*|:[1-9]\d{0,3})?$/.test(v))
    return valid ? 'x' : raw
  }) : value
  if (/[\s\\{}?#\u0000-\u001f\u007f]/.test(literal) || !URL.canParse(literal)) return false
  const url = new URL(literal)
  return !url.username && !url.password && url.protocol !== 'data:' && url.protocol !== 'blob:'
}

const label = z.string().refine(name)
const common = { name: label, title: z.string().optional(), description: z.string().optional() }
const argument = z.object({ name: label, description: common.description, required: z.boolean().optional() })
const prompt = z.object({ ...common, arguments: z.array(argument).max(128).optional() })
const metadata = { ...common, mimeType: z.string().optional() }
const resource = z.object({ ...metadata, uri: z.string().refine(value => locator(value)),
  size: z.number().int().nonnegative().optional() })
const template = z.object({ ...metadata, uriTemplate: z.string().refine(value => locator(value, true)) })

// Only tool snapshots preserve arbitrary contract fields. Inventories use a metadata allowlist.
function inventory(kind: Exclude<Kind, 'tools'>, entries: unknown[]) {
  const schema = { prompts: prompt, resources: resource, templates: template }[kind]
  const ids = new Set<string>()
  return entries.map((entry, i) => {
    const parsed = schema.safeParse(entry)
    if (!parsed.success) throw new InputError('Invalid or unsupported ' + kind + ' entry #' + (i + 1))
    const item = parsed.data
    const id = 'uri' in item ? item.uri : 'uriTemplate' in item ? item.uriTemplate : item.name
    if (ids.has(id)) throw new InputError('Duplicate identifier in ' + kind)
    ids.add(id)
    if ('arguments' in item && item.arguments) {
      const args = item.arguments.map(arg => arg.name)
      if (new Set(args).size !== args.length) throw new InputError('Duplicate prompt argument')
    }
    return item
  })
}

export async function collectSnapshot(kind: Kind, listPage: ListPage, signal: AbortSignal, context?: string) {
  const { key, method } = listings[kind]
  const entries: unknown[] = []
  let cursor: string | undefined
  // Bound the walk independently of entry count. Identical empty pages can have a successor.
  for (let pages = 1; pages <= 128; pages++) {
    signal.throwIfAborted()
    const page = await listPage(cursor)
    signal.throwIfAborted()
    if (!object(page) || !Array.isArray(page[key])) throw new InputError('Invalid ' + method + ' page')
    if (entries.length + page[key].length > 128) throw new InputError('Catalog exceeds 128 ' + kind)
    entries.push(...page[key])
    if (page.nextCursor !== undefined) {
      if (typeof page.nextCursor !== 'string' || page.nextCursor.length > 8192) throw new InputError('Invalid page cursor')
      cursor = page.nextCursor
      continue
    }
    const items = kind === 'tools' ? entries : inventory(kind, entries)
    const snapshot = { [key]: items, capture: { protocolVersion, transport: 'streamable-http', pages, ...(context && { context }) } }
    const text = JSON.stringify(snapshot) + '\n'
    if (Buffer.byteLength(text) > fileLimit) throw new InputError('Snapshot exceeds 1 MiB')
    if (kind === 'tools') readCatalog(snapshot, 'Snapshot', validators())
    else normalize(snapshot, 'Snapshot')
    return text
  }
  throw new InputError('Discovery exceeded the page limit')
}
