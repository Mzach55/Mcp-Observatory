import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { compareCatalogs } from '../src/core.ts'
import baseline from '../examples/v1.json' with { type: 'json' }
import candidate from '../examples/v2.json' with { type: 'json' }
import examples from '../examples/calls.json' with { type: 'json' }
import { Compare } from './Compare.tsx'
import { Dispatch } from './Dispatch.tsx'
import './style.css'

const report = compareCatalogs(baseline, candidate, examples)
const { affected, checked } = report.summary
const finding = report.findings[0]!
const labels = {
  regression: 'Affected', accepted: 'Valid', 'baseline-issue': 'Already missing',
  'now-accepted': 'Now valid', unchecked: 'Unchecked',
}
const json = (value: unknown) => JSON.stringify(value, null, 2)

function Orbits({ mark = false }: { mark?: boolean }) {
  return <svg className={mark ? 'mark' : 'orbits'} viewBox={mark ? '-160 -80 320 160' : '-160 -62 320 160'} aria-hidden="true">
    {Array.from({ length: mark ? 4 : 34 }, (_, i) =>
      <ellipse key={i} rx={mark ? 81 : 108} ry={mark ? 34 : 48}
        cx={mark ? 0 : (i - 16.5) * 2.9} transform={'rotate(' + (mark ? i * 45 : -29.7 + i * 1.8) + ')'} />)}
  </svg>
}

function Contract() {
  return <section className="contract" aria-label="Contract change">
    <div className="rule">
      <span className="breaking">Breaking</span>
      <span><code>{finding.tool}</code> now requires <code>{finding.field}</code></span>
    </div>
    <details>
      <summary>Compare schemas</summary>
      <div className="schemas">
        {[baseline, candidate].map((snapshot, i) => <div key={i}>
          <h3>Notebook v{i + 1}</h3>
          <pre>{json(snapshot.tools.find(t => t.name === finding.tool)?.inputSchema)
            .split(/("workspace")/).map((part, j) => j % 2 ? <mark key={j}>{part}</mark> : part)}</pre>
        </div>)}
      </div>
    </details>
  </section>
}

function Request({ index }: { index: number }) {
  const [patched, setPatched] = useState(false)
  const original = examples[index]!
  const call = report.calls[index]!
  const args = patched ? { ...original.arguments, workspace: 'demo' } : original.arguments
  const result = patched
    ? compareCatalogs(baseline, candidate, [{ name: original.name, arguments: args }]).calls[0]!
    : call
  const regression = call.status === 'regression'
  const missing = call.status === 'baseline-issue'
  const valid = result.candidate.state === 'valid'
  const title = valid ? 'Valid in v2' : missing ? 'Unknown in both versions' : 'Missing required field'
  const explanation = patched
    ? 'The edited input passes validation. The notebook still has to find the note.'
    : missing ? 'Neither catalog lists get_note. Check the tool name before migrating.'
    : regression ? 'Add "workspace": "demo" to satisfy the v2 schema.'
    : 'The same search arguments satisfy both schemas.'
  return <section className="request" aria-label="Selected request">
    <div className="request-head">
      <h2>Request {String(call.index).padStart(2, '0')}</h2>
      <span>{patched ? 'Edited copy' : 'Original input'}</span>
    </div>
    <pre id="request">{json({ name: original.name, arguments: args }).split('\n').map((line, i) =>
      <span key={i} className={line.includes('"workspace"') ? 'added' : ''}>
        <span className="line" data-line={i + 1} aria-hidden="true" />
        {line.split(/("[^"]*")/).map((part, j, parts) =>
          j % 2 ? <span key={j} className={parts[j + 1]?.startsWith(':') ? 'key' : 'value'}>{part}</span> : part)}
      </span>)}</pre>
    <div className="diagnosis">
      <div role="status">
        <h3 className={valid ? 'ok' : missing ? '' : 'error'}>{title}</h3>
        <p>{explanation}</p>
      </div>
      {regression && <button onClick={() => setPatched(!patched)}>{patched ? 'Undo change' : 'Add workspace'}</button>}
    </div>
  </section>
}

function App() {
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  const [hash, setHash] = useState(location.hash)
  const dispatch = hash === '#dispatch'
  const notebook = hash === '#notebook'
  const compare = !dispatch && !notebook
  useEffect(() => {
    const change = () => setHash(location.hash)
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [])
  return <div className={dark ? 'app dark' : 'app'} onDragOver={e => e.preventDefault()} onDrop={e => e.preventDefault()}>
    <header><div className="wrap">
      <Orbits mark /> MCP Observatory
      <nav aria-label="Main">
        <a href="#compare" aria-current={compare ? 'page' : undefined}>Compare</a>
        <a href="#notebook" aria-current={notebook ? 'page' : undefined}>Notebook</a>
        <a href="#dispatch" aria-current={dispatch ? 'page' : undefined}>Dispatch</a>
      </nav>
      <span className="mode">Local only</span>
      <button aria-label={'Switch to ' + (dark ? 'light' : 'dark') + ' theme'} onClick={() => setDark(!dark)}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          {dark ? <><circle cx="12" cy="12" r="4"/><path d="M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2"/></>
            : <path d="M20.6 14A9 9 0 0 1 10 3.4 9 9 0 1 0 20.6 14Z"/>}
        </svg>
      </button>
    </div></header>
    <main className="wrap">
      {compare ? <Compare /> : dispatch ? <Dispatch /> : <Notebook />}
      <footer>{compare ? 'Files stay in this tab. No uploads or tool execution.' : 'Input validation only. All examples are fictional. No tools were executed.'}</footer>
    </main>
  </div>
}

function Notebook() {
  const [index, setIndex] = useState(0)
  return <>
    <div className="hero">
      <div>
        <div className="eyebrow">Notebook <span>v1.0.0 → v2.0.0</span></div>
        <h1><span>{affected}</span> of {checked} calls affected</h1>
        <p>These requests passed the original schema and fail the new one.</p>
      </div>
      <Orbits />
    </div>
    <Contract />
    <div className="workspace">
      <section aria-label="Example calls">
        <h2>Saved calls</h2>
        {report.calls.map((call, i) =>
          <button className="row" key={call.index} data-status={call.status} aria-pressed={index === i} onClick={() => setIndex(i)}>
            <span className="number">{String(call.index).padStart(2, '0')}</span>
            <span><code>{call.tool}</code><span className="args">{JSON.stringify(Object.values(examples[i]!.arguments)[0])}</span></span>
            <span className="state">{labels[call.status]}</span>
          </button>)}
      </section>
      <Request key={index} index={index} />
    </div>
  </>
}

createRoot(document.getElementById('root')!).render(<App />)
