import { chromium, webkit, type Page } from 'playwright-core'
import { preview } from 'vite'
import { mkdir, readFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'

const engine = process.argv[2] ?? 'chrome'
if (process.argv.length > 3 || (engine !== 'chrome' && engine !== 'webkit')) {
  throw Error('Usage: node test/browser.ts [chrome|webkit]')
}
const screenshots = engine === 'webkit' ? 'artifacts/webkit' : 'artifacts'

const cli = spawnSync(process.execPath, ['src/cli.ts', 'diff', 'examples/v1.json', 'examples/v2.json',
  'examples/calls.json', '--json'], { encoding: 'utf8' })
assert.equal(cli.status, 1)
const expected = JSON.parse(cli.stdout)
function dispatch(snapshot: string) {
  const result = spawnSync(process.execPath, ['src/cli.ts', 'diff', 'examples/dispatch/baseline.json',
    'examples/dispatch/' + snapshot + '.json', 'examples/dispatch/calls.json', '--json'], { encoding: 'utf8' })
  assert.equal(result.status, 2)
  return JSON.parse(result.stdout)
}
const proposed = dispatch('candidate')
const revised = dispatch('revised')
const batch = spawnSync(process.execPath, ['src/cli.ts', 'diff', 'examples/batches/baseline.json',
  'examples/batches/candidate.json', '--json'], { encoding: 'utf8' })
assert.equal(batch.status, 1)
const probe = JSON.parse(batch.stdout).findings[0]
const server = await preview({ root: 'web', build: { outDir: '../dist' },
  preview: { host: '127.0.0.1', port: 0 } })
let browser
try {
  const origin = new URL(server.resolvedUrls!.local[0]!).origin
  await mkdir(screenshots, { recursive: true })
  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ channel: 'chrome' })
  console.log(process.platform, process.arch, 'Node', process.version, engine, browser.version())
  for (const width of [1440, 820, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 930 }, reducedMotion: 'reduce', colorScheme: 'light' })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('request', r => { if (new URL(r.url()).origin !== origin) errors.push(r.url()) })
    page.setDefaultTimeout(8000)
    const snap = async (state: string) => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
      await page.screenshot({ path: screenshots + '/' + state + '-' + width + '.png', fullPage: true })
    }
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await page.goto(origin)
    await page.getByRole('heading', { name: 'Compare tool catalogs' }).waitFor()
    await snap('compare')
    const choose = (name: string, path: string) => page.getByLabel(name, { exact: true }).setInputFiles(path)
    const compare = button('Compare catalogs')
    assert.ok(await compare.isDisabled())
    await choose('Baseline catalog', 'examples/dispatch/baseline.json')
    await choose('Candidate catalog', 'examples/dispatch/candidate.json')
    await choose('Saved calls', 'examples/dispatch/calls.json')
    await snap('selected')
    await compare.evaluate(async el => {
      ;(el as HTMLButtonElement).click()
      await Promise.resolve()
      const cancel = [...document.querySelectorAll('button')].find(b => b.textContent === 'Cancel')
      if (!cancel) throw Error('Missing cancel control')
      cancel.click()
    })
    await page.getByText('Comparison cancelled.').waitFor()
    await compare.press('Enter')
    await page.getByRole('heading', { name: 'Compatibility report' }).waitFor()
    const tools = page.getByRole('region', { name: 'Tool changes' })
    const impact = page.getByRole('region', { name: 'Consumer impact' })
    await tools.waitFor()
    assert.ok((await tools.innerText()).includes(proposed.findings[0].path))
    assert.doesNotMatch(await page.locator('body').innerText(), /rush|demo-order|box-17/)
    assert.ok(await impact.locator('.call-list').evaluate(el => el.scrollWidth <= el.clientWidth), 'Call outcomes must fit')
    await snap('workspace')
    await button('Compare values').press('Enter')
    const pair = tools.locator('pre')
    assert.deepEqual(JSON.parse(await pair.first().innerText()), ['standard', 'rush'])
    assert.deepEqual(JSON.parse(await pair.last().innerText()), ['standard'])
    await button('Switch to dark theme').click()
    await snap('workspace-dark')
    await button('Switch to light theme').click()
    const severity = page.getByLabel('Filter findings')
    await severity.selectOption('review')
    await tools.getByText('additional-properties', { exact: true }).waitFor()
    const search = page.getByRole('searchbox', { name: 'Search tools' })
    await search.fill('depot')
    await tools.getByText('No tools match these filters.').waitFor()
    await severity.selectOption('all')
    await tools.getByText('No findings for this tool.').waitFor()
    await button('Inspect schemas').click()
    assert.match(await pair.first().innerText(), /minimum/)
    await search.fill('quote')
    await button('View tool calls').click()
    assert.ok(await page.getByLabel('Filter calls by tool').evaluate(el => document.activeElement === el && el.getBoundingClientRect().top >= 0))
    const evidence = impact.locator('tbody tr')
    assert.equal(await evidence.count(), 2)
    await impact.getByRole('button', { name: /storefront/ }).click()
    assert.equal(await evidence.count(), 1)
    assert.match(await evidence.first().innerText(), /enum.*service/)
    await page.getByLabel('Filter calls by tool').selectOption({ label: 'All tools' })
    assert.equal(await evidence.count(), 2)
    await impact.getByRole('button', { name: /night-audit/ }).click()
    await page.getByLabel('Filter calls by outcome').selectOption('baseline-issue')
    assert.equal(await evidence.count(), 1)
    assert.match(await evidence.first().innerText(), /minimum.*limit/)
    if (width === 1440) {
      const downloading = page.waitForEvent('download')
      await page.getByRole('link', { name: 'Export JSON' }).click()
      const download = await downloading
      assert.equal(download.suggestedFilename(), 'mcp-compatibility.json')
      assert.deepEqual(JSON.parse(await readFile(await download.path(), 'utf8')), proposed)
    }
    await button('Change files').click()
    await choose('Candidate catalog', 'examples/dispatch/revised.json')
    await compare.click()
    await page.getByText('0 of 5 checked calls newly rejected').waitFor()
    await button('Change files').click()
    await button('Clear files').click()
    await choose('Baseline catalog', 'examples/batches/baseline.json')
    await choose('Candidate catalog', 'examples/batches/candidate.json')
    await compare.click()
    await page.getByText('No saved calls supplied.').waitFor()
    assert.deepEqual(JSON.parse(await tools.locator('pre').innerText()), probe.counterexample)
    await button('Change files').click()
    await button('Clear files').click()
    assert.ok(await compare.isDisabled())
    if (width === 1440) await checkFileHandling(page)
    await page.getByRole('link', { name: 'Notebook' }).press('Enter')
    await page.getByRole('heading', { name: expected.summary.affected + ' of ' + expected.summary.checked + ' calls affected' }).waitFor()
    const runs = page.locator('[aria-pressed]')
    assert.equal(await runs.count(), expected.calls.length)
    for (const c of expected.calls) {
      const row = runs.nth(c.index - 1)
      assert.match(await row.innerText(), new RegExp(c.tool))
      assert.equal(await row.getAttribute('data-status'), c.status)
    }
    await snap('report')
    await page.locator('summary').press('Enter')
    await page.getByText(/"const": "demo"/).first().waitFor()
    assert.ok(await page.locator('.schemas pre').evaluateAll(els => els.every(el => el.scrollWidth === el.clientWidth)))
    assert.equal(await page.locator('.schemas mark').count(), 2)
    await snap('schema')
    await page.locator('summary').press('Enter')
    await runs.nth(1).press('Enter')
    assert.match(await page.locator('#request').innerText(), /missing/)
    await button('Add workspace').press('Enter')
    await page.getByText('Valid in v2').waitFor()
    assert.match(await page.locator('#request').innerText(), /"workspace": "demo"/)
    await button('Switch to dark theme').click()
    await snap('repair')
    await button('Undo change').click()
    assert.doesNotMatch(await page.locator('#request').innerText(), /workspace/)
    for (const i of [2, 3, 0]) {
      await runs.nth(i).press('Enter')
      assert.equal(await button('Add workspace').count(), i ? 0 : 1)
      assert.equal(await runs.nth(i).getAttribute('aria-pressed'), 'true')
    }
    await page.getByRole('link', { name: 'Dispatch' }).press('Enter')
    await page.getByRole('heading', { name: '2 calls recovered' }).waitFor()
    const rows = page.locator('tbody tr')
    assert.equal(await rows.count(), proposed.calls.length)
    for (const [index, call] of proposed.calls.entries()) {
      const row = rows.nth(index)
      const header = await row.locator('th').innerText()
      assert.ok(header.includes(call.consumer) && header.includes(call.tool))
      assert.deepEqual(await row.locator('td').allTextContents(),
        [call.baseline, call.candidate, revised.calls[index].candidate].map(check =>
          check.state === 'valid' ? 'Valid' : 'Invalid'))
    }
    await page.getByText(/2 findings still need review/).waitFor()
    assert.ok(await page.locator('.matrix').evaluate(el => el.scrollWidth <= el.clientWidth))
    assert.ok(await page.locator('td').first().evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 12))
    await page.getByText(/limit.*minimum/).waitFor()
    const synthetic = page.getByRole('region', { name: 'Generated counterexample' })
    assert.equal(await synthetic.count(), 1)
    assert.ok((await synthetic.innerText()).includes(probe.path))
    assert.ok((await synthetic.innerText()).includes(probe.message))
    assert.deepEqual(JSON.parse(await synthetic.locator('pre').innerText()), probe.counterexample)
    await snap('dispatch-dark')
    await button('Switch to light theme').click()
    await page.reload()
    await page.locator('tbody').waitFor()
    await snap('dispatch')
    await page.getByRole('link', { name: 'Notebook' }).press('Enter')
    await button('Add workspace').waitFor()
    assert.deepEqual(errors, [])
    console.log(engine, width, 'passed')
    await page.close()
  }
} finally {
  await browser?.close()
  await server.close()
}

async function checkFileHandling(page: Page) {
  const pick = (label: string) => page.getByLabel(label, { exact: true })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const drop = (slot: string, ...files: string[]) => pick(slot).evaluate((el, contents) => {
    const dataTransfer = new DataTransfer()
    for (const text of contents) dataTransfer.items.add(new File([text], 'data.json'))
    el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
  }, files)
  const alert = page.getByRole('alert')
  const large = { name: 'large.json', mimeType: 'application/json', buffer: Buffer.alloc(1024 * 1024 + 1) }
  await pick('Saved calls').setInputFiles(large)
  await drop('Baseline catalog', '[]')
  await drop('Candidate catalog', '[]')
  assert.ok(await page.getByRole('button', { name: 'Compare catalogs' }).isDisabled(), 'Invalid optional calls cannot be silently ignored')
  assert.match(await alert.innerText(), /Saved calls file exceeds 1 MiB/)
  await click('Remove Saved calls')
  assert.ok(await page.getByRole('button', { name: 'Compare catalogs' }).isEnabled())
  const labeled = (context: string) => JSON.stringify({ tools: [], capture: { context } })
  await drop('Baseline catalog', labeled('privateOne'))
  await drop('Candidate catalog', labeled('privateTwo'))
  await click('Compare catalogs')
  await page.getByRole('heading', { name: 'Compatibility report' }).waitFor()
  assert.match(await page.locator('body').innerText(), /Context labels differ/)
  assert.doesNotMatch(await page.locator('body').innerText(), /privateOne|privateTwo/)
  await click('Change files')
  await click('Clear files')
  await click('Load Dispatch example')
  await click('Remove Saved calls')
  await drop('Candidate catalog', '[]', '[]')
  assert.equal(await alert.innerText(), 'Choose one file for Candidate catalog.')
  assert.ok(await page.getByRole('button', { name: 'Compare catalogs' }).isDisabled())
  await pick('Candidate catalog').setInputFiles(large)
  assert.match(await alert.innerText(), /exceeds 1 MiB/)
  await drop('Candidate catalog', '{"private":')
  await click('Compare catalogs')
  assert.equal(await alert.innerText(), 'Candidate must be a readable UTF-8 JSON file')

  const key = 'a~/b'
  const special = '<img src=x>\u202e'
  const names = ['ship', 'ship ', 'x\\u0001', 'x\u0001']
  const catalog = (before: boolean) => JSON.stringify([
    ...names.map(name => ({ name, inputSchema: { type: 'object' } })),
    { name: '__proto__', inputSchema: { type: 'object', properties: {
      [key]: { enum: before ? [special, 'ok'] : ['ok'] },
    } } },
    { name: 'complex', inputSchema: { type: 'object', anyOf: [{}] } },
    { name: before ? 'old' : 'new', inputSchema: { type: 'object' } },
  ])
  await drop('Baseline catalog', catalog(true))
  await drop('Candidate catalog', catalog(false))
  await drop('Saved calls', JSON.stringify([
    { name: 'complex', consumer: 'audit', arguments: { id: 'never-show-me' } },
    ...names.map(name => ({ name, arguments: {} })),
    ...Array(40).fill({ name: 'ship', arguments: {} }),
  ]))
  await click('Compare catalogs')
  await page.getByText('/inputSchema/properties/a~0~1b/enum').waitFor()
  await page.getByText(/1 unchecked/).first().waitFor()
  const audit = page.getByRole('button', { name: /audit/ })
  assert.match(await audit.innerText(), /1 unchecked/)
  assert.doesNotMatch(await audit.innerText(), /newly rejected/)
  const options = pick('Filter calls by tool').locator('option')
  const labels = await options.allTextContents()
  assert.equal(new Set(labels.map(name => name.trim())).size, labels.length, 'Distinct tool labels')
  assert.ok(labels.includes('ship\\u0020'))
  const list = page.locator('.call-list')
  await list.evaluate(el => { el.scrollTop = el.scrollHeight })
  assert.ok(await list.evaluate(el => el.scrollTop > 0))
  await pick('Filter calls by tool').selectOption('ship')
  assert.equal(await list.evaluate(el => el.scrollTop), 0)
  await pick('Filter calls by tool').selectOption({ value: 'ship ' })
  assert.equal(await page.locator('tbody tr').count(), 1)
  assert.match(await page.locator('tbody tr').innerText(), /ship\\u0020/)
  await pick('Filter calls by tool').selectOption('')
  await pick('Filter calls by outcome').selectOption('unchecked')
  assert.match(await page.locator('tbody tr').innerText(), /Unchecked/)
  assert.doesNotMatch(await page.locator('body').innerText(), /never-show-me|<img/)
  await click('Compare values')
  const preview = await page.locator('pre').first().innerText()
  assert.deepEqual(JSON.parse(preview), [special, 'ok'])
  assert.doesNotMatch(preview, /\u202e/)
  assert.equal(await page.locator('img').count(), 0)
  await page.getByRole('button', { name: /^old / }).click()
  await page.getByText('Removed from candidate').waitFor()
  await page.getByRole('button', { name: /^new / }).click()
  await page.getByText('Added to candidate').waitFor()
  await click('Change files')
  await drop('Saved calls', JSON.stringify([{ name: 'complex', arguments: {} }]))
  await click('Compare catalogs')
  await page.getByRole('heading', { name: 'Compatibility report' }).waitFor()
  assert.match(await page.getByRole('status').innerText(), /No calls checked.*1 unchecked/)
  await page.getByRole('link', { name: 'Dispatch' }).click()
  await page.getByRole('heading', { name: '2 calls recovered' }).waitFor()
  await page.getByRole('link', { name: 'Compare' }).click()
  await page.getByRole('heading', { name: 'Compare tool catalogs' }).waitFor()
  assert.ok(await page.getByRole('button', { name: 'Compare catalogs' }).isDisabled())
}
