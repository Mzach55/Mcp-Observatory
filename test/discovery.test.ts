import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectSnapshot } from '../src/discovery.ts'
import { loadComparison } from '../web/import.ts'
import baseline from '../examples/v1.json' with { type: 'json' }
import candidate from '../examples/v2.json' with { type: 'json' }
import calls from '../examples/calls.json' with { type: 'json' }

const signal = new AbortController().signal
const file = (data: string) => new File([data], 'capture.json')

test('two tools/list pages produce a complete catalog accepted by diff and Compare', async t => {
  const seen: (string | undefined)[] = []
  const text = await collectSnapshot('tools', async cursor => {
    seen.push(cursor)
    return cursor === undefined
      ? { tools: baseline.tools.slice(0, 1), nextCursor: '', _meta: { private: 'hidden' } }
      : { tools: baseline.tools.slice(1) }
  }, signal)
  assert.deepEqual(seen, [undefined, ''])
  assert.deepEqual(JSON.parse(text), {
    tools: baseline.tools, capture: { protocolVersion: '2026-07-28', transport: 'streamable-http', pages: 2 },
  })
  const result = await loadComparison({ baseline: file(text), candidate: file(JSON.stringify(candidate)),
    calls: file(JSON.stringify(calls)) })
  assert.equal(result.report.summary.affected, 2)
  const dir = mkdtempSync(join(tmpdir(), 'tool snapshot-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const path = join(dir, 'snapshot.json')
  writeFileSync(path, text)
  const diff = spawnSync(process.execPath, ['src/cli.ts', 'diff', path, 'examples/v2.json',
    'examples/calls.json', '--json'], { encoding: 'utf8' })
  assert.equal(diff.status, 1)
  assert.deepEqual(JSON.parse(diff.stdout), result.report)
})

test('follow opaque cursors across empty or repeated pages until the server ends the list', async () => {
  const cursors: (string | undefined)[] = []
  const token = 'a/?secret% +'
  const text = await collectSnapshot('tools', async cursor => {
    cursors.push(cursor)
    return cursors.length < 3 ? { tools: [], nextCursor: token } : { tools: [] }
  }, signal)
  assert.deepEqual(cursors, [undefined, token, token])
  assert.doesNotMatch(text, /secret|nextCursor/)
  assert.deepEqual(JSON.parse(text).tools, [])
})

test('discard incomplete, invalid, repeated or excessive results', async () => {
  for (const page of [null, [], {}, { tools: {} }, { tools: [], nextCursor: 4 }, { tools: [{}] }]) {
    await assert.rejects(collectSnapshot('tools', async () => page, signal), /page|tool/i)
  }
  const first = baseline.tools[0]!
  await assert.rejects(collectSnapshot('tools', async cursor => cursor === undefined
    ? { tools: [first], nextCursor: 'more' } : { tools: [first] }, signal), /duplicate/)
  await assert.rejects(collectSnapshot('tools', async () => ({ tools: Array(129).fill(first) }), signal), /128/)
  let pages = 0
  await assert.rejects(collectSnapshot('tools', async () => ({ tools: [], nextCursor: String(++pages) }), signal), /page limit/)
  assert.equal(pages, 128)
  const tools = Array.from({ length: 128 }, (_, i) => ({ ...first, name: String(i), description: 'x'.repeat(8192) }))
  await assert.rejects(collectSnapshot('tools', async () => ({ tools }), signal), /1 MiB/)
})

test('cancellation takes precedence over a late result, including the final page', async () => {
  const controller = new AbortController()
  let requests = 0
  const list = async () => {
    requests++
    controller.abort()
    return { tools: [] }
  }
  await assert.rejects(collectSnapshot('tools', list, controller.signal), { name: 'AbortError' })
  await assert.rejects(collectSnapshot('tools', list, controller.signal), { name: 'AbortError' })
  assert.equal(requests, 1)
})

test('prompt inventories expose argument declarations but omit bodies and extension metadata', async () => {
  const prompt = { name: 'review', title: 'Review', description: 'Check a change',
    arguments: [{ name: 'change', required: true }, { name: 'notes', required: false }] }
  const text = await collectSnapshot('prompts', async () => ({
    prompts: [{ ...prompt, messages: ['private'], _meta: { token: 'private' } }],
  }), signal)
  assert.deepEqual(JSON.parse(text).prompts, [prompt])
  assert.doesNotMatch(text, /private|messages|_meta/)
  await assert.rejects(loadComparison({ baseline: file(text), candidate: file(text) }), /complete array/)
})

test('resources and templates have separate inventories keyed by exact locators, never by display name', async () => {
  for (const kind of ['resources', 'templates'] as const) {
    const key = kind === 'resources' ? 'resources' : 'resourceTemplates'
    const locator = kind === 'resources' ? 'uri' : 'uriTemplate'
    const entries = ['A', 'a'].map(id => ({ name: 'Note', mimeType: 'text/plain',
      [locator]: 'notes://local/' + id + (kind === 'templates' ? '/{id}{?format}' : '') }))
    const text = await collectSnapshot(kind, async cursor => cursor === undefined
      ? { [key]: [{ ...entries[0], contents: ['private'] }], nextCursor: 'private' }
      : { [key]: [{ ...entries[1], icons: ['private'] }] }, signal)
    assert.deepEqual(JSON.parse(text), {
      [key]: entries, capture: { protocolVersion: '2026-07-28', transport: 'streamable-http', pages: 2 },
    })
    await assert.rejects(collectSnapshot(kind, async cursor => cursor === undefined
      ? { [key]: [entries[0]], nextCursor: '' }
      : { [key]: [{ ...entries[0], name: 'Renamed' }] }, signal), /duplicate/i)
  }
})

test('fail closed on malformed inventories, duplicate prompts and ambiguous argument names', async () => {
  for (const prompts of [
    [{ name: 'a' }, { name: 'a' }], [{ name: 'a', arguments: [{ name: 'x' }, { name: 'x' }] }],
    [{ name: 'a', arguments: [{ name: 'x', required: 1 }] }], [{ name: ' ' }],
  ]) {
    await assert.rejects(collectSnapshot('prompts', async () => ({ prompts }), signal), /prompt|duplicate/i)
  }
  for (const uri of ['', 'relative', 'https://user:private@example.invalid/doc', 'file:///doc?key=private', 'file:///a#private']) {
    await assert.rejects(collectSnapshot('resources', async () => ({ resources: [{ name: 'r', uri }] }), signal),
      err => err instanceof Error && /resource/i.test(err.message) && !err.message.includes('private'))
  }
  await assert.rejects(collectSnapshot('templates', async () => ({ resources: [] }), signal), /page/)
  await assert.rejects(collectSnapshot('templates', async () => ({
    resourceTemplates: [{ name: 'docs', uriTemplate: 'file:///{path}?key=private' }],
  }), signal), /template/i)
})

test('locators reject inline data, nested credentials and malformed escape sequences', async () => {
  for (const value of ['data:text/plain,private', 'DATA://host/private', 'blob:https://me:private@example.org/id',
    'notes://local/%zz', 'notes://local/%', 'file:notes', 'https://private@host/doc']) {
    for (const kind of ['templates', 'resources'] as const) {
      const page = kind === 'templates' ? { resourceTemplates: [{ name: 'note', uriTemplate: value }] }
        : { resources: [{ name: 'note', uri: value }] }
      await assert.rejects(collectSnapshot(kind, async () => page, signal), /Invalid or unsupported/)
    }
  }
})

test('template expressions use bounded variable names, prefixes and explode modifiers', async () => {
  const capture = (expr: string) => collectSnapshot('templates', async () => ({
    resourceTemplates: [{ name: 'note', uriTemplate: 'notes://local/' + expr }],
  }), signal)
  for (const expr of ['{,}', '{id:secret}', '{id**}', '{id:0}', '{?a..b}', '{?a,}', '{?q:12345}', '{+}']) {
    await assert.rejects(capture(expr), /Invalid or unsupported/)
  }
  for (const expr of ['{?a,b}', '{/path*}', '{user.id:3}', '{?field%20name}', '{id}{?format}']) {
    const page = JSON.parse(await capture(expr))
    assert.equal(page.resourceTemplates[0].uriTemplate, 'notes://local/' + expr)
  }
})
