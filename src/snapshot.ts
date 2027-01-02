import { existsSync } from 'node:fs'
import { link, open, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import { listings, type Kind } from './discovery.ts'
import { discover } from './connection.ts'
import { InputError, validLabel } from './schema.ts'

const exists = 'Output already exists. Choose a new file'

function options(args: string[]) {
  const option = { type: 'string', multiple: true } as const
  try {
    const { values } = parseArgs({ args, options: { url: option, out: option, kind: option, context: option } })
    const kind = values.kind?.[0] ?? 'tools'
    const context = values.context?.[0]
    if (context !== undefined && !validLabel(context)) throw new InputError('Choose a context ID of 1–64 letters, digits, dots, underscores or hyphens starting with a letter or digit')
    if (values.url && values.out && Object.values(values).every(list => list.length === 1) && Object.hasOwn(listings, kind)) {
      return { url: values.url[0]!, path: values.out[0]!, kind: kind as Kind, context }
    }
  } catch (error) {
    if (error instanceof InputError) throw error
    // parseArgs errors can echo credentials or paths.
  }
  throw new InputError('Usage: node src/snapshot.ts --url http://127.0.0.1:PORT/mcp --out snapshot.json [--kind tools|prompts|resources|templates] [--context ID]')
}

async function capture(args: string[], signal: AbortSignal) {
  const { url, path, kind, context } = options(args)
  if (!path.endsWith('.json') || /^(?:[\\/]{2}|[a-z]+:\/\/)/i.test(path) || path.replace(/^[a-z]:[\\/]/i, '').includes(':')) {
    throw new InputError('Choose a new local .json file')
  }
  if (existsSync(path)) throw new InputError(exists)
  const text = await discover(url, signal, kind, context)
  signal.throwIfAborted()
  // Publish only a complete file. A hard link fails if another writer won the destination.
  const temp = path + '.' + randomUUID() + '.tmp'
  const file = await open(temp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(text, { signal })
    } finally {
      await file.close()
    }
    signal.throwIfAborted()
    await link(temp, path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') throw new InputError(exists)
    throw error
  } finally {
    await unlink(temp)
  }
}

const controller = new AbortController()
const timeout = AbortSignal.timeout(15000)
const signal = AbortSignal.any([controller.signal, timeout])
process.once('SIGINT', () => controller.abort())
try {
  await capture(process.argv.slice(2), signal)
  console.log('Saved a complete snapshot.')
} catch (error) {
  console.error(timeout.aborted ? 'Snapshot timed out after 15 seconds' : controller.signal.aborted ? 'Snapshot cancelled'
    : error instanceof InputError ? error.message : 'Could not save a snapshot. Check the server and output directory')
  process.exitCode = 2
}
