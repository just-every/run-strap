import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { run } from './harness.mjs'

const hour = 3600000
const day = 24 * hour
const at = offset => new Date(new Date().setUTCHours(15,0,0,0) + offset).toISOString()
const monday = start => {
  const d = new Date(start)
  d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7)
  return d.toISOString().slice(0,10)
}

export async function courseMakeups() {
  await run(async h => {
    await h.confirmSetup(h.owner)
    await h.cmd('studio.save',{location:'Rehearsal studio',timeZone:'America/Phoenix'})
    const participant = await h.person('CourseMakeupMember'), ward = await h.person('CourseMakeupWard')
    const guardian = await h.person('CourseMakeupGuardian'), delegate = await h.person('CourseMakeupDelegate')
    const desk = await h.person('CourseMakeupDesk'), deskMember = await h.person('CourseMakeupDeskMember')
    const instructor = await h.person('CourseMakeupCoach','instructor')
    const original = {start:at(2*day),end:at(2*day+hour)}
    const service = 'Youth Pilates'
    const policy = {service,noticeHours:8,expiryDays:7}
    const course = await h.cmd('course.publish',{name:'Youth Pilates December',service,capacity:3,depositCents:2000,
      installments:[{dueAt:at(day),amountCents:3000}],sessions:[original,{start:at(3*day),end:at(3*day+hour)}],confirmPolicy:true})
    const enroll = async member => {
      const p = await h.cmd('course.enrollment.prepare',{courseId:course.id,personId:member.id,requestId:randomUUID()})
      await h.cmd('course.accept',{id:p.id,key:p.key,confirm:true},member.cookie)
      return h.cmd('course.enrollment.confirm',{id:p.id,key:p.key,confirm:true,requestId:randomUUID()})
    }
    const [enrollment,wardEnrollment,deskEnrollment] = [await enroll(participant),await enroll(ward),await enroll(deskMember)]
    const other = await h.cmd('location.save',{name:'Other studio',timeZone:'America/Phoenix'})
    const publish = async (title,offset,extra={}) => {
      const start=at(offset), draft=await h.cmd('classes.prepare',{week:monday(start),classes:[{
        title,service,start,end:at(offset+hour),capacity:1,instructorId:instructor.id,...extra}]})
      return (await h.cmd('classes.publish',{id:draft.id})).classes[0]
    }
    const lastSeat=await publish('Last makeup seat',4*day), fallback=await publish('Another makeup',4*day+hour,{capacity:3})
    const deskSeat=await publish('Desk makeup',4*day+2*hour), remote=await publish('Remote makeup',4*day+3*hour,{locationId:other.id})
    const expired=await publish('Outside credit expiry',10*day), wrongService=await publish('Different service',4*day+4*hour,{service:'Yoga'})

    const send=(name,input,cookie)=>h.send('/api/strap/command',{name,input},cookie)
    const refused=async (name,input,cookie,status,error) => {
      const before=(await h.state()).version, response=await send(name,input,cookie)
      assert.equal(response.status,status,`${name}: ${response.text}`)
      assert.equal(response.value.error,error)
      assert.equal((await h.state()).version,before,'refusals do not write')
    }
    const source=(e,session=0)=>({id:e.id,sessionId:course.sessions[session].id})
    const request=(e,session=0)=>({...source(e,session),reason:'Away for the original session',requestId:randomUUID()})
    const confirmation=(from,p)=>({...from,previewId:p.id,key:p.key,requestId:randomUUID()})
    const book=(absence,entry)=>({creditId:absence.creditId,classId:entry.id,requestId:randomUUID()})
    const report=async (from,cookie)=>{
      const p=await h.cmd('course.absence.preview',from,cookie)
      const input=confirmation(from,p)
      return {absence:await h.cmd('course.absence.report',input,cookie),input}
    }
    const rows=async (cookie=h.owner)=>(await h.state(cookie)).courseTuition.absences
    const grantDesk=enabled=>h.cmd('staff.access.grant',{personId:desk.id,role:'front-desk',enabled:true,
      rights:{booking:{enabled,scopes:[{memberIds:[deskMember.id],locationIds:['studio'],doors:['all']}]}}})

    await h.cmd('absence.policy.save',policy)
    const memberRequest=request(enrollment)
    await refused('course.absence.preview',memberRequest,participant.cookie,409,'absence_not_eligible')
    for (const e of [enrollment,wardEnrollment,deskEnrollment]) {
      await h.cmd('course.payment.record',{id:e.id,installmentId:'deposit',amountCents:2000,reference:'course-makeup-deposit:'+e.id})
    }
    const page=await h.send('/app/courses',undefined,participant.cookie)
    assert.equal(page.status,200)
    assert.match(page.text,/Review course absence/)
    const stale=await h.cmd('course.absence.preview',memberRequest,participant.cookie)
    assert.equal((await h.cmd('course.absence.preview',memberRequest,participant.cookie)).id,stale.id)
    await h.cmd('absence.policy.save',policy)
    await refused('course.absence.report',confirmation(memberRequest,stale),participant.cookie,409,'absence_preview_changed')
    const own=await report(request(enrollment),participant.cookie)
    assert.equal((await h.cmd('course.absence.report',own.input,participant.cookie)).creditId,own.absence.creditId)
    assert.equal(own.absence.expiresAt,new Date(Date.parse(original.start)+7*day).toISOString())

    const authority=await h.cmd('makeup.guardian.save',{personId:ward.id,guardianId:guardian.id,relationship:'legal-guardian',
      authorizationEvidence:'Synthetic verified youth and guardian',adultOn:at(365*day).slice(0,10)})
    const guardianRequest=request(wardEnrollment)
    await refused('course.absence.preview',guardianRequest,guardian.cookie,404,'makeup_not_found')
    await h.cmd('makeup.guardian.accept',{id:authority.id},guardian.cookie)
    const guardianState=await h.state(guardian.cookie)
    assert.deepEqual(guardianState.courseTuition.enrollments,[],'makeup authority grants no tuition or unrelated attendance')
    assert.ok(guardianState.courseTuition.absences.every(row=>row.enrollmentId===wardEnrollment.id))
    const delegated=await report(guardianRequest,guardian.cookie)
    const pending=await h.cmd('course.absence.preview',request(wardEnrollment,1),guardian.cookie)
    const adult=await h.cmd('makeup.guardian.save',{personId:participant.id,guardianId:delegate.id,relationship:'adult-delegate',authorizationEvidence:'Synthetic delegation'})
    await h.cmd('makeup.guardian.accept',{id:adult.id},delegate.cookie)
    assert.deepEqual(await rows(delegate.cookie),[])
    await h.cmd('makeup.guardian.accept',{id:adult.id},participant.cookie)
    assert.ok((await rows(delegate.cookie)).some(r=>r.absence?.id===own.absence.id))

    await refused('course.makeup.book',book(own.absence,expired),participant.cookie,409,'makeup_expired')
    await refused('course.makeup.book',book(own.absence,wrongService),participant.cookie,409,'makeup_not_eligible')
    const racers=[{...own,cookie:participant.cookie},{...delegated,cookie:guardian.cookie}]
      .map(r=>({...r,claim:book(r.absence,lastSeat)}))
    const race=await Promise.all(racers.map(r=>send('course.makeup.book',r.claim,r.cookie)))
    assert.deepEqual(race.map(r=>r.status).sort(),[200,409])
    const winner=race.findIndex(r=>r.status===200), loser=1-winner
    const winningBooking=race[winner].value
    assert.equal((await h.cmd('course.makeup.book',racers[winner].claim,racers[winner].cookie)).id,winningBooking.id)
    await refused('course.makeup.book',racers[loser].claim,racers[loser].cookie,409,'class_full')
    const savedLoser=(await rows()).find(row=>row.absence?.id===racers[loser].absence.id)
    assert.equal(savedLoser.makeup.used,false,'a full class leaves the other credit available')
    const fallbackInput=book(racers[loser].absence,fallback)
    const fallbackBooking=await h.cmd('course.makeup.book',fallbackInput,racers[loser].cookie)
    const guardianClaim=winner===1 ? racers[winner].claim : fallbackInput
    const guardianBooking=winner===1 ? winningBooking : fallbackBooking
    assert.deepEqual([guardianBooking.courseEnrollmentId,guardianBooking.courseSessionId],[wardEnrollment.id,course.sessions[0].id])
    await h.cmd('makeup.guardian.revoke',{id:authority.id,reason:'Authority ended'})
    assert.deepEqual(await rows(guardian.cookie),[])
    assert.doesNotMatch((await h.send('/app/courses',undefined,guardian.cookie)).text,/data-course-absence=/)
    await refused('course.absence.report',delegated.input,guardian.cookie,404,'makeup_not_found')
    await refused('course.absence.report',confirmation(request(wardEnrollment,1),pending),guardian.cookie,404,'makeup_not_found')
    await refused('course.makeup.book',guardianClaim,guardian.cookie,404,'makeup_not_found')
    await refused('booking.cancel',{id:guardianBooking.id},guardian.cookie,404,'makeup_not_found')
    assert.equal((await rows(ward.cookie)).find(r=>r.absence?.id===delegated.absence.id).makeup.booking.id,guardianBooking.id)

    const staffRequest={...request(deskEnrollment),channel:'phone'}
    await grantDesk(false)
    await h.enroll(desk.cookie)
    await refused('course.absence.preview',staffRequest,desk.cookie,403,'staff_right_required')
    assert.deepEqual(await rows(desk.cookie),[])
    await grantDesk(true)
    await refused('course.absence.preview',request(wardEnrollment),desk.cookie,403,'staff_scope_required')
    const staff=await report(staffRequest,desk.cookie)
    await refused('course.makeup.book',{...book(staff.absence,remote),channel:'phone'},desk.cookie,403,'staff_scope_required')
    const staffBooking={...book(staff.absence,deskSeat),channel:'phone'}
    const seat=await h.cmd('course.makeup.book',staffBooking,desk.cookie)
    assert.equal((await h.cmd('course.makeup.book',staffBooking,desk.cookie)).id,seat.id)
    const state=await h.state()
    const history=await h.send('/app/people',undefined,h.owner)
    assert.equal(history.status,200)
    assert.match(history.text,/data-staff-command="course.makeup.book"/)
    const exported=await h.send('/api/strap/exit.json',undefined,h.owner)
    assert.equal(exported.status,200)
    const originalCredits=exported.value.tables.st_records.filter(r=>r.kind==='makeupCredit')
      .map(r=>JSON.parse(r.data)).filter(c=>c.courseEnrollmentId===enrollment.id && c.sessionId===course.sessions[0].id)
    assert.deepEqual(originalCredits.map(c=>c.id),[own.absence.creditId])
    for (const [name,input] of [['course.absence.report',staff.input],['course.makeup.book',staffBooking]]) {
      const actions=state.staffActions.filter(a=>a.command===name && a.requestId===input.requestId)
      assert.equal(actions.length,1)
      assert.deepEqual([actions[0].actorRole,actions[0].personId,actions[0].channel,actions[0].right],['front-desk',deskMember.id,'phone','booking'])
      assert.ok(actions[0].before && actions[0].after)
    }
    assert.equal(state.bookings.filter(b=>b.classId===lastSeat.id && b.status==='booked').length,1)
    assert.equal(state.courseTuition.absences.filter(r=>r.absence).length,3)
    assert.equal(state.staffNotices.filter(n=>n.personId===ward.id && n.subject==='Course absence recorded').length,1)
    assert.equal(state.staffNotices.filter(n=>n.personId===guardian.id && n.subject==='Course absence recorded').length,1)
    assert.deepEqual(state.courseTuition.enrollments.find(e=>e.id===enrollment.id).attendance.map(a=>[a.sessionId,a.outcome,a.absenceId]),
      [[course.sessions[0].id,'absent',own.absence.id]])

    if (process.env.CI || process.env.STRAP_COURSE_MAKEUP_BROWSER) {
      const {courseMakeupBrowser}=await import('./courses-browser.mjs')
      await courseMakeupBrowser(h,{desk,source:source(deskEnrollment,1),replacement:fallback,revoke:()=>grantDesk(false)})
    } else await grantDesk(false)
    await refused('course.makeup.book',staffBooking,desk.cookie,403,'staff_right_required')
    await refused('course.absence.report',staff.input,desk.cookie,403,'staff_right_required')
    assert.deepEqual(await rows(desk.cookie),[])

    const canRestore=await report(request(wardEnrollment,1),ward.cookie)
    const restore={...source(wardEnrollment,1),reason:'Participant can attend',requestId:randomUUID()}
    await h.cmd('course.absence.restore',restore)
    assert.ok((await rows(ward.cookie)).find(r=>r.absence?.id===canRestore.absence.id).makeup.voided)
    await refused('course.makeup.book',book(canRestore.absence,fallback),ward.cookie,409,'makeup_credit_voided')
    await refused('course.absence.report',canRestore.input,ward.cookie,409,'absence_request_changed')
    assert.deepEqual((await h.state()).courseTuition.enrollments.find(e=>e.id===wardEnrollment.id).attendance.map(a=>a.sessionId),[course.sessions[0].id])
    assert.equal((await h.state()).staffNotices.filter(n=>n.personId===guardian.id && n.subject==='Course absence recorded').length,1)

    const wardMakeup=async ()=>(await rows(ward.cookie)).find(r=>r.absence?.id===delegated.absence.id).makeup
    const terms=(await wardMakeup()).booking.cancelEffect.key
    const move={id:guardianBooking.id,classId:remote.id,terms,requestId:randomUUID()}
    const moved=await h.cmd('booking.move',move,ward.cookie)
    assert.deepEqual([moved.id,moved.makeupCreditId,moved.classId],[guardianBooking.id,delegated.absence.creditId,remote.id])
    const cancelTerms=(await wardMakeup()).booking.cancelEffect.key
    await h.cmd('booking.cancel',{id:moved.id,terms:cancelTerms,requestId:randomUUID()},ward.cookie)
    assert.equal((await wardMakeup()).used,false)
    assert.equal((await wardMakeup()).expiresAt,delegated.absence.expiresAt)
    const restored=await h.cmd('booking.restore',{id:moved.id,reason:'Restore the replacement seat',requestId:randomUUID()})
    assert.equal(restored.makeupCreditId,delegated.absence.creditId)
    assert.equal((await wardMakeup()).booking.id,moved.id)
  })
}
