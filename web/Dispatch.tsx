import { compareCatalogs } from '../src/core.ts'
import baseline from '../examples/dispatch/baseline.json' with { type: 'json' }
import candidate from '../examples/dispatch/candidate.json' with { type: 'json' }
import revised from '../examples/dispatch/revised.json' with { type: 'json' }
import calls from '../examples/dispatch/calls.json' with { type: 'json' }

import batchBefore from '../examples/batches/baseline.json' with { type: 'json' }
import batchAfter from '../examples/batches/candidate.json' with { type: 'json' }

const probe = compareCatalogs(batchBefore, batchAfter).findings[0]!
const proposed = compareCatalogs(baseline, candidate, calls)
const revision = compareCatalogs(baseline, revised, calls)
const rows = proposed.calls.map((call, index) => {
  const updated = revision.calls[index]!
  const recovered = call.status === 'regression' && updated.status === 'accepted'
  return { ...call, recovered, revision: updated.candidate }
})
const recovered = rows.filter(row => row.recovered).length
const labels = { valid: 'Valid', invalid: 'Invalid', 'missing-tool': 'Missing', unchecked: 'Unchecked' }

export function Dispatch() {
  return <>
    <div className="hero">
      <div>
        <div className="eyebrow">Dispatch <span>Consumer migration</span></div>
        <h1><span>{recovered}</span> calls recovered</h1>
        <p>Both <code>{proposed.summary.affectedConsumers?.join(', ')}</code> requests pass again.
          Call #5 still has a <code>limit</code> below the minimum.</p>
      </div>
    </div>
    <div className="matrix">
      <table aria-label="Saved calls across dispatch versions">
        <thead>
          <tr><th scope="col">Tool and consumer</th><th scope="col">Baseline</th><th scope="col">Candidate</th><th scope="col">Revision</th></tr>
        </thead>
        <tbody>
          {rows.map(row => <tr key={row.index}>
            <th scope="row">
              <code>{row.tool}</code>
              <span>{row.consumer} · #{row.index}</span>
            </th>
            {[row.baseline, row.candidate, row.revision].map((check, i) => {
              let tone = ''
              if (row.status === 'baseline-issue') tone = 'prior'
              else if (check.state === 'invalid') tone = 'error'
              else if (i === 2 && row.recovered) tone = 'ok'
              return <td key={i} className={tone}>{labels[check.state]}</td>
            })}
          </tr>)}
        </tbody>
      </table>
    </div>
    <section className="migration">
      <div>
        <h3>Why the calls recovered</h3>
        <p>The candidate dropped a service option and rejected extra parcel fields.
          The revision restores the option and accepts a string <code>reference</code>.</p>
      </div>
      <div>
        <h3>{revision.summary.review} findings still need review</h3>
        <p>Other extra fields are still blocked. A non-string <code>reference</code> can also fail.
          Check more callers before shipping.</p>
      </div>
    </section>
    <section className="probe" aria-label="Generated counterexample">
      <div>
        <div className="eyebrow">Separate example <span>{probe.tool}</span></div>
        <h3>One batch the new contract rejects</h3>
        <p>{probe.message}</p>
        <code>{probe.path}</code>
      </div>
      <div>
        <h3>Generated arguments</h3>
        <pre>{JSON.stringify(probe.counterexample)}</pre>
        <p><strong className="ok">Baseline valid</strong> · <strong className="error">Candidate invalid</strong></p>
        <p>This input was generated locally. It’s excluded from saved call counts.</p>
      </div>
    </section>
  </>
}
