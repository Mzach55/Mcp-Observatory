import { compareCatalogs } from '../src/core.ts'
import { decodeJson, fileLimit, renderReport } from '../src/json.ts'
import { InputError, object } from '../src/schema.ts'

export type Sources = { baseline: File, candidate: File, calls?: File }
export type Comparison = Awaited<ReturnType<typeof loadComparison>>

async function read(file: File, label: string) {
  if (file.size > fileLimit) throw new InputError(label + ' exceeds 1 MiB')
  const bytes = await file.arrayBuffer().catch(() => { throw new InputError(label + ' could not be read') })
  return decodeJson(new Uint8Array(bytes), label)
}

// Called only after compareCatalogs validates every tool. Keep unrelated metadata out of the page.
function schemas(catalog: unknown) {
  const tools = (object(catalog) ? catalog.tools : catalog) as { name: string, inputSchema: object, outputSchema?: object }[]
  return new Map(tools.map(({ name, inputSchema, outputSchema }) => [name, { inputSchema, outputSchema }]))
}

export async function loadComparison(files: Sources) {
  const baseline = await read(files.baseline, 'Baseline')
  const candidate = await read(files.candidate, 'Candidate')
  const calls = files.calls ? await read(files.calls, 'Calls') : []
  const report = compareCatalogs(baseline, candidate, calls)
  const download = new Blob([renderReport(JSON.stringify(report))], { type: 'application/json' })
  return { report, download, schemas: [schemas(baseline), schemas(candidate)] as const }
}
