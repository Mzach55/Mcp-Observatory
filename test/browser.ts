import { chromium } from 'playwright-core'
import { preview } from 'vite'
import { mkdir } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'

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
const server = await preview({ root: 'web', build: { outDir: '../dist' },
  preview: { host: '127.0.0.1', port: 4295, strictPort: true } })
const origin = 'http://127.0.0.1:4295'
let browser
try {
  await mkdir('artifacts', { recursive: true })
  browser = await chromium.launch({ channel: 'chrome' })
  for (const width of [1440, 820, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 930 }, reducedMotion: 'reduce', colorScheme: 'light' })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('request', r => { if (new URL(r.url()).origin !== origin) errors.push(r.url()) })
    page.setDefaultTimeout(3000)
    const snap = async (state: string) => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
      await page.screenshot({ path: 'artifacts/' + state + '-' + width + '.png', fullPage: true })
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
    await snap('dispatch-dark')
    await button('Switch to light theme').click()
    await page.reload()
    await page.locator('tbody').waitFor()
    await snap('dispatch')
    await page.getByRole('link', { name: 'Notebook' }).press('Enter')
    await button('Add workspace').waitFor()
    assert.deepEqual(errors, [])
    console.log(width, 'passed')
    await page.close()
  }
} finally {
  await browser?.close()
  await server.close()
}
