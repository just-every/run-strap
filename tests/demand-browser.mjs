import assert from 'node:assert/strict'
import { readFile, mkdir } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { chromium } from '@playwright/test'

export async function demandBrowser(h,{draft,stage,stale=false,recipients=[]}) {
  const browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']})
  await mkdir(process.env.STRAP_PROOF_DIR,{recursive:true})
  try {
    for(const width of [1440,390]) {
      const context=await browser.newContext({viewport:{width,height:1000}})
      await context.route(h.origin+'/**',async route=>{
        const path=new URL(route.request().url()).pathname
        if(!path.includes('..')&&/\.(css|svg|woff2|png|ico)$/.test(path)) return route.fulfill({body:await readFile(join(process.cwd(),'public',path)),contentType:{'.css':'text/css','.svg':'image/svg+xml','.woff2':'font/woff2','.png':'image/png','.ico':'image/x-icon'}[extname(path)]})
        return route.continue()
      })
      const signIn=async cookie=>{
        const index=cookie.indexOf('=')
        await context.addCookies([{name:cookie.slice(0,index),value:cookie.slice(index+1),url:h.origin}])
      }
      await signIn(h.owner)
      const page=await context.newPage()
      await page.goto(h.origin+'/app/classes')
      await page.getByRole('heading',{name:'Classes',exact:true}).waitFor()
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'classes screen fits viewport')
      if(draft) {
        const card=page.locator('#draft-'+draft.id)
        await card.scrollIntoViewIfNeeded()
        await card.getByText('Demand recommendation: '+draft.recommendation.action,{exact:true}).waitFor()
        assert.equal(await card.getByRole('button',{name:'Approve this exact recommendation',exact:true}).count(),stale?0:1)
        if(stale) await card.getByRole('alert').getByText(/Source facts changed/).waitFor()
        else await card.getByLabel('Member notification',{exact:true}).selectOption(draft.recommendation.notification)
        if(draft.impact.bookings || recipients.length) {
          await card.getByText('Review member notices',{exact:true}).click()
          for(const c of draft.impact.classes) for(const b of c.bookings) await card.locator(`[data-notice-booking-id="${b.bookingId}"]`).getByText(b.body,{exact:true}).waitFor()
          if(recipients.length) {
            await card.getByText(draft.impact.waitlistNotice.body,{exact:true}).waitFor()
            assert.deepEqual((await card.getByRole('listitem').allTextContents()).sort(),recipients.map(p=>p.name).sort())
          }
        }
        await card.screenshot({path:join(process.env.STRAP_PROOF_DIR,`SUCCESS-006-${stage}-${width}.png`)})
        if(stage==='additional' && width===390) {
          await card.getByRole('button',{name:'Approve this exact recommendation',exact:true}).click()
          await page.waitForURL(h.origin+'/app/classes')
          assert.equal(await page.locator('#draft-'+draft.id).count(),0)
          await page.locator('.panel').filter({has:page.getByRole('heading',{name:'Upcoming classes',exact:true})}).getByText('Extra Mat',{exact:true}).waitFor()
          await context.clearCookies()
          await signIn(recipients[0].cookie)
          await page.goto(h.origin+'/app')
          const notice=page.getByRole('status').filter({hasText:draft.impact.waitlistNotice.subject})
          await notice.getByText(draft.impact.waitlistNotice.body,{exact:true}).waitFor()
          const target='class-'+draft.classes[0].id
          await notice.getByRole('link',{name:'Book the added class'}).click()
          await page.waitForURL(h.origin+'/app#'+target)
          const book=page.locator('#'+target).getByRole('button',{name:'Book',exact:true})
          await book.waitFor()
          assert.equal(await book.isEnabled(),true)
        }
      } else {
        await page.getByRole('heading',{name:'Upcoming classes',exact:true}).waitFor()
        await page.screenshot({path:join(process.env.STRAP_PROOF_DIR,`SUCCESS-006-${stage}-${width}.png`),fullPage:false})
      }
      await context.close()
    }
  } finally {await browser.close()}
}
