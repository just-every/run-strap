import assert from 'node:assert/strict'
import { readFile, mkdir } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { chromium } from '@playwright/test'

async function deskContext(browser, h, width, cookie) {
  const context = await browser.newContext({ viewport: { width, height: 1000 } })
  await context.route(h.origin + '/**', async route => {
    const path = new URL(route.request().url()).pathname
    if (!path.includes('..') && /\.(css|svg|woff2|png|ico)$/.test(path)) return route.fulfill({ body: await readFile(join(process.cwd(), 'public', path)), contentType: { '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.ico': 'image/x-icon' }[extname(path)] })
    return route.continue()
  })
  const at = cookie.indexOf('=')
  await context.addCookies([{ name: cookie.slice(0, at), value: cookie.slice(at + 1), url: h.origin }])
  return context
}

// SCHED-010 screens at 1440 and 390: the desk roster with a chosen-pack phone
// booking, a desk drop-in, a settled unpaid walk-in and an override, and the desk form.
export async function deskBrowser(h, entry) {
  const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] })
  await mkdir(process.env.STRAP_PROOF_DIR, { recursive: true })
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(entry.start))
  try {
    for (const width of [1440, 390]) {
      const context = await deskContext(browser,h,width,h.owner)
      const page = await context.newPage()
      await page.goto(h.origin + `/app?day=${day}&class=${entry.id}#roster`)
      assert.ok(await page.getByText(/Override: Regular; fits at the back/).first().isVisible())
      assert.ok(await page.getByText('Pays with').first().isVisible())
      await page.locator('#roster').screenshot({ path: join(process.env.STRAP_PROOF_DIR, `SCHED-010-desk-${width}.png`) })
      await context.close()
    }
  } finally { await browser.close() }
}

export async function deskCartBrowser(h, cookie, flow, buyer, socks, mat, drawer, reference) {
  const browser = await chromium.launch({ headless: true })
  const proof = process.env.STRAP_RESERVATIONS_PROOF_DIR
  await mkdir(proof,{recursive:true})
  try {
    for (const width of [1440,390]) {
      const context = await deskContext(browser,h,width,cookie), page = await context.newPage()
      await page.goto(h.origin + '/app/retail#desk-cart')
      const cart = page.locator('#desk-cart')
      await cart.getByLabel('Class',{exact:true}).selectOption(flow.id)
      await cart.getByRole('button',{name:'Choose class'}).click()
      await cart.getByLabel('Member or walk-in profile').selectOption(buyer.id)
      await cart.locator(`input[name="qty_${socks.id}"]`).fill('2')
      await cart.locator(`input[name="qty_${mat.id}"]`).fill('1')
      await cart.getByLabel('Payment method').selectOption('cash')
      await cart.getByLabel('Drawer session').selectOption(drawer.id)
      await cart.getByLabel('Payment reference').fill(reference)
      await cart.getByRole('button',{name:'Review cart'}).click()
      await page.getByRole('heading',{name:'Review front-desk cart'}).waitFor()
      assert.ok(await cart.getByText('$94.00',{exact:true}).isVisible())
      assert.ok(await cart.getByRole('button',{name:'Record sale and issue receipt'}).isVisible())
      const bounds = await cart.boundingBox()
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width)
      await cart.screenshot({path:join(proof,`SALE-002-cart-review-${width}.png`)})
      if (width === 390) {
        const fields = await cart.locator('form').evaluate(form => Object.fromEntries(new FormData(form)))
        const checkout = page.waitForResponse(r => r.request().method() === 'POST' && r.url().includes('name=retail.cart.checkout'))
        await cart.getByRole('button',{name:'Record sale and issue receipt'}).click()
        const response = await checkout
        const receiptPath = response.headers().location
        assert.equal(response.status(),303)
        await page.waitForURL(h.origin + receiptPath)
        const receipt = page.locator('[data-desk-cart-receipt]')
        await receipt.getByText('Cash received',{exact:false}).waitFor()
        for (const item of ['Drop-in · Mat Flow','Grip socks · Sea glass','Studio mat · Plum','$94.00']) {
          assert.ok(await receipt.getByText(item,{exact:true}).isVisible())
        }
        await receipt.screenshot({path:join(proof,'SALE-002-cart-receipt-390.png')})
        return {fields,receiptPath}
      }
      await context.close()
    }
  } finally { await browser.close() }
}
