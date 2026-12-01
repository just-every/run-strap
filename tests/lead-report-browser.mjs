import assert from 'node:assert/strict'
import { mkdir,readFile } from 'node:fs/promises'
import { join,extname } from 'node:path'
import { chromium } from '@playwright/test'

async function reportViews(h,owner,check) {
  const browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']})
  await mkdir(process.env.STRAP_PROOF_DIR,{recursive:true})
  try {for(const width of [1440,390]) {
    const context=await browser.newContext({viewport:{width,height:1000}})
    await context.route(h.origin+'/**',async route=>{
      const path=new URL(route.request().url()).pathname
      if(!path.includes('..')&&/\.(css|svg|woff2|png|ico)$/.test(path)) return route.fulfill({body:await readFile(join(process.cwd(),'public',path)),contentType:{'.css':'text/css','.svg':'image/svg+xml','.woff2':'font/woff2','.png':'image/png','.ico':'image/x-icon'}[extname(path)]})
      return route.continue()
    })
    const split=owner.indexOf('=');await context.addCookies([{name:owner.slice(0,split),value:owner.slice(split+1),url:h.origin}])
    const page=await context.newPage()
    const funnel=page.locator('#lead-funnel')
    const shot=async state=>{
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
      assert.equal(await funnel.locator('table').evaluateAll(tables=>tables.every(table=>table.getBoundingClientRect().right<=table.closest('section').getBoundingClientRect().right)),true,'RPT-005: report tables stay inside their panel')
      await page.screenshot({path:join(process.env.STRAP_PROOF_DIR,`RPT-005-${state}-${width}.png`),fullPage:true})
    }
    await page.goto(h.origin+'/app/leads')
    await check({page,funnel,shot,width})
    await context.close()
  }}finally{await browser.close()}
}

export async function leadReportBrowser(h,{ana,unknown,ownerId}) {
  await reportViews(h,h.owner,async({page,funnel,shot,width})=>{
    await funnel.getByText('Unknown source',{exact:true}).first().waitFor()
    await shot('sources')
    await page.getByLabel('Acquisition source',{exact:true}).fill('Community event')
    await page.getByRole('button',{name:'Filter funnel',exact:true}).click()
    assert.equal(await page.locator('[data-funnel-member]').count(),1)
    const row=page.locator(`[data-funnel-member="${ana.id}"]`)
    await row.getByText('2 attended · repeat attendance',{exact:true}).waitFor()
    await shot('filtered')
    await row.getByRole('link',{name:'Visit 1',exact:true}).click()
    await page.locator('#roster').waitFor()
    assert.ok((await page.locator('#roster').innerText()).includes(ana.name))
    await page.goBack()
    await row.getByRole('link',{name:'Inquiry 1',exact:true}).click()
    await page.locator('#lead').waitFor()
    assert.ok((await page.locator('#lead').innerText()).includes('EXTERNAL-PRIYA'))
    await shot('source-history')
    await page.getByLabel('Acquisition source',{exact:true}).fill('No such source')
    await page.getByRole('button',{name:'Filter funnel',exact:true}).click()
    assert.equal(await page.locator('[data-funnel-member]').count(),0)
    await shot('empty')
    const add=page.locator('form[action*="name=lead.create"]')
    await add.getByLabel('Person',{exact:true}).selectOption(unknown.personId)
    await add.getByLabel('Assigned owner',{exact:true}).selectOption(ownerId)
    await add.getByLabel('Next action',{exact:true}).fill('Call about weekday mat classes '+width)
    await add.getByLabel('Due at (UTC)',{exact:true}).fill(new Date(Date.now()+86400000).toISOString().slice(0,16))
    await add.getByLabel('Inquiry source (optional)',{exact:true}).fill('Studio open day '+width)
    await shot('capture-source')
    await add.getByRole('button',{name:'Add inquiry',exact:true}).click()
    const added=(await h.state()).pipeline.leads.find(l=>l.source==='Studio open day '+width)
    assert.ok(added)
    await page.locator(`[data-lead-id="${added.id}"] a`).click()
    await page.locator('#lead').getByText('Inquiry source: Studio open day '+width,{exact:true}).waitFor()
    await shot('saved-source')
  })
}

export async function introConversionBrowser(h,owner,report,unallocatedId) {
  await reportViews(h,owner,async({page,funnel,shot,width})=>{
    await page.getByRole('link',{name:'View conversion funnel',exact:true}).click()
    await funnel.getByText('One day of Mat',{exact:true}).first().waitFor()
    await shot('intro-conversions')
    await page.getByLabel('Acquisition source',{exact:true}).fill('Website')
    await page.getByRole('button',{name:'Filter funnel',exact:true}).click()
    assert.equal(new URL(page.url()).hash,'#lead-funnel')
    const source=report.sources.find(row=>row.source==='Website')
    const dollars=cents=>'$'+(cents/100).toFixed(2)
    const summary=funnel.locator('tbody tr').first()
    const amounts=await summary.getByRole('cell').filter({hasText:' billed'}).innerText()
    assert.ok(amounts.includes(dollars(source.billedCents)+' billed'))
    assert.ok(amounts.includes(dollars(source.collectedCents)+' collected'))
    const row=funnel.locator('[data-funnel-member]')
    assert.equal(await row.count(),1)
    const sale=report.rows.find(row=>row.source==='Website').introSales[0]
    await row.getByRole('link',{name:'One day of Mat',exact:true}).click()
    await page.locator('#intro-sale-'+sale.id).getByText('One day of Mat',{exact:false}).waitFor()
    await page.goBack()
    await row.getByRole('link',{name:'Confirmed membership offer',exact:true}).click()
    await page.locator('#nurture-'+sale.conversions[0].id).getByText('30 days of Mat',{exact:false}).waitFor()
    await page.goBack()
    await row.getByRole('link',{name:'$60.00 allocated receipt',exact:true}).click()
    assert.match(await page.getByLabel('Retained source record',{exact:true}).inputValue(),/MAT-ALLOCATED/)

    if(width===390) {
      await page.goto(h.origin+sale.url)
      await page.getByText('Allocate an actual external receipt',{exact:true}).click()
      const allocation=page.locator('#receipt-allocation')
      await allocation.getByLabel('Paid plan',{exact:true}).selectOption(sale.packId)
      await allocation.getByLabel('Existing receipt',{exact:true}).selectOption(unallocatedId)
      await allocation.getByLabel('Original pack charge',{exact:true}).selectOption(sale.ledger.chargeId)
      await allocation.getByLabel('Receipt amount allocated',{exact:true}).fill('10.00')
      await allocation.getByLabel('Allocation reference',{exact:true}).fill('MAT-INTRO-ALLOCATION')
      await allocation.getByRole('button',{name:'Record receipt allocation',exact:true}).click()
      await page.goto(h.origin+'/app/leads?funnelSource=Website#lead-funnel')
      await row.getByRole('link',{name:'$10.00 allocated receipt',exact:true}).waitFor()
      const updated=await h.send('/api/strap/reports/leads?funnelSource=Website',undefined,owner)
      assert.equal(updated.status,200)
      assert.equal(updated.value.totals.collectedCents,source.collectedCents+1000)
      assert.match(await summary.getByRole('cell').filter({hasText:' billed'}).innerText(),/\$70\.00 collected/)
    }
  })
}
