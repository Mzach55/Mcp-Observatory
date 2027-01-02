import { InputError, name, normalize, object, readCatalog, segment, validLabel, validators } from './schema.ts'
import type { ObjectValue, Tool } from './schema.ts'
import { compareSchema, same, union, type Relationship } from './compatibility.ts'
import type { Compile } from './domains.ts'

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
  counterexample?: ObjectValue
}

type Check = {
  state: 'valid' | 'invalid' | 'missing-tool' | 'unchecked'
  path?: string
  reason?: string
}

type Comparison = { tool: string, input: Relationship, output?: Relationship }

function changes(tool: string, before: Tool | undefined, after: Tool | undefined, compile: Compile,
                 relationships: Comparison[]) {
  const results: Finding[] = []
  function add(rule: string, path: string, severity: Severity, message: string) {
    results.push({ tool, rule, path, severity, message })
  }
  const unsupportedOutput = (before?.output && !before.validateOutput) || (after?.output && !after.validateOutput)
  if (unsupportedOutput) {
    add('unsupported-output', '/outputSchema', 'review', 'Unsupported output schema. Check structured result guarantees manually.')
  }
  if ((before && !before.validate) || (after && !after.validate)) {
    add('unsupported-input', '/inputSchema', 'review', 'Unsupported schema. Inspect the dialect, keywords and patterns manually.')
  }
  if (!before || !after) {
    if (before) add('tool-removed', '', 'breaking', 'Restore the tool or migrate callers. Confirm any rename manually.')
    else add('tool-added', '', 'non-breaking', 'A new tool is available.')
    return results
  }
  for (const key of union(Object.keys(before.metadata), Object.keys(after.metadata))) {
    if (same(before.metadata[key], after.metadata[key])) continue
    if (key === 'description' || key === 'title') {
      add('documentation', segment(key), 'informational', 'Review wording for changes in tool selection.')
    } else {
      add('constraint-changed', segment(key), 'review', 'Inspect the changed metadata.')
    }
  }
  for (const path of union(before.documentation.keys(), after.documentation.keys())) {
    const supported = path.startsWith('/inputSchema/') ? before.validate && after.validate
      : before.validateOutput && after.validateOutput
    if (supported && before.documentation.get(path) !== after.documentation.get(path)) {
      add('documentation', path, 'informational', 'Review the updated wording.')
    }
  }
  const input = before.validate && after.validate
    ? compareSchema(tool, 'inputSchema', before.input, after.input, before.validate, after.validate, compile, results)
    : 'unsupported'
  const comparison: Comparison = { tool, input }
  if (unsupportedOutput) {
    comparison.output = 'unsupported'
  } else if (before.output && after.output && before.validateOutput && after.validateOutput) {
    comparison.output = compareSchema(tool, 'outputSchema', before.output, after.output,
      before.validateOutput, after.validateOutput, compile, results)
  } else if (before.output || after.output) {
    comparison.output = 'unknown'
    add('output-changed', '/outputSchema', 'review', after.output
      ? 'Structured results are now declared. Verify server conformance and reader assumptions.'
      : 'The structured result guarantee was withdrawn. Check dependent readers.')
  }
  relationships.push(comparison)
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

function contextLabel(catalog: unknown) {
  if (object(catalog) && Object.hasOwn(catalog, 'capture') && object(catalog.capture) &&
      Object.hasOwn(catalog.capture, 'context')) return catalog.capture.context
}

function checkContext(before: unknown, after: unknown) {
  const a = contextLabel(before)
  const b = contextLabel(after)
  if (a === undefined && b === undefined) return
  if (!validLabel(a) || !validLabel(b)) {
    return { status: 'unknown', message: 'Context labels are missing or invalid. Check permissions and configuration.' }
  }
  return a === b
    ? { status: 'matching', message: 'Context labels match. Actual permissions and configuration are unverified.' }
    : { status: 'different', message: 'Context labels differ. Check permissions and configuration before attributing changes to a release.' }
}

export function compareCatalogs(baseline: unknown, candidate: unknown, recorded: unknown = []) {
  const validation = validators()
  const relationships: Comparison[] = []
  const a = readCatalog(baseline, 'Baseline', validation)
  const b = readCatalog(candidate, 'Candidate', validation)
  const names = union(a.keys(), b.keys())
  const findings: Finding[] = []
  for (const tool of names) {
    findings.push(...changes(tool, a.get(tool), b.get(tool), validation.compile, relationships))
    if (findings.length > 2048) throw new InputError('Comparison exceeds the finding limit')
  }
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
    if (consumer !== undefined && !validLabel(consumer)) {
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
  const contextCheck = checkContext(baseline, candidate)
  return { version: 1, summary, findings, calls, relationships, ...(contextCheck && { contextCheck }) }
}
