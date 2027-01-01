import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareCatalogs } from '../src/core.ts'
import baseline from '../examples/dispatch/baseline.json' with { type: 'json' }
import candidate from '../examples/dispatch/candidate.json' with { type: 'json' }
import revised from '../examples/dispatch/revised.json' with { type: 'json' }
import calls from '../examples/dispatch/calls.json' with { type: 'json' }

test('only storefront regresses even though both consumers use both changed tools', () => {
  const schema = compareCatalogs(baseline, candidate)
  assert.equal(schema.summary.checked, 0)
  assert.ok(!('affectedConsumers' in schema.summary))
  const report = compareCatalogs(baseline, candidate, calls)
  assert.deepEqual(report.findings, schema.findings)
  assert.deepEqual(report.summary.affectedConsumers, ['storefront'])
  assert.deepEqual(report.calls.map(c => c.consumer), calls.map(c => c.consumer))
  assert.deepEqual(report.calls.map(c => c.status),
    ['regression', 'regression', 'accepted', 'accepted', 'baseline-issue'])
  assert.equal(report.calls[0]?.candidate.reason, 'enum')
  assert.equal(report.calls[1]?.candidate.reason, 'additionalProperties')
  assert.equal(report.calls[4]?.baseline.reason, 'minimum')
})

test('the same five calls show recovery, a prior error and remaining unknowns', () => {
  const report = compareCatalogs(baseline, revised, calls)
  assert.deepEqual(report.summary.affectedConsumers, [])
  assert.equal(report.summary.affected, 0)
  assert.equal(report.summary.review, 2)
  assert.deepEqual(report.calls.map(c => c.status),
    ['accepted', 'accepted', 'accepted', 'accepted', 'baseline-issue'])
  const unobserved = { name: 'track_parcel', arguments: { parcel: 'extra', memo: 'other' } }
  assert.equal(compareCatalogs(baseline, revised, [unobserved]).summary.affected, 1)
})

test('consumer IDs are optional, bounded and distinct from arbitrary metadata', () => {
  const first = calls[0]!
  const unnamed = { name: first.name, arguments: first.arguments, note: 'private' }
  const report = compareCatalogs(baseline, candidate, [
    first, unnamed, { ...first, consumer: 'alpha' }, first,
  ])
  assert.deepEqual(report.summary.affectedConsumers, ['alpha', 'storefront'])
  assert.equal(report.summary.affected, 4)
  assert.ok(!('consumer' in report.calls[1]!))
  assert.doesNotMatch(JSON.stringify(report), /private|rush/)
  for (const consumer of [null, 1, {}, '', 'bad\nname', 'a'.repeat(65), 'a@example.org']) {
    assert.throws(() => compareCatalogs([], [], [{ ...first, consumer }]), /Call #1.*consumer/)
  }
})

const rates = (values: unknown[], options = {}, root = {}) => [{
  name: 'quote_rate', inputSchema: { type: 'object', ...root, properties: { service: { enum: values, ...options } } },
}]

test('simple enum changes compare scalar sets, ignoring order and preserving types', () => {
  const a = rates([null, false, 0, '0'])
  const b = rates(['0', null, false])
  assert.deepEqual(compareCatalogs(a, rates([false, '0', 0, null])).findings, [])
  const removed = compareCatalogs(a, b).findings[0]!
  assert.equal(removed.rule, 'enum-narrowed')
  assert.equal(removed.severity, 'breaking')
  assert.equal(removed.path, '/inputSchema/properties/service/enum')
  assert.equal(compareCatalogs(b, a).findings[0]?.severity, 'non-breaking')
  assert.equal(compareCatalogs(baseline, candidate).summary.breaking, 1)
  assert.equal(compareCatalogs(baseline, revised).findings[0]?.rule, 'enum-expanded')
})

test('finite scalar sets exclude impossible choices but object counts still require review', () => {
  const compare = (left: unknown, right: unknown) => compareCatalogs(left, right).relationships[0]?.input
  assert.equal(compare(rates(['a', 'b']), rates(['a', 'c'])), 'incomparable')
  assert.equal(compare(rates(['a', 1], { type: 'string' }), rates(['a'], { type: 'string' })), 'equivalent')
  assert.equal(compare(rates(['a', 'b'], { const: 'a' }), rates(['a'], { const: 'a' })), 'equivalent')
  const bounded = compareCatalogs(rates(['a', 'b'], {}, { maxProperties: 0 }), rates(['a'], {}, { maxProperties: 0 }))
  assert.equal(bounded.findings[0]?.severity, 'review')
  assert.equal(bounded.relationships[0]?.input, 'unknown')
})

test('integer enums distinguish removed integers from excluded fractions', () => {
  const tiers = (values: number[]) => rates(values, { type: 'integer' })
  assert.equal(compareCatalogs(tiers([1, 2]), tiers([1])).findings[0]?.severity, 'breaking')
  assert.deepEqual(compareCatalogs(tiers([1, 1.5]), tiers([1])).findings, [])
})
