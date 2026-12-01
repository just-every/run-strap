import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { chromium, expect } from '@playwright/test'
import { rightsSeed } from './staff-rights-cases.mjs'

const commandPath = '/api/strap/command'
const pendingText = 'Pending · Waiting for server confirmation'
const types = { '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.ico': 'image/x-icon', '.js': 'text/javascript' }

export async function offlineCheckinBrowser(h) {
  const { coach, ana, ben, desk, open, grant, publish } = await rightsSeed(h)
  const good = await h.cmd('booking.book', { classId: open.id }, ana.cookie)
  const cancelled = await h.cmd('booking.book', { classId: open.id }, ben.cookie)
  const terms = (await h.state(ben.cookie)).bookings.find(b => b.id === cancelled.id).cancelEffect.key
  const browser = await chromium.launch({ args: ['--use-mock-keychain', '--password-store=basic'] })
  async function session(cookie) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    const split = cookie.indexOf('=')
    await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: h.origin }])
    // The worker harness serves the production app routes. Static files come from public/.
    await context.route(h.origin + '/**', async route => {
      const path = new URL(route.request().url()).pathname
      const type = types[extname(path)]
      if (!path.includes('..') && type) return route.fulfill({ body: await readFile(join('public', path)), contentType: type })
      return route.continue()
    })
    return context
  }
  try {
    const rosterSession = await session(coach.cookie)
    const memberSession = await session(ben.cookie)
    const page = await rosterSession.newPage()
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(open.start))
    await page.goto(`${h.origin}/app?day=${day}&class=${open.id}#roster`)
    assert.equal(await page.evaluate(() => innerWidth), 390)
    const anaRow = page.locator('#roster').getByRole('row').filter({ hasText: 'Ana' })
    const benRow = page.locator('#roster').getByRole('row').filter({ hasText: 'Ben' })
    const requests = []
    await page.route('**' + commandPath, async route => {
      const request = route.request().postDataJSON()
      requests.push(request)
      if (requests.length === 1) {
        // The server commits but the first confirmation never reaches the phone.
        const committed = await route.fetch()
        assert.equal(committed.status(), 200)
        return route.abort('failed')
      }
      return route.continue()
    })
    await rosterSession.setOffline(true)
    for (const row of [anaRow, benRow]) {
      await row.getByRole('button', { name: 'Check in', exact: true }).click()
      await expect(row.getByRole('status')).toHaveText(pendingText)
      await expect(row.getByText('Checked in', { exact: true })).toHaveCount(0)
    }
    assert.equal(requests.length, 0)
    assert.equal((await h.state()).bookings.find(b => b.id === good.id).checkedInAt, undefined)
    const cancel = await memberSession.request.post(h.origin + commandPath, {
      headers: { origin: h.origin }, data: { name: 'booking.cancel', input: { id: cancelled.id, terms } },
    })
    assert.equal(cancel.status(), 200)
    await rosterSession.setOffline(false)
    await expect.poll(() => requests.length).toBeGreaterThan(0)
    await expect(anaRow.getByRole('status')).toHaveText(pendingText)
    await expect(anaRow.getByRole('status')).toHaveText('Checked in', { timeout: 15_000 })
    await expect(benRow.getByRole('status')).toHaveText('Conflict · The booking is no longer confirmed.')
    await expect(page.locator('[data-checked-in-count]')).toHaveText('1')
    assert.equal(requests.length, 3)
    assert.deepEqual(requests[0], requests[1], 'the retry uses the same staff request')
    assert.equal(requests[2].input.id, cancelled.id)
    const saved = await h.state()
    assert.equal(saved.bookings.find(b => b.id === good.id).attendance, 'attended')
    assert.equal(saved.bookings.find(b => b.id === cancelled.id).status, 'cancelled')
    assert.equal(saved.bookings.find(b => b.id === cancelled.id).checkedInAt, undefined)
    assert.deepEqual(saved.packCreditEvents.filter(e => e.bookingId === good.id).map(e => e.type), ['reserve', 'consume'])
    assert.deepEqual(saved.packCreditEvents.filter(e => e.bookingId === cancelled.id).map(e => e.type), ['reserve', 'restore'])
    assert.deepEqual(saved.staffActions.filter(a => a.command === 'attendance.checkin').map(a => a.after.id), [good.id])
    assert.equal((await h.send(commandPath, requests[0], h.owner)).value.error, 'checkin_actor_changed')

    const deskClass = await publish('Desk check-in class', 52)
    const deskBooking = await h.cmd('booking.book', { classId: deskClass.id }, ana.cookie)
    await grant(desk, 'front-desk', ['member-record', 'booking', 'check-in'])
    await h.enroll(desk.cookie)
    const deskSession = await session(desk.cookie)
    const deskPage = await deskSession.newPage()
    await deskPage.goto(`${h.origin}/app/people?person=${ana.id}`)
    assert.equal(await deskPage.evaluate(() => innerWidth), 390)
    const deskRow = deskPage.locator(`[data-staff-booking="${deskBooking.id}"]`)
    const deskButton = deskRow.getByRole('button', { name: 'Check in member' })
    const deskStatus = deskRow.getByRole('status')
    await deskRow.locator('summary').click()
    await deskSession.setOffline(true)
    await deskButton.click()
    await deskRow.locator('summary').click()
    await expect(deskStatus).toBeVisible()
    await expect(deskStatus).toHaveText(pendingText)

    const deskTerms = (await h.state(ana.cookie)).bookings.find(b => b.id === deskBooking.id).cancelEffect.key
    await h.cmd('booking.cancel', { id: deskBooking.id, terms: deskTerms }, ana.cookie)
    await h.cmd('booking.restore', { id: deskBooking.id, reason: 'Member confirmed the seat again' })
    await deskSession.setOffline(false)
    await expect(deskStatus).toHaveText('Conflict · The booking changed. Review the current roster.')
    assert.equal((await h.state()).bookings.find(b => b.id === deskBooking.id).checkedInAt, undefined)

    await deskPage.reload()
    await deskRow.locator('summary').click()
    await deskSession.setOffline(true)
    await deskButton.click()
    await expect(deskStatus).toHaveText(pendingText)
    await grant(desk, 'front-desk', ['member-record', 'booking'])
    await deskSession.setOffline(false)
    await expect(deskStatus).toHaveText('Conflict · Your account no longer has access to this check-in.')
    const after = await h.state()
    assert.equal(after.bookings.find(b => b.id === deskBooking.id).checkedInAt, undefined)
    assert.deepEqual(after.packCreditEvents.filter(e => e.bookingId === deskBooking.id).map(e => e.type), ['reserve', 'restore', 'reserve'])
    assert.equal(after.staffActions.filter(a => a.command === 'attendance.checkin').length, 1)

    await grant(desk, 'front-desk', ['member-record', 'check-in'], [ana.id])
    const restoredRequest = deskPage.waitForRequest(request => new URL(request.url()).pathname === commandPath)
    await deskPage.reload()
    await deskRow.locator('summary').click()
    await deskRow.getByLabel('Request channel').selectOption('phone')
    await deskSession.setOffline(true)
    await deskButton.click()
    await expect(deskStatus).toHaveText(pendingText)
    await deskSession.setOffline(false)
    await expect(deskStatus).toHaveText('Checked in')
    const sent = (await restoredRequest).postDataJSON()
    const confirmed = await h.state()
    const deskAudit = confirmed.staffActions.filter(a => a.command === 'attendance.checkin' && a.personId === ana.id && a.after.id === deskBooking.id)
    assert.equal(deskAudit.length, 1)
    assert.deepEqual([deskAudit[0].actorRole, deskAudit[0].right, deskAudit[0].channel], ['front-desk', 'check-in', 'phone'])
    assert.equal(deskAudit[0].before.checkedInAt, undefined)
    assert.ok(deskAudit[0].after.checkedInAt)
    assert.deepEqual(confirmed.packCreditEvents.filter(e => e.bookingId === deskBooking.id).map(e => e.type), ['reserve', 'restore', 'reserve', 'consume'])
    await grant(desk, 'front-desk', ['member-record', 'booking'])
    assert.equal((await h.send(commandPath, sent, desk.cookie)).status, 403, 'a revoked desk right cannot read the saved receipt')
  } finally {
    await browser.close()
  }
}
