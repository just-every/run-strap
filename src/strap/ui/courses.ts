import { body, cell, field, form, h, hidden, panel, select, table, textarea } from './shared';
import { money, when, whenLabel } from './format';
import { actionChannel, cancellationReason, effectText } from './booking-rules';
const back='/app/courses';
const identity=()=>hidden('requestId',crypto.randomUUID())+actionChannel();
const exact=(p: any)=>hidden('id',p.id)+hidden('key',p.key)+hidden('confirm','true')+identity();
const request=()=>hidden('requestId',crypto.randomUUID());
const classLabel=(s: any,c: any)=>`${c.title} · ${whenLabel(s,c.start,c.timeZone)}`;

function replacementActions(s: any,makeup: any,staff: boolean) {
  const {booking,moveChoices,offers}=makeup;
  if (booking?.canRestore) return form('booking.restore',back,hidden('id',booking.id)+identity()
    + field('reason','Restoration reason','','text','required maxlength="500"'),'Restore makeup booking','quiet');
  const effect=booking?.cancelEffect;
  if (!effect) return '';
  const staffFields=staff ? cancellationReason(s)+actionChannel()+hidden('mode',effect.timing) : '';
  const exact=hidden('terms',effect.key), current=hidden('id',booking.id)+exact;
  const move=moveChoices.length ? '<details><summary>Move makeup booking</summary><p>The makeup credit moves with the booking.'
    + (effect.feeCents ? ` Late moves add a ${money(effect.feeCents)} fee.` : '')
    + ' If the target is full, the original replacement stays booked until you accept an offer.</p>'
    + form('booking.move',back,current+request()+select('classId','Move to class',moveChoices.map((c: any)=>[c.id,classLabel(s,c)+(c.full?' · Waitlist':'')]))+staffFields,'Move makeup booking','quiet')+'</details>' : '';
  return `<p>${h(effectText(effect,false))}</p>`+form('booking.cancel',back,current+request()+staffFields,'Cancel makeup booking','quiet')+move
    + offers.map((offer: any)=>form('booking.offer.accept',back,hidden('id',offer.id)+exact+request()+staffFields,`Accept makeup move to ${classLabel(s,offer.entry)}`,'quiet')).join('');
}

function courseAbsences(s: any, rows: any[]) {
  if (!rows.length) return '';
  const staff=s.actor.role!=='member';
  return panel('Course absences and makeups',body(rows.map(row=>{
    const {preview,absence,makeup}=row, source=hidden('id',row.enrollmentId)+hidden('sessionId',row.sessionId);
    const heading=`<h3>${h(row.participantName)} · ${h(row.courseName)}</h3><p>${h(whenLabel(s,row.start,row.timeZone))}</p>`;
    let controls='';
    if (preview) {
      controls=`<p>${h(preview.reason)}</p><p>Tuition stays as agreed. The session will be recorded as absent and one makeup credit will expire ${when(s,preview.creditExpiresAt,row.timeZone)}.</p>`
        + form('course.absence.report',back,source+hidden('previewId',preview.id)+hidden('key',preview.key)+request()+(staff?hidden('channel',preview.channel):''),'Confirm course absence');
    } else if (row.canReport) {
      controls=form('course.absence.preview',back,source+request()+field('reason','Absence reason','','text','required maxlength="500"')+(staff?actionChannel():''),'Review course absence','quiet');
    } else if (absence?.restoredAt) {
      controls='<p>Original session restored. The makeup credit was voided.</p>';
    } else if (absence) {
      const {booking,choices}=makeup, expired=makeup.expiresAt<=new Date().toISOString();
      const status=makeup.used ? 'Makeup credit allocated.' : expired ? 'Makeup credit expired.' : 'One makeup credit available.';
      const bookingStatus=booking ? `<p>${h(classLabel(s,booking.entry))} · ${h(booking.attendance ?? (booking.status==='cancelled' ? 'Cancelled' : 'Booked'))}</p>` : '';
      controls=`<p>Absence recorded. Credit expires ${when(s,makeup.expiresAt,row.timeZone)}. ${status}</p>`+bookingStatus;
      if (!makeup.used && !expired) controls+=choices.length
        ? form('course.makeup.book',back,hidden('creditId',makeup.creditId)+request()+select('classId','Replacement class',choices.map((c: any)=>[c.id,classLabel(s,c)]))+(staff?actionChannel():''),'Book course makeup')
        : '<p>No open replacement classes within this credit’s booking window.</p>';
      controls+=replacementActions(s,makeup,staff);
      if (row.canRestore) controls+=form('course.absence.restore',back,source+identity()+field('reason','Restoration reason','','text','required maxlength="500"'),'Restore original session','quiet');
    }
    return `<section data-course-absence="${h(row.enrollmentId)}:${h(row.sessionId)}">${heading}${controls}</section>`;
  }).join('')),{id:'course-absences'});
}
export function coursesPage(s: any) {
  const data=s.courseTuition ?? {courses:[],enrollments:[],previews:[],withdrawals:[],people:[]},owner=s.actor.role==='owner',manage=data.canManage;
  const names=[...(s.people ?? []),...data.people],name=(id: string)=>names.find((p: any)=>p.id===id)?.name ?? 'Participant';
  const schedule=(rows: any[])=>table(['Due','Tuition','Received','Credited'],rows.map(r=>`<tr>${cell('Due',r.id==='deposit'?'Deposit on enrollment':when(s,r.dueAt))}${cell('Tuition',money(r.amountCents))}${cell('Received',money(r.paidCents ?? 0))}${cell('Credited',money(r.creditedCents ?? 0))}</tr>`).join(''));
  const courses=data.courses.map((c: any)=>panel(c.name,body(`<p>${c.enrolled} of ${c.capacity} seats · ${c.sessions.length} sessions · ${money(c.amountCents)} tuition</p><p>${h(c.policy)}</p>`
    + table(['Session','Starts','Ends'],c.sessions.map((r: any)=>`<tr>${cell('Session',h(r.id))}${cell('Starts',when({...s,studio:{...s.studio,timeZone:c.timeZone}},r.start))}${cell('Ends',when({...s,studio:{...s.studio,timeZone:c.timeZone}},r.end))}</tr>`).join(''))
    + (manage?form('course.enrollment.prepare',back,hidden('courseId',c.id)+identity()+select('personId','Participant',[['','Choose a participant'],...names.filter((p: any)=>p.active!==false && (!p.role || p.role==='member')).filter((p: any,i: number,a: any[])=>a.findIndex(x=>x.id===p.id)===i).map((p: any)=>[p.id,p.name] as [unknown,unknown])]),'Preview enrollment'):'')
  ),{id:'course-'+c.id})).join('');
  const previews=data.previews.filter((p: any)=>p.status==='preview').map((p: any)=>panel('Review enrollment',body(`<p>${h(data.courses.find((c: any)=>c.id===p.courseId)?.name)} · ${h(p.participantName ?? name(p.personId))}</p><p><strong>${money(p.amountCents)}</strong> including a ${money(p.depositCents)} deposit. No card or bank collection.</p><p>${h(p.policy)}</p><p>${h(p.seatEffect)}</p>${schedule([{id:'deposit',amountCents:p.depositCents},...p.installments])}`
    +(manage?`<p>${p.acceptedAt?'Payer personally accepted these exact terms.':'The payer must sign in and accept these exact terms before enrollment.'}</p>${form('course.enrollment.launch',back,hidden('id',p.id)+identity(),'Launch payer review')}${p.acceptedAt?form('course.enrollment.confirm',back,exact(p),'Confirm enrollment'):''}`:p.acceptedAt?'<p>You accepted these terms. Staff will confirm availability before enrollment.</p>':form('course.accept',back,hidden('id',p.id)+hidden('key',p.key)+hidden('confirm','true'),'Accept exact course tuition'))),{id:'review-'+p.id})).join('');
  const withdrawals=data.withdrawals.filter((p: any)=>p.status==='preview').map((p: any)=>panel('Review withdrawal',body(`<p>${h(name(p.personId))} · release ${p.releasedSessions.length} remaining session seats.</p><p><strong>Tuition credit ${money(p.creditCents)}</strong>. Received payments stay recorded; no refund is sent. Overdue unpaid tuition stays owed.</p><p>${h(p.policy)}</p><p>Reason: ${h(p.reason)}</p>${form('course.withdraw.confirm',back,exact(p),'Confirm withdrawal')}`),{id:'withdraw-'+p.id})).join('');
  const roster=data.enrollments.map((e: any)=>{
    const c=data.courses.find((c: any)=>c.id===e.courseId),paid=e.installments.reduce((n: number,r: any)=>n+r.paidCents,0),credited=e.installments.reduce((n: number,r: any)=>n+r.creditedCents,0);
    return panel(name(e.personId)+' · '+(c?.name ?? 'Course'),body(`<p>${h(e.status)} · Received ${money(paid)} · Credited ${money(credited)} · Still owed ${money(e.amountCents-paid-credited)}</p><p>Overdue: ${money(e.overdueCents)}. ${h(e.policy)}</p>${schedule(e.installments)}`
      + (owner?`<details><summary>Record a received payment</summary><p>Record only a payment already received outside Strap.</p>${form('course.payment.record',back,hidden('id',e.id)+identity()+select('installmentId','Installment',e.installments.filter((r: any)=>r.amountCents>r.paidCents+r.creditedCents).map((r: any)=>[r.id,r.id==='deposit'?'Deposit':when(s,r.dueAt)]))+field('amount','Amount received','','number','required min="0.01" step="0.01"')+field('reference','Unique receipt reference','','text','required maxlength="200"'),'Record received payment')}</details>`:'')
      + table(['Session','Attendance'],(c?.sessions ?? []).map((r: any)=>`<tr>${cell('Session',when(s,r.start))}${cell('Attendance',h(e.attendanceRestricted ? 'Private attendance' : e.attendance.find((a: any)=>a.sessionId===r.id)?.outcome ?? (e.status==='withdrawn' && r.start>e.withdrawnAt?'Seat released':'Not recorded'))+(owner && e.status==='enrolled' && r.start<=new Date().toISOString() && !e.attendance.some((a: any)=>a.sessionId===r.id)?form('course.attendance',back,hidden('id',e.id)+hidden('sessionId',r.id)+select('outcome','Outcome',[['attended','Attended'],['absent','Absent']]),'Record attendance','quiet'):''))}</tr>`).join(''))
      +(manage && e.status==='enrolled'?`<details><summary>Withdraw from course</summary>${form('course.withdraw.prepare',back,hidden('id',e.id)+identity()+textarea('reason','Withdrawal reason','','required maxlength="500"'),'Preview withdrawal','quiet')}</details>`:'')),{id:'enrollment-'+e.id});
  }).join('');
  const publish=owner?panel('Publish a course',body('<p>Publish exact sessions, capacity and tuition terms. Published terms are retained with every accepted enrollment.</p>'+form('course.publish',back,field('name','Course name','','text','required maxlength="120"')+field('service','Makeup class service (optional)','','text','maxlength="160"')+'<p>Defaults to the course name. Configure the matching service in <a href="/app/makeups">Absences and makeups</a>.</p>'+select('locationId','Location',(s.locations ?? []).map((l: any)=>[l.id,l.name]))+field('capacity','Enrollment cap',12,'number','required min="1" max="500"')+field('deposit','Deposit in USD','','number','required min="0" step="0.01"')+textarea('sessions','Sessions: ISO start | ISO end','','required placeholder="2027-01-04T10:00:00Z | 2027-01-04T11:00:00Z"')+textarea('installments','Installments: ISO due time | USD amount','','required placeholder="2027-01-11T00:00:00Z | 100.00"')+`<p>${h(data.courses[0]?.policy ?? 'Received tuition and deposits are retained. Only unpaid future installments are credited on withdrawal; overdue debt remains. A missed installment flags review without automatic action.')}</p><label><input type="checkbox" name="confirmPolicy" value="true" required> Confirm this withdrawal and missed-payment policy</label>`,'Publish course'))):'';
  return `<div class="page"><div class="page-main"><div class="page-title"><h1>Courses</h1><p>Enrollment, tuition installments and session attendance.</p></div>${courseAbsences(s,data.absences ?? [])}${withdrawals}${previews}${courses}${roster}${!courses && !data.absences?.length?panel('No published courses',body('<p>No courses are available yet.</p>')):''}</div><aside class="rail">${publish}</aside></div>`;
}
