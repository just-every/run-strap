import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { run } from './harness.mjs'
import { leadsClock } from './leads-clock.mjs'
import { fileURLToPath } from 'node:url'
import { readDownload } from './report-downloads.mjs'

test('LEAD-001: website and desk inquiries review into one member profile with an intro purchase',{timeout:process.env.STRAP_PROOF_DIR?240000:120000},()=>run(async h=>{
  await h.confirmSetup(h.owner)
  const email='lead-capture@studio.example', interest='Beginner mat Pilates', name='Jamie Park'
  const submitForm=(path,fields,cookie='',origin=h.origin)=>h.mf.dispatchFetch(h.origin+path,{method:'POST',redirect:'manual',
    headers:{origin,cookie,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(fields).toString()})
  const hiddenValue=(html,key)=>html.match(new RegExp(`name="${key}" value="([^"]+)"`))?.[1]
  const publicPage=await h.send('/inquiry')
  assert.equal(publicPage.status,200)
  assert.match(publicPage.text,/Ask about studio classes/)
  const website={name,email:'  LEAD-CAPTURE@STUDIO.EXAMPLE  ',classInterest:interest,contactAllowed:'true',requestId:hiddenValue(publicPage.text,'requestId')}
  assert.ok(website.requestId)
  assert.equal((await submitForm('/inquiry',website,'','https://other.example')).status,403)
  assert.equal((await submitForm('/inquiry',{...website,contactAllowed:''})).status,400)
  assert.equal((await submitForm('/inquiry',{...website,classInterest:'x'.repeat(4100)})).status,413)
  const [submitted,duplicate]=await Promise.all([submitForm('/inquiry',website),submitForm('/inquiry',website)])
  assert.equal(submitted.status,200)
  assert.equal(duplicate.status,200)
  const receipt=await submitted.text()
  assert.match(receipt,/Inquiry received/)
  assert.doesNotMatch(receipt,/Jamie|lead-capture@|Pilates/)
  assert.equal(await (await submitForm('/inquiry',website)).text(),receipt)
  assert.equal((await submitForm('/inquiry',{...website,classInterest:'Changed submission'})).status,409)
  const desk={name,email,classInterest:'Reformer fundamentals',contactAllowed:false,requestId:'lead-capture-desk'}
  const readOnly=await h.person('LeadDeskReadOnly')
  await h.cmd('member.record.grant',{personId:readOnly.id,enabled:true,memberIds:[],canCreate:false})
  readOnly.cookie=await h.signIn(readOnly.email);await h.enroll(readOnly.cookie)
  assert.equal((await h.cmd('lead.capture.desk',desk,readOnly.cookie,403)).error,'member_record_create_right_required')
  assert.doesNotMatch((await h.send('/app/people',undefined,readOnly.cookie)).text,/Record a desk inquiry/)
  const staff=await h.person('LeadDesk'), grant={personId:staff.id,enabled:true,memberIds:[]}
  await h.cmd('member.record.grant',{...grant,canCreate:true})
  staff.cookie=await h.signIn(staff.email);await h.enroll(staff.cookie)
  const deskPage=await h.send('/app/people',undefined,staff.cookie)
  assert.equal(deskPage.status,200)
  assert.match(deskPage.text,/Record a desk inquiry/)
  assert.doesNotMatch(deskPage.text,/Jamie|lead-capture@|Pilates/)
  const reviewPage=await h.send('/app/leads',undefined,h.owner)
  assert.match(reviewPage.text,/Inquiries to review/)
  assert.match(reviewPage.text,/Beginner mat Pilates/)
  const staleIds=hiddenValue(reviewPage.text,'captureIds')
  assert.ok(staleIds)
  const deskAction='/app/action?name=lead.capture.desk&returnTo=%2Fapp%2Fpeople'
  const deskSaved=await submitForm(deskAction,{...desk,contactAllowed:'false'},staff.cookie)
  assert.equal(deskSaved.status,303)
  const flash=deskSaved.headers.get('set-cookie').split(';')[0]
  assert.match((await h.send(deskSaved.headers.get('location'),undefined,`${staff.cookie}; ${flash}`)).text,/Desk inquiry recorded for owner review/)
  assert.deepEqual(await h.cmd('lead.capture.desk',desk,staff.cookie),{received:true})
  const pending=await h.state()
  assert.equal(pending.people.filter(p=>p.email===email).length,0)
  assert.equal(pending.pipeline.leads.length,0)
  assert.equal(pending.pipeline.pendingInquiries.length,1)
  const [webSource,deskSource]=pending.pipeline.pendingInquiries[0]
  assert.deepEqual([webSource.channel,deskSource.channel],['website','desk'])
  assert.equal(deskSource.actorId,(await h.state(staff.cookie)).actor.id)
  assert.doesNotMatch(JSON.stringify(await h.state(staff.cookie)),/lead-capture@|Reformer fundamentals/)
  const review={id:webSource.id,captureIds:[webSource.id,deskSource.id].join(','),ownerId:pending.actor.id,
    nextAction:'Review interest in a starter class',dueAt:'2099-01-01T13:00:00',requestId:'review-captured-inquiry'}
  await h.cmd('lead.capture.review',review,staff.cookie,403)
  await h.cmd('lead.capture.review',{...review,captureIds:staleIds,dueAt:review.dueAt+'Z'},h.owner,409)
  const approved=await submitForm('/app/action?name=lead.capture.review&returnTo=%2Fapp%2Fleads',review,h.owner)
  assert.equal(approved.status,303)
  const lead=await h.cmd('lead.capture.review',{...review,dueAt:review.dueAt+'Z'})
  assert.equal(approved.headers.get('location'),'/app/leads?lead='+encodeURIComponent(lead.id)+'#lead')
  assert.equal(lead.source,'Website')
  const {personId}=lead
  assert.equal((await h.state()).people.filter(p=>p.email===email).length,1)
  await h.cmd('member.record.grant',{...grant,enabled:false,canCreate:true})
  await h.cmd('lead.capture.desk',desk,staff.cookie,401)
  staff.cookie=await h.signIn(staff.email)
  await h.cmd('lead.capture.desk',desk,staff.cookie,403)
  assert.equal((await h.send('/app/leads',undefined,staff.cookie)).status,403)

  await h.cmd('person.invite',{id:personId})
  const memberCookie=await h.signIn(email)
  assert.equal((await h.state(memberCookie)).memberPreferences.preference.marketing.email,'denied')
  await h.cmd('intro.identity.verify',{personId,householdChecked:true,reason:'Owner reviewed intro eligibility'})
  const intro=await h.cmd('intro.offer.save',{name:'Pilates first week',days:7,credits:2,amountCents:2500,eligibility:'new',limit:'person',eligibleServices:[interest]})
  const preview=await h.cmd('intro.preview',{offerId:intro.id,requestId:'captured-lead-intro'},memberCookie)
  const sale=await h.cmd('intro.purchase',{id:preview.id,key:preview.key,confirm:true},memberCookie)
  const current=await h.state()
  assert.deepEqual(current.pipeline.leads.map(l=>l.id),[lead.id])
  assert.equal(current.pipeline.pendingInquiries.length,0)
  const sources=current.pipeline.captureSources
  assert.deepEqual(sources.map(s=>[s.personId,s.leadId,s.classInterest,s.contactPermission.allowed]),
    [[personId,lead.id,interest,true],[personId,lead.id,desk.classInterest,false]])
  assert.ok(sources.every(s=>s.at&&s.reviewedBy===pending.actor.id&&s.reviewedAt&&s.contactPermission.statement.includes('about this inquiry')))
  assert.deepEqual(current.pipeline.introPurchases.map(p=>[p.leadId,p.personId,p.saleId]),[[lead.id,personId,sale.id]])
  assert.equal(current.charges.filter(c=>c.introSaleId===sale.id).length,1)
  const profile=await h.send('/api/strap/member-history?personId='+personId,undefined,h.owner)
  assert.equal(profile.status,200)
  assert.deepEqual(profile.value.timeline.filter(e=>e.kind==='leadCapture').map(e=>e.id).sort(),sources.map(s=>s.id).sort())
  assert.equal(profile.value.timeline.find(e=>e.kind==='introSale').id,sale.id)
  const profilePage=await h.send('/app/people?person='+personId,undefined,h.owner)
  assert.match(profilePage.text,/Website inquiry · Beginner mat Pilates/)
  assert.match(profilePage.text,/Front desk inquiry · Reformer fundamentals/)
  assert.match(profilePage.text,/Intro purchase/)
  const details=await h.send('/app/leads?lead='+encodeURIComponent(lead.id),undefined,h.owner)
  assert.match(details.text,/Inquiry history/)
  assert.match(details.text,/Pilates first week/)
  assert.equal((await h.state(memberCookie)).pipeline,null)
  const later={...website,name:'Jamie P.',requestId:'existing-person-inquiry'}
  assert.equal((await submitForm('/inquiry',later)).status,200)
  const [newSource]=(await h.state()).pipeline.pendingInquiries[0]
  const linked=await h.cmd('lead.capture.review',{id:newSource.id,captureIds:newSource.id,profileId:personId,leadId:lead.id,requestId:'review-existing-member'})
  assert.equal(linked.id,lead.id)
  assert.equal(linked.personId,personId)
  assert.equal(linked.nextAction,lead.nextAction)
  assert.deepEqual((await h.state()).people.filter(p=>p.email===email).map(p=>p.name),[name])
  const exit=await h.send('/api/strap/exit.json',undefined,h.owner)
  assert.equal(exit.status,200)
  assert.equal(exit.value.tables.st_records.filter(r=>r.kind==='leadCapture'&&JSON.parse(r.data).leadId===lead.id).length,3)
  const erasure=await h.cmd('privacy.request',{personId,type:'erasure',channel:'desk',requestId:'erase-reviewed-inquiry'})
  await h.cmd('privacy.verify',{id:erasure.id,method:'in-person-document',confirm:true})
  const removal=await h.cmd('privacy.erase.prepare',{id:erasure.id,obligations:'retain',documents:'delete',reason:'Retain the intro balance',
    retainUntil:'2099-12-31T00:00:00Z',retireAccess:true})
  await h.cmd('privacy.erase.confirm',{id:removal.id,confirm:true})
  assert.equal(await (await submitForm('/inquiry',website)).text(),receipt)
  const afterErasure=await h.state()
  assert.equal(afterErasure.pipeline.pendingInquiries.length,0)
  assert.equal(afterErasure.pipeline.captureSources.length,0)
  assert.equal(afterErasure.pipeline.leads.length,0)
  assert.equal(afterErasure.charges.find(c=>c.introSaleId===sale.id).amountCents,2500)
  if(process.env.STRAP_PROOF_DIR) {
    const browserStaff=await h.person('BrowserDesk')
    await h.cmd('member.record.grant',{...grant,personId:browserStaff.id,canCreate:true})
    const deskCookie=await h.signIn(browserStaff.email)
    await h.enroll(deskCookie)
    const {inquiryCaptureBrowser}=await import('./leads-browser.mjs')
    await inquiryCaptureBrowser(h,deskCookie)
  }
}))

test('LEAD-001: review follows a confirmed member merge without duplicating the lead',{timeout:120000},()=>run(async h=>{
  await h.confirmSetup(h.owner)
  const original=await h.person('LeadOriginal'), current=await h.person('LeadCurrent')
  const ownerId=(await h.state()).actor.id, nextAction='Follow up on evening classes', dueAt='2099-01-01T13:00:00Z'
  const lead=await h.cmd('lead.create',{personId:original.id,ownerId,nextAction,dueAt,requestId:'original-merge-lead'})
  await h.cmd('lead.capture.desk',{name:original.name,email:original.email,classInterest:'Evening classes',contactAllowed:false,requestId:'desk-merge-lead'})
  const [source]=(await h.state()).pipeline.pendingInquiries[0]
  const input={id:source.id,captureIds:source.id,profileId:original.id,leadId:lead.id,requestId:'review-merge-lead'}
  const merge=await h.cmd('member.merge.prepare',{sourceId:original.id,targetId:current.id,reason:'Owner confirmed the two profiles belong to the same member'})
  await h.cmd('member.merge.confirm',{id:merge.id,key:merge.key})
  assert.equal((await h.cmd('lead.capture.review',input,h.owner,409)).error,'lead_inquiry_target_changed')
  const review=await h.send('/app/leads',undefined,h.owner)
  assert.match(review.text,/existing lead keeps its assignment, stage and next action/)
  const linked=await h.cmd('lead.capture.review',{...input,profileId:current.id})
  assert.equal(linked.id,lead.id)
  assert.equal(linked.nextAction,nextAction)

  await h.cmd('intro.identity.verify',{personId:current.id,householdChecked:true,reason:'Owner verified the current profile'})
  const offer=await h.cmd('intro.offer.save',{name:'Evening intro',days:7,credits:1,amountCents:1900,eligibility:'new',limit:'person'})
  const preview=await h.cmd('intro.preview',{offerId:offer.id,requestId:'merged-profile-intro'},current.cookie)
  const purchase=await h.cmd('intro.purchase',{id:preview.id,key:preview.key,confirm:true},current.cookie)
  const {pipeline}=await h.state()
  assert.deepEqual(pipeline.leads.map(row=>row.id),[lead.id])
  assert.equal(pipeline.captureSources[0].personId,current.id)
  assert.deepEqual(pipeline.introPurchases.map(row=>[row.leadId,row.saleId]),[[lead.id,purchase.id]])
  assert.match((await h.send('/app/leads?lead='+encodeURIComponent(lead.id),undefined,h.owner)).text,
    new RegExp(`href="/app/people\\?person=${current.id}"`))
}))

test('LEAD-002: assigned inquiry, overdue callback, evidenced first visit, external membership outcome and retained stage history through HTTP',{timeout:process.env.STRAP_PROOF_DIR?300000:120000},()=>run(async h=>{
  await h.mf.dispatchFetch(h.origin+'/setup',{method:'POST',headers:{origin:h.origin,cookie:h.owner,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes',redirect:'manual'})
  await h.cmd('studio.save',{location:'Brooklyn Studio',timeZone:'America/New_York'})
  const maya=await h.person('Maya','instructor'),ana=await h.person('Ana'),ben=await h.person('Ben')
  const ownerId=(await h.state()).actor.id,dueAt=new Date(Date.now()+500).toISOString()
  const inquiry={requestId:'ana-inquiry',personId:ana.id,ownerId,nextAction:'Call about a two-week intro',dueAt,note:'Ana called to ask about morning mat classes.'}
  let lead=await h.cmd('lead.create',inquiry)
  assert.equal(lead.stage,'inquiry');assert.equal(lead.ownerId,ownerId)
  assert.equal(lead.category,undefined)
  assert.deepEqual(await h.cmd('lead.create',inquiry),lead)
  const failed=async(name,input,cookie=h.owner,status=409)=>{
    const before=(await h.state()).version
    await h.cmd(name,input,cookie,status)
    assert.equal((await h.state()).version,before)
  }
  await failed('lead.create',{...inquiry,note:'Changed replay'})
  await failed('lead.create',{...inquiry,requestId:'wrong-owner',ownerId:maya.id})
  await new Promise(r=>setTimeout(r,Math.max(0,Date.parse(dueAt)-Date.now()+20)))
  let pipeline=(await h.state()).pipeline
  assert.equal(pipeline.overdue[0].id,lead.id);assert.equal(pipeline.stages.find(r=>r.stage==='inquiry').overdue,1)
  const fresh=()=>new Date(Date.now()+86400000).toISOString()
  const callback={id:lead.id,version:lead.version,requestId:'callback',nextAction:'Call Ana at her requested time',dueAt:fresh(),note:'Ana requested a callback tomorrow.'}
  lead=await h.cmd('lead.update',callback)
  assert.equal((await h.state()).pipeline.overdue.length,0)
  assert.equal(lead.nextAction,callback.nextAction)
  const start=new Date(Date.now()+3600000).toISOString(),end=new Date(Date.parse(start)+3600000).toISOString()
  const d=new Date(start),week=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()-(d.getUTCDay()+6)%7)).toISOString().slice(0,10)
  const c=(await h.cmd('classes.publish',{id:(await h.cmd('classes.prepare',{week,classes:[{title:'Morning Mat',room:'Mat room',start,end,capacity:3,instructorId:maya.id}]})).id})).classes[0]
  await h.cmd('pack.approve',{id:(await h.cmd('pack.prepare',{personId:ana.id,credits:3,amountCents:4500,expiresAt:'2099-12-31T00:00:00Z'})).id})
  const booking=await h.cmd('booking.book',{classId:c.id},ana.cookie)
  const stage=async(stage,extra={})=>{
    lead=await h.cmd('lead.update',{id:lead.id,version:lead.version,requestId:'stage-'+stage,stage,nextAction:'Follow up after '+stage,dueAt:fresh(),...extra})
    const p=(await h.state()).pipeline
    assert.equal(p.stages.find(s=>s.stage===stage).count,1)
    assert.equal(p.leads.find(l=>l.id===lead.id).nextAction,lead.nextAction)
  }
  await stage('intro-booked',{bookingId:booking.id})
  await failed('lead.update',{id:lead.id,version:lead.version,requestId:'visit-too-soon',stage:'first-visit',bookingId:booking.id,nextAction:'Offer membership',dueAt:fresh()})
  await h.cmd('attendance.checkin',{id:booking.id},maya.cookie)
  await stage('first-visit',{bookingId:booking.id})
  await stage('offer',{note:'Discussed the studio monthly membership; Ana will review her existing contract.'})
  const convert={id:lead.id,version:lead.version,requestId:'conversion',stage:'membership',externalMembershipReference:'Studio contract ANA-2026-104',note:'Owner checked the signed membership in the studio external system.'}
  const before=await h.state();lead=await h.cmd('lead.update',convert)
  assert.deepEqual(await h.cmd('lead.update',convert),lead)
  const after=await h.state()
  assert.equal(lead.stage,'membership');assert.equal(lead.nextAction,null);assert.equal(lead.dueAt,null)
  assert.match(lead.externalOutcomeLabel,/external outcome/)
  assert.deepEqual(after.packs,before.packs);assert.deepEqual(after.charges,before.charges);assert.deepEqual(after.payments,before.payments)
  assert.equal(after.pipeline.queue.some(l=>l.id===lead.id),false)
  assert.equal(after.pipeline.stages.find(s=>s.stage==='membership').count,1)
  assert.deepEqual(after.pipeline.events.filter(e=>e.leadId===lead.id).map(e=>e.toStage),['inquiry','inquiry','intro-booked','first-visit','offer','membership'])
  assert.ok(after.pipeline.events.every(e=>e.actorId===ownerId&&e.at&&e.after))
  await failed('lead.update',{...convert,externalMembershipReference:'Changed contract'})
  await failed('lead.update',{id:lead.id,version:1,requestId:'stale',nextAction:'Stale edit',dueAt:fresh()})
  const other=await h.cmd('lead.create',{...inquiry,requestId:'ben-inquiry',personId:ben.id,dueAt:fresh()})
  await failed('lead.update',{id:other.id,version:other.version,requestId:'wrong-booking',stage:'intro-booked',bookingId:booking.id,nextAction:'Call',dueAt:fresh()})
  const lost=await h.cmd('lead.update',{id:other.id,version:other.version,requestId:'lost',stage:'lost',lostReason:'Moved outside the studio area',note:'Ben told the owner by phone.'})
  assert.equal(lost.lostReason,'Moved outside the studio area')
  const noted=await h.cmd('lead.note',{id:lead.id,version:lead.version,requestId:'conversation',note:'Ana confirmed her preferred class time in person.'})
  assert.equal(noted.stage,'membership')
  for(const p of [ana,maya]) {
    assert.equal((await h.state(p.cookie)).pipeline,null)
    assert.equal((await h.send('/app/leads',undefined,p.cookie)).status,403)
    await failed('lead.note',{id:lead.id,version:noted.version,requestId:'forbidden-'+p.id,note:'Private note'},p.cookie,403)
  }
  const key=await h.cmd('agent.create',{label:'Scheduling assistant'})
  const token=key.token
  const agent=await h.send('/api/strap/agent/context',undefined,'',{authorization:'Bearer '+token})
  assert.equal(agent.status,200,agent.text);assert.equal(agent.value.pipeline,null)
  const exit=await h.send('/api/strap/exit.json',undefined,h.owner)
  assert.equal(exit.status,200);assert.equal(exit.value.tables.st_records.filter(r=>r.kind==='lead').length,2)
  assert.deepEqual(exit.value.tables.st_records.filter(r=>r.kind==='leadEvent').map(r=>JSON.parse(r.data)).sort((a,b)=>a.id.localeCompare(b.id)),(await h.state()).pipeline.events.sort((a,b)=>a.id.localeCompare(b.id)))
  if(process.env.STRAP_PROOF_DIR) {const {leadsBrowser}=await import('./leads-browser.mjs');await leadsBrowser(h,{ana,ben,ownerId,lead})}
}))

test('Fernleaf inquiry form, crew route filter and native owner workbook use the same records', {timeout:120000}, () => run(async h => {
  await h.confirmSetup(h.owner)
  const xlsx = '/api/strap/inquiries.xlsx'
  assert.equal((await h.send(xlsx,undefined,h.owner)).value.error,'mfa_enrollment_required')
  await h.enroll(h.owner)
  for (const path of ['/', '/signin', '/app']) {
    const page = await h.send(path,undefined,path === '/app' ? h.owner : '')
    assert.match(page.text,/Fernleaf Field Services/)
    assert.match(page.text,/href="\/fonts\/installation\.css"/)
  }
  const theme = await h.send('/fonts/installation.css')
  assert.equal(theme.headers.get('content-type'),'text/css; charset=utf-8')
  assert.match(theme.text,/--rer-accent: #245846;/)
  const customer = await h.person('Avery')
  const ownerState = await h.state()
  const ownerId = ownerState.actor.id
  const ownerName = ownerState.leadOwners.find(owner => owner.id === ownerId).name
  const queue = '/app/leads'
  const page = await h.send(queue, undefined, h.owner)
  assert.match(page.text, /Crew route/)
  assert.match(page.text, /Call to schedule a site walk and confirm property access/)

  const create = await h.mf.dispatchFetch(h.origin + '/app/action?name=lead.create&returnTo=%2Fapp%2Fleads', {
    method: 'POST', headers: {origin:h.origin,cookie:h.owner,'content-type':'application/x-www-form-urlencoded'},
    body: new URLSearchParams({requestId:'fernleaf-east',personId:customer.id,ownerId,category:'east',dueAt:'2099-02-01T17:30'}),
    redirect:'manual',
  })
  assert.equal(create.status,303)
  assert.equal(create.headers.get('location'),queue)
  const entry = (await h.state()).pipeline.leads[0]
  assert.equal(entry.category,'east')
  assert.equal(entry.nextAction,'Call to schedule a site walk and confirm property access')
  assert.equal(entry.dueAt,'2099-02-01T17:30:00.000Z')
  const input = {personId:customer.id,ownerId,dueAt:entry.dueAt}
  const legacy = await h.cmd('lead.create',{...input,requestId:'uncategorized',nextAction:'Review planting plan'})
  const overdue = await h.cmd('lead.create',{...input,requestId:'fernleaf-overdue',category:'east',dueAt:'2000-02-01T17:30:00Z'})
  await h.cmd('lead.create',{...input,requestId:'bad-route',category:'unknown'},h.owner,400)

  const filtered = await h.send(queue+'?category=east&stage=inquiry',undefined,h.owner)
  assert.match(filtered.text,new RegExp('data-lead-id="'+entry.id+'"'))
  assert.ok(!filtered.text.includes('data-lead-id="'+legacy.id+'"'))
  assert.match(filtered.text,/data-label="Crew route">Eastside maintenance/)
  assert.match(filtered.text,/inquiries\.xlsx\?stage=inquiry&amp;category=east/)
  const [filteredSheet] = await readDownload(h,xlsx+'?stage=inquiry&category=east')
  assert.deepEqual(filteredSheet.data,[
    ['Inquiry ID','Person','Stage','Crew route','Category ID','Assigned owner','Next action','Due at (UTC)','Overdue'],
    [overdue.id,'Avery','inquiry','Eastside maintenance','east',ownerName,overdue.nextAction,overdue.dueAt,true],
    [entry.id,'Avery','inquiry','Eastside maintenance','east',ownerName,entry.nextAction,entry.dueAt,false],
  ])
  assert.deepEqual([...filtered.text.matchAll(/data-lead-id="([^"]+)"/g)].map(([, id]) => id),[overdue.id,entry.id])
  const [onlyOverdue] = await readDownload(h,xlsx+'?stage=inquiry&overdue=true&category=east')
  assert.deepEqual(onlyOverdue.data.slice(1).map(row => row[0]),[overdue.id])
  const [fullSheet] = await readDownload(h,xlsx)
  assert.deepEqual(fullSheet.data.find(row => row[0] === legacy.id).slice(3,5),[null,null])
  assert.equal((await h.send(xlsx)).status,401)
  assert.equal((await h.send(xlsx,undefined,customer.cookie)).status,403)
  const update = async (version, requestId, category) => {
    const detail = new URLSearchParams({stage:'inquiry',category:'east',lead:entry.id})
    const action = new URLSearchParams({name:'lead.update',returnTo:queue+'?'+detail+'#lead'})
    const response = await h.mf.dispatchFetch(h.origin + '/app/action?' + action, {
      method:'POST',headers:{origin:h.origin,cookie:h.owner,'content-type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({id:entry.id,version,requestId,category}),
      redirect:'manual',
    })
    assert.equal(response.status,303)
    assert.equal(response.headers.get('location'),queue+'?'+detail+'#lead')
    return (await h.state()).pipeline.leads.find(lead => lead.id === entry.id)
  }
  const reassigned = await update(entry.version,'change-route','west')
  assert.equal(reassigned.category,'west')
  assert.deepEqual((await readDownload(h,xlsx+'?category=east'))[0].data.slice(1).map(row => row[0]),[overdue.id])
  const detail = (await h.send(queue+'?lead='+encodeURIComponent(entry.id),undefined,h.owner)).text
  assert.match(detail,/Eastside maintenance → Westside commercial/)
  assert.equal((await update(reassigned.version,'clear-route','')).category,undefined)
  const home = await h.send('/app',undefined,customer.cookie)
  assert.match(home.text,/<h1>Your service appointments<\/h1>/)
  assert.match(home.text,/Review appointment offers from Fernleaf/)
  assert.doesNotMatch(home.text,/Crew route|Eastside maintenance/)
}, {
  mfa:false,
  branding:fileURLToPath(new URL('../examples/fernleaf-field-services/branding.json',import.meta.url)),
  customization:fileURLToPath(new URL('../examples/fernleaf-field-services/customization.json',import.meta.url)),
}))

test('RPT-005: first-source inquiries reconcile to retained stages and corrected visits without invented sales',{timeout:120000},()=>run(async h=>{
  await h.mf.dispatchFetch(h.origin+'/setup',{method:'POST',headers:{origin:h.origin,cookie:h.owner,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes',redirect:'manual'})
  const coach=await h.person('Elena','instructor'),ana=await h.person('Priya'),ben=await h.person('Jules'),cy=await h.person('Morgan')
  const ownerId=(await h.state()).actor.id
  const create=async(person,requestId,source)=>h.cmd('lead.create',{personId:person.id,ownerId,requestId,source,nextAction:'Call after first class',dueAt:new Date(Date.now()-3600000).toISOString()})
  const lead=await create(ana,'source-one','Community event'),other=await create(ben,'source-two','Phone'),unknown=await create(cy,'unknown')
  assert.equal(lead.source,'Community event')
  const duplicate=await create(ana,'second-inquiry','Phone')
  await h.cmd('lead.update',{id:other.id,version:other.version,requestId:'lost',stage:'lost',lostReason:'Chose another studio'})
  await h.cmd('lead.update',{id:lead.id,version:lead.version,requestId:'change-source',source:'Paid campaign'},h.owner,409)
  const start=new Date(Date.now()+10000).toISOString(),classes=[]
  // The later class may be in the next UTC week; publish each actual date in its own week.
  for(const i of [0,1,2]) {
    const entry={title:['First Mat','Second Mat','Future Mat'][i],room:'Room '+i,start:new Date(Date.parse(start)+(i===2?3600000:i*1000)).toISOString(),end:new Date(Date.parse(start)+(i===2?7200000:(i+1)*1000)).toISOString(),capacity:4,instructorId:coach.id};
    const d=new Date(entry.start),week=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()-(d.getUTCDay()+6)%7)).toISOString().slice(0,10);
    classes.push((await h.cmd('classes.publish',{id:(await h.cmd('classes.prepare',{week,classes:[entry]})).id})).classes[0]);
  }
  for(const person of [ana,ben]) await h.cmd('pack.approve',{id:(await h.cmd('pack.prepare',{personId:person.id,credits:4,amountCents:6000,expiresAt:'2099-12-31T00:00:00Z'})).id})
  const visits=[]
  for(const c of classes) visits.push(await h.cmd('booking.book',{classId:c.id},ana.cookie))
  const noShow=await h.cmd('booking.book',{classId:classes[0].id},ben.cookie)
  let l=await h.cmd('lead.update',{id:lead.id,version:lead.version,requestId:'intro',stage:'intro-booked',bookingId:visits[0].id,nextAction:'Meet at first class',dueAt:new Date(Date.now()+86400000).toISOString()})
  await h.cmd('attendance.checkin',{id:visits[0].id},coach.cookie)
  await h.cmd('attendance.checkin',{id:visits[2].id},coach.cookie)
  l=await h.cmd('lead.update',{id:l.id,version:l.version,requestId:'first',stage:'first-visit',bookingId:visits[0].id,nextAction:'Ask about ongoing classes',dueAt:new Date(Date.now()+86400000).toISOString()})
  await h.cmd('lead.update',{id:l.id,version:l.version,requestId:'external',stage:'membership',externalMembershipReference:'EXTERNAL-PRIYA',note:'Owner checked the external agreement'})
  const read=async(query='')=>{const r=await h.send('/api/strap/reports/leads'+query,undefined,h.owner);assert.equal(r.status,200,r.text);return r.value}
  assert.equal((await read()).totals.firstVisits,0,'future check-ins are not completed visits')
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,Date.parse(start)+1000-Date.now()+30)))
  await h.cmd('attendance.noshow',{id:noShow.id},coach.cookie)
  await h.cmd('attendance.noshow',{id:visits[1].id},coach.cookie)
  let report=await read(),row=report.rows.find(r=>r.personId===ana.id)
  assert.deepEqual([report.totals.members,report.totals.inquiries,report.totals.firstVisits,report.totals.repeatAttendance,report.totals.externalOutcomes],[3,4,1,0,1])
  assert.deepEqual(new Set(row.leadIds),new Set([lead.id,duplicate.id]))
  assert.deepEqual(row.attendedBookingIds,[visits[0].id])
  assert.equal(report.sources.find(r=>r.source==='Phone').members,1,'later inquiries do not reattribute a member')
  assert.equal(report.sources.find(r=>r.source===null).members,1)
  assert.deepEqual([report.totals.incompleteFollowUps,report.totals.overdueFollowUps,report.totals.lostInquiries],[2,2,1])
  assert.equal(report.totals.recordedIntroBookings,1)
  assert.ok(Object.values(report.unavailable).every(value=>value===null))
  await h.cmd('attendance.correct',{id:visits[1].id,outcome:'attended',reason:'Signed the paper roster'})
  report=await read();row=report.rows.find(r=>r.personId===ana.id)
  assert.deepEqual([row.attendedVisits,row.repeatAttendance,report.totals.repeatAttendance],[2,true,1])
  const state=await h.state()
  assert.deepEqual(new Set(row.attendedBookingIds),new Set(visits.slice(0,2).map(v=>v.id)))
  for(const id of row.eventIds) assert.ok(state.pipeline.events.some(event=>event.id===id&&row.leadIds.includes(event.leadId)))
  for(const id of row.externalOutcomeEventIds) assert.equal(state.pipeline.events.find(e=>e.id===id).after.externalMembershipReference,'EXTERNAL-PRIYA')
  for(const url of [row.leadUrl,...row.visitUrls]) assert.equal((await h.send(url,undefined,h.owner)).status,200)
  const filtered=await read('?funnelSource='+encodeURIComponent('Community event'))
  assert.deepEqual(filtered.rows.map(r=>r.personId),[ana.id]);assert.deepEqual(filtered.totals.firstVisits,1)
  assert.equal((await read('?funnelSource=Missing')).totals.members,0)
  assert.equal((await h.send('/api/strap/reports/leads?funnelSource='+('x'.repeat(101)),undefined,h.owner)).status,400)
  const before=(await h.state()).version
  await read();await read();assert.equal((await h.state()).version,before,'report reads have no business effects')
  for(const actor of [ana,coach]) assert.equal((await h.send('/api/strap/reports/leads',undefined,actor.cookie)).status,403)
  assert.equal((await h.send('/api/strap/reports/leads')).status,401)
  const key=await h.cmd('agent.create',{label:'Funnel reader refused'})
  assert.equal((await h.send('/api/strap/reports/leads',undefined,'',{authorization:'Bearer '+key.token})).status,401)
  const exit=await h.send('/api/strap/exit.json',undefined,h.owner)
  assert.equal(JSON.parse(exit.value.tables.st_records.find(r=>r.id===lead.id).data).source,'Community event')
  if(process.env.STRAP_PROOF_DIR) await (await import('./lead-report-browser.mjs')).leadReportBrowser(h,{ana,unknown,ownerId})
}))

// One public-door journey shares actual elapsed routine sources across recovery
// and agent preparation, including the owner-only private review boundary.
test('LEAD-004: completed weekly routines produce private justified recovery tasks, with exclusions and retained evidence',{timeout:300000},()=>leadsClock(()=>run(async h=>{
  await h.confirmSetup(h.owner)
  await h.cmd('studio.save',{location:'Brooklyn studio',timeZone:'America/New_York'})
  const rule=await h.cmd('lead.recovery.rule.save',{enabled:true,version:0,minVisits:2,missedWeeks:1,lookbackWeeks:12})
  assert.equal(rule.version,1)
  assert.deepEqual((await h.cmd('lead.recovery.process',{})).tasks,[],'no invented routine')
  const coach=await h.person('RecoveryCoach','instructor'),ana=await h.person('RecoveryAna'),frozen=await h.person('RecoveryFrozen'),unavailable=await h.person('RecoveryUnavailable'),cancelled=await h.person('RecoveryCancelled'),privateMember=await h.person('RecoveryPrivate')
  const staff=await h.person('RecoveryDesk')
  for(const p of [ana,coach]) {
    const version=(await h.state()).version
    await h.cmd('lead.recovery.process',{},p.cookie,403)
    assert.equal((await h.state()).version,version)
    assert.equal((await h.state(p.cookie)).pipeline,null)
  }
  const {readFile,writeFile,rename}=await import('node:fs/promises'),{totp}=await import('./mfa-helpers.mjs')
  const originalCmd=h.cmd,originalState=h.state
  let owner=h.owner,offset=Number(await readFile(process.env.STRAP_RECOVERY_CLOCK,'utf8'))
  h.cmd=(name,input,cookie=owner,...rest)=>originalCmd(name,input,cookie,...rest)
  h.state=(cookie=owner,...rest)=>originalState(cookie,...rest)
  const jump=async target=>{
    const realNow=Date.now()-offset*1000
    offset=Math.ceil((Date.parse(target)-realNow)/1000)
    await writeFile(process.env.STRAP_RECOVERY_CLOCK+'.new','+'+offset+'\n')
    await rename(process.env.STRAP_RECOVERY_CLOCK+'.new',process.env.STRAP_RECOVERY_CLOCK)
    await new Promise(resolve=>setTimeout(resolve,50))
    owner=await h.signIn(h.auth.OWNER_EMAIL);h.owner=owner
    await h.cmd('mfa.verify',{code:totp(h.mfaOwner.secret)})
    for(const p of [coach,ana,frozen,unavailable,cancelled,privateMember]) p.cookie=await h.signIn(p.email)
  }
  const day=86400000,date=new Date(Date.now()+day).toISOString().slice(0,10)
  const until=new Date(Date.parse(date+'T12:00:00Z')+5*7*day).toISOString().slice(0,10)
  const publish=async(title,endDate,time)=>h.cmd('series.publish',{id:(await h.cmd('series.prepare',{startDate:date,endDate,intervalWeeks:1,time,minutes:45,title,service:title,room:title,instructorId:coach.id,capacity:12})).id})
  const yoga=(await publish('Recovery Yoga',until,'10:00')).classes
  const pilates=(await publish('Recovery Pilates',new Date(Date.parse(date+'T12:00:00Z')+7*day).toISOString().slice(0,10),'12:00')).classes
  const evening=(await publish('Recovery Yoga Evening',until,'14:00')).classes
  const packs=new Map()
  for(const p of [ana,frozen,unavailable,cancelled]) {
    const result=await h.cmd('pack.approve',{id:(await h.cmd('pack.prepare',{personId:p.id,credits:12,amountCents:10000,eligibleServices:p===ana?['Recovery Yoga','Recovery Yoga Evening']:[p===unavailable?'Recovery Pilates':'Recovery Yoga'],expiresAt:'2099-12-31T00:00:00Z'})).id})
    packs.set(p.id,result.id)
  }
  await h.cmd('pack.approve',{id:(await h.cmd('pack.prepare',{personId:privateMember.id,credits:5,amountCents:0,eligibleServices:['Private recovery'],expiresAt:'2099-12-31T00:00:00Z'})).id})
  const privateOffer=await h.cmd('appointment.series.offer.save',{requestId:'synthetic-strap-private-recovery',service:'Private recovery',instructorId:coach.id,room:'Private recovery',startDate:date,endDate:new Date(Date.parse(date+'T12:00:00Z')+14*day).toISOString().slice(0,10),time:'16:00',minutes:45})
  const privatePreview=await h.cmd('appointment.reservation.prepare',{offerId:privateOffer.id,personId:privateMember.id,channel:'phone',requestId:'synthetic-strap-private-review'})
  const privateRoutine=await h.cmd('appointment.reservation.confirm',{id:privatePreview.id,key:privatePreview.key,personId:privateMember.id,channel:'phone',requestId:'synthetic-strap-private-confirm'})
  const privateBookings=(await h.state()).bookings.filter(b=>privateRoutine.occurrences.some(c=>c.id===b.classId)).sort((a,b)=>a.classId.localeCompare(b.classId))
  const privateVisits=privateRoutine.occurrences.map(c=>privateBookings.find(b=>b.classId===c.id))
  const visits=new Map([ana,frozen,unavailable,cancelled].map(p=>[p.id,[]]))
  for(let i=0;i<2;i++)for(const p of [ana,frozen,unavailable,cancelled])visits.get(p.id).push(await h.cmd('booking.book',{classId:(p===unavailable?pilates:yoga)[i].id},p.cookie))
  const eveningVisits=[]
  for(let i=0;i<2;i++)eveningVisits.push(await h.cmd('booking.book',{classId:evening[i].id},ana.cookie))
  const holiday=await h.cmd('closure.prepare',{scope:'class',seriesScope:'this',classId:yoga[2].id,reason:'Studio holiday'})
  await h.cmd('closure.confirm',{id:holiday.id,impact:holiday.impact.key})
  const missedSeat=await h.cmd('booking.book',{classId:yoga[3].id},ana.cookie)
  const cancelledSeat=await h.cmd('booking.book',{classId:yoga[3].id},cancelled.cookie)
  await h.cmd('booking.cancel',{id:cancelledSeat.id},cancelled.cookie)
  const freezeType=await h.cmd('freeze.type.save',{name:'Planned leave',reason:'Member request',feeCents:0,defaultLengthDays:21,maxLengthDays:30})
  const freeze=await h.cmd('freeze.prepare',{personId:frozen.id,packId:packs.get(frozen.id),freezeTypeId:freezeType.id,startAt:yoga[2].start.slice(0,10),endAt:yoga[5].start.slice(0,10),requestId:'synthetic-strap-1',channel:'phone'})
  if(freeze.requiresAcceptance) await h.cmd('freeze.accept',{id:freeze.id,key:freeze.key},frozen.cookie)
  await h.cmd('freeze.confirm',{id:freeze.id,key:freeze.key,requestId:'synthetic-strap-2',channel:'phone'})
  for(let i=0;i<2;i++) {
    await jump(new Date(Date.parse(pilates[i].end)+60000).toISOString())
    for(const p of [ana,frozen,unavailable,cancelled])await h.cmd('attendance.checkin',{id:visits.get(p.id)[i].id},coach.cookie)
    await h.cmd('attendance.checkin',{id:privateVisits[i].id},coach.cookie)
    assert.deepEqual((await h.cmd('lead.recovery.process',{})).tasks,[])
  }
  await jump(new Date(Date.parse(yoga[3].end)+60000).toISOString())
  const mailCount=()=>h.db.prepare('SELECT count(*) AS n FROM rer_mail_development_outbox').first('n')
  await h.cmd('attendance.noshow',{id:missedSeat.id},coach.cookie)
  const beforeMail=await mailCount(),moneyBefore=await h.state()
  let tasks=(await h.cmd('lead.recovery.process',{})).tasks
  assert.equal(tasks.length,1);let task=tasks[0]
  assert.equal(task.personId,ana.id);assert.equal(task.status,'open')
  assert.deepEqual(new Set(task.sourceBookingIds),new Set(visits.get(ana.id).map(b=>b.id)))
  assert.equal(task.opportunities.length,1);assert.deepEqual(task.opportunities[0].classIds,[yoga[3].id]);assert.deepEqual(task.opportunities[0].bookingIds,[missedSeat.id])
  assert.ok(task.excluded.some(e=>e.reason==='class_cancelled_or_holiday'))
  assert.ok(task.alternatives.some(c=>c.classId===yoga[4].id))
  await h.cmd('lead.recovery.process',{});assert.equal((await h.state()).pipeline.recoveryTasks.length,1)
  assert.equal(await mailCount(),beforeMail,'recovery never sends mail')
  const moneyAfter=await h.state();assert.deepEqual(moneyAfter.charges,moneyBefore.charges);assert.deepEqual(moneyAfter.packs,moneyBefore.packs)
  for(const p of [ana,frozen,unavailable,cancelled,coach])assert.equal((await h.state(p.cookie)).pipeline,null)
  const exit=await h.send('/api/strap/exit.json',undefined,owner)
  assert.ok(exit.value.tables.st_records.some(r=>r.kind==='recoveryTask'&&r.id===task.id))
  if(process.env.STRAP_PROOF_DIR)await(await import('./leads-browser.mjs')).recoveryBrowser(h,{ana,task})
  const completion={id:task.id,requestId:'synthetic-strap-3',note:'Reviewed the missed routine and the available morning class.'}
  assert.equal((await h.cmd('lead.recovery.complete',completion)).status,'completed')
  assert.deepEqual(await h.cmd('lead.recovery.complete',completion),await h.cmd('lead.recovery.complete',completion))
  await h.cmd('lead.recovery.complete',{...completion,note:'Changed replay'},owner,409)
  await h.cmd('lead.recovery.process',{});assert.equal((await h.state()).pipeline.recoveryTasks.length,1)
  const success=await successReviewCases(h,{ana,coach,staff,frozen,unavailable,cancelled,task,eveningVisits,privateMember,privateVisits,visits:visits.get(ana.id),yoga,packs,jump})
  // Corrected attendance ends the lapse; it never revives a completed task.
  await h.cmd('attendance.correct',{id:missedSeat.id,outcome:'attended',reason:'Instructor confirmed the missing paper check-in'})
  await h.cmd('lead.recovery.process',{})
  assert.equal((await h.state()).pipeline.recoveryTasks[0].status,'completed')
  assert.equal((await h.cmd('lead.success.confirm',success.stale,owner,409)).error,'success_no_longer_justified')
  await success.erase()
})))

async function successReviewCases(h,{ana,coach,staff,frozen,unavailable,cancelled,task,eveningVisits,privateMember,privateVisits,visits,yoga,packs,jump}) {
  for(const booking of eveningVisits)await h.cmd('attendance.checkin',{id:booking.id},coach.cookie)
  await h.cmd('attendance.noshow',{id:privateVisits[2].id},coach.cookie)
  const key=await h.cmd('agent.create',{label:'Synthetic attendance success preparer'}),headers={authorization:'Bearer '+key.token}
  const agent=async(personId=ana.id,channel='inApp')=>{
    const response=await h.send('/api/strap/agent/command',{name:'lead.success.prepare',input:{personId,channel}},'',headers)
    assert.equal(response.status,200,response.text);return response.value.result ?? response.value
  }
  const confirm=p=>({id:p.id,key:p.key,requestId:'synthetic-strap-review-'+p.id,note:'Review the dated opportunities and ask about availability only under separately approved channel authority.'})
  const refused=async(input,error)=>{
    const before=await h.state()
    assert.equal((await h.cmd('lead.success.confirm',input,h.owner,409)).error,error)
    assert.equal((await h.state()).version,before.version);assert.deepEqual((await h.state()).pipeline.successTasks,before.pipeline.successTasks)
  }
  await h.cmd('lead.success.prepare',{personId:ana.id,channel:'inApp'},h.owner,409)
  let rule=await h.cmd('lead.success.rule.save',{enabled:true,version:0,maxPer30Days:1})
  const moneyBefore=await h.state(),mailBefore=await h.db.prepare('SELECT count(*) AS n FROM rer_mail_development_outbox').first('n')
  for(const member of [frozen,unavailable,cancelled,privateMember])assert.deepEqual((await agent(member.id)).proposals,[],'excluded member has no invented alert')
  const unpermitted=(await agent(ana.id,'email')).proposals[0]
  assert.equal(unpermitted.permission.state,'denied');assert.equal(unpermitted.permission.reason,'permission_denied')
  await refused(confirm(unpermitted),'success_permission_required')
  const consent=async enabled=>{
    const p=(await h.state(ana.cookie)).memberPreferences.preference
    return h.cmd('preferences.save',{revision:p.revision,requestId:'synthetic-strap-consent-'+p.revision,marketingInApp:enabled,consentStatement:'I request studio class follow-up in my account'},ana.cookie)
  }
  await consent(true)
  const withdrawn=(await agent()).proposals[0]
  await consent(false);await refused(confirm(withdrawn),'success_permission_required')
  await consent(true);await refused(confirm(withdrawn),'success_sources_changed')
  const changed=(await agent()).proposals[0],pack=(await h.state()).packs.find(p=>p.id===packs.get(ana.id))
  await h.cmd('pack.adjust',{id:pack.id,revision:pack.summary.revision,creditsDelta:1,reason:'Member requested another available visit',requestId:'synthetic-strap-credit-source'})
  await refused(confirm(changed),'success_sources_changed')
  const oldLimit=(await agent()).proposals[0]
  rule=await h.cmd('lead.success.rule.save',{enabled:false,version:rule.version,maxPer30Days:1})
  await refused(confirm(oldLimit),'success_review_paused')
  await h.cmd('lead.success.prepare',{personId:ana.id,channel:'inApp'},h.owner,409)
  rule=await h.cmd('lead.success.rule.save',{enabled:true,version:rule.version,maxPer30Days:1})
  await refused(confirm(oldLimit),'success_sources_changed')
  const prepared=await agent();assert.equal(prepared.proposals.length,2)
  const morning=prepared.proposals.find(p=>p.lastBookingId===task.lastBookingId),evening=prepared.proposals.find(p=>p.lastBookingId!==task.lastBookingId)
  assert.ok(morning&&evening)
  assert.deepEqual(new Set(morning.visits.map(v=>v.bookingId)),new Set(visits.map(b=>b.id)))
  assert.deepEqual(new Set(morning.visits.map(v=>v.classId)),new Set(yoga.slice(0,2).map(c=>c.id)))
  assert.ok(morning.visits.every(v=>v.attendance==='attended'&&v.start&&v.end&&v.recordedAt))
  assert.equal(morning.opportunities[0].at,yoga[3].start)
  assert.ok(morning.excluded.some(e=>e.reason==='class_cancelled_or_holiday'))
  assert.ok(morning.memberships.some(m=>m.packId===pack.id&&m.expiresAt===pack.expiresAt))
  assert.match(morning.uncertainty,/do not establish why/);assert.equal(morning.permission.state,'confirmed')
  const pending=confirm(morning),version=(await h.state()).version
  assert.equal((await h.send('/api/strap/agent/command',{name:'lead.success.confirm',input:pending},'',headers)).status,403)
  assert.equal((await h.send('/api/strap/command',{name:'lead.success.confirm',input:pending},'',headers)).status,401)
  for(const p of [ana,coach])await h.cmd('lead.success.confirm',pending,p.cookie,403)
  assert.equal((await h.state()).version,version)
  const inputs=[confirm(morning),confirm(evening)],responses=await Promise.all(inputs.map(input=>h.send('/api/strap/command',{name:'lead.success.confirm',input},h.owner)))
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409])
  const winner=responses.findIndex(r=>r.status===200),queued=responses[winner].value.result ?? responses[winner].value
  assert.equal((await h.state()).pipeline.successTasks.length,1)
  assert.equal(queued.ownerId,(await h.state()).actor.id);assert.ok(queued.opportunities.length)
  await refused(inputs[1-winner],'success_frequency_cap')
  assert.deepEqual(await h.cmd('lead.success.confirm',inputs[winner]),queued,'captured owner confirmation replays once')
  await refused({...inputs[winner],note:'Changed captured confirmation'},'success_request_changed')
  for(const p of [ana,coach,frozen,unavailable,cancelled])assert.equal((await h.state(p.cookie)).pipeline,null)
  const context=await h.send('/api/strap/agent/context',undefined,'',headers);assert.equal(context.value.pipeline,null)
  const exit=await h.send('/api/strap/exit.json',undefined,h.owner)
  assert.ok(exit.value.tables.st_records.some(r=>r.kind==='successTask'&&r.id===queued.id))
  assert.ok(exit.value.tables.st_records.some(r=>r.kind==='successProposal'&&r.id===morning.id))
  assert.equal(exit.value.tables.st_agent_keys,undefined)
  const browserProof=await import('./leads-browser.mjs')
  await browserProof.successBrowser(h,{ana,proposal:winner===0?evening:morning,queued})
  const after=await h.state()
  assert.equal(after.pipeline.successTasks.length,1)
  assert.equal(await h.db.prepare('SELECT count(*) AS n FROM rer_mail_development_outbox').first('n'),mailBefore)
  assert.deepEqual(after.charges,moneyBefore.charges);assert.deepEqual(after.payments,moneyBefore.payments)
  assert.deepEqual(after.memberMessages,moneyBefore.memberMessages);assert.deepEqual(after.marketingMessages,moneyBefore.marketingMessages)
  assert.equal((await h.state(ana.cookie)).memberMessages.length,0,'no in-app outreach is sent')
  await recoveryOfferCases(h,{ana,coach,staff,other:cancelled,queued,remainingProposal:winner===0?evening:morning,confirm,headers,consent,agent,yoga})
  const stale=confirm((await agent()).proposals.find(p=>p.lastBookingId===task.lastBookingId))
  await h.cmd('agent.revoke',{id:key.id})
  const revokedVersion=(await h.state()).version
  assert.equal((await h.send('/api/strap/agent/command',{name:'lead.success.prepare',input:{personId:ana.id,channel:'inApp'}},'',headers)).status,401)
  assert.equal((await h.state()).version,revokedVersion)
  return {stale,erase:async()=>{
    // A ripe invoice is a positive control: private success work must not run
    // unrelated financial or notice processing; the ordinary owner refresh does.
    const billed=await h.cmd('person.save',{name:'Synthetic billing control',email:'synthetic-strap-billing'+String.fromCharCode(64)+'studio.example',role:'member',active:true})
    await h.cmd('person.invite',{id:billed.id});billed.cookie=await h.signIn(billed.email)
    const duePack=await h.cmd('pack.approve',{id:(await h.cmd('pack.prepare',{personId:billed.id,credits:2,amountCents:1300,expiresAt:new Date(Date.now()+86400000).toISOString()})).id})
    const terms=await h.cmd('plan.recurring.prepare',{packId:duePack.id,intervalMonths:1,requestId:'synthetic-strap-isolated-billing'})
    await h.cmd('plan.recurring.accept',{id:terms.id,key:terms.key},billed.cookie)
    await jump(new Date(Date.parse(terms.firstDueAt)+60000).toISOString())
    const before=await h.state(),mail=await h.db.prepare('SELECT count(*) AS n FROM rer_mail_development_outbox').first('n')
    const currentKey=await h.cmd('agent.create',{label:'Synthetic isolated success preparation'})
    const isolated=await h.send('/api/strap/agent/command',{name:'lead.success.prepare',input:{personId:frozen.id,channel:'inApp'}},'',{authorization:'Bearer '+currentKey.token})
    assert.equal(isolated.status,200,isolated.text)
    const currentRule=(await h.state()).pipeline.successRule
    await h.cmd('lead.success.rule.save',{enabled:true,version:currentRule.version,maxPer30Days:1})
    const after=await h.state()
    assert.deepEqual(after.charges,before.charges);assert.deepEqual(after.packs,before.packs);assert.deepEqual(after.recurring.invoices,before.recurring.invoices)
    assert.equal(await h.db.prepare('SELECT count(*) AS n FROM rer_mail_development_outbox').first('n'),mail)
    await h.cmd('lead.recovery.process',{})
    assert.equal((await h.state()).recurring.invoices.filter(i=>i.recurringTermsId===terms.id).length,1,'ordinary processing proves the invoice was due')
    const {privacyDecision,verifiedPrivacyRequest}=await import('./privacy-journey.mjs')
    const request=await verifiedPrivacyRequest(h,ana,'erasure','-success-review')
    const review=await h.cmd('privacy.erase.prepare',{id:request.id,...privacyDecision,obligations:'retain'})
    assert.ok(review.inventory.some(r=>r.kind==='successTask'))
    await h.cmd('privacy.erase.confirm',{id:review.id,confirm:true})
    const state=await h.state();assert.equal(state.pipeline.successTasks.length,0);assert.equal(state.pipeline.successProposals.length,0)
    await h.cmd('lead.success.confirm',inputs[winner],h.owner,404)
    await h.cmd('lead.success.prepare',{personId:ana.id,channel:'inApp'},h.owner,404)
    await h.state(ana.cookie,401)
  }}
}

async function recoveryOfferCases(h,{ana,coach,staff,other,queued,remainingProposal,confirm,headers,consent,agent,yoga}) {
  const prepare='lead.success.offer.prepare',send='lead.success.offer.send',accept='attendance.plan.accept',staffAccept=accept+'.staff'
  const taskInput={id:queued.id}
  const noWrite=async (name,input,cookie,status,error)=>{
    const version=(await h.state()).version
    const result=await h.cmd(name,input,cookie,status)
    if(error)assert.equal(result.error,error)
    assert.equal((await h.state()).version,version)
  }
  const credits=async p=>(await h.state(p.cookie)).packs.reduce((sum,pack)=>sum+pack.remaining,0)
  const page=async (path,p)=>{const response=await h.send(path,undefined,p?.cookie ?? h.owner);assert.equal(response.status,200);return response.text}
  const start=new Date(Date.parse(yoga[4].start)+86400000)
  const monday=new Date(start);monday.setUTCDate(start.getUTCDate()-(start.getUTCDay()+6)%7)
  const publish=async (title,hours,locationId='studio')=>{
    const at=Date.parse(start)+hours*3600000
    const input={week:monday.toISOString().slice(0,10),classes:[{title,service:'Recovery Yoga',room:title,instructorId:coach.id,
      capacity:1,locationId,start:new Date(at).toISOString(),end:new Date(at+1800000).toISOString()}]}
    return (await h.cmd('classes.publish',{id:(await h.cmd('classes.prepare',input)).id})).classes[0]
  }
  const last=await publish('Recovery last seat',0),fallback=await publish('Recovery second choice',1),staffClass=await publish('Recovery desk choice',2)
  const availability=async (...entries)=>{
    const previous=(await h.state(ana.cookie)).attendancePlans.availability[0]
    await h.cmd('attendance.availability.save',{version:previous?.version ?? 0,locationIds:['studio'],
      windows:entries.map(c=>({start:c.start,end:c.end}))},ana.cookie)
  }
  await noWrite(prepare,taskInput,h.owner,409,'member_availability_required')
  await availability(last,fallback)
  await noWrite(prepare,taskInput,ana.cookie,403)
  assert.equal((await h.send('/api/strap/agent/command',{name:prepare,input:taskInput},'',headers)).status,403)
  const preview=await h.cmd(prepare,taskInput)
  assert.deepEqual(preview.choices.map(c=>c.classId),[last.id,fallback.id])
  const anaBefore=await credits(ana),otherBefore=await credits(other)
  const selectLast={id:preview.id,classId:last.id}
  await noWrite(accept,selectLast,ana.cookie,404)
  assert.equal((await h.state(ana.cookie)).attendancePlans.offers.length,0)
  const review=await page('/app/leads#attendance-review')
  assert.match(review,/Review in-app recovery offer/)
  assert.match(review,/Recovery last seat/)
  const beforeSend = await page('/app/profile',ana)
  assert.doesNotMatch(beforeSend,/name=attendance\.plan\.accept/)
  assert.doesNotMatch(beforeSend,/Book Recovery last seat/)
  const approval={...taskInput,key:preview.reviewKey}
  await noWrite(send,approval,ana.cookie,403)
  assert.equal((await h.send('/api/strap/agent/command',{name:send,input:approval},'',headers)).status,403)
  await consent(false)
  await noWrite(send,approval,h.owner,409,'success_permission_required')
  await consent(true)
  await noWrite(send,approval,h.owner,409,'recovery_offer_preview_changed')
  const refreshed=await h.cmd(prepare,taskInput),approved={...taskInput,key:refreshed.reviewKey}
  await availability(last)
  await noWrite(send,approved,h.owner,409,'recovery_offer_preview_changed')
  await availability(last,fallback)
  const beforeRuleChange=await h.cmd(prepare,taskInput)
  const cap=(await h.state()).pipeline.successRule
  await h.cmd('lead.success.rule.save',{version:cap.version,enabled:true,maxPer30Days:cap.maxPer30Days})
  await noWrite(send,{...taskInput,key:beforeRuleChange.reviewKey},h.owner,409,'recovery_offer_preview_changed')
  const ready=await h.cmd(prepare,taskInput)
  const sendInput={...taskInput,key:ready.reviewKey}
  const mailBefore=await h.db.prepare('SELECT count(*) AS n FROM rer_mail_development_outbox').first('n')
  const { recoveryConversationBrowser,recoveryBookingBrowser }=await import('./leads-browser.mjs')
  let temporaryBooking
  await recoveryConversationBrowser(h,{ana,task:queued,offer:ready,takeSeat:async()=>{
    assert.equal(await h.db.prepare('SELECT count(*) AS n FROM rer_mail_development_outbox').first('n'),mailBefore)
    temporaryBooking=await h.cmd('booking.book',{classId:fallback.id},other.cookie)
  }})
  assert.equal((await h.state(ana.cookie)).bookings.some(b=>b.classId===fallback.id),false)
  await h.cmd('booking.cancel',{id:temporaryBooking.id},other.cookie)
  const [message]=(await h.state(ana.cookie)).memberMessages
  assert.deepEqual(await h.cmd(send,sendInput),message)
  assert.equal(await credits(ana),anaBefore)
  const delivered=await h.state(ana.cookie)
  assert.deepEqual(delivered.memberMessages,[message])
  assert.equal(delivered.attendancePlans.offers[0].reviewKey,undefined)
  assert.equal(delivered.attendancePlans.offers[0].reviewBasis,undefined)
  const conversation=await page('/app/profile',ana)
  assert.match(conversation,/Studio conversation/)
  assert.match(conversation,/Book Recovery last seat/)
  assert.doesNotMatch(conversation,/Confirmed routine evidence/)
  assert.doesNotMatch(await page('/app/profile',other),/Book Recovery last seat/)
  await noWrite(accept,selectLast,other.cookie,404)
  await noWrite(accept,{...selectLast,classId:staffClass.id},ana.cookie,409,'class_not_offered')

  const race=await Promise.all([
    h.send('/api/strap/command',{name:accept,input:selectLast},ana.cookie),
    h.send('/api/strap/command',{name:'booking.book',input:{classId:last.id}},other.cookie)
  ])
  assert.ok(race.every(r=>[200,409].includes(r.status)),JSON.stringify(race.map(r=>r.value)))
  const seats=(await h.state()).bookings.filter(b=>b.classId===last.id&&b.status==='booked')
  assert.equal(seats.length,1)
  const won=seats[0].personId===ana.id
  assert.equal(await credits(ana),anaBefore-Number(won))
  assert.equal(await credits(other),otherBefore-Number(!won))
  if(!won) {
    await noWrite(accept,selectLast,ana.cookie,409,'attendance_choice_unavailable')
    assert.match(await page('/app/profile',ana),/Unavailable now/)
  }
  const selected={id:ready.id,classId:won?last.id:fallback.id}
  const booked=await h.cmd(accept,selected,ana.cookie)
  assert.equal(booked.status,'booked')
  for(let i=0;i<2;i++)assert.deepEqual(await h.cmd(accept,selected,ana.cookie),booked)
  assert.equal(await credits(ana),anaBefore-1)
  const bookedState=await h.state(ana.cookie)
  assert.equal(bookedState.notices.filter(n=>n.id==='notice:confirmation:'+booked.id).length,1)
  assert.match(await page('/app/profile',ana),/Booked from this offer/)
  await noWrite(accept,{...selected,classId:won?fallback.id:last.id},ana.cookie,409,'attendance_plan_closed')

  const rule=(await h.state()).pipeline.successRule
  await h.cmd('lead.success.rule.save',{enabled:true,version:rule.version,maxPer30Days:2})
  const second=(await agent()).proposals.find(p=>p.patternKey===remainingProposal.patternKey)
  const staffTask=await h.cmd('lead.success.confirm',confirm(second))
  await availability(staffClass)
  const lowerCap=await h.cmd('lead.success.rule.save',{enabled:true,version:rule.version+1,maxPer30Days:1})
  await noWrite(prepare,{id:staffTask.id},h.owner,409,'success_frequency_cap')
  await h.cmd('lead.success.rule.save',{enabled:true,version:lowerCap.version,maxPer30Days:2})
  const staffOffer=await h.cmd(prepare,{id:staffTask.id})
  await h.cmd(send,{id:staffTask.id,key:staffOffer.reviewKey})
  await h.cmd('member.record.grant',{personId:staff.id,enabled:true,canCreate:false,memberIds:[ana.id]})
  staff.cookie=await h.signIn(staff.email);await h.enroll(staff.cookie)
  const grant={personId:staff.id,enabled:true,memberIds:[ana.id],locationIds:['studio']}
  const staffInput={id:staffOffer.id,classId:staffClass.id,requestId:'synthetic-strap-recovery-desk',channel:'phone'}
  await noWrite(staffAccept,staffInput,staff.cookie,403)
  await h.cmd('attendance.booking.grant',grant)
  const formRequestId=await recoveryBookingBrowser(h,{ana,staff,staffOffer})
  const staffBooking=(await h.state(ana.cookie)).bookings.find(b=>b.classId===staffClass.id)
  assert.equal(staffBooking.status,'booked')
  const exactStaffInput={...staffInput,requestId:formRequestId}
  await noWrite(staffAccept,staffInput,staff.cookie,409,'attendance_plan_closed')
  const audit=(await h.state()).staffActions.filter(a=>a.command===staffAccept&&a.after?.id===staffBooking.id)
  assert.equal(audit.length,1)
  assert.deepEqual(await h.cmd(staffAccept,exactStaffInput,staff.cookie),audit[0].after)
  assert.deepEqual([audit[0].actorRole,audit[0].personId,audit[0].right,audit[0].channel,audit[0].before.status,audit[0].after.status],
    ['front-desk',ana.id,'booking','phone','offered','booked'])
  assert.equal(audit[0].actorId,(await h.state(staff.cookie)).actor.id)
  assert.equal(await credits(ana),anaBefore-2)
  const exit=await h.send('/api/strap/exit.json',undefined,h.owner)
  assert.equal(exit.status,200)
  const portable=new Map(exit.value.tables.st_records.map(row=>[row.id,JSON.parse(row.data)]))
  assert.deepEqual(portable.get(message.id),message)
  assert.equal(portable.get(queued.id).offerId,ready.id)
  assert.equal(portable.get(message.attendancePlanId).bookingId,booked.id)
  assert.deepEqual(portable.get(booked.id),booked)
  assert.match(await page('/app/profile',ana),/Booked from this offer · Recovery desk choice/)
  const remote=await h.cmd('location.save',{name:'Recovery west studio',timeZone:'America/Los_Angeles'})
  await h.cmd('pack.locations.set',{id:staffBooking.packId,eligibleLocations:['studio',remote.id],reason:'Both studios available'})
  const moveTarget=await publish('Recovery moved class',3,remote.id)
  const moved=await h.cmd('booking.move',{id:staffBooking.id,classId:moveTarget.id},ana.cookie)
  assert.equal(moved.id,staffBooking.id)
  assert.match(await page('/app/profile',ana),/Booking moved · Recovery moved class.*P[DS]T.*Recovery west studio/)
  const staffView=(await h.state(staff.cookie)).attendancePlans.offers.find(offer=>offer.id===staffOffer.id)
  assert.equal(staffView.result,null)
  await h.cmd('attendance.booking.grant',{...grant,enabled:false})
  await noWrite(staffAccept,exactStaffInput,staff.cookie,403)
  for(const booking of [booked,staffBooking])await h.cmd('booking.cancel',{id:booking.id},ana.cookie)
  assert.match(await page('/app/profile',ana),/Booking cancelled · Recovery moved class/)
}

test('LEAD-007: approved in-app offers preserve waitlist priority, consent, capacity, frequency, incentive budget and audited staff acceptance',{timeout:process.env.STRAP_PROOF_DIR?240000:120000},()=>run(async h=>{
  await h.confirmSetup(h.owner)
  await h.cmd('studio.save',{location:'Brooklyn studio',timeZone:'America/New_York'})
  const coach=await h.person('OfferCoach','instructor'),initial=await h.person('OfferInitial'),second=await h.person('OfferSecond'),third=await h.person('OfferThird'),waiter=await h.person('OfferWaiter')
  const audience=[];for(const name of ['OfferAna','OfferBen','OfferCy','OfferSuppressed','OfferOtherClass'])audience.push(await h.person(name))
  for(const p of [initial,second,third,waiter,...audience])await h.cmd('pack.approve',{id:(await h.cmd('pack.prepare',{personId:p.id,credits:5,amountCents:10000,expiresAt:'2099-12-31T00:00:00Z'})).id})
  for(const p of audience)if(p!==audience[3])await h.cmd('preferences.save',{revision:0,requestId:'synthetic-strap-1',marketingInApp:true,consentStatement:'I want studio class offers in my account',...(p===audience[4]?{preferredClasses:'Pilates'}:{preferredClasses:'Offer Yoga'})},p.cookie)
  await h.cmd('waitlist.save',{mode:'offer',claimMinutes:30,lateWindow:'promote'})
  const start=new Date(Date.now()+60*60000).toISOString(),d=new Date(start),week=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()-(d.getUTCDay()+6)%7)).toISOString().slice(0,10)
  const entry=(await h.cmd('classes.publish',{id:(await h.cmd('classes.prepare',{week,classes:[{title:'Offer Yoga',service:'Offer Yoga',room:'Offer room',start,end:new Date(Date.parse(start)+45*60000).toISOString(),capacity:3,instructorId:coach.id}]})).id})).classes[0]
  const booked=[];for(const p of [initial,second,third])booked.push(await h.cmd('booking.book',{classId:entry.id},p.cookie))
  const waiting=await h.cmd('booking.book',{classId:entry.id},waiter.cookie);assert.equal(waiting.status,'waitlisted')
  for(let i=0;i<2;i++)await h.cmd('booking.cancel',{id:booked[i].id},[initial,second][i].cookie)
  assert.equal((await h.state(waiter.cookie)).bookings.find(b=>b.id===waiting.id).status,'offered','the first opened seat is held for the waiter')
  const prepare={classId:entry.id,personIds:audience.map(p=>p.id),leadMinutes:1440,maxPer30Days:1,incentiveCents:200,budgetCents:200,text:'A place opened in your preferred yoga class.'}
  const preview=await h.cmd('lead.empty.prepare',prepare)
  assert.equal(preview.audience.filter(r=>!r.reason).length,3)
  assert.equal(preview.audience.find(r=>r.personId===audience[3].id).reason,'permission_denied')
  assert.equal(preview.audience.find(r=>r.personId===audience[4].id).reason,'class_preference_mismatch')
  for(const p of [audience[0],coach])await h.cmd('lead.empty.approve',{id:preview.id,key:preview.key},p.cookie,403)
  const version=(await h.state()).version
  await h.cmd('lead.empty.approve',{id:preview.id,key:'changed'},h.owner,409);assert.equal((await h.state()).version,version)
  await h.cmd('lead.empty.approve',{id:preview.id,key:preview.key})
  assert.equal((await h.state()).emptyPlaces.offers.length,3)
  const ownOffers=await Promise.all(audience.slice(0,3).map(async p=>(await h.state(p.cookie)).emptyPlaces.offers[0]))
  for(let i=0;i<3;i++){assert.equal(ownOffers[i].personId,audience[i].id);assert.equal((await h.state(audience[i].cookie)).emptyPlaces.campaigns.length,0)}
  await h.cmd('lead.empty.accept',{id:ownOffers[0].id,requestId:'foreign'},audience[1].cookie,404)
  if(process.env.STRAP_PROOF_DIR)await(await import('./leads-browser.mjs')).emptyPlacesBrowser(h,{member:audience[0],preview,offer:ownOffers[0]})
  const results=await Promise.all(ownOffers.map((offer,i)=>h.send('/api/strap/command',{name:'lead.empty.accept',input:{id:offer.id,requestId:'synthetic-strap-race-'+i}},audience[i].cookie)))
  assert.equal(results.filter(r=>r.status===200).length,1)
  assert.ok(results.every(r=>[200,409].includes(r.status)))
  let state=await h.state();const accepted=state.emptyPlaces.offers.find(o=>o.status==='accepted')
  assert.equal(state.bookings.filter(b=>b.classId===entry.id&&b.status==='booked').length,2)
  assert.equal(state.bookings.find(b=>b.id===waiting.id).status,'offered','the invitation cannot spend the waiter’s held seat')
  assert.equal(state.emptyPlaces.offers.filter(o=>o.status==='accepted').reduce((sum,o)=>sum+o.reservedCents,0),200)
  const loser=ownOffers.find(o=>o.id!==accepted.id),loserMember=audience.find(p=>p.id===loser.personId)
  await h.cmd('lead.empty.accept',{id:loser.id,requestId:'retry-with-capacity-full'},loserMember.cookie,409)
  await h.cmd('booking.offer.accept',{id:waiting.id},waiter.cookie)
  assert.equal((await h.state()).bookings.filter(b=>b.classId===entry.id&&b.status==='booked').length,3)
  const acceptedMember=audience.find(p=>p.id===accepted.personId)
  assert.equal((await h.cmd('lead.empty.accept',{id:accepted.id,requestId:accepted.requestId},acceptedMember.cookie)).id,accepted.bookingId)
  const lostOffer=ownOffers.find(o=>o.id!==accepted.id && o.id!==loser.id),lostMember=audience.find(p=>p.id===lostOffer.personId)
  const prefs=(await h.state(lostMember.cookie)).memberPreferences.preference
  await h.cmd('preferences.save',{revision:prefs.revision,requestId:'synthetic-strap-optout',marketingInApp:false},lostMember.cookie)
  assert.equal((await h.state(lostMember.cookie)).emptyPlaces.offers[0].unavailableReason,'permission_denied')
  await h.cmd('lead.empty.accept',{id:lostOffer.id,requestId:'suppressed'},lostMember.cookie,409)
  const capped=await h.cmd('lead.empty.prepare',prepare)
  assert.ok(capped.audience.filter(r=>r.personId!==audience[3].id&&r.personId!==audience[4].id).every(r=>r.reason))
  // Free a seat but retain the spent reservation. A new audience member cannot
  // spend this campaign budget a second time, even after a class cancellation.
  await h.cmd('booking.cancel',{id:booked[2].id},third.cookie)
  await h.cmd('lead.empty.accept',{id:loser.id,requestId:'retry-with-seat'},loserMember.cookie,409)
  await h.cmd('lead.empty.settle',{id:accepted.id,requestId:'too-soon'},h.owner,409)
  const exit=await h.send('/api/strap/exit.json',undefined,h.owner)
  assert.equal(exit.value.tables.st_records.filter(r=>r.kind==='emptyPlaceOffer').length,3)
  assert.equal((await h.state(coach.cookie)).emptyPlaces.offers.length,0)
  assert.equal((await h.send('/app/leads',undefined,acceptedMember.cookie)).status,403)
  const deskMember=await h.person('OfferDeskMember');await h.cmd('pack.approve',{id:(await h.cmd('pack.prepare',{personId:deskMember.id,credits:2,amountCents:4000,expiresAt:'2099-12-31T00:00:00Z'})).id});
  await h.cmd('preferences.save',{revision:0,requestId:'synthetic-strap-desk',marketingInApp:true,consentStatement:'Please offer me available studio classes'},deskMember.cookie);
  const deskPreview=await h.cmd('lead.empty.prepare',{...prepare,personIds:[deskMember.id],incentiveCents:0,budgetCents:0});await h.cmd('lead.empty.approve',{id:deskPreview.id,key:deskPreview.key});
  const deskOffer=(await h.state(deskMember.cookie)).emptyPlaces.offers[0];
  if(process.env.STRAP_PROOF_DIR) await(await import('./leads-browser.mjs')).emptyPlacesBrowser(h,{member:deskMember,preview:deskPreview,offer:deskOffer,acceptAt390:true});
  else await h.cmd('lead.empty.accept',{id:deskOffer.id,requestId:'synthetic-strap-desk-accept',channel:'phone'});
  const deskState=await h.state(),deskAccepted=deskState.emptyPlaces.offers.find(o=>o.id===deskOffer.id);
  const audits=deskState.staffActions.filter(a=>a.command==='lead.empty.accept'&&a.personId===deskMember.id);
  assert.equal(audits.length,1);assert.equal(audits[0].right,'booking');assert.equal(audits[0].channel,'phone');assert.equal(audits[0].after.id,deskAccepted.bookingId);
  assert.equal((await h.send('/app/people?person='+deskMember.id,undefined,h.owner)).status,200,'the canonical new action renders in shared history');
  const rewardMember=await h.person('OfferRewardMember');await h.cmd('pack.approve',{id:(await h.cmd('pack.prepare',{personId:rewardMember.id,credits:2,amountCents:4000,expiresAt:'2099-12-31T00:00:00Z'})).id});
  await h.cmd('preferences.save',{revision:0,requestId:'synthetic-strap-reward',marketingInApp:true,consentStatement:'Please offer me studio classes'},rewardMember.cookie);
  const rewardStart=new Date(Date.now()+5000).toISOString(),rd=new Date(rewardStart),rewardWeek=new Date(Date.UTC(rd.getUTCFullYear(),rd.getUTCMonth(),rd.getUTCDate()-(rd.getUTCDay()+6)%7)).toISOString().slice(0,10);
  const rewardClass=(await h.cmd('classes.publish',{id:(await h.cmd('classes.prepare',{week:rewardWeek,classes:[{title:'Reward class',room:'Reward room',start:rewardStart,end:new Date(Date.parse(rewardStart)+1000).toISOString(),capacity:2,instructorId:coach.id}]})).id})).classes[0];
  const rewardPreview=await h.cmd('lead.empty.prepare',{...prepare,classId:rewardClass.id,personIds:[rewardMember.id]});await h.cmd('lead.empty.approve',{id:rewardPreview.id,key:rewardPreview.key});
  const rewardOffer=(await h.state(rewardMember.cookie)).emptyPlaces.offers[0],rewardBooking=await h.cmd('lead.empty.accept',{id:rewardOffer.id,requestId:'synthetic-strap-reward-accept'},rewardMember.cookie);
  await h.cmd('attendance.checkin',{id:rewardBooking.id},coach.cookie);
  await h.cmd('lead.empty.settle',{id:rewardOffer.id,requestId:'synthetic-strap-member-reward'},rewardMember.cookie,403);
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,Date.parse(rewardClass.end)-Date.now()+20)));
  const rewarded=await h.cmd('lead.empty.settle',{id:rewardOffer.id,requestId:'synthetic-strap-owner-reward'});
  assert.equal(rewarded.rewardCostCents,200);await h.cmd('lead.empty.settle',{id:rewardOffer.id,requestId:'synthetic-strap-owner-reward'});
  assert.deepEqual((await h.state()).charges.filter(c=>c.reason==='empty_place_incentive').map(c=>c.amountCents),[-200]);
  assert.equal((await h.send('/app/people?person='+rewardMember.id,undefined,h.owner)).status,200);


}))

test('LEAD-003: real intro purchases receive approved welcome and preparation, attended offers stop on reply opt-out or native membership conversion',{timeout:process.env.STRAP_PROOF_DIR?240000:120000},()=>run(async h=>{
  await h.confirmSetup(h.owner);await h.cmd('studio.save',{location:'Brooklyn studio',timeZone:'America/New_York'})
  const coach=await h.person('NurtureCoach','instructor'),ana=await h.person('NurtureAna'),ben=await h.person('NurtureBen'),cy=await h.person('NurtureCy'),desk=await h.person('NurtureDesk'),payer=await h.person('NurturePayer')
  const intro=await h.cmd('intro.offer.save',{name:'First week yoga',days:7,credits:2,amountCents:2000,eligibility:'new',limit:'person',eligibleServices:['Nurture Yoga']})
  const sequence=await h.cmd('lead.nurture.save',{introOfferId:intro.id,welcome:'Welcome to your first week.',guidance:'Bring water and arrive ten minutes early. Your first class and current waiver are in Classes.',offerText:'Continue your practice with the exact finite membership below.',planName:'30-day Yoga',days:30,amountCents:9000})
  await h.cmd('lead.nurture.review',{},ana.cookie,403)
  for(const p of [ana,ben,cy,desk]) {
    await h.cmd('preferences.save',{revision:0,requestId:'synthetic-strap-nurture-consent',marketingInApp:true,consentStatement:'Send me intro welcome and membership offers in my account'},p.cookie)
    await h.cmd('intro.identity.verify',{personId:p.id,householdChecked:true,reason:'Owner verified new client and household eligibility'})
    const preview=await h.cmd('intro.preview',{offerId:intro.id,requestId:'synthetic-strap-intro'},p.cookie)
    await h.cmd('intro.purchase',{id:preview.id,key:preview.key,confirm:true},p.cookie)
  }
  const home=await h.cmd('household.save',{name:'Nurture household'});await h.cmd('household.participant.add',{id:home.id,personId:ana.id});await h.cmd('household.payer.propose',{id:home.id,payerId:payer.id});await h.cmd('household.payer.accept',{id:home.id},payer.cookie)
  const mailCount=()=>h.db.prepare('SELECT count(*) AS n FROM rer_mail_development_outbox').first('n'),beforeMail=await mailCount()
  let reviewed=await h.cmd('lead.nurture.review',{})
  assert.equal(reviewed.enrollments.length,4);assert.equal(reviewed.tasks.length,4);assert.equal(reviewed.offers.length,0)
  for(const p of [ana,ben,cy,desk]) {
    const own=(await h.state(p.cookie)).nurture
    assert.equal(own.messages.length,2);assert.deepEqual(new Set(own.messages.map(m=>m.step)),new Set(['welcome','first-visit-guidance']))
    assert.equal(own.tasks.length,0);assert.equal(own.sequences.length,0);assert.ok(own.enrollments.every(e=>e.personId===p.id))
    assert.ok(own.messages.every(m=>m.introSaleId && m.nurtureEnrollmentId))
  }
  await h.cmd('lead.nurture.review',{});assert.equal((await h.state(ana.cookie)).nurture.messages.length,2)
  const start=new Date(Date.now()+8000).toISOString(),d=new Date(start),week=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()-(d.getUTCDay()+6)%7)).toISOString().slice(0,10)
  const entry=(await h.cmd('classes.publish',{id:(await h.cmd('classes.prepare',{week,classes:[{title:'Nurture Yoga',service:'Nurture Yoga',room:'Nurture room',start,end:new Date(Date.parse(start)+1000).toISOString(),capacity:4,instructorId:coach.id}]})).id})).classes[0]
  for(const p of [ana,ben,cy,desk]){const b=await h.cmd('booking.book',{classId:entry.id},p.cookie);await h.cmd('attendance.checkin',{id:b.id},coach.cookie)}
  assert.equal((await h.cmd('lead.nurture.review',{})).offers.length,0,'future check-ins cannot trigger a completed-visit offer')
  const cp=(await h.state(cy.cookie)).memberPreferences.preference
  await h.cmd('preferences.save',{revision:cp.revision,requestId:'synthetic-strap-nurture-off',marketingInApp:false},cy.cookie)
  assert.equal((await h.state(cy.cookie)).nurture.enrollments[0].status,'stopped')
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,Date.parse(entry.end)-Date.now()+20)))
  reviewed=await h.cmd('lead.nurture.review',{});assert.equal(reviewed.offers.length,3)
  const offer=reviewed.offers.find(o=>o.personId===ana.id),other=reviewed.offers.find(o=>o.personId===ben.id)
  assert.equal(offer.terms.amountCents,9000);assert.equal(offer.terms.renewsAutomatically,false)
  assert.equal(offer.bookingId,(await h.state(ana.cookie)).bookings[0].id)
  assert.equal(await mailCount(),beforeMail,'nurture review never uses the authentication mail outbox; welcome and guidance are actual in-app records')
  if(process.env.STRAP_PROOF_DIR)await(await import('./leads-browser.mjs')).nurtureBrowser(h,{member:ana,offer,staffOffer:reviewed.offers.find(o=>o.personId===desk.id)})
  await h.cmd('member.message.send',{requestId:'synthetic-strap-intro-reply',text:'Please pause sales follow-up while I discuss the schedule.'},ben.cookie)
  assert.equal((await h.state(ben.cookie)).nurture.offers[0].status,'suppressed')
  await h.cmd('lead.nurture.purchase',{id:other.id,key:other.key,confirm:true,requestId:'synthetic-strap-obsolete'},ben.cookie,409)
  const purchase={id:offer.id,key:offer.key,confirm:true,requestId:'synthetic-strap-convert'}
  const version=(await h.state()).version
  await h.cmd('lead.nurture.purchase',{...purchase,key:'changed'},ana.cookie,409);assert.equal((await h.state()).version,version)
  await h.cmd('lead.nurture.purchase',purchase,ben.cookie,404)
  const membership=await h.cmd('lead.nurture.purchase',purchase,ana.cookie)
  assert.equal(membership.entitlement.kind,'unlimited');assert.equal(membership.amountCents,9000)
  assert.equal((await h.cmd('lead.nurture.purchase',purchase,ana.cookie)).id,membership.id)
  const after=await h.state(),anaEnrollment=after.nurture.enrollments.find(e=>e.personId===ana.id)
  assert.equal(anaEnrollment.status,'stopped');assert.equal(anaEnrollment.stopReason,'membership_purchased')
  const renewalCharge=after.charges.filter(c=>c.reason==='nurture_membership'&&c.forPersonId===ana.id);assert.equal(renewalCharge.length,1);assert.equal(renewalCharge[0].personId,payer.id,'finite lifecycle sales retain the payer’s own accepted household responsibility')
  const beforeReview=after.nurture.messages.length
  await h.cmd('lead.nurture.review',{});assert.equal((await h.state()).nurture.messages.length,beforeReview)
  const nextStart=new Date(Date.now()+8*86400000).toISOString(),nd=new Date(nextStart),nextWeek=new Date(Date.UTC(nd.getUTCFullYear(),nd.getUTCMonth(),nd.getUTCDate()-(nd.getUTCDay()+6)%7)).toISOString().slice(0,10)
  const next=(await h.cmd('classes.publish',{id:(await h.cmd('classes.prepare',{week:nextWeek,classes:[{title:'After intro Yoga',service:'Nurture Yoga',room:'Nurture room',start:nextStart,end:new Date(Date.parse(nextStart)+3600000).toISOString(),capacity:4,instructorId:coach.id}]})).id})).classes[0]
  assert.equal((await h.cmd('booking.book',{classId:next.id},ana.cookie)).packId,membership.id,'the renewed plan grants real bookable membership access')
  const exit=await h.send('/api/strap/exit.json',undefined,h.owner)
  assert.equal(exit.value.tables.st_records.filter(r=>r.kind==='nurtureEnrollment').length,4)
  assert.equal((await h.state(coach.cookie)).nurture.messages.length,0)
  await h.cmd('lead.nurture.pause',{id:sequence.id})
}))

test('PLAN-001: an intro offer discloses the prorated charge and renews once only after personal acceptance',{timeout:120000},()=>leadsClock(()=>run(async h=>{
  await h.confirmSetup(h.owner)
  await h.cmd('studio.save',{location:'Brooklyn studio',timeZone:'America/New_York'})
  const coach=await h.person('MonthlyCoach','instructor'),member=await h.person('MonthlyMember'),unaccepted=await h.person('MonthlyUnaccepted')
  const intro=await h.cmd('intro.offer.save',{name:'Try Mat Yoga',days:1,credits:1,amountCents:2000,eligibility:'new',limit:'person',eligibleServices:['Mat Yoga']})
  const sequence={introOfferId:intro.id,welcome:'Welcome to the studio.',guidance:'Bring your mat.',offerText:'Keep practicing with monthly access.',planName:'Monthly Mat Yoga',membershipType:'monthly',amountCents:18900}
  await h.cmd('lead.nurture.save',sequence,coach.cookie,403)
  await h.cmd('lead.nurture.save',sequence)
  const sales=[]
  for(const p of [member,unaccepted]) {
    await h.cmd('preferences.save',{revision:0,requestId:'monthly-consent',marketingInApp:true,consentStatement:'Send me intro and membership offers in my account'},p.cookie)
    await h.cmd('intro.identity.verify',{personId:p.id,householdChecked:true,reason:'Verified new client'})
    const preview=await h.cmd('intro.preview',{offerId:intro.id,requestId:'monthly-intro'},p.cookie)
    sales.push(await h.cmd('intro.purchase',{id:preview.id,key:preview.key,confirm:true},p.cookie))
  }
  const start=new Date(Date.now()+4000).toISOString(),end=new Date(Date.parse(start)+1000).toISOString()
  const {classes:[entry]}=await h.cmd('classes.publish',{id:(await h.cmd('classes.prepare',{week:'2032-03-08',classes:[{title:'Mat Yoga',room:'Mat room',start,end,capacity:2,instructorId:coach.id}]})).id})
  for(const p of [member,unaccepted]) {
    const booking=await h.cmd('booking.book',{classId:entry.id},p.cookie)
    await h.cmd('attendance.checkin',{id:booking.id},coach.cookie)
  }
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,Date.parse(end)-Date.now()+25)))
  const {offers}=await h.cmd('lead.nurture.review',{})
  const offer=offers.find(o=>o.personId===member.id)
  assert.equal(offers.length,2)
  const {terms}=offer,firstDueAt='2032-04-01T04:00:00.000Z'
  assert.equal(terms.startsAt,sales[0].expiresAt)
  assert.equal(terms.firstDueAt,firstDueAt,'invoices run on the studio clock after the daylight-saving change')
  const cycleStart=Date.parse('2032-03-01T05:00:00Z')
  const expected=Math.round(18900*(Date.parse(firstDueAt)-Date.parse(sales[0].expiresAt))/(Date.parse(firstDueAt)-cycleStart))
  assert.equal(terms.firstChargeCents,expected)
  assert.ok(expected>0 && expected<18900)
  const firstCharge=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(expected/100)
  const page=await h.send('/app/offers',undefined,member.cookie)
  assert.equal(page.status,200)
  for(const label of [firstCharge,'$189.00','Prorated first charge on acceptance','Next invoice','Thu, Apr 1','Stop immediately in one step','Join monthly membership'])
    assert.ok(page.text.includes(label),label)
  assert.ok(page.text.includes('name="confirm" value="true" required'))
  assert.ok((await h.send('/app/packs',undefined,member.cookie)).text.includes('Check Studio offers for your next membership'))
  assert.ok(!(await h.send('/app/offers',undefined,unaccepted.cookie)).text.includes(offer.id))
  const ownerPage=await h.send('/app/leads',undefined,h.owner)
  assert.ok(ownerPage.text.includes('The member can accept these exact terms'))
  assert.ok(!ownerPage.text.includes('Join monthly membership'))
  if(process.env.STRAP_PROOF_DIR)await(await import('./leads-browser.mjs')).introMonthlyBrowser(h,{member,offer,firstCharge})

  const sweep=async()=>{for(let i=0;i<2;i++)await (await h.mf.getWorker()).scheduled({cron:'* * * * *'})}
  await h.cmd('lead.nurture.review',{})
  await sweep()
  const before=await h.state()
  assert.deepEqual(before.charges.map(c=>c.amountCents),[2000,2000])
  assert.deepEqual(before.recurring.terms,[])
  assert.equal(before.staffActions.filter(a=>a.command==='lead.nurture.review'&&a.right==='membership-sale'&&a.after.id===offer.id).length,1)
  const auditPage=await h.send('/app/people?person='+member.id,undefined,h.owner)
  assert.equal(auditPage.status,200)
  assert.ok(auditPage.text.includes('Offer monthly studio invoices'))
  const purchase={id:offer.id,key:offer.key,confirm:true,requestId:'accept-monthly'}
  await h.cmd('lead.nurture.purchase',purchase,h.owner,403)
  await h.cmd('lead.nurture.purchase',purchase,coach.cookie,403)
  await h.cmd('lead.nurture.purchase',purchase,unaccepted.cookie,404)
  await h.cmd('lead.nurture.purchase',{...purchase,key:'changed'},member.cookie,409)
  await h.cmd('lead.nurture.purchase',{...purchase,confirm:false},member.cookie,409)
  assert.deepEqual((await h.state()).charges,before.charges)
  const separate=await h.cmd('plan.recurring.prepare',{packId:sales[0].packId,intervalMonths:1,requestId:'separate-intro-renewal'})
  const form=await h.mf.dispatchFetch(h.origin+'/app/action?name=lead.nurture.purchase&returnTo=%2Fapp%2Foffers',{
    method:'POST',headers:{host:new URL(h.origin).host,origin:h.origin,cookie:member.cookie,'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({...purchase,confirm:'true'}).toString(),redirect:'manual'
  })
  assert.equal(form.status,303)
  assert.equal(form.headers.get('location'),'/app/offers')
  await h.cmd('plan.recurring.accept',{id:separate.id,key:separate.key},member.cookie,409)
  const pack=await h.cmd('lead.nurture.purchase',purchase,member.cookie)
  assert.equal((await h.cmd('lead.nurture.purchase',{...purchase,requestId:'new-retry'},member.cookie)).id,pack.id)
  assert.equal(pack.termStartAt,terms.startsAt)
  assert.equal(pack.expiresAt,firstDueAt)
  const {classes:[next]}=await h.cmd('classes.publish',{id:(await h.cmd('classes.prepare',{week:'2032-03-15',classes:[
    {title:'Mat Yoga',room:'Mat room',start:'2032-03-17T22:00:00Z',end:'2032-03-17T23:00:00Z',capacity:2,instructorId:coach.id}
  ]})).id})
  assert.equal((await h.cmd('booking.book',{classId:next.id},member.cookie)).packId,pack.id)
  const agreement=(await h.state(member.cookie)).recurring.terms.find(t=>t.id===pack.recurringTermsId)
  assert.equal(agreement.acknowledgement.text,terms.consent)
  assert.equal(agreement.acknowledgement.firstChargeCents,expected)
  assert.equal(agreement.acknowledgement.firstDueAt,firstDueAt)
  const charges=async cookie=>(await h.state(cookie)).charges.filter(c=>c.recurringTermsId===agreement.id).map(c=>c.amountCents)
  assert.deepEqual(await charges(member.cookie),[expected])
  await sweep()
  assert.deepEqual(await charges(member.cookie),[expected])

  const clock=process.env.STRAP_RECOVERY_CLOCK
  let offset=Number(await readFile(clock,'utf8'))
  const jump=async target=>{
    offset=Math.ceil((Date.parse(target)-(Date.now()-offset*1000))/1000)
    await writeFile(clock+'.new',String(offset))
    await rename(clock+'.new',clock)
    await new Promise(resolve=>setTimeout(resolve,50))
    await sweep()
    for(const p of [member,unaccepted])p.cookie=await h.signIn(p.email)
  }
  await jump(firstDueAt)
  let renewed=(await h.state(member.cookie)).recurring
  assert.equal(renewed.invoices.length,1)
  assert.equal(renewed.invoices[0].dueAt,firstDueAt)
  assert.equal(renewed.invoices[0].amountCents,18900)
  assert.equal(renewed.terms.find(t=>t.id===agreement.id).nextRenewalAt,'2032-05-01T04:00:00.000Z')
  assert.deepEqual(await charges(member.cookie),[expected,18900])
  const declined=await h.state(unaccepted.cookie)
  assert.deepEqual(declined.charges.map(c=>c.amountCents),[2000])
  assert.deepEqual(declined.recurring.invoices,[])
  assert.equal(declined.nurture.offers[0].status,'suppressed')
  const stopPage=await h.send(terms.stopPath.split('#')[0],undefined,member.cookie)
  assert.ok(stopPage.text.includes('Stop future invoices now'))
  await h.cmd('plan.recurring.stop',{id:agreement.id,requestId:'stop-monthly'},member.cookie)
  await jump('2032-05-01T04:00:00.000Z')
  renewed=(await h.state(member.cookie)).recurring
  assert.equal(renewed.terms.find(t=>t.id===agreement.id).status,'stopped')
  assert.equal(renewed.invoices.length,1)
  assert.deepEqual(await charges(member.cookie),[expected,18900])
}),{date:'2032-03-13T05:00:00Z',pattern:'PLAN-001: an intro offer'}))

test('LEAD-005: approved former-member audiences renew native plans, phone referrals attribute once, rewards reconcile to later visits and opt-outs stay suppressed',{timeout:process.env.STRAP_PROOF_DIR?240000:120000},()=>run(async h=>{
  await h.confirmSetup(h.owner);await h.cmd('studio.save',{location:'Brooklyn studio',timeZone:'America/New_York'})
  const coach=await h.person('WinCoach','instructor'),referrer=await h.person('WinReferrer'),ana=await h.person('WinAna'),ben=await h.person('WinBen'),cy=await h.person('WinCy'),deskFormer=await h.person('WinDeskFormer'),active=await h.person('WinActive'),desk=await h.person('WinDesk')
  const expiresAt=new Date(Date.now()+8000).toISOString()
  for(const p of [ana,ben,cy,deskFormer,active]) {
    await h.cmd('pack.approve',{id:(await h.cmd('pack.prepare',{personId:p.id,credits:2,amountCents:3000,planName:'Original finite plan',expiresAt:p===active?'2099-12-31T00:00:00Z':expiresAt})).id})
    await h.cmd('preferences.save',{revision:0,requestId:'synthetic-strap-win-consent',marketingInApp:true,consentStatement:'Send me studio renewal offers in my account'},p.cookie)
  }
  let phone={personId:referrer.id,friendEmail:ana.email,sourceReference:'Referrer named this friend during a phone call',channel:'phone',requestId:'synthetic-strap-phone-referral'}
  await h.cmd('lead.referral.record',phone,desk.cookie,403)
  await h.cmd('member.record.grant',{personId:desk.id,enabled:true,canCreate:false,memberIds:[referrer.id,active.id]});desk.cookie=await h.signIn(desk.email);await h.enroll(desk.cookie)
  if(process.env.STRAP_PROOF_DIR)phone=await(await import('./leads-browser.mjs')).referralBrowser(h,{desk,referrer,friend:ana,phone})
  const receipt=await h.cmd('lead.referral.record',phone,desk.cookie)
  assert.equal(receipt.referredPersonId,undefined,'front desk never receives an unrelated member identity')
  assert.deepEqual(await h.cmd('lead.referral.record',phone,desk.cookie),receipt)
  let state=await h.state(),phoneReferral=state.winback.referrals.find(r=>r.friendEmail===ana.email)
  assert.equal(phoneReferral.personId,referrer.id);assert.equal(phoneReferral.referredPersonId,null);assert.equal(phoneReferral.status,'pending','front desk records provenance without matching another member');
  const deskState=await h.state(desk.cookie);assert.equal(JSON.stringify(deskState).includes(ana.id),false,'the scoped state and member timeline disclose no matching friend identity');
  let ownerVerification={personId:referrer.id,friendEmail:ana.email,sourceReference:'Owner verified the recorded phone request',channel:'desk',requestId:'synthetic-strap-owner-phone-verification'};
  if(process.env.STRAP_PROOF_DIR)ownerVerification=await(await import('./leads-browser.mjs')).verifyReferralBrowser(h,{referral:phoneReferral,friend:ana,input:ownerVerification});
  await h.cmd('lead.referral.record',ownerVerification);
  phoneReferral=(await h.state()).winback.referrals.find(r=>r.friendEmail===ana.email);assert.equal(phoneReferral.referredPersonId,ana.id);assert.ok(phoneReferral.verifiedAt);
  const duplicateReceipt=await h.cmd('lead.referral.record',{personId:active.id,friendEmail:ana.email,sourceReference:'Different referrer phone submission for owner review',channel:'phone',requestId:'synthetic-strap-private-duplicate'},desk.cookie);
  const unknownReceipt=await h.cmd('lead.referral.record',{personId:active.id,friendEmail:'synthetic-strap-friend@studio.example',sourceReference:'Unmatched friend phone submission for owner review',channel:'phone',requestId:'synthetic-strap-private-unmatched'},desk.cookie);
  assert.deepEqual(Object.keys(duplicateReceipt).sort(),Object.keys(unknownReceipt).sort());assert.equal(duplicateReceipt.attribution,unknownReceipt.attribution);assert.equal(duplicateReceipt.referredPersonId,undefined)
  const audit=state.staffActions.filter(a=>a.command==='lead.referral.record'&&a.actorRole==='front-desk')
  assert.equal(audit.filter(a=>a.requestId===phone.requestId).length,1);assert.equal(audit[0].channel,'phone');assert.equal(audit[0].right,'member-record')
  await h.cmd('lead.referral.record',{...phone,personId:ben.id,requestId:'synthetic-strap-scope-denied'},desk.cookie,403)
  await h.cmd('lead.referral.record',{personId:referrer.id,friendEmail:ben.email,requestId:'synthetic-strap-own-referral'},referrer.cookie)
  const own=(await h.state(referrer.cookie)).winback.referrals
  assert.ok(own.every(r=>!('referredPersonId' in r)&&!('verifiedAt' in r)))
  await h.cmd('lead.referral.record',{personId:referrer.id,friendEmail:ben.email,sourceReference:'Member confirmed the referral at the desk',channel:'desk',requestId:'synthetic-strap-verified-referral'})
  await h.cmd('lead.referral.record',{personId:active.id,friendEmail:ana.email,sourceReference:'Attempted different attribution',channel:'phone',requestId:'synthetic-strap-reassign'},h.owner,409)
  await h.cmd('member.record.grant',{personId:desk.id,enabled:false,canCreate:false,memberIds:[]})
  await h.cmd('lead.referral.record',{...phone,requestId:'synthetic-strap-revoked'},desk.cookie,401)
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,Date.parse(expiresAt)-Date.now()+20)))
  const input={personIds:[ana.id,ben.id,cy.id,deskFormer.id,active.id],planName:'Return for 30 days',days:30,amountCents:8000,eligibleServices:['Winback Yoga'],rewardCents:500,budgetCents:500,cadenceDays:30,offerDays:7,text:'Return to the yoga classes you enjoyed with this exact finite plan.'}
  const stale=await h.cmd('lead.winback.prepare',input)
  assert.equal(stale.audience.filter(r=>!r.reason).length,4);assert.equal(stale.audience.find(r=>r.personId===active.id).reason,'active_membership')
  const cp=(await h.state(cy.cookie)).memberPreferences.preference
  await h.cmd('preferences.save',{revision:cp.revision,requestId:'synthetic-strap-win-optout',marketingInApp:false},cy.cookie)
  const version=(await h.state()).version
  await h.cmd('lead.winback.approve',{id:stale.id,key:stale.key},h.owner,409);assert.equal((await h.state()).version,version)
  const preview=await h.cmd('lead.winback.prepare',input)
  assert.equal(preview.audience.filter(r=>!r.reason).length,3);assert.equal(preview.audience.find(r=>r.personId===cy.id).reason,'marketing_permission_withdrawn')
  await h.cmd('lead.winback.approve',{id:preview.id,key:preview.key})
  const offers=(await h.state()).winback.offers,offer=offers.find(o=>o.personId===ana.id),other=offers.find(o=>o.personId===ben.id)
  assert.equal(offers.length,3);assert.ok(offer.sourcePackIds.length)
  for(const p of [ana,ben,deskFormer]){const own=(await h.state(p.cookie)).winback;assert.equal(own.offers.length,1);assert.equal(own.campaigns.length,0);assert.equal(own.totals,null)}
  if(process.env.STRAP_PROOF_DIR)await(await import('./leads-browser.mjs')).winbackBrowser(h,{member:ana,offer,preview,staffOffer:offers.find(o=>o.personId===deskFormer.id)})
  const purchase={id:offer.id,key:offer.key,confirm:true,requestId:'synthetic-strap-win-renew'}
  await h.cmd('lead.winback.purchase',purchase,ben.cookie,404)
  const renewed=await h.cmd('lead.winback.purchase',purchase,ana.cookie)
  assert.equal(renewed.entitlement.kind,'unlimited');assert.equal(renewed.amountCents,8000)
  assert.equal((await h.cmd('lead.winback.purchase',purchase,ana.cookie)).id,renewed.id)
  await h.cmd('lead.winback.purchase',{id:other.id,key:other.key,confirm:true,requestId:'synthetic-strap-win-budget'},ben.cookie,409)
  assert.equal((await h.state()).winback.totals.reservedCents,500)
  assert.equal((await h.state()).charges.filter(c=>c.reason==='winback_membership'&&c.personId===ana.id).length,1)
  assert.ok(!('referrerId' in (await h.state(ana.cookie)).winback.offers[0]))
  await h.cmd('lead.winback.reward',{id:offer.id,requestId:'synthetic-strap-early-reward'},h.owner,409)
  await h.cmd('lead.winback.reward',{id:offer.id,requestId:'synthetic-strap-member-reward'},ana.cookie,403)
  const start=new Date(Date.now()+5000).toISOString(),d=new Date(start),week=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()-(d.getUTCDay()+6)%7)).toISOString().slice(0,10)
  const entry=(await h.cmd('classes.publish',{id:(await h.cmd('classes.prepare',{week,classes:[{title:'Winback Yoga',service:'Winback Yoga',room:'Winback room',start,end:new Date(Date.parse(start)+1000).toISOString(),capacity:2,instructorId:coach.id}]})).id})).classes[0]
  const booking=await h.cmd('booking.book',{classId:entry.id},ana.cookie);assert.equal(booking.packId,renewed.id)
  await h.cmd('attendance.checkin',{id:booking.id},coach.cookie)
  assert.equal((await h.state()).winback.totals.laterVisits,0,'future check-ins are not claimed as recovered visits')
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,Date.parse(entry.end)-Date.now()+20)))
  let rewarded=await h.cmd('lead.winback.reward',{id:offer.id,requestId:'synthetic-strap-reviewed-reward'})
  assert.deepEqual(rewarded.rewardBookingIds,[booking.id]);assert.equal(rewarded.rewardCostCents,500)
  await h.cmd('lead.winback.reward',{id:offer.id,requestId:'synthetic-strap-reviewed-reward'})
  state=await h.state();assert.equal(state.winback.totals.rewardCostCents,500);assert.equal(state.winback.totals.laterVisits,1)
  const rewards=state.charges.filter(c=>c.reason==='referral_reward');assert.equal(rewards.length,1);assert.equal(rewards[0].amountCents,-500);assert.equal(rewards[0].personId,referrer.id);assert.equal(rewards[0].bookingId,undefined,'the referrer’s balance exposes no friend booking')
  const bp=(await h.state(ben.cookie)).memberPreferences.preference
  await h.cmd('preferences.save',{revision:bp.revision,requestId:'synthetic-strap-win-suppress',marketingInApp:false},ben.cookie)
  assert.equal((await h.state(ben.cookie)).winback.offers[0].status,'suppressed')
  const stopped=(await h.state(ben.cookie)).memberPreferences.preference
  await h.cmd('preferences.save',{revision:stopped.revision,requestId:'synthetic-strap-win-reconsent',marketingInApp:true,consentStatement:'I request future studio offers'},ben.cookie)
  assert.equal((await h.state(ben.cookie)).winback.offers[0].status,'suppressed','fresh permission cannot automatically re-enroll an old offer')
  const again=await h.cmd('lead.winback.prepare',input);assert.equal(again.audience.find(r=>r.personId===ben.id).reason,'cadence_cap')
  assert.equal((await h.state(coach.cookie)).winback.offers.length,0)
  assert.equal((await h.send('/app/people?person='+referrer.id,undefined,h.owner)).status,200)
  const exit=await h.send('/api/strap/exit.json',undefined,h.owner)
  assert.equal(exit.value.tables.st_records.filter(r=>r.kind==='referral'&&JSON.parse(r.data).referredPersonId===ana.id).length,1)
  if(process.env.STRAP_PROOF_DIR)await(await import('./leads-browser.mjs')).winbackBrowser(h,{member:ana,offer:(await h.state()).winback.offers.find(o=>o.id===offer.id),preview,result:true})
  if(process.env.STRAP_PROOF_DIR)await(await import('./leads-browser.mjs')).leadAuditBrowser(h,{personId:referrer.id})
}))

test('Attendance offers respect member windows and entitlements and recheck concurrent capacity before member or desk acceptance',()=>run(async h=>{
  await h.confirmSetup(h.owner);
  await h.cmd('studio.save',{location:'Attendance studio',timeZone:'America/New_York'});
  const member=await h.person('AttendancePlan'),other=await h.person('AttendanceOther'),teacher=await h.person('AttendanceTeacher','instructor');
  for(const p of [member,other]) await h.cmd('pack.approve',{id:(await h.cmd('pack.prepare',{personId:p.id,credits:10,amountCents:10000,eligibleServices:['Mat'],expiresAt:'2099-03-01T00:00:00Z'})).id});
  const publish=async(title,service,hour,capacity=2)=>{
    const start=`2099-02-02T${String(hour).padStart(2,'0')}:00:00.000Z`,end=`2099-02-02T${String(hour+1).padStart(2,'0')}:00:00.000Z`;
    return (await h.cmd('classes.publish',{id:(await h.cmd('classes.prepare',{week:'2099-02-02',classes:[{title,service,room:'Room '+hour,start,end,capacity,instructorId:teacher.id}]})).id})).classes[0];
  };
  const mat=await publish('Eligible mat','Mat',10),reformer=await publish('Ineligible reformer','Reformer',11),late=await publish('Outside narrow window','Mat',15),last=await publish('One remaining seat','Mat',12,1);
  const availability={version:0,windows:[{start:'2099-02-02T10:00:00Z',end:'2099-02-02T13:00:00Z'}],locationIds:['studio']};
  await h.cmd('attendance.availability.save',availability,h.owner,403);
  await h.cmd('attendance.availability.save',availability,member.cookie);
  await h.cmd('attendance.availability.save',availability,member.cookie,409);
  const agent=await h.cmd('agent.create',{label:'Synthetic attendance preparer'});
  const prepared=await h.send('/api/strap/agent/command',{name:'attendance.plan.prepare',input:{personId:member.id}},'',{authorization:'Bearer '+agent.token});assert.equal(prepared.status,200,prepared.text);
  const offer=prepared.value;
  const versionBeforeAgent=(await h.state()).version;
  assert.equal((await h.send('/api/strap/agent/command',{name:'attendance.plan.accept',input:{id:offer.id,classId:mat.id}},'',{authorization:'Bearer '+agent.token})).status,403);
  assert.equal((await h.state()).version,versionBeforeAgent);
  assert.deepEqual(offer.choices.map(c=>c.classId),[mat.id,last.id]);
  assert.ok(!offer.choices.some(c=>[reformer.id,late.id].includes(c.classId)));
  assert.equal((await h.state(other.cookie)).attendancePlans.offers.length,0);
  await h.cmd('attendance.plan.accept',{id:offer.id,classId:mat.id},other.cookie,404);
  // Another real member books after the offer; the remaining seat is still feasible.
  const concurrent=await h.cmd('booking.book',{classId:mat.id},other.cookie);
  assert.equal(concurrent.status,'booked');
  const accepted=await h.cmd('attendance.plan.accept',{id:offer.id,classId:mat.id},member.cookie);
  assert.equal(accepted.status,'booked');
  assert.deepEqual(await h.cmd('attendance.plan.accept',{id:offer.id,classId:mat.id},member.cookie),accepted);
  assert.equal((await h.state()).bookings.filter(b=>b.classId===mat.id&&b.status==='booked').length,2);
  const stale=await h.cmd('attendance.plan.prepare',{personId:member.id});
  await h.cmd('booking.book',{classId:last.id},other.cookie);
  const version=(await h.state()).version;
  await h.cmd('attendance.plan.accept',{id:stale.id,classId:last.id},member.cookie,409);
  assert.equal((await h.state()).version,version,'full stale choice refuses without partial booking or credit');
  const empty=await h.cmd('attendance.plan.prepare',{personId:member.id});assert.equal(empty.choices.length,0);
  if(process.env.STRAP_PROOF_DIR)await(await import('./campaign-browser.mjs')).attendancePlanBrowser(h,{member,other,publish});
  // The desk uses the same recheck and retains one canonical booking-right action.
  const deskClass=await publish('Desk eligible mat','Mat',13);
  await h.cmd('attendance.availability.save',{...availability,version:(await h.state(member.cookie)).attendancePlans.availability[0].version,windows:[{start:'2099-02-02T13:00:00Z',end:'2099-02-02T14:00:00Z'}]},member.cookie);
  const desk=await h.cmd('attendance.plan.prepare',{personId:member.id});
  assert.deepEqual(desk.choices.map(c=>c.classId),[deskClass.id]);
  const input={id:desk.id,classId:deskClass.id,requestId:'synthetic-strap-attendance-desk',channel:'phone'};
  await h.cmd('attendance.plan.accept.staff',input,member.cookie,403);
  const booked=await h.cmd('attendance.plan.accept.staff',input);
  assert.deepEqual(await h.cmd('attendance.plan.accept.staff',input),booked);
  const actions=(await h.state()).staffActions.filter(a=>a.command==='attendance.plan.accept.staff'&&a.requestId===input.requestId);
  assert.equal(actions.length,1);assert.deepEqual([actions[0].right,actions[0].channel,actions[0].personId],['booking','phone',member.id]);
  const staff=await h.person('AttendanceDesk');
  await h.cmd('member.record.grant',{personId:staff.id,enabled:true,canCreate:false,memberIds:[member.id,other.id]});
  staff.cookie=await h.signIn(staff.email);await h.enroll(staff.cookie);
  const noWrite=async(name,input,status=403)=>{const version=(await h.state()).version;await h.cmd(name,input,staff.cookie,status);assert.equal((await h.state()).version,version);};
  await noWrite('attendance.plan.prepare',{personId:member.id});
  const grant={personId:staff.id,enabled:true,memberIds:[member.id],locationIds:['studio']};
  await h.cmd('attendance.booking.grant',grant);
  await noWrite('attendance.plan.prepare',{personId:other.id});
  const remote=await h.cmd('location.save',{name:'Other attendance location',timeZone:'America/New_York'});
  await h.cmd('attendance.booking.grant',{...grant,locationIds:[remote.id]});
  await noWrite('attendance.plan.prepare',{personId:member.id});
  await h.cmd('attendance.booking.grant',grant);
  const staffClass=await publish('Scoped attendance mat','Mat',21,2);
  await h.cmd('attendance.availability.save',{version:(await h.state(member.cookie)).attendancePlans.availability[0].version,windows:[{start:staffClass.start,end:staffClass.end}],locationIds:['studio']},member.cookie);
  const staffOffer=await h.cmd('attendance.plan.prepare',{personId:member.id},staff.cookie);
  assert.deepEqual(staffOffer.choices.map(c=>c.classId),[staffClass.id]);
  const staffInput={id:staffOffer.id,classId:staffClass.id,channel:'phone',requestId:'synthetic-strap-scoped-attendance'};
  const staffBooking=await h.cmd('attendance.plan.accept.staff',staffInput,staff.cookie);
  assert.deepEqual(await h.cmd('attendance.plan.accept.staff',staffInput,staff.cookie),staffBooking);
  const staffAudit=(await h.state()).staffActions.filter(a=>a.command==='attendance.plan.accept.staff'&&a.requestId===staffInput.requestId);
  assert.equal(staffAudit.length,1);assert.deepEqual([staffAudit[0].actorRole,staffAudit[0].right,staffAudit[0].channel],['front-desk','booking','phone']);
  assert.deepEqual((await h.state(staff.cookie)).charges,[]);
  await h.cmd('attendance.booking.grant',{...grant,enabled:false});
  await noWrite('attendance.plan.accept.staff',staffInput);
  assert.deepEqual((await h.state(staff.cookie)).attendancePlans,{availability:[],offers:[]});
  const changedClass=await publish('Changed availability mat','Mat',20,2);
  await h.cmd('attendance.availability.save',{version:(await h.state(member.cookie)).attendancePlans.availability[0].version,windows:[{start:changedClass.start,end:changedClass.end}],locationIds:['studio']},member.cookie);
  const changed=await h.cmd('attendance.plan.prepare',{personId:member.id});assert.ok(changed.choices.some(c=>c.classId===changedClass.id));
  await h.cmd('attendance.availability.save',{version:(await h.state(member.cookie)).attendancePlans.availability[0].version,windows:[],locationIds:[]},member.cookie);
  assert.equal((await h.cmd('attendance.plan.accept',{id:changed.id,classId:changedClass.id},member.cookie,409)).error,'availability_changed');
  const raceClass=await publish('Concurrent final attendance seat','Mat',22,1);
  await h.cmd('attendance.availability.save',{version:(await h.state(member.cookie)).attendancePlans.availability[0].version,windows:[{start:raceClass.start,end:raceClass.end}],locationIds:['studio']},member.cookie);
  const raceOffer=await h.cmd('attendance.plan.prepare',{personId:member.id});
  const race=await Promise.all([
    h.send('/api/strap/command',{name:'attendance.plan.accept',input:{id:raceOffer.id,classId:raceClass.id}},member.cookie),
    h.send('/api/strap/command',{name:'booking.book',input:{classId:raceClass.id}},other.cookie)
  ]);
  assert.ok(race.every(r=>[200,409].includes(r.status)),JSON.stringify(race));
  assert.equal((await h.state()).bookings.filter(b=>b.classId===raceClass.id&&b.status==='booked').length,1);
  if(race[0].status===200)assert.equal(race[0].value.status,'booked');
  // The retained visit becomes an actual attended source through the public check-in door.
  const currentClass=(await h.state()).classes.find(c=>c.id===mat.id);
  const elapsed={...currentClass,start:new Date(Date.now()-120000).toISOString(),end:new Date(Date.now()-60000).toISOString()};
  await h.db.prepare("UPDATE st_records SET data=? WHERE kind='class' AND id=?").bind(JSON.stringify(elapsed),mat.id).run();
  await h.cmd('attendance.checkin',{id:accepted.id});
  const withVisit=await h.cmd('attendance.plan.prepare',{personId:member.id});assert.deepEqual(withVisit.visits,[accepted.id]);
  const exported=await h.send('/api/strap/exit.json',undefined,h.owner);assert.equal(exported.status,200);
  const exportedOffer=exported.value.tables.st_records.find(r=>r.kind==='attendancePlan'&&r.id===offer.id);
  assert.deepEqual(JSON.parse(exportedOffer.data).choices,offer.choices);assert.deepEqual(JSON.parse(exportedOffer.data).visits,offer.visits);
  assert.equal(JSON.parse(exportedOffer.data).bookingId,accepted.id);

}));

test('AUTO-001: owner-reviewed intro and renewal rules retain private once-only work through pause restart consent membership and budget changes',{timeout:180000},()=>run(async h=>{
  await(await import('./automation-cases.mjs')).automationCases(h);
}));
