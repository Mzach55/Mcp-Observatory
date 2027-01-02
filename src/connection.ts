import { request } from 'node:http'
import { Client, StreamableHTTPClientTransport, type FetchLike } from '@modelcontextprotocol/client'
import { z } from 'zod'
import { collectSnapshot, listings, protocolVersion, type Kind } from './discovery.ts'
import { fileLimit } from './json.ts'
import { InputError } from './schema.ts'

function endpoint(value: string) {
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})(?:\/[a-zA-Z0-9._/-]*)?$/.exec(value)
  if (!match || Number(match[1]) > 65535 || value.split('/').some(p => p === '.' || p === '..')) {
    throw new InputError('Expected http://127.0.0.1:PORT/path without credentials, query or fragment')
  }
  return new URL(value)
}

// Pin every SDK request to this socket. No redirect following, proxy lookup or ambient credentials.
function localPost(url: URL, signal: AbortSignal, listing: string): FetchLike {
  let remaining = 2 * fileLimit
  let expected = 'server/discover'
  let active: AbortController | undefined
  return async (target, init) => {
    signal.throwIfAborted()
    if (String(target) !== url.href || init?.method !== 'POST' || typeof init.body !== 'string') {
      throw new Error('Unexpected transport request')
    }
    const { method } = JSON.parse(init.body)
    if (method !== expected) throw new Error('Unexpected method')
    expected = listing
    // Each serial POST owns its response. A previous SSE stream must not answer the next page.
    active?.abort()
    active = new AbortController()
    const signals = [signal, active.signal]
    if (init.signal) signals.push(init.signal)
    const body = init.body
    return new Promise<Response>((resolve, reject) => {
      const req = request(url, {
        method: 'POST', agent: false, signal: AbortSignal.any(signals),
        headers: {
          'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': protocolVersion, 'Mcp-Method': method,
        },
      }, res => {
        if (res.statusCode !== 200) {
          res.destroy()
          reject(new Error('HTTP request failed'))
          return
        }
        const decoder = new TextDecoder('utf-8', { fatal: true })
        const chunks = res[Symbol.asyncIterator]()
        const stream = new ReadableStream<Uint8Array>({
          async pull(sink) {
            try {
              const { done, value } = await chunks.next()
              if (done) {
                decoder.decode()
                sink.close()
                return
              }
              remaining -= value.byteLength
              if (remaining < 0) throw new Error('Response budget exceeded')
              decoder.decode(value, { stream: true })
              sink.enqueue(value)
            } catch (error) {
              res.destroy()
              throw error
            }
          },
          cancel() { res.destroy() },
        })
        resolve(new Response(stream, { headers: { 'Content-Type': res.headers['content-type'] ?? '' } }))
      })
      req.on('error', reject)
      req.end(body)
    })
  }
}

export async function discover(url: string, signal: AbortSignal, kind: Kind = 'tools', context?: string) {
  const { method, capability } = listings[kind]
  const target = endpoint(url)
  signal.throwIfAborted()
  const transport = new StreamableHTTPClientTransport(target, { fetch: localPost(target, signal, method) })
  const client = new Client({ name: 'mcp-observatory', version: '1' }, {
    versionNegotiation: { mode: { pin: protocolVersion } },
    inputRequired: { autoFulfill: false },
  })
  // The SDK's version probe can outlive its socket while waiting for a matching response ID.
  const stopProbe = () => { void transport.close() }
  signal.addEventListener('abort', stopProbe, { once: true })
  try {
    await client.connect(transport, { signal }).catch(() => {
      throw new InputError('server/discover failed. Check the endpoint and MCP ' + protocolVersion + ' support')
    }).finally(() => signal.removeEventListener('abort', stopProbe))
    if (client.getDiscoverResult()?.resultType !== 'complete') throw new InputError('Incomplete server/discover result')
    if (!client.getServerCapabilities()?.[capability]) throw new InputError('Server does not advertise ' + capability)
    return await collectSnapshot(kind, async cursor => {
      // Preserve extension fields. The snapshot reader validates the complete catalog before export.
      const params = cursor === undefined ? {} : { cursor }
      return client.request({ method, params }, z.unknown(), { signal }).catch(() => {
        throw new InputError(method + ' failed. Check server availability and pagination')
      })
    }, signal, context)
  } catch (error) {
    signal.throwIfAborted()
    throw error
  } finally {
    await client.close()
  }
}
