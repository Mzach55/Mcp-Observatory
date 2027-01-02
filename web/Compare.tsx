import { useEffect, useRef, useState } from 'react'
import { fileLimit, escapeControls } from '../src/json.ts'
import type { Comparison, Sources } from './import.ts'
import baseline from '../examples/dispatch/baseline.json' with { type: 'json' }
import candidate from '../examples/dispatch/candidate.json' with { type: 'json' }
import calls from '../examples/dispatch/calls.json' with { type: 'json' }
import { ReportView } from './Report.tsx'
import './compare.css'

const slots = [
  ['baseline', 'Baseline catalog', 'The version callers use today'],
  ['candidate', 'Candidate catalog', 'The version you want to ship'],
  ['calls', 'Saved calls', 'Optional · sanitized requests'],
] as const

type Selection = Partial<Record<keyof Sources, File | string>>

function ready(files: Selection): files is Sources {
  return files.baseline instanceof File && files.candidate instanceof File && typeof files.calls !== 'string'
}

function sample(data: unknown, name: string) {
  return new File([JSON.stringify(data)], name + '.json', { type: 'application/json' })
}

export function Compare() {
  const [files, setFiles] = useState<Selection>({})
  const [drag, setDrag] = useState<string>()
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [result, setResult] = useState<Comparison>()
  const [busy, setBusy] = useState(false)
  const job = useRef<Worker | null>(null)
  const timer = useRef<number | undefined>(undefined)

  function stop() {
    window.clearTimeout(timer.current)
    job.current?.terminate()
    job.current = null
  }
  useEffect(() => stop, [])

  function change(next: Selection, message = '') {
    setFiles(next)
    setStatus(message)
    setError('')
  }

  function select(key: keyof Sources, label: string, list: FileList) {
    if (busy) return
    const file = list[0]
    if (list.length !== 1 || !file || file.size > fileLimit) {
      change({ ...files, [key]: list.length !== 1 ? 'Choose one file for ' + label + '.' : label + ' file exceeds 1 MiB.' })
      return
    }
    change({ ...files, [key]: file })
  }

  function cancel() {
    stop()
    setBusy(false)
    setStatus('Comparison cancelled.')
  }

  function compare() {
    if (!ready(files) || job.current) return
    setStatus('')
    setError('')
    const fail = (message: string) => {
      stop()
      setBusy(false)
      setError(message)
    }
    try {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
      job.current = worker
      setBusy(true)
      worker.onmessage = ({ data }: MessageEvent<Comparison | { error: string }>) => {
        if (job.current !== worker) return
        if ('error' in data) return fail(data.error)
        stop()
        setBusy(false)
        setResult(data)
      }
      worker.onerror = event => {
        event.preventDefault()
        if (job.current === worker) fail('Analysis stopped. Check the files and try again.')
      }
      timer.current = window.setTimeout(() => {
        if (job.current === worker) fail('Comparison timed out after 15 seconds. Try smaller catalogs.')
      }, 15000)
      worker.postMessage(files)
    } catch {
      fail('Could not start the local comparison. Check that this browser allows workers.')
    }
  }

  if (result && ready(files)) return <ReportView result={result}
    files={files} changeFiles={() => setResult(undefined)} />

  return <div className="compare">
    <div className="intro">
      <div className="eyebrow">Offline analysis</div>
      <h1>Compare tool catalogs</h1>
      <p>See which contracts changed and which saved calls would fail.</p>
    </div>
    <section className="file-panel" aria-label="Comparison files">
      <div className="file-head">
        <h2>Local files</h2>
        <span>UTF-8 JSON · 1 MiB per file</span>
      </div>
      <div className="slots">
        {slots.map(([key, label, detail], i) => {
          const entry = files[key]
          const file = entry instanceof File ? entry : undefined
          const invalid = typeof entry === 'string'
          return <div className="slot" key={key}>
            <h3><span>0{i + 1}</span>{label}</h3>
            <p id={key + '-note'}>{detail}</p>
            <label className={'drop' + (file ? ' filled' : '') + (drag === key ? ' over' : '')}
              onDragOver={e => { e.preventDefault(); if (!busy) setDrag(key) }}
              onDragLeave={() => setDrag(undefined)}
              onDrop={e => { e.preventDefault(); setDrag(undefined); select(key, label, e.dataTransfer.files) }}>
              <input type="file" accept=".json,application/json" aria-label={label} aria-invalid={invalid}
                aria-describedby={key + '-note ' + key + (invalid ? '-error' : '-file')}
                disabled={busy} onChange={e => {
                  if (e.target.files?.length) select(key, label, e.target.files)
                  e.target.value = ''
                }} />
              <svg viewBox="0 0 32 36" width="32" height="36" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
                <path d="M5 2h14l8 8v24H5zM19 2v9h8" />
                <path d={file ? 'M10 22l4 4 8-9' : 'M16 27V16m-5 5 5-5 5 5'} />
              </svg>
              <strong id={key + '-file'}>{file ? <bdi>{escapeControls(file.name)}</bdi> : 'Choose file'}</strong>
              <span>{file ? Math.ceil(file.size / 1024) + ' KiB · Replace' : 'or drop JSON here'}</span>
            </label>
            {invalid && <p role="alert" className="error" id={key + '-error'}>{entry}</p>}
            {entry && <button className="minor" disabled={busy} aria-label={'Remove ' + label}
              onClick={() => change({ ...files, [key]: undefined })}>Remove</button>}
          </div>
        })}
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="file-actions">
        <div role="status">{busy ? 'Comparing files…' : status}</div>
        {busy ? <button className="secondary" onClick={cancel}>Cancel</button> : <>
          {files.baseline || files.candidate || files.calls
            ? <button className="minor" onClick={() => change({})}>Clear files</button>
            : <button className="minor" onClick={() => change({
                baseline: sample(baseline, 'baseline'), candidate: sample(candidate, 'candidate'), calls: sample(calls, 'calls'),
              }, 'Dispatch example loaded.')}>Load Dispatch example</button>}
          <button className="primary" disabled={!ready(files)} onClick={compare}>
            Compare catalogs <span aria-hidden="true">→</span>
          </button>
        </>}
      </div>
    </section>
    <details className="formats">
      <summary>File formats and privacy</summary>
      <p>Use a complete <code>tools/list</code> result or a tool array. Combine pages first. Each tool needs a name and an object input schema.</p>
      <p>Saved calls are an array of objects with <code>name</code>, <code>arguments</code> and an optional public <code>consumer</code> label.</p>
      <p>Choose trusted, sanitized files. Reports include identifiers, paths, bounds and possible synthetic examples. Importing files never invokes tools.</p>
    </details>
  </div>
}
