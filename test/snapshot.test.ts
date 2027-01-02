import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { discover } from '../src/connection.ts'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import baseline from '../examples/v1.json' with { type: 'json' }

const version = '2026-07-28'
const info = { supportedVersions: [version], capabilities: { tools: {} }, instructions: 'private' }
const exec = promisify(execFile)

async function run(...args: string[]) {
  try {
    return { ...await exec(process.execPath, ['src/snapshot.ts', ...args], { timeout: 8000 }), code: 0 }
  } catch (error) {
    return error as { code: number, stdout: string, stderr: string }
  }
}

type Message = { id: number | string, method: string, params: { cursor?: string, _meta: Record<string, unknown> } }

async function fixture(t: TestContext, respond: (message: Message, res: ServerResponse) => void) {
  const dir = await mkdtemp(join(tmpdir(), 'mcp capture-'))
  const path = join(dir, '工具 snapshot.json')
  const requests: Message[] = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    const msg: Message = JSON.parse(body)
    requests.push(msg)
    assert.equal(req.url, '/mcp')
    assert.equal(req.method, 'POST')
    assert.equal(req.headers.authorization, undefined)
    assert.equal(req.headers.cookie, undefined)
    assert.equal(req.headers['mcp-method'], msg.method)
    assert.equal(req.headers['mcp-protocol-version'], version)
    assert.equal(msg.params._meta['io.modelcontextprotocol/protocolVersion'], version)
    assert.deepEqual(msg.params._meta['io.modelcontextprotocol/clientCapabilities'], {})
    respond(msg, res)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    server.close()
    await rm(dir, { recursive: true })
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const url = 'http://127.0.0.1:' + address.port + '/mcp'
  return { requests, path, dir, url, capture: () => run('--url', url, '--out', path) }
}

function reply(res: ServerResponse, id: Message['id'], data: object, sse = false) {
  const result = { resultType: 'complete', ...('supportedVersions' in data ? {} : { ttlMs: 0, cacheScope: 'private' }), ...data }
  const body = JSON.stringify({ jsonrpc: '2.0', id, result })
  res.setHeader('content-type', sse ? 'text/event-stream' : 'application/json')
  res.end(sse ? 'event: message\ndata: ' + body + '\n\n' : body)
}

test('snapshot requests only discovery and list pages, with no tool calls or credentials', async t => {
  const f = await fixture(t, ({ id, method, params }, res) => {
    if (method === 'server/discover') return reply(res, id, info)
    if (params.cursor === undefined) return reply(res, id, { tools: [baseline.tools[0]], nextCursor: 'private' })
    reply(res, id, { tools: [baseline.tools[1]] }, true)
  })
  const result = await f.capture()
  assert.equal(result.code, 0, result.stderr.slice(0, 240))
  assert.deepEqual(f.requests.map(r => r.method), ['server/discover', 'tools/list', 'tools/list'])
  assert.equal(f.requests[2]!.params.cursor, 'private')
  assert.deepEqual(await readdir(f.dir), ['工具 snapshot.json'])
  const text = await readFile(f.path, 'utf8')
  assert.deepEqual(JSON.parse(text).tools, baseline.tools)
  assert.equal(JSON.parse(text).capture.pages, 2)
  assert.doesNotMatch(text + result.stderr + result.stdout, /private|127\.0\.0\.1|工具/)
  assert.equal(result.stderr, '')
})

test('invalid destinations and existing files fail before connecting', async t => {
  const f = await fixture(t, (_, res) => res.end())
  for (const url of ['http://example.invalid:80', 'http://localhost:1/', f.url + '?private', f.url + '#private',
    f.url.replace('127.', 'private@127.'), 'http://127.1:1/', 'file:///private']) {
    const result = await run('--url', url, '--out', f.path)
    assert.equal(result.code, 2)
    assert.doesNotMatch(result.stderr, /private/)
  }
  await writeFile(f.path, 'preserved')
  const result = await f.capture()
  assert.equal(result.code, 2)
  assert.match(result.stderr, /already exists/)
  assert.equal(await readFile(f.path, 'utf8'), 'preserved')
  assert.equal(f.requests.length, 0)
})

test('a later RPC error never exports a partial catalog or raw error data', async t => {
  const f = await fixture(t, ({ id, method, params }, res) => {
    if (method === 'server/discover') return reply(res, id, info)
    if (!params.cursor) return reply(res, id, { tools: baseline.tools, nextCursor: 'private' })
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32602, message: 'private' } }))
  })
  const result = await f.capture()
  assert.equal(result.code, 2)
  assert.equal(f.requests.length, 3)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /tools\/list/)
  assert.doesNotMatch(result.stderr, /private|127\.0\.0\.1/)
  assert.deepEqual(await readdir(f.dir), [])
})

test('refuse redirects, absent tools capability and excessive responses', async t => {
  for (const mode of ['redirect', 'unsupported', 'oversize']) {
    const f = await fixture(t, ({ id }, res) => {
      if (mode === 'redirect') return res.writeHead(307, { location: '/mcp' }).end()
      if (mode === 'oversize') return reply(res, id, { ...info, instructions: 'x'.repeat(2 * 1024 * 1024) })
      reply(res, id, { ...info, capabilities: {} })
    })
    const result = await f.capture()
    assert.equal(result.code, 2, mode + ' ' + result.stderr)
    assert.equal(f.requests.length, 1)
    assert.deepEqual(await readdir(f.dir), [])
  }
})

test('abort a pending discovery or list request and close the socket', { timeout: 5000 }, async t => {
  for (const pending of ['server/discover', 'tools/list']) {
    const controller = new AbortController()
    let closed: Promise<unknown> | undefined
    const f = await fixture(t, ({ id, method }, res) => {
      if (method !== pending) return reply(res, id, info)
      closed = once(res, 'close')
      controller.abort()
    })
    await assert.rejects(discover(f.url, controller.signal), { name: 'AbortError' })
    assert.ok(closed)
    await closed
  }
})

test('another writer creating the output during capture wins without leftover files', async t => {
  const f = await fixture(t, ({ id, method }, res) => {
    if (method === 'server/discover') return reply(res, id, info)
    writeFileSync(f.path, 'preserved', { flag: 'wx' })
    reply(res, id, { tools: [] })
  })
  const result = await f.capture()
  assert.equal(result.code, 2)
  assert.match(result.stderr, /already exists/)
  assert.equal(await readFile(f.path, 'utf8'), 'preserved')
  assert.deepEqual(await readdir(f.dir), ['工具 snapshot.json'])
})

test('a snapshot preserves exact tool metadata and does not compile unsupported output patterns', async t => {
  const tool = { name: 'quote', inputSchema: { type: 'object', properties: { ['__proto__']: { type: 'string' } } },
    outputSchema: { type: 'string', pattern: '^x' }, custom: { value: 4 } }
  const f = await fixture(t, ({ id, method }, res) => {
    reply(res, id, method === 'server/discover' ? info : { tools: [tool] })
  })
  const result = await f.capture()
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(JSON.parse(await readFile(f.path, 'utf8')).tools, [tool])
})

test('reject invalid UTF-8, unsupported protocol and non-complete results without leaking content', async t => {
  for (const mode of ['encoding', 'version', 'incomplete']) {
    const f = await fixture(t, ({ id, method }, res) => {
      if (mode === 'version') return reply(res, id, { ...info, supportedVersions: ['2025-11-25'] })
      if (method === 'server/discover') return reply(res, id, info)
      if (mode === 'incomplete') return reply(res, id, { resultType: 'other', tools: [] })
      res.setHeader('content-type', 'application/json')
      const text = JSON.stringify({ jsonrpc: '2.0', id, result: {
        resultType: 'complete', ttlMs: 0, cacheScope: 'private', tools: [], _meta: { test: 'private' },
      } })
      const bytes = Buffer.from(text)
      bytes[bytes.indexOf('private', bytes.indexOf('_meta'))] = 255
      res.end(bytes)
    })
    const result = await f.capture()
    assert.equal(result.code, 2, mode)
    assert.doesNotMatch(result.stderr, /private|127\.0\.0\.1/)
    assert.deepEqual(await readdir(f.dir), [])
  }
})

test('requesting further client input stops discovery without an automatic follow-up', async t => {
  const f = await fixture(t, ({ id, method }, res) => {
    if (method === 'server/discover') return reply(res, id, info)
    if (f.requests.length === 2) return reply(res, id, { resultType: 'input_required', requestState: 'private' })
    reply(res, id, { tools: [] })
  })
  const result = await f.capture()
  assert.deepEqual(f.requests.map(r => r.method), ['server/discover', 'tools/list'])
  assert.equal(result.code, 2)
  assert.doesNotMatch(result.stderr, /private/)
  assert.deepEqual(await readdir(f.dir), [])
})

test('abort after an open discovery event stream has sent its headers', { timeout: 2500 }, async t => {
  const controller = new AbortController()
  const f = await fixture(t, (_, res) => {
    res.setHeader('content-type', 'text/event-stream')
    res.write(': still waiting\n\n', () => setTimeout(() => controller.abort(), 50))
  })
  await assert.rejects(discover(f.url, controller.signal), { name: 'AbortError' })
  assert.equal(f.requests.length, 1)
})

test('require one complete version probe before sending any list request', async t => {
  for (const mode of ['missing', 'input_required', 'retry']) {
    const f = await fixture(t, ({ id, method }, res) => {
      if (method === 'tools/list') return reply(res, id, { tools: [] })
      if (mode === 'retry') {
        res.setHeader('content-type', 'application/json')
        return res.end(JSON.stringify({ jsonrpc: '2.0', id, error: {
          code: -32022, message: 'unsupported protocol', data: { supported: [version] },
        } }))
      }
      reply(res, id, { ...info, resultType: mode === 'missing' ? undefined : 'input_required' })
    })
    const result = await f.capture()
    assert.deepEqual(f.requests.map(r => r.method), ['server/discover'], mode)
    assert.equal(result.code, 2)
    assert.deepEqual(await readdir(f.dir), [])
  }
})

test('a previous open event stream cannot supply a response for a later failed page', async t => {
  let first: ServerResponse | undefined
  const f = await fixture(t, ({ id, method, params }, res) => {
    if (method === 'server/discover') return reply(res, id, info)
    const result = { resultType: 'complete', ttlMs: 0, cacheScope: 'private', tools: [] }
    if (params.cursor === undefined) {
      first = res
      res.setHeader('content-type', 'text/event-stream')
      const page = { ...result, nextCursor: 'more' }
      res.write('data: ' + JSON.stringify({ jsonrpc: '2.0', id, result: page }) + '\n\n')
      return
    }
    if (!first!.destroyed) first!.write('data: ' + JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n\n')
    setTimeout(() => res.writeHead(500).end(), 50)
  })
  const result = await f.capture()
  assert.equal(result.code, 2, result.stderr)
  assert.deepEqual(await readdir(f.dir), [])
  assert.equal(f.requests.length, 3)
})

test('each inventory sends only its selected list method and saves only declaration metadata', async t => {
  const capabilities = { tools: {}, resources: {}, prompts: {} }
  for (const [kind, method, key, example] of [
    ['prompts', 'prompts/list', 'prompts', { name: 'review', arguments: [{ name: 'topic' }] }],
    ['resources', 'resources/list', 'resources', { name: 'guide', uri: 'notes://local/guide', size: 0 }],
    ['templates', 'resources/templates/list', 'resourceTemplates', { name: 'guide', uriTemplate: 'notes://local/{name}' }],
  ] as const) {
    const f = await fixture(t, (msg, res) => {
      const data = { [key]: [{ ...example, contents: ['private'], _meta: { key: 'private' } }] }
      reply(res, msg.id, msg.method === 'server/discover' ? { ...info, capabilities } : data)
    })
    const result = await run('--kind', kind, '--url', f.url, '--out', f.path)
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(f.requests.map(r => r.method), ['server/discover', method])
    const text = await readFile(f.path, 'utf8')
    assert.deepEqual(JSON.parse(text)[key], [example])
    assert.doesNotMatch(text + result.stdout + result.stderr, /private|127\.0\.0\.1/)
  }
})

test('reject invalid or repeated options before connecting, and missing capabilities before listing', async t => {
  const f = await fixture(t, ({ id }, res) => reply(res, id, info))
  const args = ['--url', f.url, '--out', f.path]
  for (const extra of [['--kind', 'tools/call'], ['--kind', 'constructor'], ['--kind', '__proto__'],
    ['--kind', 'resources', '--kind', 'prompts'], ['--url', f.url], ['--out', f.path], ['--token', 'private']]) {
    const result = await run(...args, ...extra)
    assert.equal(result.code, 2)
    assert.doesNotMatch(result.stderr, /private|127\.0\.0\.1:\d/)
  }
  assert.equal(f.requests.length, 0)
  const result = await run(...args, '--kind', 'templates')
  assert.equal(result.code, 2)
  assert.match(result.stderr, /resources/)
  assert.deepEqual(f.requests.map(r => r.method), ['server/discover'])
  assert.deepEqual(await readdir(f.dir), [])
})

test('a context label stays in the local file and invalid labels fail before any connection', async t => {
  const f = await fixture(t, ({ id, method }, res) => reply(res, id, method === 'server/discover' ? info : { tools: [] }))
  const args = ['--url', f.url, '--out', f.path]
  for (const values of [[''], ['not a label'], ['x'.repeat(65)], ['reader', '--context', 'writer']]) {
    const result = await run(...args, '--context', ...values)
    assert.equal(result.code, 2)
  }
  assert.equal(f.requests.length, 0)
  const result = await run(...args, '--context', 'reader-v1')
  assert.equal(result.code, 0, result.stderr)
  assert.equal(JSON.parse(await readFile(f.path, 'utf8')).capture.context, 'reader-v1')
  assert.doesNotMatch(JSON.stringify(f.requests) + result.stdout + result.stderr, /reader-v1/)
})
