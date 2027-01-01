import { chromium } from 'playwright-core'
import { preview } from 'vite'
import { mkdir } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'

const cli = spawnSync(process.execPath, ['src/cli.ts', 'diff', 'examples/v1.json', 'examples/v2.json',
  'examples/calls.json', '--json'], { encoding: 'utf8' })
assert.equal(cli.status, 1)
const expected = JSON.parse(cli.stdout)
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
    await button('Switch to light theme').click()
    assert.deepEqual(errors, [])
    console.log(width, 'passed')
    await page.close()
  }
} finally {
  await browser?.close()
  await server.close()
}
