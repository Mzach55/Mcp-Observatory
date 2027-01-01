import { chromium, webkit } from 'playwright-core'
import { preview } from 'vite'
import { mkdir } from 'node:fs/promises'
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
