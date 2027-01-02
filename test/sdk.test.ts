import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createMcpHandler, Server } from '@modelcontextprotocol/server'
import { discover } from '../src/connection.ts'
import { protocolVersion } from '../src/discovery.ts'

const tools = ['alpha', 'beta'].map(name => ({ name, inputSchema: { type: 'object' as const } }))

for (const responseMode of ['json', 'sse'] as const) {
  test('the official server SDK serves all list methods via ' + responseMode, async t => {
    const methods: string[] = []
    const handler = createMcpHandler(() => {
      const server = new Server({ name: 'fixture', version: '1' }, {
        capabilities: { tools: {}, prompts: {}, resources: {} }, supportedProtocolVersions: [protocolVersion],
      })
      server.setRequestHandler('tools/list', ({ params }) => params?.cursor === undefined
        ? { tools: tools.slice(0, 1), nextCursor: 'more' } : { tools: tools.slice(1) })
      server.setRequestHandler('prompts/list', () => ({ prompts: [{ name: 'summarize' }] }))
      server.setRequestHandler('resources/list', () => ({ resources: [{ name: 'doc', uri: 'notes://local/doc' }] }))
      server.setRequestHandler('resources/templates/list', () => ({
        resourceTemplates: [{ name: 'doc', uriTemplate: 'notes://local/{id}' }],
      }))
      return server
    }, { responseMode, legacy: 'reject', logger: {} })

    const listener = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      methods.push(JSON.parse(body).method)
      const headers = new Headers()
      for (const [name, values] of Object.entries(req.headersDistinct)) {
        for (const value of values ?? []) headers.append(name, value)
      }
      const response = await handler.fetch(new Request(url, { headers, method: 'POST', body }))
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(await response.text())
    })
    listener.listen(0, '127.0.0.1')
    await once(listener, 'listening')
    t.after(async () => {
      listener.closeAllConnections()
      listener.close()
      await handler.close()
    })
    const address = listener.address()
    assert.ok(address && typeof address === 'object')
    const url = 'http://127.0.0.1:' + address.port + '/mcp'
    const snapshot = JSON.parse(await discover(url, AbortSignal.timeout(4000)))
    assert.deepEqual(methods, ['server/discover', 'tools/list', 'tools/list'])
    assert.deepEqual(snapshot.tools, tools)
    assert.equal(snapshot.capture.pages, 2)
    for (const [kind, method, key] of [
      ['prompts', 'prompts/list', 'prompts'],
      ['resources', 'resources/list', 'resources'],
      ['templates', 'resources/templates/list', 'resourceTemplates'],
    ] as const) {
      methods.length = 0
      const captured = JSON.parse(await discover(url, AbortSignal.timeout(4000), kind))
      assert.deepEqual(methods, ['server/discover', method])
      assert.equal(captured[key].length, 1)
      assert.equal(captured.tools, undefined)
    }
  })
}
