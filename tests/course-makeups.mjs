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
    const participant = await h.person('CourseMakeupMember')
    const instructor = await h.person('CourseMakeupCoach','instructor')
    const original = {start:at(2*day),end:at(2*day+hour)}
    const service = 'Youth Pilates'
    const course = await h.cmd('course.publish',{name:'Youth Pilates December',service,capacity:2,depositCents:2000,
      installments:[{dueAt:at(day),amountCents:3000}],sessions:[original],confirmPolicy:true})
    const preview = await h.cmd('course.enrollment.prepare',{courseId:course.id,personId:participant.id,requestId:randomUUID()})
    await h.cmd('course.accept',{id:preview.id,key:preview.key,confirm:true},participant.cookie)
    const enrollment = await h.cmd('course.enrollment.confirm',{id:preview.id,key:preview.key,confirm:true,requestId:randomUUID()})
    const start = at(3*day)
    const draft = await h.cmd('classes.prepare',{week:monday(start),classes:[{title:'Youth Pilates Saturday',service,start,end:at(3*day+hour),capacity:1,instructorId:instructor.id}]})
    const [replacement] = (await h.cmd('classes.publish',{id:draft.id})).classes
    await h.cmd('absence.policy.save',{service,noticeHours:8,expiryDays:7})
    const source = {id:enrollment.id,sessionId:course.sessions[0].id}
    const request = {...source,reason:'Away for the original session',requestId:randomUUID()}
    await h.cmd('course.absence.preview',request,participant.cookie,409)
    await h.cmd('course.payment.record',{id:enrollment.id,installmentId:'deposit',amountCents:2000,reference:'course-makeup-deposit'})
    const page = await h.send('/app/courses',undefined,participant.cookie)
    assert.equal(page.status,200)
    assert.match(page.text,/Review course absence/)
    const absencePreview = await h.cmd('course.absence.preview',request,participant.cookie)
    const confirmation = {...source,previewId:absencePreview.id,key:absencePreview.key,requestId:randomUUID()}
    const absence = await h.cmd('course.absence.report',confirmation,participant.cookie)
    assert.equal((await h.cmd('course.absence.report',confirmation,participant.cookie)).creditId,absence.creditId)
    assert.equal(absence.expiresAt,new Date(Date.parse(original.start)+7*day).toISOString())
    const book = {creditId:absence.creditId,classId:replacement.id,requestId:randomUUID()}
    const booking = await h.cmd('course.makeup.book',book,participant.cookie)
    assert.equal((await h.cmd('course.makeup.book',book,participant.cookie)).id,booking.id)
    assert.deepEqual([booking.courseEnrollmentId,booking.courseSessionId,booking.classId],[enrollment.id,source.sessionId,replacement.id])
    const state = await h.state()
    const [saved] = state.courseTuition.absences
    assert.equal(state.courseTuition.absences.length,1)
    assert.equal(saved.makeup.booking.id,booking.id)
    assert.deepEqual(state.courseTuition.enrollments[0].attendance.map(a=>[a.sessionId,a.outcome,a.absenceId]),[[source.sessionId,'absent',absence.id]])
    assert.equal(state.bookings.filter(b=>b.classId===replacement.id).length,1)
  })
}
