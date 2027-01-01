import { InputError, name, normalize, object, readCatalog, segment } from './schema.ts'
import type { ObjectValue, Tool } from './schema.ts'

type Severity = 'breaking' | 'potentially-breaking' | 'review' | 'non-breaking' | 'informational'
export interface Finding {
  tool: string
  rule: string
  path: string
  severity: Severity
  message: string
  field?: string
  expectedType?: string
  before?: boolean
  after?: boolean
}

type Check = {
  state: 'valid' | 'invalid' | 'missing-tool' | 'unchecked'
  path?: string
  reason?: string
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const union = (a: Iterable<string>, b: Iterable<string>) => [...new Set([...a, ...b])].sort()
const documentation = new Set(['title', 'description'])

function enumChange(left: ObjectValue, right: ObjectValue, bounded: boolean) {
  if (!Array.isArray(left.enum) || !Array.isArray(right.enum)) return 'review'
  const leftValues = new Set(left.enum)
  const rightValues = new Set(right.enum)
  const removed = left.enum.some(value => !rightValues.has(value))
  const added = right.enum.some(value => !leftValues.has(value))
  if (!removed && !added) return 'same'

  // Sibling constraints may already exclude the values removed from the list.
  const simple = (schema: ObjectValue) => Object.keys(schema).every(key =>
    key === 'enum' || key === 'type' || documentation.has(key))
  if (bounded || (added && removed) || !simple(left) || !simple(right) || left.type !== right.type) return 'review'
  if (left.type !== undefined) {
    for (const value of [...left.enum, ...right.enum]) {
      const type = value === null ? 'null' : typeof value
      if (left.type === 'integer' ? !Number.isInteger(value) : left.type !== type) return 'review'
    }
  }
  return removed ? 'narrowed' : 'expanded'
}

function changes(tool: string, before?: Tool, after?: Tool) {
  const results: Finding[] = []
  function add(rule: string, path: string, severity: Severity, message: string, field?: string,
               presence?: boolean) {
    const finding: Finding = { tool, rule, path, severity, message }
    if (field !== undefined) finding.field = field
    if (presence !== undefined) Object.assign(finding, { before: !presence, after: presence })
    results.push(finding)
    return finding
  }
  if ((before && !before.validate) || (after && !after.validate)) {
    add('unsupported-input', '/inputSchema', 'review', 'Unsupported schema. Inspect the dialect, keywords and patterns manually.')
  }
  if (!before || !after) {
    if (before) add('tool-removed', '', 'breaking', 'Restore the tool or migrate callers. Confirm any rename manually.')
    else add('tool-added', '', 'non-breaking', 'A new tool is available.')
    return results
  }
  if (!same(before.output, after.output)) {
    add('output-changed', '/outputSchema', 'review', 'Check whether consumers can read the new outputs.')
  }
  function compareKeys(a: ObjectValue, b: ObjectValue, path: string, skip: string[] = []) {
    for (const key of union(Object.keys(a), Object.keys(b))) {
      if (skip.includes(key) || same(a[key], b[key])) continue
      if (documentation.has(key)) {
        add('documentation', path + segment(key), 'informational', 'Review wording for changes in tool selection.')
      } else {
        add('constraint-changed', path + segment(key), 'review', 'Inspect the changed rule and check more examples.')
      }
    }
  }
  compareKeys(before.metadata, after.metadata, '')
  if (!before.validate || !after.validate) return results
  const a = before.input
  const b = after.input
  compareKeys(a, b, '/inputSchema', ['properties', 'required', 'additionalProperties', '$schema'])
  const openA = a.additionalProperties !== false
  const openB = b.additionalProperties !== false
  if (openA !== openB) {
    add('additional-properties', '/inputSchema/additionalProperties', openB ? 'non-breaking' : 'potentially-breaking',
      openB ? 'Extra fields are allowed.' : 'Check callers that send undeclared fields.', undefined, openB)
  }
  // Object-wide bounds can already force or exclude a field, even without a required entry.
  const bounded = a.minProperties !== undefined || a.maxProperties !== undefined
  const oldRequired = new Set(a.required)
  const newRequired = new Set(b.required)
  const oldProps = a.properties ?? {}
  const newProps = b.properties ?? {}
  for (const field of union(oldRequired, newRequired)) {
    if (oldRequired.has(field) === newRequired.has(field)) continue
    if (newRequired.has(field)) {
      const finding = add('required-added', '/inputSchema/required', bounded ? 'potentially-breaking' : 'breaking',
        'Supply this field on every call or keep it optional during migration.', field, true)
      const property = newProps[field]
      if (object(property) && typeof property.type === 'string') finding.expectedType = property.type
    } else {
      add('required-removed', '/inputSchema/required', 'non-breaking', 'Callers can omit this field.', field, false)
    }
  }
  for (const key of union(Object.keys(oldProps), Object.keys(newProps))) {
    const path = '/inputSchema/properties' + segment(key)
    const left = oldProps[key]
    const right = newProps[key]
    if (!Object.hasOwn(oldProps, key)) {
      if (newRequired.has(key) && !oldRequired.has(key)) continue
      add('property-added', path, openA ? 'potentially-breaking' : 'non-breaking',
        openA ? 'Existing extra values must now satisfy this field.' : 'A previously closed object now declares this field.', key, true)
    } else if (!Object.hasOwn(newProps, key)) {
      const removal = bounded || left === false ? 'potentially-breaking' : 'breaking'
      add('property-removed', path, openB ? 'non-breaking' : removal,
        openB ? 'The field is still allowed. Verify its meaning.' : 'Remove this field from requests or accept it during migration.', key, false)
    } else if (object(left) && object(right)) {
      const change = enumChange(left, right, bounded)
      compareKeys(left, right, path, change === 'review' ? [] : ['enum'])
      if (change === 'narrowed') {
        add('enum-narrowed', path + '/enum', 'breaking', 'Restore removed choices or update callers that use them.', key)
      } else if (change === 'expanded') {
        add('enum-expanded', path + '/enum', 'non-breaking', 'All previous choices remain available.', key)
      }
    } else if (left !== right) {
      add('constraint-changed', path, 'review', 'Check the new field constraint.', key)
    }
  }
  return results
}

function check(tool: Tool | undefined, args: ObjectValue): Check {
  if (!tool) return { state: 'missing-tool' }
  if (!tool.validate) return { state: 'unchecked' }
  if (tool.validate(args)) return { state: 'valid' }
  const error = tool.validate.errors![0]!
  const suffix = error.keyword === 'required' ? segment(error.params.missingProperty) : ''
  return { state: 'invalid', path: error.instancePath + suffix, reason: error.keyword }
}

function outcome(a: Check, b: Check) {
  if (a.state === 'unchecked' || b.state === 'unchecked') return 'unchecked'
  if (a.state !== 'valid') return b.state === 'valid' ? 'now-accepted' : 'baseline-issue'
  return b.state === 'valid' ? 'accepted' : 'regression'
}

export function compareCatalogs(baseline: unknown, candidate: unknown, recorded: unknown = []) {
  const a = readCatalog(baseline, 'Baseline')
  const b = readCatalog(candidate, 'Candidate')
  const names = union(a.keys(), b.keys())
  const findings = names.flatMap(tool => changes(tool, a.get(tool), b.get(tool)))
  const key = (f: Finding) => JSON.stringify([f.tool, f.path, f.rule, f.field])
  findings.sort((x, y) => key(x) < key(y) ? -1 : key(x) > key(y) ? 1 : 0)
  const records = normalize(recorded, 'Calls')
  if (!Array.isArray(records) || records.length > 1000) throw new InputError('Expected an array of up to 1000 calls')
  const affectedConsumers = new Set<string>()
  const calls = records.map((record, i) => {
    if (!object(record) || !name(record.name) || !object(record.arguments)) {
      throw new InputError('Call #' + (i + 1) + ' needs a name and an arguments object')
    }
    const { consumer } = record
    if (consumer !== undefined && (typeof consumer !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(consumer))) {
      throw new InputError('Call #' + (i + 1) + ' needs a consumer ID of 1–64 letters, digits, dots, underscores or hyphens starting with a letter or digit')
    }
    const baseline = check(a.get(record.name), record.arguments)
    const candidate = check(b.get(record.name), record.arguments)
    const status = outcome(baseline, candidate)
    if (consumer && status === 'regression') affectedConsumers.add(consumer)
    return { index: i + 1, tool: record.name, ...(consumer && { consumer }), baseline, candidate, status } as const
  })
  const summary = {
    tools: names.length,
    breaking: findings.filter(f => f.severity === 'breaking').length,
    review: findings.filter(f => f.severity === 'review' || f.severity === 'potentially-breaking').length,
    checked: calls.filter(c => c.status !== 'unchecked').length,
    affected: calls.filter(c => c.status === 'regression').length,
    ...(calls.some(c => c.consumer) && { affectedConsumers: [...affectedConsumers].sort() }),
  }
  return { version: 1, summary, findings, calls }
}
