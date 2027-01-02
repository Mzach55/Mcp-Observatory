import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { loadComparison } from '../web/import.ts'

const file = (contents: string) => new File([contents], 'private.json')
const empty = file('[]')

test('reject oversized files before reading any bytes and accept exactly 1 MiB', async () => {
  const large = file(' '.repeat(1024 * 1024 + 1))
  let read = false
  large.arrayBuffer = () => { read = true; throw Error('read') }
  await assert.rejects(loadComparison({ baseline: empty, candidate: large }), /Candidate exceeds 1 MiB/)
  assert.equal(read, false)
  const limit = file('[]'.padEnd(1024 * 1024))
  const { report } = await loadComparison({ baseline: limit, candidate: empty })
  assert.equal(report.summary.tools, 0)
  assert.deepEqual(report.calls, [])
})

test('reject malformed UTF-8 even inside JSON strings and hide file names and parse details', async () => {
  const malformed = new File([new Uint8Array([91, 34, 255, 34, 93])], 'private.json')
  for (const calls of [malformed, file('{"secret":'), file('')]) {
    await assert.rejects(loadComparison({ baseline: empty, candidate: empty, calls }),
      { message: 'Calls must be a readable UTF-8 JSON file' })
  }
  await assert.rejects(loadComparison({ baseline: empty, candidate: file('{"tools":[],"nextCursor":"more"}') }),
    /Candidate needs a complete array/)
})

test('browser export matches the CLI and omits file names, source schemas and argument values', async () => {
  const paths = ['baseline', 'candidate', 'calls'].map(name => 'examples/dispatch/' + name + '.json')
  const get = (index: number) => file(readFileSync(paths[index]!, 'utf8'))
  const result = await loadComparison({ baseline: get(0), candidate: get(1), calls: get(2) })
  const cli = spawnSync(process.execPath, ['src/cli.ts', 'diff', ...paths, '--json'], { encoding: 'utf8' })
  assert.equal(cli.status, 2)
  assert.deepEqual(result.report, JSON.parse(cli.stdout))
  assert.equal(await result.download.text(), cli.stdout.trimEnd())
  assert.doesNotMatch(await result.download.text(), /private|demo-order|box-17|rush|standard/)
  assert.doesNotMatch(JSON.stringify(result.schemas.map(catalog => [...catalog])), /demo-order|box-17|private/)
  assert.ok(result.schemas[0].has('track_parcel'))
})

test('preview maps keep only named schemas and never expose unrelated tool metadata', async () => {
  const inputSchema = { type: 'object', description: 'visible on request' }
  const outputSchema = { type: 'string' }
  const catalog = file(JSON.stringify({ tools: [{ name: 'lookup', inputSchema, outputSchema, description: 'private' }] }))
  const result = await loadComparison({ baseline: catalog, candidate: empty })
  assert.deepEqual([...result.schemas[0]], [['lookup', { inputSchema, outputSchema }]])
  assert.doesNotMatch(await result.download.text(), /private|visible on request/)
})

test('an oversized report fails before transfer to the page', async () => {
  const key = '~'.repeat(128)
  const nested = (child: object) => ({ type: 'object', properties: { [key]: child } })
  const inputSchema = nested(nested(nested({ type: 'object', required: [key] })))
  const schema = JSON.stringify([{ name: 'x', inputSchema }])
  const call = { name: 'x', arguments: { [key]: { [key]: { [key]: {} } } } }
  const calls = file(JSON.stringify(Array(1000).fill(call)))
  await assert.rejects(loadComparison({ baseline: file(schema), candidate: file(schema), calls }),
    /Report exceeds 2 MiB/)
})
