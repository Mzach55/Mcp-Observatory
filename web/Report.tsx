import { useEffect, useRef, useState } from 'react'
import type { Finding } from '../src/core.ts'
import { escapeControls } from '../src/json.ts'
import type { Comparison, Sources } from './import.ts'

type Report = Comparison['report']
type Call = Report['calls'][number]
const outcomes = {
  regression: 'Newly rejected', 'baseline-issue': 'Baseline issue', accepted: 'Accepted',
  'now-accepted': 'Now accepted', unchecked: 'Unchecked',
}

const levels = { breaking: 'Breaking', review: 'Review', 'non-breaking': 'Non-breaking', informational: 'Informational' }
const level = (f: Finding) => f.severity === 'potentially-breaking' ? 'review' : f.severity

// HTML folds whitespace. Keep the raw key for matching and make escapes unique on screen.
function identifier(value: string) {
  return JSON.stringify(value).slice(1, -1).replace(/[\s\p{Cc}\p{Cf}]/gu, c =>
    c.length === 1 ? '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0') : '\\u{' + c.codePointAt(0)!.toString(16) + '}')
}

function atPointer(root: unknown, path: string) {
  let value = root
  for (const part of path.split('/').slice(1)) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~')
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined
    value = (value as Record<string, unknown>)[key]
  }
  return value
}

function SchemaPair({ schemas, tool, path = '' }: { schemas: Comparison['schemas'], tool: string, path?: string }) {
  const [open, setOpen] = useState(false)
  return <>
    <button className="minor" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? 'Hide values' : path ? 'Compare values' : 'Inspect schemas'}
    </button>
    {open && <div className="schema-pair">
      {schemas.map((catalog, i) => {
        const value = atPointer(catalog.get(tool), path)
        const text = value === undefined ? 'Absent' : escapeControls(JSON.stringify(value, null, 2), true)
        return <div key={i}>
          <strong>{i ? 'Candidate' : 'Baseline'}</strong>
          <pre tabIndex={0}>{text.length > 16000 ? text.slice(0, 16000) + '\n… Preview truncated' : text}</pre>
        </div>
      })}
    </div>}
  </>
}

function Explorer({ result, onCalls }: { result: Comparison, onCalls: (tool: string) => void }) {
  const { report, schemas } = result
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [selected, setSelected] = useState('')
  const names = [...new Set([...schemas[0].keys(), ...schemas[1].keys()])].sort()
  const tools = names.filter(name => name.toLowerCase().includes(query.toLowerCase())).map(name => {
    const findings = report.findings.filter(f => f.tool === name && (filter === 'all' || level(f) === filter))
    const rank = Object.keys(levels).findIndex(key => findings.some(f => level(f) === key))
    return { name, findings, rank: rank < 0 ? 4 : rank }
  }).filter(t => filter === 'all' || t.findings.length).sort((a, b) => a.rank - b.rank)
  const current = tools.find(t => t.name === selected) ?? tools[0]
  const tool = current?.name
  const relationship = report.relationships.find(r => r.tool === tool)

  return <section className="explorer" aria-label="Tool changes">
    <div className="filters">
      <h2>Tool changes</h2>
      <input type="search" aria-label="Search tools" placeholder="Search tools" value={query}
        onChange={e => setQuery(e.target.value)} />
      <select aria-label="Filter findings" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="all">All findings</option>
        {Object.entries(levels).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
      </select>
    </div>
    {current && tool ? <div className="tool-grid">
      <div className="tool-list" role="group" aria-label="Tools">
        {tools.map(t => <button key={t.name} aria-pressed={t.name === tool} onClick={() => setSelected(t.name)}>
          <code><bdi>{identifier(t.name)}</bdi></code>
          <span className={'rank rank-' + t.rank}>{t.findings.length === 1 ? levels[level(t.findings[0]!)] : t.findings.length ? t.findings.length + ' findings' : 'None'}</span>
        </button>)}
      </div>
      <div className="tool-detail" key={tool}>
        <div className="tool-head">
          <h3><code><bdi>{identifier(tool)}</bdi></code></h3>
          {report.calls.some(c => c.tool === tool) &&
            <button className="minor" onClick={() => onCalls(tool)}>View tool calls</button>}
        </div>
        <p>{relationship ? 'Input ' + relationship.input + (relationship.output ? ' · Output ' + relationship.output : '')
          : schemas[0].has(tool) ? 'Removed from candidate' : 'Added to candidate'}</p>
        {current.findings.map(f => <article key={JSON.stringify([f.path, f.rule, f.field])}>
          <div className="finding-label">
            <strong data-level={level(f)}>{f.severity === 'potentially-breaking' ? 'Potentially breaking' : levels[level(f)]}</strong>
            <code>{f.rule}</code>
          </div>
          {f.path && <code className="pointer">{identifier(f.path)}</code>}
          {f.field !== undefined && f.rule.startsWith('required-') && <p>Field <code>{escapeControls(JSON.stringify(f.field))}</code></p>}
          <p>{f.message}</p>
          {f.counterexample && <div className="synthetic">
            <strong>Generated arguments · valid before, rejected after</strong>
            <pre>{escapeControls(JSON.stringify(f.counterexample))}</pre>
          </div>}
          {/^\/(inputSchema|outputSchema)(\/|$)/.test(f.path) && <SchemaPair schemas={schemas} tool={tool} path={f.path} />}
        </article>)}
        {!current.findings.length && <p className="empty">No findings for this tool.</p>}
        <div className="inspect">
          <SchemaPair schemas={schemas} tool={tool} />
          <p>Schema previews may reveal values from your files.</p>
        </div>
      </div>
    </div> : <p role="status" className="empty">{names.length ? 'No tools match these filters.' : 'Both catalogs are empty.'}</p>}
  </section>
}

function describe(check: Call['baseline']) {
  return check.reason ? check.reason + ' at ' + (check.path ? identifier(check.path) : 'root')
    : check.state === 'missing-tool' ? 'Missing tool' : check.state
}

function ConsumerImpact({ calls, initialTool }: { calls: Call[], initialTool: string }) {
  const [tool, setTool] = useState(initialTool)
  const [consumer, setConsumer] = useState<string>()
  const [status, setStatus] = useState('')
  const groups = new Map<string, { checked: number, rejected: number, unchecked: number }>()
  for (const call of calls) {
    if (tool && call.tool !== tool) continue
    const key = call.consumer ?? ''
    const group = groups.get(key) ?? { checked: 0, rejected: 0, unchecked: 0 }
    if (call.status === 'unchecked') group.unchecked++
    else group.checked++
    if (call.status === 'regression') group.rejected++
    groups.set(key, group)
  }
  const filtered = calls.filter(c => (!tool || tool === c.tool) && (!status || status === c.status) &&
    (consumer === undefined || (c.consumer ?? '') === consumer))
  return <>
    <div className="filters">
      <h2>Consumer impact</h2>
      <select aria-label="Filter calls by tool" autoFocus={!!initialTool} value={tool} onChange={e => {
        const next = e.target.value
        setTool(next)
        if (next && !calls.some(c => c.tool === next && (c.consumer ?? '') === consumer)) setConsumer(undefined)
      }}>
        <option value="">All tools</option>
        {[...new Set(calls.map(c => c.tool))].sort().map(t => <option key={t} value={t}>{identifier(t)}</option>)}
      </select>
      <select aria-label="Filter calls by outcome" value={status} onChange={e => setStatus(e.target.value)}>
        <option value="">All outcomes</option>
        {Object.entries(outcomes).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
      </select>
    </div>
    <div className="consumers" role="group" aria-label="Filter by consumer">
      <button aria-pressed={consumer === undefined} onClick={() => setConsumer(undefined)}>All consumers</button>
      {[...groups].sort((a, b) => b[1].rejected - a[1].rejected).map(([name, group]) =>
        <button key={name} aria-pressed={consumer === name} onClick={() => setConsumer(name)}>
          <code>{name || '(unlabeled)'}</code>
          {group.checked > 0 && <>
            <span className="bar" aria-hidden="true"><i style={{ width: 100 * group.rejected / group.checked + '%' }} /></span>
            <span className={group.rejected ? 'error' : ''}>{group.rejected} of {group.checked} checked calls newly rejected</span>
          </>}
          {group.unchecked > 0 && <span data-level="review">{group.unchecked} unchecked</span>}
        </button>)}
    </div>
    {filtered.length ? <div className="call-list" tabIndex={0} key={JSON.stringify([tool, consumer, status])}>
      <table aria-label="Saved call outcomes">
        <thead><tr><th scope="col">Call</th><th scope="col">Baseline</th><th scope="col">Candidate</th><th scope="col">Outcome</th></tr></thead>
        <tbody>{filtered.map(c => <tr key={c.index}>
          <th scope="row"><code>#{c.index} <bdi>{identifier(c.tool)}</bdi></code><span>{c.consumer ?? '(unlabeled)'}</span></th>
          <td data-label="Baseline">{describe(c.baseline)}</td>
          <td data-label="Candidate">{describe(c.candidate)}</td>
          <td data-label="Outcome" data-outcome={c.status}>{outcomes[c.status]}</td>
        </tr>)}</tbody>
      </table>
    </div> : <p role="status" className="empty">No calls match these filters.</p>}
  </>
}

export function ReportView({ result, files, changeFiles }: { result: Comparison, files: Sources, changeFiles: () => void }) {
  const { summary, calls, contextCheck } = result.report
  const [url, setUrl] = useState('')
  const [focus, setFocus] = useState({ tool: '', id: 0 })
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    title.current?.focus()
    const href = URL.createObjectURL(result.download)
    setUrl(href)
    return () => URL.revokeObjectURL(href)
  }, [result])
  const blocked = summary.breaking || summary.affected
  const unchecked = calls.length - summary.checked
  return <div className="compare">
    <div className="report-head">
      <div>
        <div className="eyebrow" data-level={summary.review ? 'review' : blocked ? 'breaking' : 'non-breaking'}>
          {summary.review ? 'Review required' : blocked ? 'Breaking changes' : 'No blocking findings'}
        </div>
        <h1 ref={title} tabIndex={-1}>Compatibility report</h1>
        <p className="sources"><bdi>{escapeControls(files.baseline.name)}</bdi> → <bdi>{escapeControls(files.candidate.name)}</bdi>
          {files.calls && <> · Calls <bdi>{escapeControls(files.calls.name)}</bdi></>}</p>
      </div>
      <div className="report-actions">
        <button className="secondary" onClick={changeFiles}>Change files</button>
        <a className="primary" href={url} download="mcp-compatibility.json">Export JSON</a>
      </div>
    </div>
    <p className="export-note">Exports include all findings, paths and consumer labels. Recorded arguments are omitted.</p>
    {contextCheck && <p className="export-note" data-level={contextCheck.status === 'matching' ? undefined : 'review'}>
      {contextCheck.message}
    </p>}
    <div className="stats">
      <div><strong>{summary.tools}</strong>Tools</div>
      <div><strong className={summary.breaking ? 'error' : ''}>{summary.breaking}</strong>Breaking</div>
      <div><strong data-level={summary.review ? 'review' : ''}>{summary.review}</strong>For review</div>
      <div><strong className={summary.affected ? 'error' : ''}>{summary.affected}</strong>Newly rejected</div>
    </div>
    <p role="status" className="totals">
      <span>{summary.checked ? summary.affected + ' of ' + summary.checked + ' checked calls newly rejected'
        : calls.length ? 'No calls checked' : files.calls ? 'The saved calls array is empty.' : 'No saved calls supplied.'}</span>
      {unchecked > 0 && <strong data-level="review"> · {unchecked} unchecked</strong>}
      {!!summary.affectedConsumers?.length && <> · Affected consumers <code>{summary.affectedConsumers.join(', ')}</code></>}
    </p>
    <Explorer result={result} onCalls={tool => setFocus({ tool, id: focus.id + 1 })} />
    {calls.length > 0 && <section className="impact" aria-label="Consumer impact">
      <ConsumerImpact calls={calls} initialTool={focus.tool} key={focus.id} />
    </section>}
  </div>
}
