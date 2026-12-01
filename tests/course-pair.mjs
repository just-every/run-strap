import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
export const courseTerms = (extra={}) => ({name:'Six-week course',locationId:'studio',capacity:2,depositCents:10000,installments:[{dueAt:'2098-01-15T00:00:00Z',amountCents:20000},{dueAt:'2098-01-29T00:00:00Z',amountCents:30000}],sessions:Array.from({length:6},(_,i)=>{const start=new Date(Date.UTC(2098,0,8+i*7,10));return {start:start.toISOString(),end:new Date(+start+3600000).toISOString()}}),confirmPolicy:true,...extra})
export async function coursePair(h,door,checkAudit) {
  const payer=await h.person('CoursePairPayer'),course=await h.cmd('course.publish',courseTerms()),p=await h.cmd('course.enrollment.prepare',{courseId:course.id,personId:payer.id,requestId:randomUUID()});
  for(const w of (await h.state()).waivers.filter(w=>!w.service || w.service===course.name))await h.cmd('waiver.acknowledge',{id:w.id,signerName:payer.name,documentHash:w.documentHash,confirm:true},payer.cookie)
  const input={id:p.id,requestId:randomUUID(),channel:'phone'},r=await checkAudit(door,input);
  assert.equal(r.result.status,'member_action_required');assert.equal(r.event.right,'sale');
  assert.equal((await h.state()).courseTuition.enrollments.length,0,'staff launch does not accept or enroll');
  await h.cmd('course.accept',{id:p.id,key:p.key,confirm:true},payer.cookie);
  const e=await h.cmd('course.enrollment.confirm',{id:p.id,key:p.key,confirm:true,requestId:randomUUID(),channel:'phone'});
  assert.equal(e.payerId,payer.id);assert.equal(e.amountCents,60000);
  await h.cmd(door,input);assert.equal((await h.state()).staffActions.filter(a=>a.requestId===input.requestId).length,1);
}

export function courseMakeupPairs(h,instructor,checkAudit,targets,{member,staffMember}) {
  let entry, memberPreview, staffPreview, memberAbsence, staffAbsence;
  const enroll=async (person,course)=>{
    const {waivers,acknowledgements}=await h.state();
    for (const waiver of waivers.filter(w=>(!w.service || w.service===course.name)
      && !acknowledgements.some(a=>a.personId===person.id && a.waiverId===w.id))) {
      await h.cmd('waiver.acknowledge',{id:waiver.id,signerName:person.name,documentHash:waiver.documentHash,confirm:true},person.cookie);
    }
    const preview=await h.cmd('course.enrollment.prepare',{courseId:course.id,personId:person.id,requestId:randomUUID()});
    await h.cmd('course.accept',{id:preview.id,key:preview.key,confirm:true},person.cookie);
    const enrollment=await h.cmd('course.enrollment.confirm',{id:preview.id,key:preview.key,confirm:true,requestId:randomUUID()});
    await h.cmd('course.payment.record',{id:enrollment.id,installmentId:'deposit',amountCents:10000,reference:randomUUID()});
    return {id:enrollment.id,sessionId:course.sessions[0].id};
  };
  const confirm=(source,preview)=>({...source,previewId:preview.id,key:preview.key,requestId:randomUUID()});
  return {
    'course.absence.preview':async door=>{
      const course=await h.cmd('course.publish',courseTerms({name:'Course makeup pair'}));
      await h.cmd('absence.policy.save',{service:course.name,noticeHours:8,expiryDays:30});
      targets.member=await enroll(member,course);targets.staff=await enroll(staffMember,course);
      const draft=await h.cmd('classes.prepare',{week:'2098-01-06',classes:[{title:'Paired replacement',service:course.name,
        start:'2098-01-09T10:00:00Z',end:'2098-01-09T11:00:00Z',capacity:2,instructorId:instructor.id}]});
      [entry]=(await h.cmd('classes.publish',{id:draft.id})).classes;
      const base={reason:'Unavailable that day',requestId:randomUUID()};
      memberPreview=await h.cmd(door,{...targets.member,...base},member.cookie);
      const {result,event}=await checkAudit(door,{...targets.staff,...base,requestId:randomUUID(),channel:'phone'});
      staffPreview=result;
      assert.equal(event.personId,staffMember.id);
      assert.deepEqual([result.reason,result.creditExpiresAt,result.policyRevision],[memberPreview.reason,memberPreview.creditExpiresAt,memberPreview.policyRevision]);
    },
    'course.absence.report':async door=>{
      memberAbsence=await h.cmd(door,confirm(targets.member,memberPreview),member.cookie);
      const input={...confirm(targets.staff,staffPreview),channel:'phone'}, {result,event}=await checkAudit(door,input);
      staffAbsence=result;
      assert.equal(event.personId,staffMember.id);
      assert.deepEqual([result.sessionId,result.expiresAt],[memberAbsence.sessionId,memberAbsence.expiresAt]);
      assert.equal((await h.cmd(door,input)).creditId,result.creditId);
    },
    'course.makeup.book':async door=>{
      const own=await h.cmd(door,{creditId:memberAbsence.creditId,classId:entry.id,requestId:randomUUID()},member.cookie);
      const input={creditId:staffAbsence.creditId,classId:entry.id,requestId:randomUUID(),channel:'phone'};
      const {result,event}=await checkAudit(door,input);
      targets.claim=input;
      assert.equal(event.personId,staffMember.id);
      assert.deepEqual([result.classId,result.status,result.courseSessionId],[own.classId,own.status,own.courseSessionId]);
      assert.equal((await h.cmd(door,input)).id,result.id);
    },
  };
}
