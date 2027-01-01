import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { compareCatalogs } from '../src/core.ts'

const catalog = (schema: object) => [{ name: 'ship', inputSchema: { type: 'object', ...schema } }]
const field = (value: unknown) => catalog({ properties: { value } })
const call = (value: unknown) => ({ name: 'ship', arguments: { value }, consumer: 'shop' })
const compare = (a: unknown, b: unknown) => compareCatalogs(field(a), field(b))
const relation = (a: unknown, b: unknown) => compare(a, b).relationships[0]!.input

test('type sets, integer lattice, intervals and lengths work in both directions', () => {
  for (const [small, large] of [
    [{ type: 'integer' }, { type: 'number' }],
    [{ type: 'string' }, { type: ['null', 'string'] }],
    [{ type: 'null' }, { type: ['boolean', 'null'] }],
    [{ type: 'object' }, { type: ['array', 'object'] }],
    [{ type: 'number', minimum: 10, maximum: 100 }, { type: 'number', minimum: 0, maximum: 100 }],
    [{ type: 'number', exclusiveMaximum: 1 }, { type: 'number', maximum: 1 }],
    [{ type: 'integer', exclusiveMinimum: 1.2 }, { type: 'integer', minimum: 1 }],
    [{ type: 'string', minLength: 1 }, { type: 'string' }],
    [{ type: 'string', maxLength: 3 }, { type: 'string', maxLength: 4 }],
    [{ type: 'array', maxItems: 2 }, { type: 'array' }],
    [{ type: 'array', minItems: 1 }, { type: 'array' }],
    [{ const: false }, { enum: [false, 0, '0', null] }],
    [{ enum: ['a', 'b'] }, { type: 'string' }],
    [{ enum: [0, false] }, {}],
    [false, true],
  ]) {
    const label = JSON.stringify([small, large])
    const expand = compare(small, large)
    assert.equal(expand.relationships[0]?.input, 'widened', label)
    assert.equal(expand.findings[0]?.severity, 'non-breaking', label)
    const restrict = compare(large, small)
    assert.equal(restrict.relationships[0]?.input, 'narrowed', label)
    assert.equal(restrict.findings[0]?.severity, 'breaking', label)
    assert.equal(relation(small, small), 'equivalent')
  }
})

test('mixed replacements lose and gain values, while equivalent constraints have no impact', () => {
  for (const [a, b] of [
    [{ type: 'string' }, { type: 'number' }],
    [{ enum: [false, null] }, { enum: [null, 0] }],
    [{ type: 'number', minimum: 0, maximum: 10 }, { type: 'number', minimum: 2, maximum: 20 }],
  ]) assert.equal(relation(a, b), 'incomparable')
  for (const [a, b] of [
    [{ type: ['integer', 'number'] }, { type: 'number' }],
    [{ type: 'integer', exclusiveMinimum: 0, maximum: 2.8 }, { type: 'integer', minimum: 1, maximum: 2 }],
    [{ type: 'integer', enum: [0, 1.5] }, { const: 0 }],
    [{ minLength: 2, enum: ['a', 'ab'] }, { const: 'ab' }],
    [{ type: 'array', maxItems: 0, items: false }, { type: 'array', maxItems: 0, items: true }],
  ]) {
    assert.equal(relation(a, b), 'equivalent')
    assert.equal(compare(a, b).summary.review, 0)
  }
})

test('nested optional parents, arrays and escaped names preserve exact failure attribution', () => {
  const lines = (required: string[]) => field({ type: 'array', items: {
    type: 'object', properties: { 'a/b~': { type: 'string' } }, required,
  } })
  const a = lines([])
  const b = lines(['a/b~'])
  const calls = [call([{}, {}]), call([]), call([{ 'a/b~': '' }]), { name: 'ship', arguments: {} }, call([0])]
  const saved = structuredClone([a, b, calls])
  const report = compareCatalogs(a, b, calls)
  assert.equal(report.findings[0]?.path, '/inputSchema/properties/value/items/required')
  assert.equal(report.findings[0]?.field, 'a/b~')
  assert.equal(report.findings[0]?.severity, 'breaking')
  assert.equal(report.calls[0]?.candidate.path, '/value/0/a~1b~0')
  assert.deepEqual(report.calls.map(c => c.status), ['regression', 'accepted', 'accepted', 'accepted', 'baseline-issue'])
  assert.deepEqual(report.summary.affectedConsumers, ['shop'])
  assert.equal(compareCatalogs(b, a, calls).calls[0]?.status, 'now-accepted')
  assert.deepEqual(report, compareCatalogs(a, b, calls))
  assert.deepEqual([a, b, calls], saved)
})

test('synthetic zero is independently verified on complete inputs, separate from saved calls', () => {
  const lines = (minimum: number) => field({ type: 'array', items: { type: 'object',
    properties: { quantity: { type: 'integer', minimum } }, required: ['quantity'] } })
  const a = lines(0)
  const b = lines(5)
  const report = compareCatalogs(a, b)
  const finding = report.findings[0]!
  assert.equal(finding.path, '/inputSchema/properties/value/items/properties/quantity/minimum')
  assert.match(finding.message, /0.*5/)
  assert.deepEqual(finding.counterexample, { value: [{ quantity: 0 }] })
  const ajv = new Ajv2020()
  assert.ok(ajv.compile(a[0]!.inputSchema)(finding.counterexample))
  assert.ok(!ajv.compile(b[0]!.inputSchema)(finding.counterexample))
  assert.deepEqual(report.calls, [])
  assert.equal(report.summary.checked, 0)
})

test('impossible required siblings, huge arrays and contradictory bounds do not manufacture evidence', () => {
  for (const rule of [false, { type: 'integer', minimum: 4, maximum: 2 }, { type: 'array', minItems: 1e9 }]) {
    const root = { properties: { x: rule }, required: ['x'] }
    const result = compareCatalogs(catalog(root), catalog({ ...root, required: ['x', 'z'] }))
    assert.equal(result.summary.breaking, 0)
    assert.equal(result.summary.review, 1)
    assert.equal(result.relationships[0]?.input, 'unknown')
    assert.equal(result.findings[0]?.counterexample, undefined)
  }
})

test('Unicode code points, falsy scalars and finite values stay private', () => {
  const a = field({ type: 'string', maxLength: 2 })
  const b = field({ type: 'string', maxLength: 1 })
  const report = compareCatalogs(a, b, ['🚢', 'e\u0301', '', null, false, 0, [], {}].map(call))
  assert.equal(report.summary.breaking, 1)
  assert.deepEqual(report.calls.map(c => c.status), ['accepted', 'regression', 'accepted', ...Array(5).fill('baseline-issue')])
  const result = compare({ enum: ['private', 'new'] }, { const: 'new' })
  assert.equal(result.summary.breaking, 1)
  assert.doesNotMatch(JSON.stringify(result), /private|"new"/)
})

test('unhandled vocabulary always requires review even for identical catalogs', () => {
  for (const key of ['$defs', 'unevaluatedProperties', 'dependentSchemas', 'format', 'multipleOf',
    'anyOf', 'allOf', 'not', 'if', 'prefixItems', 'uniqueItems', 'contains', 'patternProperties']) {
    const value = key === 'multipleOf' ? 2 : key === 'format' ? 'email' :
      ['allOf', 'anyOf', 'prefixItems'].includes(key) ? [{}] : key === 'uniqueItems' ? true : {}
    const result = compare({ [key]: value }, { [key]: value })
    assert.equal(result.summary.review, 1)
    assert.equal(result.relationships[0]?.input, 'unsupported')
  }
})

test('empty and prototype keys use own-property presence', () => {
  for (const key of ['', 'constructor', 'toString', '__proto__']) {
    const result = compareCatalogs(catalog({}), catalog({ required: [key] }),
      [{ name: 'ship', arguments: {} }, { name: 'ship', arguments: { [key]: false } }])
    assert.equal(result.calls[0]?.candidate.path, '/' + key)
    assert.equal(result.calls[1]?.status, 'accepted')
  }
})

const resultSchema = (outputSchema: object) => [{ ...catalog({})[0], outputSchema }]
test('output variance reverses the blocking direction, including scalar and array results', () => {
  const strict = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
  for (const [small, large] of [
    [strict, { ...strict, required: [] }],
    [{ type: 'integer' }, { type: 'number' }],
    [{ type: 'array', items: { type: 'integer' } }, { type: 'array', items: { type: 'number' } }],
    [{ type: 'object', additionalProperties: false }, { ...strict, required: [], additionalProperties: false }],
  ]) {
    const broken = compareCatalogs(resultSchema(small!), resultSchema(large!), [call({})])
    assert.equal(broken.relationships[0]?.output, 'widened')
    assert.equal(broken.summary.breaking, 1)
    assert.equal(broken.summary.affected, 0)
    assert.match(broken.findings[0]!.path, /^\/outputSchema\//)
    assert.equal(broken.findings[0]?.counterexample, undefined)
    const safe = compareCatalogs(resultSchema(large!), resultSchema(small!))
    assert.equal(safe.relationships[0]?.output, 'narrowed')
    assert.equal(safe.findings[0]?.severity, 'non-breaking')
  }
})

test('missing or unsupported output declarations require review and leave call validation intact', () => {
  const plain = catalog({})
  const declared = resultSchema({ type: 'object' })
  for (const [a, b] of [[plain, declared], [declared, plain]]) {
    const result = compareCatalogs(a, b)
    assert.equal(result.summary.review, 1)
    assert.equal(result.relationships[0]?.output, 'unknown')
  }
  for (const schema of [{ $ref: 'https://example.invalid/no' }, { $schema: 'https://example.invalid/custom' }]) {
    const unsupported = resultSchema(schema)
    const result = compareCatalogs(unsupported, unsupported, [call(0)])
    assert.equal(result.relationships[0]?.output, 'unsupported')
    assert.equal(result.summary.review, 1)
    assert.equal(result.calls[0]?.status, 'accepted')
  }
  assert.throws(() => compareCatalogs(plain, resultSchema({ type: 'bogus' })), /invalid outputSchema/)
  assert.throws(() => compareCatalogs(plain, catalog({ $schema: 3 })), /invalid dialect/)
})

test('reordering nested union, enum and required members leaves all diagnostics unchanged', () => {
  const schema = (flip: boolean) => {
    const order = <T,>(xs: T[]) => flip ? xs.toReversed() : xs
    const nested = { type: 'object', required: order(['a', 'z']), properties: {
      a: { type: order(['string', 'null']), enum: order(['b', 'a', null]) }, z: true,
    } }
    return [{ name: 'ship', inputSchema: nested, outputSchema: nested }]
  }
  assert.deepEqual(compareCatalogs(schema(true), schema(false), [call(0)]),
    compareCatalogs(schema(false), schema(true), [call(0)]))
  assert.deepEqual(compareCatalogs(schema(false), schema(true)).findings, [])
})

test('reject excessive findings and avoid echoing private argument keys', () => {
  const tools = (required: string[]) => Array.from({ length: 21 }, (_, i) => ({
    name: 't' + i, inputSchema: { type: 'object', required },
  }))
  assert.throws(() => compareCatalogs(tools([]), tools(Array.from({ length: 100 }, (_, i) => 'f' + i))), /finding limit/)
  const result = compareCatalogs(catalog({}), catalog({ additionalProperties: false }),
    [{ name: 'ship', arguments: { private: 'value' } }])
  assert.doesNotMatch(JSON.stringify(result), /private/)
})

test('independent Ajv samples challenge both inclusion directions for pairs of contracts', () => {
  const nodes = [
    {}, false, { type: 'string' }, { type: ['number', 'null'] }, { type: 'integer', maximum: 0 },
    { type: 'number', exclusiveMinimum: -1 }, { enum: [false, '0', 0, null] }, { const: 0 },
    { type: 'array', items: { type: 'integer' } }, { type: 'array', maxItems: 0 },
    { type: 'object', required: ['x'] }, { type: 'object', additionalProperties: false },
  ]
  const samples = [0, 1, 0.5, -1, -0.5, false, true, null, '', '0', '🚢', [], [0], [false], {}, { x: 1 }]
  const ajv = new Ajv2020({ strict: false, ownProperties: true })
  const oracles = nodes.map(s => ajv.compile(s))
  for (const [i, left] of nodes.entries()) {
    const batch = (constant: boolean) => nodes.map((right, j) =>
      ({ ...field(constant ? left : right)[0], name: 't' + j }))
    const report = compareCatalogs(batch(true), batch(false))
    for (const { tool, input } of report.relationships) {
      const j = Number(tool.slice(1))
      for (const value of samples) {
        const a = oracles[i]!(value)
        const b = oracles[j]!(value)
        const label = JSON.stringify([left, nodes[j], input, value])
        if (input === 'equivalent' || input === 'widened') assert.ok(!a || b, label)
        if (input === 'equivalent' || input === 'narrowed') assert.ok(!b || a, label)
      }
    }
  }
})

test('a counterexample must demonstrate the named range even when another change rejects zero', () => {
  const make = (minimum: number, required: string[]) =>
    catalog({ properties: { n: { type: 'integer', minimum } }, required })
  const result = compareCatalogs(make(-2, []), make(-1, ['other']))
  const range = result.findings.find(f => f.rule === 'range-changed')!
  assert.equal(range.counterexample, undefined)
  assert.match(range.message, /Minimum increased from -2 to -1/)
  const relaxed = compareCatalogs(make(5, []), make(0, []))
  assert.doesNotMatch(relaxed.findings[0]!.message, /update affected callers/i)
})

test('large validation work is bounded even for distinct, small leaf schemas', () => {
  const tools = (offset: number) => Array.from({ length: 6 }, (_, i) => ({
    name: 't' + i, inputSchema: { type: 'object', properties: Object.fromEntries(
      Array.from({ length: 100 }, (_, j) => ['f' + j, { type: 'integer', minimum: offset + i * 100 + j }])) },
  }))
  assert.throws(() => compareCatalogs(tools(0), tools(1000)), /validator limit/)
})

test('bounded sampling does not certify unrepresentable numeric gaps', () => {
  const a = { type: 'number', minimum: 1, maximum: 1 + Number.EPSILON }
  assert.equal(relation(a, { ...a, type: 'integer' }), 'narrowed')
  assert.equal(relation({ ...a, exclusiveMinimum: 1, exclusiveMaximum: a.maximum },
    { ...a, minimum: 2 }), 'unknown')
  assert.throws(() => compare({ type: 'integer' }, { type: 'integer', maximum: 2 ** 53 }), /unsupported value/)
})

test('unresolved reverse inclusion remains visible beside an established input loss', () => {
  const result = compare({ type: 'integer' }, { type: 'string', minLength: 5000 })
  assert.equal(result.relationships[0]?.input, 'unknown')
  assert.equal(result.summary.review, 1)
  assert.equal(result.summary.breaking, 1)
})

test('a newly required false schema can only remove values, including on a closed parent', () => {
  const before = catalog({ additionalProperties: false })
  const after = catalog({ properties: { x: false }, required: ['x'], additionalProperties: false })
  const report = compareCatalogs(before, after)
  assert.equal(report.relationships[0]?.input, 'narrowed')
  assert.equal(report.summary.breaking, 1)
  assert.match(report.findings[0]!.message, /no value/i)
  assert.equal(compareCatalogs(after, before).relationships[0]?.input, 'widened')
})

test('foreign dialects never enter keyword normalization or stop independent input checks', () => {
  const foreign = { $schema: 'https://example.invalid/other', required: [{ toString: 'private' }, 'x'] }
  const input = compareCatalogs(catalog({}), catalog(foreign), [call(1)])
  assert.equal(input.calls[0]?.status, 'unchecked')
  const output = compareCatalogs(catalog({}), resultSchema({ ...foreign, type: foreign.required }), [call(1)])
  assert.equal(output.relationships[0]?.output, 'unsupported')
  assert.equal(output.calls[0]?.status, 'accepted')
  assert.doesNotMatch(JSON.stringify(output), /private/)
})

test('documentation under property bounds or unions stays informational without hiding real field changes', () => {
  for (const root of [{ type: 'object', maxProperties: 2 }, { type: ['object', 'null'] }]) {
    const node = (doc: string, type: string) => ({ ...root, properties: {
      description: { type: 'array', items: { type, description: doc } },
    } })
    const info = compare(node('old', 'string'), node('private', 'string'))
    assert.equal(info.relationships[0]?.input, 'equivalent')
    assert.equal(info.summary.review, 0)
    assert.equal(info.findings[0]?.severity, 'informational')
    assert.equal(info.findings[0]?.path, '/inputSchema/properties/value/properties/description/items/description')
    assert.doesNotMatch(JSON.stringify(info), /private/)
    const change = compare(node('old', 'string'), node('new', 'number'))
    assert.ok(change.summary.review || change.summary.breaking)
  }
})

test('length diagnostics distinguish the two endpoints of each interval', () => {
  for (const [type, min, max] of [['array', 'minItems', 'maxItems'], ['string', 'minLength', 'maxLength']] as const) {
    const report = compare({ type, [min]: 1 }, { type, [max]: 0 })
    assert.match(report.findings[0]!.message, /minimum 1, maximum unbounded.*minimum 0, maximum 0/i)
  }
})
