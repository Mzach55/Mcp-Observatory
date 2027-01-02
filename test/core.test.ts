import { test } from 'node:test'
import assert from 'node:assert/strict'
import v1 from '../examples/v1.json' with { type: 'json' }
import v2 from '../examples/v2.json' with { type: 'json' }
import calls from '../examples/calls.json' with { type: 'json' }
import { compareCatalogs } from '../src/core.ts'

const catalog = (schema = {}, name = 'ship') => [{ name, inputSchema: { type: 'object', ...schema } }]
const field = (rule: object, open = false) =>
  catalog({ properties: { 'a/b~': rule }, additionalProperties: open })
const call = (args: object, name = 'ship') => ({ name, arguments: args })

test('actual SDK catalogs isolate the required workspace regardless of discovery order', () => {
  const saved = structuredClone(v2)
  const report = compareCatalogs(v1, { tools: v2.tools.toReversed() }, calls)
  assert.deepEqual(report, compareCatalogs(v1.tools, v2.tools, calls))
  assert.deepEqual(v2, saved)
  assert.equal(report.version, 1)
  assert.equal(report.findings.length, 1)
  assert.deepEqual(report.findings[0], {
    tool: 'read_note', rule: 'required-added', field: 'workspace', expectedType: 'string', path: '/inputSchema/required',
    before: false, after: true, severity: 'breaking',
    message: 'Supply this field on every call or keep it optional during migration.'
  })
  assert.deepEqual(report.calls.map(c => c.status), ['regression', 'regression', 'accepted', 'baseline-issue'])
  assert.deepEqual(report.calls[0]?.candidate, { state: 'invalid', path: '/workspace', reason: 'required' })
  assert.equal(report.calls[3]?.baseline.state, 'missing-tool')
  assert.equal(report.summary.affected, 2)
  assert.equal(report.summary.checked, 4)
  assert.doesNotMatch(JSON.stringify(report), /release|Friday/)
})

test('input validity is independent of execution, including the repaired missing note', () => {
  const repaired = { name: 'read_note', arguments: { id: 'missing', workspace: 'demo' } }
  const result = compareCatalogs(v1, v2, [repaired, call({ id: '   ' }, 'read_note')])
  assert.deepEqual(result.calls.map(c => c.status), ['now-accepted', 'baseline-issue'])
  assert.equal(result.summary.affected, 0)
})

test('additions, removals and exact names, without inferring renames', () => {
  const report = compareCatalogs(catalog({}, 'ship'), catalog({}, 'Ship'), [call({}), call({}, 'new')])
  assert.deepEqual(report.findings.map(f => f.rule), ['tool-added', 'tool-removed'])
  assert.equal(report.calls[0]?.candidate.state, 'missing-tool')
  assert.equal(report.calls[1]?.status, 'baseline-issue')
  assert.equal(report.summary.affected, 1)
  assert.equal(compareCatalogs(catalog(), []).summary.checked, 0)
})

test('order is irrelevant, including for validation diagnostics, and descriptions are informational', () => {
  const a = catalog({ required: ['z', 'a'], properties: { a: {}, z: {} } })
  const b = catalog({ properties: { z: {}, a: {} }, required: ['a', 'z'] })
  assert.deepEqual(compareCatalogs(a, b, [call({})]), compareCatalogs(b, a, [call({})]))
  assert.deepEqual(compareCatalogs(a, b).findings, [])
  const edit = [{ ...a[0], description: 'new help' }]
  assert.equal(compareCatalogs(a, edit).findings[0]?.severity, 'informational')
  assert.equal(compareCatalogs(field({}), field({ title: 'hint' })).findings[0]?.severity, 'informational')
})

test('strict vs open objects change the direction of property edits', () => {
  const strict = catalog({ additionalProperties: false })
  const typed = field({ type: 'string' })
  const openTyped = field({ type: 'string' }, true)
  assert.equal(compareCatalogs(strict, typed).findings[0]?.severity, 'non-breaking')
  assert.equal(compareCatalogs(typed, strict).findings[0]?.severity, 'breaking')
  assert.equal(compareCatalogs(openTyped, catalog()).findings[0]?.severity, 'non-breaking')
  const report = compareCatalogs(catalog(), openTyped, [call({ 'a/b~': 0 })])
  assert.equal(report.findings[0]?.severity, 'potentially-breaking')
  assert.equal(report.findings[0]?.path, '/inputSchema/properties/a~1b~0')
  assert.equal(report.calls[0]?.candidate.path, '/a~1b~0')
  assert.equal(report.summary.affected, 1)
  assert.equal(compareCatalogs(catalog(), strict).findings[0]?.rule, 'additional-properties')
})

test('direct restrictions of an unrestricted field have complete validation evidence', () => {
  for (const [constraint, value] of [
    [{ type: 'string' }, 0], [{ enum: [0, false] }, ''], [{ minimum: 1 }, 0],
    [{ minLength: 1 }, ''], [{ maxItems: 0 }, [0]], [{ required: ['x'] }, {}],
  ] as const) {
    const report = compareCatalogs(field({}), field(constraint), [call({ 'a/b~': value })])
    assert.equal(report.findings[0]?.severity, 'breaking')
    assert.equal(report.relationships[0]?.input, 'narrowed')
    assert.equal(report.summary.affected, 1)
  }
  const changed = [{ ...catalog()[0], outputSchema: { type: 'object' } }]
  assert.equal(compareCatalogs(catalog(), changed).findings[0]?.path, '/outputSchema')
})

test('presence differs from truthiness and inherited properties', () => {
  for (const value of [null, false, '', 0]) {
    const report = compareCatalogs(catalog(), catalog({ required: ['constructor'] }), [
      call({ constructor: value }), call({}),
    ])
    assert.deepEqual(report.calls.map(c => c.status), ['accepted', 'regression'])
  }
})

test('unsupported inputs are visible even without calls and never evaluated', () => {
  for (const schema of [{ $ref: 'https://example.invalid/x' }, { oneOf: [{}] },
    { $schema: 'https://example.invalid/dialect' }, { pattern: '(a+)+$' }, { someExtension: 1 }]) {
    const report = compareCatalogs(catalog(schema), catalog(schema), [call({})])
    assert.equal(report.findings[0]?.severity, 'review')
    assert.equal(report.calls[0]?.status, 'unchecked')
    assert.equal(report.summary.checked, 0)
  }
})

test('duplicate names, bad shape, partial pages, malformed schemas and excessive depth fail closed', () => {
  let deep: object = {}
  for (let i = 0; i < 50; i++) deep = { items: deep }
  for (const bad of [null, {}, { tools: [], nextCursor: 'more' }, [...catalog(), ...catalog()],
    [{ name: 'a' }], catalog({ type: 'array' }), catalog({ required: ['a', 'a'] }),
    catalog({ required: [42] }), catalog({ minLength: -1 }), catalog(deep)]) {
    assert.throws(() => compareCatalogs(bad, []), /baseline/i)
  }
  assert.throws(() => compareCatalogs([], [], [call([])]), /call/i)
})

test('nested required fields also ignore order without sorting call data', () => {
  const a = field({ type: 'object', required: ['a', 'b'] })
  const b = field({ type: 'object', required: ['b', 'a'] })
  assert.deepEqual(compareCatalogs(a, b, [call({ 'a/b~': {} })]), compareCatalogs(a, a, [call({ 'a/b~': {} })]))
})

test('interacting object constraints can make a required rule redundant', () => {
  const input = { properties: { x: {} }, minProperties: 1, additionalProperties: false }
  const result = compareCatalogs(catalog(input), catalog({ ...input, required: ['x'] }), [call({ x: 0 })])
  assert.equal(result.summary.breaking, 0)
  assert.equal(result.summary.review, 1)
  assert.equal(result.summary.affected, 0)
})

test('an optional dispatch flag becomes mandatory, then passes after migration', () => {
  const before = catalog({ properties: { express: { type: 'boolean' } } })
  const after = catalog({ ...before[0]!.inputSchema, required: ['express'] })
  const result = compareCatalogs(before, after, [call({}), call({ express: false })])
  assert.equal(result.findings[0]?.expectedType, 'boolean')
  assert.equal(result.summary.affected, 1)
  assert.deepEqual(result.calls.map(c => c.status), ['regression', 'accepted'])
  assert.equal(compareCatalogs(after, after, [call({ express: false })]).summary.affected, 0)
})

test('context is advisory, exact and never reproduced in comparison evidence', () => {
  const before = { ...v1, capture: { context: 'test-A' } }
  const original = compareCatalogs(v1, v2, calls)
  assert.equal('contextCheck' in original, false)
  for (const [value, expected] of [
    ['test-A', 'matching'], ['test-a', 'different'], ['test-B', 'different'],
    [undefined, 'unknown'], ['bad label', 'unknown'], [false, 'unknown'],
  ] as const) {
    const after = value === undefined ? v2 : { ...v2, capture: { context: value } }
    const { contextCheck, ...report } = compareCatalogs(before, after, calls)
    assert.equal(contextCheck?.status, expected)
    assert.deepEqual(report, original)
    assert.doesNotMatch(JSON.stringify(contextCheck), /test-A|test-a|test-B|bad label/)
  }
  assert.equal(compareCatalogs(v1, before).contextCheck?.status, 'unknown')
})
