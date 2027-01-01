import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs'
import { compareCatalogs } from './core.ts'
import { InputError } from './schema.ts'

const limit = 1024 * 1024

function read(file: string, label: string): unknown {
  if (/^(?:[\\/]{2}|[a-z]+:\/\/)/i.test(file)) throw new InputError(label + ' must be a local file')
  try {
    if (!statSync(file).isFile()) throw new Error()
    const fd = openSync(file, 'r')
    try {
      if (!fstatSync(fd).isFile()) throw new Error()
      const bytes = Buffer.alloc(limit + 1)
      let length = 0
      while (length <= limit) {
        const count = readSync(fd, bytes, length, bytes.length - length, null)
        if (!count) break
        length += count
      }
      if (length > limit) throw new InputError(label + ' exceeds 1 MiB')
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)))
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    if (error instanceof InputError) throw error
    throw new InputError(label + ' must be a readable UTF-8 JSON file')
  }
}

function text(report: ReturnType<typeof compareCatalogs>) {
  const { summary, findings, calls } = report
  const quote = (value: string) => JSON.stringify(value)
  const lines = [
    'MCP Observatory  /  Contract compatibility',
    summary.tools + (summary.tools === 1 ? ' tool' : ' tools') + '  ·  ' + summary.breaking + ' breaking  ·  ' + summary.review + ' for review',
    summary.checked ? summary.affected + ' of ' + summary.checked + ' checked calls newly rejected' : 'No calls checked',
  ]
  if (summary.affectedConsumers?.length) lines.push('Affected consumers  ' + summary.affectedConsumers.join(', '))
  for (const { tool, input, output } of report.relationships) {
    if (input === 'equivalent' && (!output || output === 'equivalent')) continue
    lines.push(quote(tool) + '  input ' + input + (output ? '  ·  output ' + output : ''))
  }
  lines.push('')
  for (const f of findings) {
    lines.push([f.severity.toUpperCase(), quote(f.tool), f.rule, quote(f.path),
      f.field === undefined ? '' : quote(f.field), f.expectedType ?? ''].join(' ').trimEnd(), '  ' + f.message)
    if (f.counterexample) lines.push('  Synthetic arguments (baseline valid, candidate invalid)  ' + JSON.stringify(f.counterexample))
  }
  for (const c of calls) {
    const describe = (check: typeof c.baseline) => check.reason ? check.reason + ' at ' + (check.path ? quote(check.path) : 'root') : check.state
    const owner = c.consumer ? c.consumer + '  ' : ''
    lines.push('#' + c.index + ' ' + owner + quote(c.tool) + ' ' + c.status + '  ' + describe(c.baseline) + ' → ' + describe(c.candidate))
  }
  return lines.join('\n')
}

try {
  const [command, ...args] = process.argv.slice(2)
  const json = args.at(-1) === '--json'
  if (json) args.pop()
  const [before, after, calls] = args
  if (command !== 'diff' || !before || !after || args.length > 3 || args.some(a => a.startsWith('--'))) {
    throw new InputError('Usage: node src/cli.ts diff baseline.json candidate.json [calls.json] [--json]')
  }
  const report = compareCatalogs(read(before, 'Baseline'), read(after, 'Candidate'), calls ? read(calls, 'Calls') : [])
  const output = (json ? JSON.stringify(report) : text(report))
    .replace(/[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))
  if (Buffer.byteLength(output) > 2 * limit) throw new InputError('Report exceeds 2 MiB')
  console.log(output)
  const { review, affected, breaking } = report.summary
  process.exitCode = review ? 2 : affected || breaking ? 1 : 0
} catch (error) {
  console.error(error instanceof InputError ? error.message : 'Could not analyze these catalogs safely')
  process.exitCode = 2
}
