import { test } from 'node:test'
import assert from 'node:assert/strict'
import { executionOutcome } from '../src/execution.ts'
import { compareCatalogs } from '../src/core.ts'
import v1 from '../examples/v1.json' with { type: 'json' }
import v2 from '../examples/v2.json' with { type: 'json' }
import calls from '../examples/calls.json' with { type: 'json' }

const envelope = { jsonrpc: '2.0', id: 7 }
const request = { ...envelope, method: 'tools/call', params: calls[2] }
const complete = { resultType: 'complete', content: [{ type: 'text', text: 'private result' }] }
const reply = { ...envelope, result: complete }
const error = { code: -32602, message: 'private error', data: { key: 'private' } }

test('the same schema-valid call can have different execution outcomes', () => {
  assert.equal(compareCatalogs(v1, v2, [request.params]).calls[0]?.status, 'accepted')
  for (const [response, expected] of [
    [reply, 'reported-success'],
    [{ ...envelope, result: { content: [], isError: false } }, 'reported-success'],
    [{ ...envelope, result: { ...complete, isError: true } }, 'tool-error'],
    [{ ...envelope, error }, 'protocol-error'],
    [{ ...envelope, result: { resultType: 'input_required', inputRequests: {}, requestState: 'private' } }, 'input-required'],
    [undefined, 'no-response'],
  ] as const) assert.equal(executionOutcome(request, response), expected)

  const read = { ...request, params: calls[0] }
  assert.equal(executionOutcome(read, reply), 'reported-success')
  assert.equal(compareCatalogs(v1, v2, [read.params]).calls[0]?.status, 'regression')
})

test('correlate exact IDs within one pair and never retain request or result data', () => {
  for (const id of [0, 'private-id']) {
    const sent = { ...request, id, params: { name: 'private-tool', arguments: { secret: 'private' } } }
    const received = { ...reply, id, result: { ...complete, structuredContent: { token: 'private' } } }
    const before = structuredClone([sent, received])
    assert.equal(executionOutcome(sent, received), 'reported-success')
    assert.deepEqual([sent, received], before)
  }
  for (const response of [{ ...reply, id: '7' }, { ...envelope, id: 8, error }, { jsonrpc: '2.0', error }]) {
    assert.equal(executionOutcome(request, response), 'unmatched')
  }
})

test('malformed, ambiguous, oversized and unsupported messages cannot imply success', () => {
  for (const invalid of [
    null, { ...request, id: null }, { ...request, id: 0.5 }, { ...request, method: 'tools/list' },
    { ...request, params: { name: ' ' } }, { ...request, params: { name: 'read', arguments: [] } },
    { ...request, params: { name: 'read', arguments: { key: 'x'.repeat(8193) } } },
  ]) assert.equal(executionOutcome(invalid, reply), 'unsupported')
  for (const response of [
    null, { id: 7, result: complete }, { ...reply, error }, { ...envelope, error: { ...error, code: 1.5 } },
    { ...envelope, result: {} }, { ...envelope, result: { ...complete, resultType: 'future' } },
    { ...envelope, result: { ...complete, isError: 'false' } }, { ...envelope, result: { content: ['private'] } },
    { ...envelope, result: { ...complete, structuredContent: Array(20001).fill(false) } },
  ]) assert.equal(executionOutcome(request, response), 'unsupported')
})

test('abstain on mixed result types, extensions and follow-up exchanges', () => {
  for (const extra of [{ requestState: 'x' }, { task: {} }, { inputRequests: {} }, { tools: [] }]) {
    assert.equal(executionOutcome(request, { ...envelope, result: { ...complete, ...extra } }), 'unsupported')
  }
  for (const extra of [{ inputResponses: 'invalid' }, { requestState: 'opaque' }, { task: {} }]) {
    assert.equal(executionOutcome({ ...request, params: { ...request.params, ...extra } }, reply), 'unsupported')
  }
})

test('input-required needs a state or a nonempty map of input requests', () => {
  const status = (fields: object) => executionOutcome(request, {
    ...envelope, result: { resultType: 'input_required', ...fields },
  })
  for (const invalid of [{}, { inputRequests: {} }, { requestState: false }, { inputRequests: { a: null } },
    { inputRequests: { a: {} } }, { requestState: 'opaque', content: [] }, { requestState: 'x', inputRequests: [] }]) {
    assert.equal(status(invalid), 'unsupported')
  }
  assert.equal(status({ requestState: 'opaque' }), 'input-required')
  assert.equal(status({ inputRequests: { a: { method: 'roots/list' } } }), 'input-required')
})

test('require a result discriminator when the exchange declares the modern protocol', () => {
  const _meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} }
  const modern = { ...request, params: { ...request.params, _meta } }
  assert.equal(executionOutcome(modern, { ...envelope, result: { content: [] } }), 'unsupported')
  assert.equal(executionOutcome(modern, reply), 'reported-success')
})
