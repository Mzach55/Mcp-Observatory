import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const run = (...args: string[]) => spawnSync(process.execPath, ['src/cli.ts', 'diff', ...args], { encoding: 'utf8' })
const v1 = 'examples/v1.json'
const v2 = 'examples/v2.json'
const calls = 'examples/calls.json'

test('human and JSON output preserve findings and omit request data', () => {
  const text = run(v1, v2, calls)
  assert.equal(text.status, 1)
  assert.match(text.stdout, /read_note.*workspace/)
  assert.match(text.stdout, /2 of 4/)
  assert.match(text.stdout, /#1.*required.*workspace/)
  assert.doesNotMatch(text.stdout, /release|Friday/)
  const json = run(v1, v2, calls, '--json')
  assert.equal(json.status, 1)
  assert.equal(JSON.parse(json.stdout).summary.affected, 2)
  assert.equal(json.stderr, '')
  assert.equal(run(v1, v2).status, 1)
  const same = run(v1, v1)
  assert.equal(same.status, 0)
  assert.match(same.stdout, /No calls checked/)
})

test('invalid and incomplete checks exit 2, even alongside a break, without leaking input', t => {
  const dir = mkdtempSync(join(tmpdir(), 'catalog-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const file = join(dir, 'test.json')
  for (const value of ['{"secret":', '["secret"]', 'secret'.repeat(200000)]) {
    writeFileSync(file, value)
    const result = run(v1, file, '--json')
    assert.equal(result.status, 2)
    assert.equal(result.stdout, '')
    assert.doesNotMatch(result.stderr, /secret/)
    assert.match(result.stderr, /candidate/i)
  }
  writeFileSync(file, JSON.stringify([{ name: 'x', inputSchema: { type: 'object', $ref: '#/bad' } }]))
  const result = run(v1, file, '--json')
  assert.equal(result.status, 2)
  assert.equal(JSON.parse(result.stdout).summary.review, 1)
  assert.equal(run(v1).status, 2)
  assert.equal(run(v1, 'https://example.invalid').status, 2)
  assert.equal(run(v1, dir).status, 2)
})

test('terminal rendering escapes control codes', t => {
  const dir = mkdtempSync(join(tmpdir(), 'catalog-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const file = join(dir, 'test.json')
  writeFileSync(file, JSON.stringify([{ name: 'a\u001b[31m', inputSchema: { type: 'object' } }]))
  const result = run(v1, file)
  assert.doesNotMatch(result.stdout, /\x1b/)
  assert.match(result.stdout, /\\u001b/)
})

test('schema diagnostics are bounded and omit hostile property names and compiler output', t => {
  const dir = mkdtempSync(join(tmpdir(), 'catalog-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const file = join(dir, 'input.json')
  const wide = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => ['field' + i, { type: 'string' }]))
  for (const properties of [wide, { ['private\u001b[31m']: { type: 234 } }]) {
    writeFileSync(file, JSON.stringify([{ name: 'x', inputSchema: { type: 'object', properties } }]))
    const result = run(file, v1)
    assert.equal(result.status, 2)
    assert.equal(result.stdout, '')
    assert.ok(result.stderr.length < 200)
    assert.match(result.stderr, /Baseline tool #1/)
    assert.doesNotMatch(result.stderr, /private|\x1b/)
  }
})

test('dispatch identifies consumers without exposing requests and preserves the review exit', () => {
  const dir = 'examples/dispatch/'
  const diff = (to: string, ...flags: string[]) => run(dir + 'baseline.json', dir + to + '.json', dir + 'calls.json', ...flags)
  const catalogs = run(dir + 'baseline.json', dir + 'candidate.json')
  assert.equal(catalogs.status, 2)
  assert.match(catalogs.stdout, /No calls checked/)
  assert.match(catalogs.stdout, /enum-narrowed/)
  assert.equal(catalogs.stderr, '')
  const candidate = diff('candidate')
  assert.equal(candidate.status, 2)
  assert.equal(candidate.stderr, '')
  assert.match(candidate.stdout, /Affected consumers.*storefront/)
  assert.match(candidate.stdout, /#1.*storefront.*regression.*enum/)
  assert.match(candidate.stdout, /#5.*night-audit.*baseline-issue/)
  const revised = diff('revised', '--json')
  assert.equal(revised.status, 2)
  assert.equal(revised.stderr, '')
  assert.deepEqual(JSON.parse(revised.stdout).summary.affectedConsumers, [])
  assert.doesNotMatch(candidate.stdout + revised.stdout, /demo-order|box-17|box-20|standard|rush|economy/)
})

test('absolute paths with spaces and Unicode produce the same report as relative paths', t => {
  const dir = mkdtempSync(join(tmpdir(), 'MCP café 測試 '))
  t.after(() => rmSync(dir, { recursive: true }))
  const files = [v1, v2, calls]
  const copies = files.map((source, i) => {
    const path = join(dir, '例 ' + i + '.json')
    copyFileSync(source, path)
    return path
  })
  const original = run(...files, '--json')
  const moved = run(...copies, '--json')
  assert.equal(moved.status, 1)
  assert.equal(moved.stderr, '')
  assert.equal(moved.stdout, original.stdout)
})

test('nested batch limit shows a verified synthetic probe without counting a recorded call', () => {
  const a = 'examples/batches/baseline.json'
  const b = 'examples/batches/candidate.json'
  const result = run(a, b)
  assert.equal(result.status, 1)
  assert.match(result.stdout, /No calls checked/)
  assert.match(result.stdout, /pack_batch.*input narrowed/)
  assert.match(result.stdout, /Synthetic arguments.*"lines":\[\{"quantity":0\}/)
  assert.equal(run(b, a).status, 0)
  const json = JSON.parse(run(a, b, '--json').stdout)
  assert.deepEqual(json.findings[0].counterexample, { lines: [{ quantity: 0 }] })
  assert.equal(json.summary.affected, 0)
})

test('output widening blocks without changing call counts or exposing schema literals', t => {
  const dir = mkdtempSync(join(tmpdir(), 'catalog-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const files = [['hidden'], ['hidden', 'private']].map((values, i) => {
    const file = join(dir, i + '.json')
    writeFileSync(file, JSON.stringify([{ name: 'read', inputSchema: { type: 'object' }, outputSchema: { enum: values } }]))
    return file
  })
  const text = run(...files)
  assert.equal(text.status, 1)
  assert.match(text.stdout, /output widened/)
  assert.doesNotMatch(text.stdout, /hidden|private/)
  assert.equal(run(...files.toReversed()).status, 0)
})

test('surface a capture context mismatch in both formats without changing the exit policy', t => {
  const dir = mkdtempSync(join(tmpdir(), 'labels-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const files = ['privateOne', 'privateTwo'].map((context, i) => {
    const file = join(dir, i + '.json')
    writeFileSync(file, JSON.stringify({ tools: [], capture: { context } }))
    return file
  })
  const text = run(...files)
  const json = run(...files, '--json')
  assert.equal(text.status, 0)
  assert.equal(json.status, 0)
  assert.match(text.stdout, /Context labels differ/)
  assert.equal(JSON.parse(json.stdout).contextCheck.status, 'different')
  assert.doesNotMatch(text.stdout + json.stdout, /private/)
})
