import assert from 'node:assert/strict'
import { mkdir,readFile } from 'node:fs/promises'
import { join,extname } from 'node:path'
import { chromium } from '@playwright/test'
import { existsSync } from 'node:fs'
const launchOptions={headless:true,...(existsSync('/usr/bin/chromium')?{executablePath:'/usr/bin/chromium'}:{}),args:['--no-sandbox','--use-mock-keychain','--password-store=basic']}

export async function inquiryCaptureBrowser(h,deskCookie) {
  const browser=await chromium.launch(launchOptions)
  await mkdir(process.env.STRAP_PROOF_DIR,{recursive:true})
  try {
    const context=await browser.newContext({viewport:{width:390,height:1000}})
    await context.route(h.origin+'/**',async route=>{
      const path=new URL(route.request().url()).pathname
      const types={'.css':'text/css','.svg':'image/svg+xml','.woff2':'font/woff2','.png':'image/png','.ico':'image/x-icon'}
      if(!path.includes('..')&&types[extname(path)]) return route.fulfill({body:await readFile(join(process.cwd(),'public',path)),contentType:types[extname(path)]})
      return route.continue()
    })
    const page=await context.newPage()
    const email=`${'a'.repeat(64)}@${'b'.repeat(63)}.studio.example`
    const fill=async(form,interest,permission)=>{
      await form.getByLabel('Full name').fill('Alex Rivera')
      await form.getByLabel('Email',{exact:true}).fill(email)
      await form.getByLabel('Which classes are you interested in?').fill(interest)
      await form.locator('select[name="contactAllowed"]').selectOption(permission)
    }
    const signIn=async cookie=>{
      const split=cookie.indexOf('=')
      await context.addCookies([{name:cookie.slice(0,split),value:cookie.slice(split+1),url:h.origin}])
    }
    const shot=async name=>{
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,`${name} fits at 390 pixels`)
      await page.screenshot({path:join(process.env.STRAP_PROOF_DIR,`LEAD-001-${name}-390.png`),fullPage:true})
    }

    await page.goto(h.origin+'/inquiry')
    await fill(page.locator('form[action="/inquiry"]'),`Weekend mat classes ${'x'.repeat(140)}`,'true')
    await shot('website')
    await page.getByRole('button',{name:'Send inquiry'}).click()
    await page.getByRole('heading',{name:'Inquiry received'}).waitFor()
    await signIn(deskCookie)
    await page.goto(h.origin+'/app/people')
    const desk=page.locator('form[action*="name=lead.capture.desk"]')
    await fill(desk,'Reformer basics','false')
    await shot('desk')
    await desk.getByRole('button',{name:'Save desk inquiry'}).click()
    await page.getByText('Desk inquiry recorded for owner review.').waitFor()
    await signIn(h.owner)
    await page.goto(h.origin+'/app/leads')
    await page.getByText(email,{exact:true}).waitFor()
    await shot('review')
    await page.getByRole('button',{name:'Approve inquiry and link member profile'}).click()
    await page.getByRole('heading',{name:'Inquiry history'}).waitFor()
    await shot('reviewed-lead')
    await page.getByRole('link',{name:'Open member profile'}).click()
    await page.getByText('Unified member history',{exact:true}).click()
    await page.getByText(/Website inquiry · Weekend mat classes .* · Email permission given/).waitFor()
    await page.getByText(/Front desk inquiry · Reformer basics · Email permission declined/).waitFor()
    await shot('member-profile')
  } finally { await browser.close() }
}

export async function leadsBrowser(h,{ana,ownerId,lead}) {
  const browser=await chromium.launch(launchOptions)
  await mkdir(process.env.STRAP_PROOF_DIR,{recursive:true})
  try {for(const width of [1440,390]) {
    const context=await browser.newContext({viewport:{width,height:1000}})
    await context.route(h.origin+'/**',async route=>{
      const path=new URL(route.request().url()).pathname
      if(!path.includes('..')&&/\.(css|svg|woff2|png|ico)$/.test(path)) return route.fulfill({body:await readFile(join(process.cwd(),'public',path)),contentType:{'.css':'text/css','.svg':'image/svg+xml','.woff2':'font/woff2','.png':'image/png','.ico':'image/x-icon'}[extname(path)]})
      return route.continue()
    })
    const split=h.owner.indexOf('=');await context.addCookies([{name:h.owner.slice(0,split),value:h.owner.slice(split+1),url:h.origin}])
    const page=await context.newPage()
    const shot=async state=>{assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.screenshot({path:join(process.env.STRAP_PROOF_DIR,`LEAD-002-${state}-${width}.png`),fullPage:true})}
    await page.goto(h.origin+'/app/leads')
    await page.getByRole('heading',{name:'Lead follow-up',exact:true}).waitFor();await shot('queue')
    const add=page.locator('form[action*="name=lead.create"]')
    await add.getByLabel('Person',{exact:true}).selectOption(ana.id)
    await add.getByLabel('Assigned owner',{exact:true}).selectOption(ownerId)
    await add.getByLabel('Next action',{exact:true}).fill('Call about a morning intro '+width)
    await add.getByLabel('Due at (UTC)',{exact:true}).fill(new Date(Date.now()-3600000).toISOString().slice(0,16))
    await add.getByLabel('Inquiry note',{exact:true}).fill('Ana asked for a call after trying an evening class.')
    await add.getByRole('button',{name:'Add inquiry',exact:true}).click()
    await page.getByRole('heading',{name:'Staff queue',exact:true}).waitFor()
    let added=(await h.state()).pipeline.leads.find(l=>l.nextAction==='Call about a morning intro '+width)
    assert.ok(added.overdue);await shot('inquiry-overdue')
    await page.locator(`[data-lead-id="${added.id}"] a`).click()
    const update=page.locator('form[action*="name=lead.update"]')
    await update.getByLabel('Next action',{exact:true}).fill('Confirm Ana’s intro time by phone')
    await update.getByLabel('Due at (UTC)',{exact:true}).fill(new Date(Date.now()+86400000).toISOString().slice(0,16))
    await update.getByLabel('Change note',{exact:true}).fill('Owner agreed to call tomorrow.')
    await update.getByRole('button',{name:'Save follow-up',exact:true}).click()
    added=(await h.state()).pipeline.leads.find(l=>l.id===added.id);assert.equal(added.overdue,false);assert.equal(added.nextAction,'Confirm Ana’s intro time by phone')
    await shot('assigned-next-action')
    const note=page.locator('form[action*="name=lead.note"]')
    await note.getByLabel('Conversation note',{exact:true}).fill('Recorded an actual callback; Ana will come for a first visit.')
    await note.getByRole('button',{name:'Record conversation',exact:true}).click()
    assert.ok((await h.state()).pipeline.events.some(e=>e.leadId===added.id&&e.note?.includes('actual callback')))
    await shot('conversation')
    await page.goto(h.origin+'/app/leads?lead='+encodeURIComponent(lead.id))
    await page.getByRole('heading',{name:'Stage report',exact:true}).waitFor();await shot('membership-history')
    await page.goto(h.origin+'/app/leads?stage=membership')
    assert.equal(await page.locator('[data-lead-id]').count(),1);await shot('stage-filter')
    await context.close()
  }} finally {await browser.close()}
}

export async function recoveryBrowser(h,{ana,task}) {
  const browser=await chromium.launch(launchOptions)
  await mkdir(process.env.STRAP_PROOF_DIR,{recursive:true})
  try {for(const width of [1440,390]) {
    const context=await browser.newContext({viewport:{width,height:1000}})
    await context.route(h.origin+'/**',async route=>{
      const path=new URL(route.request().url()).pathname
      if(!path.includes('..')&&/\.(css|svg|woff2|png|ico)$/.test(path))return route.fulfill({body:await readFile(join(process.cwd(),'public',path)),contentType:{'.css':'text/css','.svg':'image/svg+xml','.woff2':'font/woff2','.png':'image/png','.ico':'image/x-icon'}[extname(path)]})
      return route.continue()
    })
    const split=h.owner.indexOf('=');await context.addCookies([{name:h.owner.slice(0,split),value:h.owner.slice(split+1),url:h.origin}])
    const page=await context.newPage();await page.goto(h.origin+'/app/leads')
    await page.getByRole('heading',{name:'Missed routine recovery',exact:true}).waitFor()
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    const article=page.locator(`[data-recovery-task="${task.id}"]`)
    await article.getByText('Booking evidence and alternatives',{exact:true}).click()
    assert.ok(await article.getByText(ana.name+' · open',{exact:true}).isVisible())
    assert.ok(await article.getByText('class_cancelled_or_holiday',{exact:false}).isVisible())
    // Audit the touched screen: every visible interactive control has visible
    // words. There are no icon-only controls requiring a delayed tooltip.
    assert.deepEqual(await page.locator('button,a,summary').evaluateAll(nodes=>nodes.filter(n=>n.checkVisibility() && n.getBoundingClientRect().width && n.getBoundingClientRect().height && !n.innerText.trim()).map(n=>n.outerHTML)),[])
    await page.screenshot({path:join(process.env.STRAP_PROOF_DIR,`LEAD-004-evidence-${width}.png`),fullPage:true})
    const refresh=page.locator('form[action*="name=lead.recovery.process"]')
    await refresh.getByRole('button',{name:'Refresh recovery tasks',exact:true}).click()
    assert.equal((await h.state()).pipeline.recoveryTasks.length,1)
    await context.close()
  }}finally{await browser.close()}
}

export async function emptyPlacesBrowser(h,{member,preview,offer,acceptAt390=false}) {
  const browser=await chromium.launch(launchOptions)
  await mkdir(process.env.STRAP_PROOF_DIR,{recursive:true})
  try {for(const width of [1440,390])for(const [who,cookie,url] of [['owner',h.owner,'/app/leads'],['member',member.cookie,'/app/offers']]) {
    const context=await browser.newContext({viewport:{width,height:1000}})
    await context.route(h.origin+'/**',async route=>{
      const path=new URL(route.request().url()).pathname
      if(!path.includes('..')&&/\.(css|svg|woff2|png|ico)$/.test(path))return route.fulfill({body:await readFile(join(process.cwd(),'public',path)),contentType:{'.css':'text/css','.svg':'image/svg+xml','.woff2':'font/woff2','.png':'image/png','.ico':'image/x-icon'}[extname(path)]})
      return route.continue()
    })
    const split=cookie.indexOf('=');await context.addCookies([{name:cookie.slice(0,split),value:cookie.slice(split+1),url:h.origin}])
    const page=await context.newPage();await page.goto(h.origin+url)
    await page.getByRole('heading',{name:'Empty-place offers',exact:true}).waitFor()
    if(who==='owner')await page.locator(`[data-empty-campaign="${preview.id}"] summary`).click()
    else assert.equal(await page.locator('[data-empty-offer]').count(),1)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    assert.deepEqual(await page.locator('button,a,summary').evaluateAll(nodes=>nodes.filter(n=>n.checkVisibility() && n.getBoundingClientRect().width && n.getBoundingClientRect().height && !n.innerText.trim()).map(n=>n.outerHTML)),[])
    if(acceptAt390 && who==='owner' && width===390) {
      const accept=page.locator(`[data-empty-offer="${offer.id}"] form[action*="name=lead.empty.accept"]`);await accept.getByLabel('Member request channel').selectOption('phone');await accept.getByRole('button',{name:'Accept class offer',exact:true}).click();
      assert.equal((await h.state()).emptyPlaces.offers.find(o=>o.id===offer.id).status,'accepted');
    }
    await page.screenshot({path:join(process.env.STRAP_PROOF_DIR,`LEAD-007-${acceptAt390?'staff-action-':''}${who}-${width}.png`),fullPage:true})
    await context.close()
  }}finally{await browser.close()}
}

export async function nurtureBrowser(h,{member,offer,staffOffer}) {
  const browser=await chromium.launch(launchOptions)
  await mkdir(process.env.STRAP_PROOF_DIR,{recursive:true})
  try {for(const width of [1440,390])for(const [who,cookie,url] of [['owner',h.owner,'/app/leads'],['member',member.cookie,'/app/offers']]) {
    const context=await browser.newContext({viewport:{width,height:1000}})
    await context.route(h.origin+'/**',async route=>{const path=new URL(route.request().url()).pathname;if(!path.includes('..')&&/\.(css|svg|woff2|png|ico)$/.test(path))return route.fulfill({body:await readFile(join(process.cwd(),'public',path)),contentType:{'.css':'text/css','.svg':'image/svg+xml','.woff2':'font/woff2','.png':'image/png','.ico':'image/x-icon'}[extname(path)]});return route.continue()})
    const split=cookie.indexOf('=');await context.addCookies([{name:cookie.slice(0,split),value:cookie.slice(split+1),url:h.origin}])
    const page=await context.newPage();await page.goto(h.origin+url)
    await page.getByRole('heading',{name:'Intro welcome and next steps',exact:true}).waitFor()
    const card=page.locator(`[data-nurture-offer="${offer.id}"]`);await card.scrollIntoViewIfNeeded()
    assert.ok(await card.getByRole('button',{name:'Accept exact finite membership',exact:true}).isVisible())
    if(who==='member')assert.equal(await page.locator('[data-nurture-offer]').count(),1)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    assert.deepEqual(await page.locator('button,a,summary').evaluateAll(nodes=>nodes.filter(n=>n.checkVisibility() && n.getBoundingClientRect().width && n.getBoundingClientRect().height && !n.innerText.trim()).map(n=>n.outerHTML)),[])
    if(who==='owner' && width===390 && staffOffer) {
      const accept=page.locator(`[data-nurture-offer="${staffOffer.id}"] form`);await accept.getByLabel('Membership request channel').selectOption('phone');await accept.getByRole('button',{name:'Accept exact finite membership',exact:true}).click();
      const state=await h.state();assert.equal(state.nurture.offers.find(o=>o.id===staffOffer.id).status,'purchased');
      const audits=state.staffActions.filter(a=>a.command==='lead.nurture.purchase'&&a.personId===staffOffer.personId);assert.equal(audits.length,1);assert.equal(audits[0].right,'membership-sale');assert.equal(audits[0].channel,'phone');
    }
    await page.screenshot({path:join(process.env.STRAP_PROOF_DIR,`LEAD-003-${who}-${width}.png`),fullPage:true});await context.close()
  }}finally{await browser.close()}
}

async function offerContext(browser,h,cookie,width) {
  const context=await browser.newContext({viewport:{width,height:1000}})
  await context.route(h.origin+'/**',async route=>{const path=new URL(route.request().url()).pathname;if(!path.includes('..')&&/\.(css|svg|woff2|png|ico)$/.test(path))return route.fulfill({body:await readFile(join(process.cwd(),'public',path)),contentType:{'.css':'text/css','.svg':'image/svg+xml','.woff2':'font/woff2','.png':'image/png','.ico':'image/x-icon'}[extname(path)]});return route.continue()})
  const split=cookie.indexOf('=');await context.addCookies([{name:cookie.slice(0,split),value:cookie.slice(split+1),url:h.origin}]);return context
}
export async function introMonthlyBrowser(h,{member,offer,firstCharge}) {
  const browser=await chromium.launch(launchOptions)
  await mkdir(process.env.STRAP_PROOF_DIR,{recursive:true})
  try {
    for(const width of [1440,390])for(const [who,cookie,path] of [['owner',h.owner,'/app/leads'],['member',member.cookie,'/app/offers']]) {
      const context=await offerContext(browser,h,cookie,width),page=await context.newPage()
      await page.goto(h.origin+path)
      const card=page.locator(`[data-nurture-offer="${offer.id}"]`)
      await card.scrollIntoViewIfNeeded()
      assert.ok(await card.getByText(firstCharge,{exact:false}).first().isVisible())
      assert.ok(await card.getByText('$189.00 on the first of each month',{exact:true}).isVisible())
      assert.ok(await card.getByText('Stop immediately in one step',{exact:false}).isVisible())
      const confirm=card.getByRole('checkbox',{name:'I agree to the prorated charge and monthly studio invoices.'})
      if(who==='member')assert.equal(await confirm.isChecked(),false)
      else assert.ok(await card.getByText('The member can accept these exact terms',{exact:false}).isVisible())
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
      await page.screenshot({path:join(process.env.STRAP_PROOF_DIR,`PLAN-001-intro-monthly-${who}-${width}.png`),fullPage:true})
      await context.close()
    }
  } finally {await browser.close()}
}
export async function referralBrowser(h,{desk,referrer,friend,phone}) {
  const browser=await chromium.launch(launchOptions);let submitted=phone
  await mkdir(process.env.STRAP_PROOF_DIR,{recursive:true})
  try{for(const width of [1440,390]) {
    const context=await offerContext(browser,h,desk.cookie,width),page=await context.newPage();await page.goto(h.origin+'/app/referrals')
    await page.getByRole('heading',{name:'Member referrals',exact:true}).waitFor()
    const form=page.locator('form[action*="name=lead.referral.record"]');await form.getByLabel('Referring member',{exact:true}).selectOption(referrer.id);await form.getByLabel('Friend’s email',{exact:true}).fill(friend.email);await form.getByLabel('Referral request channel').selectOption('phone');await form.getByLabel('Member’s referral request reference').fill(phone.sourceReference)
    if(width===390) {submitted={...phone,requestId:await form.locator('[name=requestId]').inputValue()};await form.getByRole('button',{name:'Record member referral',exact:true}).click();assert.equal((await h.state()).winback.referrals.filter(r=>r.friendEmail===friend.email).length,1)}
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    assert.deepEqual(await page.locator('button,a,summary').evaluateAll(nodes=>nodes.filter(n=>n.checkVisibility() && n.getBoundingClientRect().width && n.getBoundingClientRect().height && !n.innerText.trim()).map(n=>n.outerHTML)),[])
    await page.screenshot({path:join(process.env.STRAP_PROOF_DIR,`LEAD-005-phone-referral-${width}.png`),fullPage:true});await context.close()
  }}finally{await browser.close()}return submitted
}
export async function winbackBrowser(h,{member,offer,preview,staffOffer,result=false}) {
  const browser=await chromium.launch(launchOptions)
  await mkdir(process.env.STRAP_PROOF_DIR,{recursive:true})
  try{for(const width of [1440,390])for(const [who,cookie,url] of [['owner',h.owner,'/app/leads'],['member',member.cookie,'/app/offers']]) {
    const context=await offerContext(browser,h,cookie,width),page=await context.newPage();await page.goto(h.origin+url)
    await page.getByRole('heading',{name:'Win-back memberships',exact:true}).waitFor()
    if(who==='owner')await page.locator(`[data-winback-campaign="${preview.id}"] summary`).click()
    const card=page.locator(`[data-winback-offer="${offer.id}"]`);await card.scrollIntoViewIfNeeded()
    if(!result)assert.ok(await card.getByRole('button',{name:'Accept exact win-back membership',exact:true}).isVisible())
    if(who==='member')assert.equal(await page.locator('[data-winback-offer]').count(),1)
    if(who==='owner'&&width===390&&staffOffer) {
      const accept=page.locator(`[data-winback-offer="${staffOffer.id}"] form`);await accept.getByLabel('Win-back request channel').selectOption('phone');await accept.getByRole('button',{name:'Accept exact win-back membership',exact:true}).click()
      const state=await h.state(),audits=state.staffActions.filter(a=>a.command==='lead.winback.purchase'&&a.personId===staffOffer.personId);assert.equal(audits.length,1);assert.equal(audits[0].right,'membership-sale');assert.equal(audits[0].channel,'phone')
    }
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    assert.deepEqual(await page.locator('button,a,summary').evaluateAll(nodes=>nodes.filter(n=>n.checkVisibility() && n.getBoundingClientRect().width && n.getBoundingClientRect().height && !n.innerText.trim()).map(n=>n.outerHTML)),[])
    await page.screenshot({path:join(process.env.STRAP_PROOF_DIR,`LEAD-005-${result?'results':'offers'}-${who}-${width}.png`),fullPage:true});await context.close()
  }}finally{await browser.close()}
}

export async function leadAuditBrowser(h,{personId}) {
  const browser=await chromium.launch(launchOptions)
  try{for(const width of [1440,390]) {
    const context=await offerContext(browser,h,h.owner,width),page=await context.newPage();await page.goto(h.origin+'/app/people?person='+encodeURIComponent(personId))
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    for(const control of await page.locator('.has-tooltip').all()) {
      if(!await control.isVisible())continue
      const tooltip=control.locator('[role=tooltip]');assert.ok((await tooltip.textContent()).trim().split(/\s+/).length>=2)
      const delay=await tooltip.evaluate(n=>parseFloat(getComputedStyle(n).transitionDelay));assert.ok(delay>=0.2 && delay<=0.5)
      await control.hover();await tooltip.waitFor({state:'visible'});await page.mouse.move(0,0);await tooltip.waitFor({state:'hidden'})
      await control.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');assert.ok(await tooltip.isVisible(),'keyboard focus shows the tooltip without hover delay')
      await page.getByRole('heading',{level:1}).click();await tooltip.waitFor({state:'hidden'})
    }
    assert.deepEqual(await page.locator('button,a,summary').evaluateAll(nodes=>nodes.filter(n=>n.checkVisibility() && n.getBoundingClientRect().width && n.getBoundingClientRect().height && !n.innerText.trim() && !n.classList.contains('has-tooltip')).map(n=>n.outerHTML)),[])
    await page.screenshot({path:join(process.env.STRAP_PROOF_DIR,`LEAD-audit-history-${width}.png`),fullPage:true});await context.close()
  }}finally{await browser.close()}
}

export async function verifyReferralBrowser(h,{referral,friend,input}) {
  const browser=await chromium.launch(launchOptions);let submitted=input
  try{for(const width of [1440,390]) {
    const context=await offerContext(browser,h,h.owner,width),page=await context.newPage();await page.goto(h.origin+'/app/leads')
    const card=page.locator(`[data-referral="${referral.id}"]`),form=card.locator('form');await form.getByLabel('Verification of member referral request').fill(input.sourceReference)
    if(width===390) {submitted={...input,requestId:await form.locator('[name=requestId]').inputValue()};await form.getByRole('button',{name:'Verify recorded referral',exact:true}).click();const recorded=(await h.state()).winback.referrals.find(r=>r.id===referral.id);assert.equal(recorded.referredPersonId,friend.id);assert.ok(recorded.verifiedAt)}
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    await page.screenshot({path:join(process.env.STRAP_PROOF_DIR,`LEAD-005-owner-verify-${width}.png`),fullPage:true});await context.close()
  }}finally{await browser.close()}return submitted
}

export async function successBrowser(h,{ana,proposal,queued}) {
  const browser=await chromium.launch(launchOptions)
  const widths=process.env.STRAP_PROOF_DIR?[1440,390]:[1440]
  if(process.env.STRAP_PROOF_DIR)await mkdir(process.env.STRAP_PROOF_DIR,{recursive:true})
  try {for(const width of widths) {
    const context=await offerContext(browser,h,h.owner,width),page=await context.newPage()
    await page.goto(h.origin+'/app/leads#attendance-review')
    const panel=page.locator('#attendance-review'),card=panel.locator(`[data-success-proposal="${proposal.id}"]`)
    await card.locator('summary').click()
    const task=panel.locator(`[data-success-task="${queued.id}"]`)
    await task.locator('summary').click()
    if(width===1440) {
      assert.ok(await card.getByRole('heading',{name:ana.name+' · proposed',exact:true}).isVisible())
      for(const visit of proposal.visits)assert.ok(await card.locator(`a[href="/app?booking=${encodeURIComponent(visit.bookingId)}"]`).isVisible())
      assert.ok((await card.innerText()).includes(proposal.opportunities[0].classIds[0]))
      assert.ok((await card.innerText()).includes(proposal.memberships[0].packId))
      assert.ok((await card.innerText()).includes(proposal.uncertainty))
      assert.ok(await task.getByRole('heading',{name:ana.name+' · Private review queued',exact:true}).isVisible())
      const before=(await h.state()).version
      await card.getByLabel('Owner review note').fill('Review the available opportunity with current channel permission.')
      await card.getByRole('button',{name:'Confirm private review task',exact:true}).click()
      assert.ok((await page.locator('body').innerText()).includes('success frequency cap'))
      assert.equal((await h.state()).version,before)
      assert.equal((await h.state()).pipeline.successTasks.length,1)
      await page.goto(h.origin+'/app/leads#attendance-review')
      await panel.locator(`[data-success-proposal="${proposal.id}"] summary`).click()
      await panel.locator(`[data-success-task="${queued.id}"] summary`).click()
    }
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    assert.deepEqual(await page.locator('button,a,summary').evaluateAll(nodes=>nodes.filter(n=>n.checkVisibility()&&n.getBoundingClientRect().width&&n.getBoundingClientRect().height&&!n.innerText.trim()).map(n=>n.outerHTML)),[])
    if(process.env.STRAP_PROOF_DIR)await panel.screenshot({path:join(process.env.STRAP_PROOF_DIR,`SUCCESS-001-review-${width}.png`)})
    await page.goto(h.origin+'/app/studio#success-review')
    const settings=page.locator('#success-review')
    if(width===1440) {
      assert.equal(await settings.getByLabel('Review task cap per member per 30 days').inputValue(),'1')
      assert.equal(await settings.getByLabel('Attendance review',{exact:true}).inputValue(),'true')
    }
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    if(process.env.STRAP_PROOF_DIR)await settings.screenshot({path:join(process.env.STRAP_PROOF_DIR,`SUCCESS-001-settings-${width}.png`)})
    await context.close()
  }}finally{await browser.close()}
}

export async function recoveryConversationBrowser(h,{ana,task,offer,takeSeat}) {
  const browser=await chromium.launch(launchOptions)
  try {
    const owner=await offerContext(browser,h,h.owner,1440),review=await owner.newPage()
    await review.goto(h.origin+'/app/leads#attendance-review')
    const taskCard=review.locator(`[data-success-task="${task.id}"]`)
    await taskCard.getByText(offer.messageText,{exact:true}).waitFor()
    await taskCard.getByRole('button',{name:'Send recovery offer',exact:true}).click()
    await taskCard.getByText('In-app recovery offer sent',{exact:false}).waitFor()
    const member=await offerContext(browser,h,ana.cookie,390),profile=await member.newPage()
    await profile.goto(h.origin+'/app/profile#conversation')
    const conversation=profile.locator('#conversation')
    const button=conversation.getByRole('button',{name:'Book Recovery second choice',exact:true})
    assert.ok(await button.isVisible())
    assert.equal(await profile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    await takeSeat()
    await button.click()
    await profile.getByText('No booking was made.',{exact:false}).waitFor()
    await conversation.getByText('Unavailable now.',{exact:false}).waitFor()
  } finally {await browser.close()}
}

export async function recoveryBookingBrowser(h,{ana,staff,staffOffer}) {
  const browser=await chromium.launch(launchOptions)
  try {
    const context=await offerContext(browser,h,staff.cookie,390),page=await context.newPage()
    await page.goto(h.origin+'/app/people?person='+encodeURIComponent(ana.id))
    await page.locator('#attendance-plan summary').click()
    const offer=page.locator(`[data-attendance-offer="${staffOffer.id}"]`)
    assert.ok(await offer.getByText(staffOffer.messageText,{exact:true}).isVisible())
    const accept=offer.locator('form[action*="name=attendance.plan.accept.staff"]')
    const requestId=await accept.locator('[name=requestId]').inputValue()
    await accept.getByLabel('Request channel').selectOption('phone')
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    await accept.getByRole('button',{name:'Book option for member',exact:true}).click()
    await page.locator('#attendance-plan summary').click()
    await offer.getByText('Booked from this offer',{exact:false}).waitFor()
    return requestId
  } finally {await browser.close()}
}
