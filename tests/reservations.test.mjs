import { test } from 'node:test'
import assert from 'node:assert/strict'
import { run } from './harness.mjs'
if(process.env.STRAP_RESERVATIONS_PROOF_DIR)process.env.STRAP_PROOF_DIR=process.env.STRAP_RESERVATIONS_PROOF_DIR
const day = 86_400_000, plus = (date,n) => new Date(Date.parse(date+'T12:00:00Z')+n*day).toISOString().slice(0,10)
const local = at => new Intl.DateTimeFormat('en-GB',{timeZone:'America/New_York',hourCycle:'h23',hour:'2-digit',minute:'2-digit'}).format(new Date(at))
function dstDates() {
  let year = new Date().getUTCFullYear();
  for (;;) {
    const first = new Date(Date.UTC(year,10,1)), transition = new Date(first.getTime()+((7-first.getUTCDay())%7)*day).toISOString().slice(0,10), start = plus(transition,-7);
    if (Date.parse(start) > Date.now()+day) return {start,end:plus(start,35)};
    year++;
  }
}
async function studio(h) {
  await h.mf.dispatchFetch(h.origin+'/setup',{method:'POST',headers:{origin:h.origin,cookie:h.owner,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes',redirect:'manual'});
  await h.cmd('studio.save',{location:'Brooklyn',timeZone:'America/New_York'});
  const coach = await h.person('Maya','instructor'), ana = await h.person('Ana'), ben = await h.person('Ben'), cy = await h.person('Cy');
  return {coach,ana,ben,cy};
}
async function pack(h,p,terms={}) { return h.cmd('pack.approve',{id:(await h.cmd('pack.prepare',{personId:p.id,credits:10,amountCents:10000,expiresAt:'2099-12-31T00:00:00Z',...terms})).id}); }
async function series(h,coach,dates,room='Main',time='09:00',capacity=1) {
  return h.cmd('series.publish',{id:(await h.cmd('series.prepare',{startDate:dates.start,endDate:dates.end,time,minutes:50,intervalWeeks:1,title:'Sunday Flow',service:'Yoga',room,capacity,onlineCapacity:capacity,instructorId:coach.id})).id});
}
async function refused(h,name,input,cookie,code,status=409) {
  const before=(await h.state()).version,r=await h.send('/api/strap/command',{name,input},cookie);
  assert.equal(r.status,status,JSON.stringify(r.value)); if(code) assert.equal(r.value.error,code);
  assert.equal((await h.state()).version,before,'refused command changes nothing');
}
const confirm = (h,draft,cookie=h.owner,extra={}) => h.cmd(draft.operation === 'cancel' ? 'reservation.cancel.confirm' : 'reservation.confirm',{id:draft.id,key:draft.key,...extra},cookie);
// Advance only the stored occurrence's clock, as in the existing attendance
// journeys. All reservations, entitlements, cancellations and no-shows use HTTP.
const backdate = (h,id,start) => h.db.prepare("UPDATE st_records SET data=json_set(data,'$.start',?,'$.end',?) WHERE id=?").bind(start,new Date(Date.parse(start)+50*60_000).toISOString(),id).run();

test('SCHED-005: DST class reservations retain booked/waitlisted/skipped outcomes, own occurrence entitlements, FIFO and once-only cancellation/move/restore/no-show effects',()=>run(async h=>{
  const {coach,ana,ben,cy}=await studio(h),dates=dstDates(),published=await series(h,coach,dates),[c0,c1,c2,c3,c4,c5]=published.classes;
  assert.ok(published.classes.every(c=>local(c.start)==='09:00'));
  assert.equal(Date.parse(c1.start)-Date.parse(c0.start),7*day+3_600_000,'DST keeps the studio clock hour');
  const first=await pack(h,ana,{credits:1,eligibleServices:['Yoga'],expiresAt:c4.start}),later=await pack(h,ana,{credits:2,eligibleServices:['Yoga']});
  await pack(h,ben);await pack(h,cy);
  const occupied=await h.cmd('booking.book',{classId:c1.id},ben.cookie),earlierWaiter=await h.cmd('booking.book',{classId:c1.id},cy.cookie);
  const close=await h.cmd('series.cancel.prepare',{classId:c2.id,scope:'this',reason:'Holiday closure'});
  await h.cmd('series.cancel.confirm',{id:close.id,impact:close.impact.key});
  const change=await h.cmd('series.change.prepare',{classId:c3.id,scope:'this',reason:'Special equipment class',change:{service:'Reformer'}});
  await h.cmd('series.change.approve',{id:change.id,impact:change.impact.key});
  const input={classId:c0.id,throughDate:dates.end};
  const before=(await h.state()).bookings.length,draft=await h.cmd('reservation.prepare',input,ana.cookie);
  assert.deepEqual(draft.outcomes.map(o=>[o.status,o.reason]),[['booked',null],['waitlisted',null],['skipped','class_cancelled'],['skipped','no_eligible_entitlement'],['booked',null],['booked',null]]);
  assert.ok(draft.outcomes.every(o=>!o.bookingId),'preview never publishes simulated booking identities');
  assert.equal((await h.state()).bookings.length,before,'preview spends and books nothing');
  await refused(h,'reservation.confirm',{id:draft.id,key:draft.key},ben.cookie,'forbidden',403);
  await refused(h,'reservation.prepare',{...input,personId:ben.id},ana.cookie,'forbidden',403);
  await refused(h,'reservation.prepare',input,coach.cookie,'member_or_owner_required',403);
  const saved=await confirm(h,draft,ana.cookie),booked=saved.outcomes.filter(o=>o.bookingId);
  assert.deepEqual(booked.map(o=>o.packId),[first.id,null,later.id,later.id]);
  assert.equal((await h.state()).packs.find(p=>p.id===later.id).remaining,0);
  await confirm(h,draft,ana.cookie);
  assert.equal((await h.state()).bookings.filter(b=>b.reservationId===saved.id).length,4,'confirm replay makes no duplicate');
  assert.equal((await h.state(ben.cookie)).reservations.length,0,'another member cannot read the series');
  assert.equal((await h.state(coach.cookie)).reservations.length,0,'instructor cannot read private reservations');
  const own=(await h.state(ana.cookie)).notices.filter(n=>n.id.startsWith('notice:confirmation:'));
  assert.equal(own.length,4);
  await h.cmd('booking.cancel',{id:occupied.id},ben.cookie);
  let state=await h.state();
  assert.equal(state.bookings.find(b=>b.id===earlierWaiter.id).status,'booked','earlier waitlist member gets the vacancy');
  assert.equal(state.bookings.find(b=>b.id===saved.outcomes[1].bookingId).status,'waitlisted','recurring reservation never jumps FIFO');
  await h.cmd('booking.cancel',{id:saved.outcomes[0].bookingId},ana.cookie);
  // A member can move a series occurrence using the ordinary door; the series
  // cancellation follows the booking identity to its new class.
  const extra=await series(h,coach,{start:plus(dates.end,7),end:plus(dates.end,7)},'Annex','11:00',2);
  const moved=await h.cmd('booking.move',{id:saved.outcomes[5].bookingId,classId:extra.classes[0].id},ana.cookie);
  assert.equal(moved.reservationId,saved.id);
  const past=new Date(Date.now()-day).toISOString();await backdate(h,c4.id,past);
  const started=(await h.state()).bookings.find(b=>b.id===saved.outcomes[4].bookingId);
  const cancellation=await h.cmd('reservation.cancel.prepare',{reservationId:saved.id},ana.cookie);
  assert.deepEqual(cancellation.outcomes.map(o=>o.id),[saved.outcomes[1].bookingId,saved.outcomes[5].bookingId]);
  assert.ok(cancellation.outcomes.every(o=>!o.effect.feeCents));
  const cancelled=await confirm(h,cancellation,ana.cookie),snapshot=await h.state();
  await confirm(h,cancellation,ana.cookie);state=await h.state();
  assert.deepEqual(state.packs,snapshot.packs);assert.equal(state.packCreditEvents.length,snapshot.packCreditEvents.length);
  assert.deepEqual(state.bookings.find(b=>b.id===started.id),started,'past/started occurrence is untouched');
  assert.equal(state.packs.find(p=>p.id===first.id).remaining,1,'single cancellation returns the first pack credit only once');
  assert.equal(state.packs.find(p=>p.id===later.id).remaining,1,'future cancellation returns only the future pack credit');
  assert.equal(cancelled.cancelledBookingIds.length,2);
  await h.cmd('attendance.noshow',{id:started.id},coach.cookie);
  assert.equal((await h.state()).bookings.find(b=>b.id===started.id).attendance,'no_show');
  await h.cmd('booking.restore',{id:moved.id,reason:'Member asked to return',channel:'phone'});
  assert.equal((await h.state()).bookings.find(b=>b.id===moved.id).reservationId,saved.id,'ordinary staff restore retains series provenance');
  const exported=(await h.send('/api/strap/exit.json',undefined,h.owner)).value;
  const records=exported.tables.st_records.map(r=>({kind:r.kind,...JSON.parse(r.data)}));
  assert.equal(records.find(r=>r.kind==='reservation'&&r.id===saved.id).outcomes[2].reason,'class_cancelled');
  assert.ok(records.some(r=>r.kind==='reservationPreview'&&r.id===draft.id));
  if(process.env.STRAP_PROOF_DIR) await (await import('./reservations-browser.mjs')).reservationsBrowser(h,{coach,ana,ben,start:plus(dates.end,28)});
}));

test('SCHED-005: horizon and plan-overdraw refusals are atomic; stale previews recheck capacity, waiver and rules; late-cancel/no-show terms are per occurrence',()=>run(async h=>{
  const {coach,ana,ben}=await studio(h),dates=dstDates(),published=await series(h,coach,{start:dates.start,end:plus(dates.start,14)},'Main','09:00',2),[c0,c1,c2]=published.classes;
  await pack(h,ana,{credits:2});
  const input={classId:c0.id,throughDate:plus(dates.start,14)};
  await refused(h,'reservation.prepare',input,ana.cookie,'series_would_overdraw_entitlement');
  assert.equal((await h.state(ana.cookie)).bookings.length,0);
  const weekly=await pack(h,ben,{kind:'visits',credits:undefined,planName:'Two monthly',visits:2,period:'month',rollover:0});
  // All three occurrences can be put in the same month for the explicit visit
  // bound without fabricating a plan balance or booking result.
  const month=plus(dates.end,40).slice(0,8);
  const sameMonth=await series(h,coach,{start:month+'08',end:month+'22'},'Visits','11:00',2);
  await refused(h,'reservation.prepare',{classId:sameMonth.classes[0].id,throughDate:month+'22'},ben.cookie,'series_would_overdraw_entitlement');
  assert.equal((await h.state()).packs.find(p=>p.id===weekly.id).remaining,0);
  await h.cmd('bookingRule.save',{opensHoursBefore:1});
  await refused(h,'reservation.prepare',{...input,throughDate:dates.start},ana.cookie,'booking_window_not_open');
  await h.cmd('bookingRule.save',{});
  const short={...input,throughDate:dates.start},draft=await h.cmd('reservation.prepare',short,ana.cookie);
  await h.cmd('booking.book',{classId:c0.id},ben.cookie);
  await refused(h,'reservation.confirm',{id:draft.id,key:draft.key},ana.cookie,'reservation_facts_changed');
  const waiver=await h.cmd('waiver.publish',{text:'Current participation waiver'}),pending=await h.cmd('reservation.prepare',short,ana.cookie);
  assert.equal(pending.outcomes[0].reason,'waiver_acknowledgement_required');
  await h.cmd('waiver.acknowledge',{id:waiver.id},ana.cookie);
  await refused(h,'reservation.confirm',{id:pending.id,key:pending.key},ana.cookie,'reservation_facts_changed');
  // Retain an explicit late rule on each booked occurrence, then move its clock
  // into the cutoff window. Changing the studio rule does not rewrite it.
  await h.cmd('bookingRule.save',{cancelCutoffHours:24,lateCancelReturnsCredit:false,lateCancelFeeCents:1500,noShowFeeCents:2000});
  const lateDraft=await h.cmd('reservation.prepare',{classId:c1.id,throughDate:plus(dates.start,14)},ana.cookie),saved=await confirm(h,lateDraft,ana.cookie);
  await h.cmd('bookingRule.save',{});
  await backdate(h,c1.id,new Date(Date.now()+3_600_000).toISOString());
  await backdate(h,c2.id,new Date(Date.now()-3_600_000).toISOString());
  const cancelled=await h.cmd('reservation.cancel.prepare',{reservationId:saved.id},ana.cookie);
  assert.equal(cancelled.outcomes.length,1);assert.equal(cancelled.outcomes[0].effect.feeCents,1500);assert.equal(cancelled.outcomes[0].effect.creditReturned,false);
  await confirm(h,cancelled,ana.cookie);await confirm(h,cancelled,ana.cookie);
  await h.cmd('attendance.noshow',{id:saved.outcomes[1].bookingId},coach.cookie);
  const state=await h.state();
  assert.deepEqual(state.charges.filter(c=>c.bookingId===saved.outcomes[0].bookingId).map(c=>[c.reason,c.amountCents]),[['late_cancel_fee',1500]]);
  assert.deepEqual(state.charges.filter(c=>c.bookingId===saved.outcomes[1].bookingId).map(c=>[c.reason,c.amountCents]),[['no_show_fee',2000]]);
  assert.equal(state.packs.find(p=>p.personId===ana.id).remaining,0);
  const key=await h.cmd('agent.create',{label:'No series authority'});
  assert.equal((await h.send('/api/strap/agent/command',{name:'reservation.prepare',input:short},'',{authorization:`Bearer ${key.token}`})).status,403);
}));

test('SCHED-005: concurrent series confirmations share the seat/credit fence and a revoked member cannot reuse a reviewed series',()=>run(async h=>{
  const {coach,ana,ben,cy}=await studio(h),dates=dstDates(),published=await series(h,coach,{start:dates.start,end:plus(dates.start,7)});
  for(const p of [ana,ben,cy]) await pack(h,p,{credits:2});
  const input={classId:published.classes[0].id,throughDate:plus(dates.start,7)},a=await h.cmd('reservation.prepare',input,ana.cookie),b=await h.cmd('reservation.prepare',input,ben.cookie);
  const confirmations=await Promise.all([[a,ana],[b,ben]].map(([d,p])=>h.send('/api/strap/command',{name:'reservation.confirm',input:{id:d.id,key:d.key}},p.cookie)));
  assert.equal(confirmations.filter(r=>r.status===200).length,1);
  assert.ok(confirmations.filter(r=>r.status!==200).every(r=>r.status===409));
  const loser=confirmations[0].status===200?ben:ana,waiting=await h.cmd('reservation.prepare',input,loser.cookie);
  assert.ok(waiting.outcomes.every(o=>o.status==='waitlisted'));
  await confirm(h,waiting,loser.cookie);
  let state=await h.state();
  for(const c of published.classes) assert.equal(state.bookings.filter(b=>b.classId===c.id&&b.status==='booked').length,1);
  assert.equal(state.packs.find(p=>p.personId===loser.id).remaining,2,'waitlisting reserves no credit');
  const pending=await h.cmd('reservation.prepare',input,cy.cookie),person=state.people.find(p=>p.id===cy.id);
  await h.cmd('person.save',{id:person.id,name:person.name,email:person.email,role:'member',active:false,version:person.version});
  await refused(h,'reservation.confirm',{id:pending.id,key:pending.key},cy.cookie,'active_person_required',403);
  state=await h.state();assert.ok(state.packs.every(p=>p.remaining>=0));
  assert.ok(state.reservationPreviews.every(p=>/^[a-f0-9]{64}$/.test(p.basis)),'opaque review fingerprints expose no other member waiver history');
}));

test('SCHED-013: private ten-week appointment offers retain dated conflicts, recheck chosen alternatives and never reserve or send',()=>run(async h=>{
  await h.cmd('studio.save',{location:'Brooklyn',timeZone:'America/New_York'});
  const coach=await h.person('Priya','instructor'),member=await h.person('Alex'),desk=await h.person('Desk'),manager=await h.person('Manager'),finance=await h.person('Finance');
  await h.cmd('member.record.grant',{personId:desk.id,memberIds:[member.id],enabled:true,canCreate:false});
  await h.cmd('manager.grant',{id:manager.id,locationIds:['studio']});
  await h.cmd('finance.grant',{id:finance.id});
  for (const staff of [desk,manager,finance]) { staff.cookie=await h.signIn(staff.email); await h.enroll(staff.cookie); }
  const memberPack=await pack(h,member,{credits:10,eligibleServices:['Private Mat']});
  const start='2096-10-23',end=plus(start,63),conflictDate=plus(start,21);
  // Fixed civil dates cross fall DST independently of the clock running the test.
  const at=(date,hour=14)=>date+'T'+hour+':00:00.000Z';
  const exception=await h.cmd('scheduling.unavailable.save',{resourceKind:'instructor',resourceId:coach.id,start:at(conflictDate),end:at(conflictDate,15),reason:'Private time off'});
  const input={service:'Private Mat',room:'Main',instructorId:coach.id,startDate:start,endDate:end,time:'09:00',minutes:50,bufferAfterMinutes:15,requestId:'synthetic-strap-series-1'};
  const records=async()=> (await h.db.prepare("SELECT id,kind,data FROM st_records WHERE kind!='appointmentSeriesOffer' ORDER BY id").all()).results;
  const baseline=await records(),delivery=await h.db.prepare('SELECT COUNT(*) AS n FROM st_notice_deliveries').first(),outbox=await h.db.prepare('SELECT COUNT(*) AS n FROM rer_mail_development_outbox').first();
  const offer=await h.cmd('appointment.series.offer.save',input);
  assert.equal(offer.occurrences.length,10);
  assert.deepEqual(offer.occurrences.map(o=>o.occurrenceDate),Array.from({length:10},(_,i)=>plus(start,7*i)));
  assert.ok(offer.occurrences.every(o=>local(o.start)==='09:00'));
  assert.equal(Date.parse(offer.occurrences[2].start)-Date.parse(offer.occurrences[1].start),7*day+3_600_000);
  assert.equal(offer.occurrences[3].availabilityAtCreation.blockers.find(b=>b.id===exception.id).reason,'Private time off');
  assert.deepEqual(await h.cmd('appointment.series.offer.save',input),offer);
  const preview=await h.cmd('appointment.series.offer.preview',{id:offer.id});
  assert.equal(preview.available,false);
  assert.deepEqual(preview.occurrences.map(o=>o.available),[true,true,true,false,true,true,true,true,true,true]);
  const wednesday=preview.occurrences[3].alternatives.find(o=>o.localDate===plus(conflictDate,1));
  assert.ok(wednesday);
  assert.equal(local(wednesday.start),'09:00');
  const chosenInput={...input,choices:[{date:conflictDate,start:wednesday.start}],requestId:'synthetic-strap-series-2'};
  const chosen=await h.cmd('appointment.series.offer.save',chosenInput);
  assert.equal(chosen.occurrences.length,10);
  assert.equal(chosen.occurrences[3].start,wednesday.start);
  assert.equal(chosen.occurrences[3].originalStart,offer.occurrences[3].start);
  assert.equal(chosen.occurrences[3].chosenAlternative,true);
  assert.equal((await h.cmd('appointment.series.offer.preview',{id:chosen.id})).available,true);
  for(const proposal of [offer,chosen]) {
    assert.deepEqual([proposal.reserved,proposal.bookingAvailable,proposal.paymentCollected],[false,false,false]);
    assert.ok(proposal.occurrences.every(o=>!o.availabilityAtCreation.reserved));
  }
  for(const cookie of [member.cookie,coach.cookie,desk.cookie,manager.cookie,finance.cookie,'']) {
    await h.cmd('appointment.series.offer.save',input,cookie,cookie?403:401);
    await h.cmd('appointment.series.offer.preview',{id:offer.id},cookie,cookie?403:401);
    await h.cmd('appointment.offer.save',{...input,start:offer.occurrences[0].start,durationMinutes:50},cookie,cookie?403:401);
    await h.cmd('appointment.offer.preview',{id:offer.id},cookie,cookie?403:401);
    if(cookie) assert.ok(!(await h.send('/api/strap/state',undefined,cookie)).text.includes('Private time off'));
  }
  assert.deepEqual(await records(),baseline,'offer save, read, replay and all refusals change no entitlement, financial, booking or notice record');
  assert.deepEqual(await h.db.prepare('SELECT COUNT(*) AS n FROM st_notice_deliveries').first(),delivery);
  assert.deepEqual(await h.db.prepare('SELECT COUNT(*) AS n FROM rer_mail_development_outbox').first(),outbox);
  assert.equal((await h.state()).packs.find(p=>p.id===memberPack.id).remaining,10);
  const key=await h.cmd('agent.create',{label:'No private series access'});
  for(const name of ['appointment.series.offer.save','appointment.series.offer.preview']) {
    assert.equal((await h.send('/api/strap/agent/command',{name,input:{id:offer.id}},'',{authorization:`Bearer ${key.token}`})).status,403);
  }
  const allocated=await h.cmd('series.publish',{id:(await h.cmd('series.prepare',{...input,title:'Later class',startDate:plus(conflictDate,1),endDate:plus(conflictDate,1),time:'09:00',capacity:1})).id});
  assert.equal(allocated.classes.length,1,'an offer never holds its chosen alternative against a real publication');
  const changed=await h.cmd('appointment.series.offer.preview',{id:chosen.id});
  assert.equal(changed.occurrences[3].available,false);
  const count=await h.db.prepare("SELECT COUNT(*) AS n FROM st_records WHERE kind='appointmentSeriesOffer'").first();
  await h.cmd('appointment.series.offer.save',{...chosenInput,requestId:'synthetic-strap-series-stale'},h.owner,409);
  await h.cmd('appointment.series.offer.save',{...input,choices:[{date:conflictDate,start:offer.occurrences[4].start}],requestId:'synthetic-strap-series-outside'},h.owner,400);
  await h.cmd('appointment.series.offer.save',{...chosenInput,choices:[...chosenInput.choices,...chosenInput.choices],requestId:'synthetic-strap-series-duplicate'},h.owner,400);
  await h.cmd('appointment.series.offer.save',{...input,time:'10:00'},h.owner,409);
  assert.deepEqual(await h.db.prepare("SELECT COUNT(*) AS n FROM st_records WHERE kind='appointmentSeriesOffer'").first(),count);
  await h.cmd('scheduling.unavailable.remove',{id:exception.id});
  const retained=await h.cmd('appointment.series.offer.preview',{id:offer.id});
  assert.equal(retained.occurrences[3].available,true);
  assert.equal(retained.offer.occurrences[3].availabilityAtCreation.blockers.find(b=>b.id===exception.id).reason,'Private time off');
  const roomClosure=await h.cmd('closure.prepare',{scope:'room',room:' MAIN ',start:offer.occurrences[6].start,end:offer.occurrences[6].end,reason:'Room maintenance'});
  await h.cmd('closure.confirm',{id:roomClosure.id,impact:roomClosure.impact.key});
  const roomPreview=await h.cmd('appointment.series.offer.preview',{id:offer.id});
  assert.equal(roomPreview.occurrences[6].blockers.find(b=>b.id===roomClosure.id).reason,'Room maintenance');
  assert.equal(roomPreview.occurrences[6].blockers.find(b=>b.id===roomClosure.id).kind,'room_closed');
  const exported=(await h.send('/api/strap/exit.json',undefined,h.owner)).value;
  assert.equal(JSON.parse(exported.tables.st_records.find(r=>r.id===offer.id).data).occurrences[3].availabilityAtCreation.blockers.find(b=>b.id===exception.id).reason,'Private time off');
}));

test('Private desk reservations atomically hold resources and sessions, preview moves and future releases, notify once and pay only taught sessions',()=>run(async h=>{
  const {coach,ana,ben}=await studio(h), start='2091-10-23',end=plus(start,63);
  const funded=await pack(h,ana,{eligibleServices:['Private Pilates']}),other=await pack(h,ben,{eligibleServices:['Private Pilates']});
  const input={requestId:'synthetic-strap-private-offer',service:'Private Pilates',instructorId:coach.id,room:'Private studio',startDate:start,endDate:end,time:'09:00',minutes:50};
  const offer=await h.cmd('appointment.series.offer.save',input);
  const chosen=await h.cmd('appointment.series.offer.save',{...input,requestId:'synthetic-strap-private-chosen',choices:[{date:plus(start,21),start:offer.occurrences[3].start.replace(plus(start,21),plus(start,22))}]});
  const saveInput={offerId:chosen.id,personId:ana.id,channel:'phone',requestId:'synthetic-strap-private-prepare'};
  await refused(h,'appointment.reservation.prepare',saveInput,ana.cookie,null,403);
  await refused(h,'appointment.reservation.prepare',saveInput,coach.cookie,null,403);
  const preview=await h.cmd('appointment.reservation.prepare',saveInput);
  assert.equal((await h.state()).packs.find(p=>p.id===funded.id).remaining,10,'preview creates no hold');
  const confirmInput={id:preview.id,key:preview.key,personId:ana.id,channel:'phone',requestId:'synthetic-strap-private-save'};
  let saved=await h.cmd('appointment.reservation.confirm',confirmInput);
  assert.equal(saved.occurrences.length,10);assert.equal(saved.occurrences[3].start,chosen.occurrences[3].start);
  let state=await h.state();assert.equal(state.packs.find(p=>p.id===funded.id).summary.reserved,10);assert.equal(state.packs.find(p=>p.id===funded.id).remaining,0);
  await h.cmd('appointment.reservation.confirm',confirmInput);
  assert.equal((await h.state()).appointments.length,1);
  assert.equal((await h.state(ben.cookie)).classes.some(c=>c.privatePersonId),false,'private slots stay out of other member calendars');
  for(const occurrence of saved.occurrences) await refused(h,'booking.book',{classId:occurrence.id},ben.cookie,'private_appointment_desk_review_required',403);
  const competing=await h.cmd('appointment.series.offer.save',{...input,requestId:'synthetic-strap-private-competitor'});
  const blocked=await h.cmd('appointment.reservation.prepare',{offerId:competing.id,personId:ben.id});
  assert.equal(blocked.available,false);
  await refused(h,'appointment.reservation.confirm',{id:blocked.id,key:blocked.key},h.owner,'appointment_conflicts_unresolved',409);
  const occurrence=saved.occurrences[1],newStart=plus(start,8);
  const move=await h.cmd('appointment.move.prepare',{reservationId:saved.id,classId:occurrence.id,startDate:newStart,time:'09:00',channel:'phone'});
  saved=await h.cmd('appointment.change.confirm',{id:move.id,key:move.key,channel:'phone',requestId:'synthetic-strap-private-move'});
  assert.equal(saved.occurrences[1].start.slice(0,10),newStart);
  assert.equal((await h.state()).packs.find(p=>p.id===funded.id).remaining,0);
  const cancel=await h.cmd('appointment.cancel.prepare',{reservationId:saved.id,classId:saved.occurrences[5].id,scope:'future',reason:'Travel from week six',channel:'phone'});
  assert.equal(cancel.occurrences.length,5);
  const cancelInput={id:cancel.id,key:cancel.key,channel:'phone',requestId:'synthetic-strap-private-cancel'};
  saved=await h.cmd('appointment.change.confirm',cancelInput);await h.cmd('appointment.change.confirm',cancelInput);
  state=await h.state();const summary=state.packs.find(p=>p.id===funded.id).summary;
  assert.deepEqual([summary.remaining,summary.reserved,summary.consumed],[5,5,0]);
  const mine=(await h.state(ana.cookie)).notices;assert.equal(mine.length,3,'one in-app notice for save, move and grouped cancellation');
  const deliveries=(await h.db.prepare('SELECT * FROM st_notice_deliveries WHERE person_id=?').bind(ana.id).all()).results;
  assert.equal(deliveries.length,3);assert.ok(deliveries.every(d=>d.status==='not_configured'));
  const last=saved.occurrences[9];
  const released=await h.cmd('appointment.offer.save',{requestId:'synthetic-strap-released-slot',service:input.service,instructorId:coach.id,room:input.room,start:last.start,durationMinutes:50});
  assert.equal((await h.cmd('appointment.offer.preview',{id:released.id})).available,true,'cancelled allocations release instructor and room');
  const first=saved.occurrences[0];await h.cmd('attendance.checkin',{id:first.bookingId});
  const past=new Date(Date.now()-3_600_000).toISOString();await backdate(h,first.id,past);
  const rate=await h.cmd('pay.rule.save',{service:input.service,instructorId:coach.id,effectiveAt:new Date(Date.now()+60_000).toISOString(),mode:'per-appointment',rateCents:4500,minimumCents:0,cancellation:{treatment:'full'}});
  await h.db.prepare("UPDATE st_records SET data=json_set(data,'$.effectiveAt',?) WHERE id=?").bind(new Date(Date.parse(past)-60_000).toISOString(),rate.id).run();
  // Shift elapsed source clocks only; all business transitions above use HTTP.
  const untaught=saved.occurrences[2];await backdate(h,untaught.id,past);
  await h.cmd('attendance.noshow',{id:untaught.bookingId},coach.cookie);
  await refused(h,'attendance.noshow',{id:untaught.bookingId},coach.cookie,'attendance_already_recorded');
  const noShow=(await h.state()).bookings.find(b=>b.id===untaught.bookingId);assert.equal(noShow.attendance,'no_show');
  const report=(await h.send('/api/strap/teaching-pay',undefined,h.owner)).value;
  assert.equal(report.rows.length,1);assert.equal(report.rows[0].classId,first.id);assert.equal(report.totalCents,4500);
  state=await h.state();assert.deepEqual([state.packs.find(p=>p.id===funded.id).summary.remaining,state.packs.find(p=>p.id===funded.id).summary.reserved,state.packs.find(p=>p.id===funded.id).summary.consumed],[5,3,2]);
  assert.equal(state.packs.find(p=>p.id===other.id).remaining,10);

  {
  // A following move enters the next occurrences' old slots as one batch.
  // Civil dates and the local hour survive the DST boundary; identities stay put.
  const mover=await h.person('Followingprivatemember'),dates=dstDates();
  const movingPack=await pack(h,mover,{credits:4,eligibleServices:['Private Flow']});
  const movingSource={personId:mover.id,service:'Private Flow',instructorId:coach.id,room:'Following private room',startDate:dates.start,endDate:plus(dates.start,21),time:'09:00',minutes:50,channel:'phone'};
  const commit=async draft=>h.cmd(draft.operation==='save'?'appointment.reservation.confirm':'appointment.change.confirm',{id:draft.id,key:draft.key,channel:draft.channel,requestId:'synthetic-strap-change-'+draft.id});
  let moving=await commit(await h.cmd('appointment.reservation.prepare',movingSource));
  const originals=moving.occurrences,identity=originals.map(o=>[o.id,o.bookingId,o.packId]);
  const moveInput={reservationId:moving.id,classId:originals[0].id,scope:'future',startDate:plus(dates.start,7),time:'09:00',channel:'phone'};
  const stale=await h.cmd('appointment.move.prepare',{...moveInput,startDate:plus(dates.start,1)});
  const finalDestination=stale.occurrences.at(-1),destinationBlock=await h.cmd('scheduling.unavailable.save',{resourceKind:'instructor',resourceId:coach.id,start:finalDestination.start,end:finalDestination.end,reason:'Later destination is unavailable'});
  await refused(h,'appointment.change.confirm',{id:stale.id,key:stale.key,channel:'phone'},h.owner,'appointment_facts_changed');
  await refused(h,'appointment.move.prepare',{...moveInput,startDate:plus(dates.start,1)},h.owner,null,409);
  await h.cmd('scheduling.unavailable.remove',{id:destinationBlock.id});
  const following=await h.cmd('appointment.move.prepare',moveInput);
  assert.equal(following.occurrences.length,4);
  assert.ok(following.occurrences.every((o,i)=>o.localDate===plus(originals[i].localDate,7)&&local(o.start)==='09:00'));
  assert.equal(Date.parse(following.occurrences[0].start)-Date.parse(originals[0].start),7*day+3_600_000,'following move crosses DST by local dates');
  moving=await commit(following);await commit(following);
  assert.deepEqual(moving.occurrences.map(o=>[o.id,o.bookingId,o.packId]),identity);
  assert.equal((await h.state()).packs.find(p=>p.id===movingPack.id).remaining,0);
  assert.equal((await h.state(mover.cookie)).notices.length,2,'one grouped move notice despite replay');

  const release=await h.cmd('appointment.cancel.prepare',{reservationId:moving.id,classId:moving.occurrences[2].id,scope:'future',reason:'Travel',channel:'phone'});
  moving=await commit(release);
  const released=moving.occurrences.slice(2),lastReleased=released.at(-1);
  const collision=await series(h,coach,{start:lastReleased.localDate,end:lastReleased.localDate},movingSource.room,'09:00',1);
  const restoreInput={reservationId:moving.id,classId:released[0].id,scope:'future',reason:'Travel canceled',channel:'phone'};
  await refused(h,'appointment.restore.prepare',restoreInput,h.owner,null,409);
  assert.equal((await h.state()).packs.find(p=>p.id===movingPack.id).remaining,2,'later restore conflict reserves no earlier credit');
  const clear=await h.cmd('series.cancel.prepare',{classId:collision.classes[0].id,scope:'this',reason:'Release competing slot'});
  await h.cmd('series.cancel.confirm',{id:clear.id,impact:clear.impact.key});
  await refused(h,'appointment.restore.prepare',restoreInput,mover.cookie,null,403);
  // Current eligibility is checked both before review and after it.
  const pendingRestore=await h.cmd('appointment.restore.prepare',restoreInput);
  const waiver=await h.cmd('waiver.publish',{text:'Current private participation terms'});
  await refused(h,'appointment.restore.prepare',restoreInput,h.owner,'waiver_acknowledgement_required');
  await refused(h,'appointment.change.confirm',{id:pendingRestore.id,key:pendingRestore.key,channel:'phone'},h.owner,'waiver_acknowledgement_required');
  await h.cmd('waiver.acknowledge',{id:waiver.id},mover.cookie);
  const intakePending=await h.cmd('appointment.restore.prepare',restoreInput);
  const intake=await h.cmd('intake.form.publish',{title:'Private flow intake',scope:'service',service:'Private Flow',required:true,questions:[{label:'Experience',required:true,sensitive:false}],requestId:'synthetic-strap-private-intake'});
  await refused(h,'appointment.restore.prepare',restoreInput,h.owner,'intake_completion_required');
  await refused(h,'appointment.change.confirm',{id:intakePending.id,key:intakePending.key,channel:'phone'},h.owner,'appointment_facts_changed');
  await h.cmd('intake.submit',{formId:intake.id,answers:{q0:'Beginner'},requestId:'synthetic-strap-private-intake-answer'},mover.cookie);
  const windowPending=await h.cmd('appointment.restore.prepare',restoreInput);
  await h.cmd('bookingRule.save',{opensHoursBefore:1});
  await refused(h,'appointment.restore.prepare',restoreInput,h.owner,'booking_window_not_open');
  await refused(h,'appointment.change.confirm',{id:windowPending.id,key:windowPending.key,channel:'phone'},h.owner,'appointment_facts_changed');
  await h.cmd('bookingRule.save',{});
  const restore=await h.cmd('appointment.restore.prepare',restoreInput),restoreBefore=await h.state();
  assert.equal(restore.occurrences.length,2);
  assert.equal(restoreBefore.packs.find(p=>p.id===movingPack.id).remaining,2,'restore preview does not reserve');
  moving=await commit(restore);const restored=await h.state();await commit(restore);
  assert.deepEqual(moving.occurrences.map(o=>[o.id,o.bookingId,o.packId]),identity);
  assert.ok(moving.occurrences.every(o=>o.status==='booked'));
  assert.equal(restored.packs.find(p=>p.id===movingPack.id).remaining,0);
  assert.deepEqual((await h.state()).packCreditEvents,restored.packCreditEvents,'restore replay reserves each original allocation once');
  assert.equal((await h.state(mover.cookie)).notices.length,4,'save, following move, grouped cancellation and grouped restore');
  assert.equal(restored.bookings.find(b=>b.id===released[0].bookingId).appointmentRestorations[0].cancellation.cancellation,'early');

  // An explicit skipped date retains its reason, creates no class or booking,
  // and leaves a membership's own allowance as the funding authority.
  const subscriber=await h.person('Privateallowancemember');await h.cmd('waiver.acknowledge',{id:waiver.id},subscriber.cookie);
  const membership=await pack(h,subscriber,{kind:'visits',credits:undefined,planName:'Two private visits',visits:2,period:'month',rollover:0,eligibleServices:['Private allowance']});
  const allowanceMonth=plus(dates.end,40).slice(0,8),skippedDate=allowanceMonth+'15';
  const allowanceSource={personId:subscriber.id,service:'Private allowance',instructorId:coach.id,room:'Allowance room',startDate:allowanceMonth+'08',endDate:allowanceMonth+'22',time:'11:00',minutes:50,channel:'desk'};
  await refused(h,'appointment.reservation.prepare',allowanceSource,h.owner,'plan_visits_used');
  await refused(h,'appointment.reservation.prepare',{...allowanceSource,choices:[{date:skippedDate,skip:true,reason:''}]},h.owner,null,400);
  const allowancePreview=await h.cmd('appointment.reservation.prepare',{...allowanceSource,choices:[{date:skippedDate,skip:true,reason:'Member away'}]});
  assert.deepEqual(allowancePreview.occurrences.map(o=>o.status),['booked','skipped','booked']);
  let allowance=await commit(allowancePreview);state=await h.state();
  const skipped=allowance.occurrences[1];
  assert.equal(skipped.reason,'Member away');assert.ok(!skipped.bookingId&&!skipped.packId);
  assert.ok(!state.classes.some(c=>c.id===skipped.id));
  assert.equal(state.bookings.filter(b=>b.appointmentReservationId===allowance.id).length,2);
  assert.equal(state.packs.find(p=>p.id===membership.id).remaining,0,'membership holds visits without a credit balance');
  assert.equal(state.packs.find(p=>p.id===membership.id).summary.reserved,2);
  assert.ok(state.packCreditEvents.filter(e=>e.packId===membership.id).every(e=>e.credits===0));
  allowance=await commit(await h.cmd('appointment.move.prepare',{reservationId:allowance.id,classId:allowance.occurrences[0].id,scope:'future',startDate:allowanceMonth+'09',time:'11:00'}));
  assert.equal(allowance.occurrences[1].reason,'Member away','following move preserves the explicit skipped date');
  const allowanceCancel=await h.cmd('appointment.cancel.prepare',{reservationId:allowance.id,classId:allowance.occurrences[0].id,scope:'this',reason:'Availability changed'});
  allowance=await commit(allowanceCancel);
  const extraSource={...allowanceSource,startDate:allowanceMonth+'16',endDate:allowanceMonth+'16'};
  const extra=await commit(await h.cmd('appointment.reservation.prepare',extraSource));
  const allowanceRestore={reservationId:allowance.id,classId:allowance.occurrences[0].id,reason:'Return to original visit'};
  await refused(h,'appointment.restore.prepare',allowanceRestore,h.owner,'appointment_pack_not_eligible');
  await commit(await h.cmd('appointment.cancel.prepare',{reservationId:extra.id,classId:extra.occurrences[0].id,scope:'this',reason:'Keep original visit'}));
  allowance=await commit(await h.cmd('appointment.restore.prepare',allowanceRestore));
  state=await h.state();assert.equal(state.packs.find(p=>p.id===membership.id).summary.reserved,2);
  assert.equal((await h.state(subscriber.cookie)).appointments.find(r=>r.id===allowance.id).occurrences[1].reason,'Member away');
  assert.ok((await h.state(subscriber.cookie)).notices.some(n=>n.body.includes('Member away')));
  const portable=(await h.send('/api/strap/exit.json',undefined,h.owner)).value.tables.st_records.map(r=>({kind:r.kind,...JSON.parse(r.data)}));
  assert.equal(portable.find(r=>r.id===allowance.id).occurrences[1].reason,'Member away');
  assert.equal(portable.find(r=>r.id===released[0].bookingId).appointmentRestorations.length,1);
  }
}));

test('Scoped front desk books private sessions with checked alternatives, denies other members and locations, and revokes preview and replay authority',()=>run(async h=>{
  const {coach,ana,ben}=await studio(h),desk=await h.person('JulesDesk');
  await pack(h,ana,{eligibleServices:['Private Reformer']});
  await h.cmd('member.record.grant',{personId:desk.id,enabled:true,canCreate:false,memberIds:[ana.id,ben.id]});
  desk.cookie=await h.signIn(desk.email);await h.enroll(desk.cookie);
  const input={personId:ana.id,service:'Private Reformer',instructorId:coach.id,room:'Reformer room',startDate:'2092-10-21',endDate:'2092-12-23',time:'09:00',minutes:50,locationId:'studio',channel:'phone',requestId:'synthetic-strap-delegated-series'};
  await refused(h,'appointment.reservation.prepare',input,desk.cookie,'appointment_booking_right_required',403);
  const grantInput={personId:desk.id,enabled:true,memberIds:[ana.id],locationIds:['studio']};
  await h.cmd('appointment.booking.grant',grantInput);
  const away=await h.cmd('location.save',{name:'Queens',timeZone:'America/New_York'});
  await refused(h,'appointment.reservation.prepare',{...input,personId:ben.id},desk.cookie,'appointment_booking_right_required',403);
  await refused(h,'appointment.reservation.prepare',{...input,locationId:away.id},desk.cookie,'appointment_booking_right_required',403);
  const original=await h.cmd('appointment.series.offer.save',{...input,requestId:'synthetic-strap-still-private'});
  await refused(h,'appointment.series.offer.preview',{id:original.id},desk.cookie,null,403);
  const blockedDate=plus(input.startDate,21),blockStart=original.occurrences[3].start;
  await h.cmd('scheduling.unavailable.save',{resourceKind:'instructor',resourceId:coach.id,start:blockStart,end:original.occurrences[3].end,reason:'Confidential medical leave'});
  const ownerConflict=await h.cmd('appointment.reservation.prepare',{...input,requestId:'synthetic-strap-owner-conflict'});
  assert.ok(JSON.stringify(ownerConflict).includes('Confidential medical leave'));
  assert.ok(!JSON.stringify((await h.state(desk.cookie)).appointmentPreviews).includes('Confidential medical leave'),'scoped reads also redact an owner-prepared conflict');
  const conflict=await h.cmd('appointment.reservation.prepare',input,desk.cookie);
  assert.equal(conflict.available,false);assert.equal(conflict.occurrences[3].status,'conflict');
  assert.ok(!JSON.stringify(conflict).includes('Confidential medical leave'),'delegated resource preview never reveals private exception reasons');
  const wednesday=conflict.occurrences[3].alternatives.find(a=>a.date===plus(blockedDate,1));assert.ok(wednesday);
  const preview=await h.cmd('appointment.reservation.prepare',{...input,requestId:'synthetic-strap-delegated-choice',choices:[{date:blockedDate,start:wednesday.start}]},desk.cookie);
  const confirmInput={id:preview.id,key:preview.key,personId:ana.id,channel:'phone',requestId:'synthetic-strap-delegated-save'};
  const saved=await h.cmd('appointment.reservation.confirm',confirmInput,desk.cookie);
  assert.equal(saved.occurrences.length,10);assert.equal(saved.occurrences[3].start,wednesday.start);
  const read=await h.state(desk.cookie);assert.equal(read.appointments.length,1);assert.deepEqual(read.appointmentSeriesOffers,[]);assert.deepEqual(read.charges,[]);
  const agent=await h.cmd('agent.create',{label:'Private preparation assistant'});
  const context=(await h.send('/api/strap/agent/context',undefined,'',{authorization:'Bearer '+agent.token})).value;
  assert.deepEqual(context.appointments,[]);assert.ok(context.classes.every(c=>!c.privatePersonId));assert.ok(context.bookings.every(b=>!b.appointmentReservationId));
  const version=(await h.state()).version;
  assert.equal((await h.send('/api/strap/agent/command',{name:'appointment.reservation.confirm',input:confirmInput},'',{authorization:'Bearer '+agent.token})).status,403);
  assert.equal((await h.state()).version,version);

  const actions=(await h.state()).staffActions.filter(a=>a.command==='appointment.reservation.confirm' && a.personId===ana.id);
  assert.equal(actions.length,1);assert.equal(actions[0].actorRole,'front-desk');assert.equal(actions[0].right,'booking');assert.equal(actions[0].channel,'phone');
  const move=await h.cmd('appointment.move.prepare',{reservationId:saved.id,classId:saved.occurrences[1].id,startDate:plus(input.startDate,8),time:'09:00',channel:'phone'},desk.cookie);
  await h.cmd('appointment.booking.grant',{...grantInput,enabled:false});
  await refused(h,'appointment.change.confirm',{id:move.id,key:move.key,channel:'phone'},desk.cookie,'appointment_booking_right_required',403);
  await refused(h,'appointment.reservation.confirm',confirmInput,desk.cookie,'appointment_booking_right_required',403);
  assert.deepEqual((await h.state(desk.cookie)).appointments,[]);
  if(process.env.STRAP_PROOF_DIR) await (await import('./reservations-browser.mjs')).appointmentsBrowser(h,{coach,ana,desk,start:'2093-10-20',grantInput});
}));

test('Private appointment changes reserve one configured Base email and keep unavailable, paused and member-suppressed outcomes honest',async()=>{
  const sent=[];let uncertain=false;
  await run(async h=>{
    const {coach,ana}=await studio(h);await pack(h,ana,{eligibleServices:['Private Mat']});
    const source={personId:ana.id,service:'Private Mat',instructorId:coach.id,room:'Mat private',startDate:'2094-10-19',endDate:'2094-12-21',time:'09:00',minutes:50,channel:'desk'};
    const confirm=async preview=>h.cmd(preview.operation==='save'?'appointment.reservation.confirm':'appointment.change.confirm',{id:preview.id,key:preview.key,channel:preview.channel,requestId:'synthetic-strap-notice-'+preview.id});
    let saved=await confirm(await h.cmd('appointment.reservation.prepare',source));
    assert.equal(sent.length,1);assert.equal((await h.state(ana.cookie)).notices.length,1);
    const move=await h.cmd('appointment.move.prepare',{reservationId:saved.id,classId:saved.occurrences[0].id,startDate:plus(source.startDate,1),time:'09:00'});
    await confirm(move);await confirm(move);assert.equal(sent.length,2);
    const cancel=await h.cmd('appointment.cancel.prepare',{reservationId:saved.id,classId:saved.occurrences[5].id,scope:'future',reason:'Travel'});
    await confirm(cancel);await confirm(cancel);assert.equal(sent.length,3);
    assert.equal((await h.state(ana.cookie)).notices.length,3);
    assert.ok(sent.every(m=>m.to[0]===ana.email && m.text.includes('Private Mat') && m.text.toLowerCase().includes(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',timeZoneName:'longGeneric'}).formatToParts(new Date(source.startDate+'T12:00:00Z')).find(p=>p.type==='timeZoneName').value.toLowerCase())));
    let deliveries=(await h.db.prepare('SELECT * FROM st_notice_deliveries WHERE person_id=?').bind(ana.id).all()).results;
    assert.equal(deliveries.length,3);assert.ok(deliveries.every(d=>d.status==='accepted'));
    await h.cmd('reminder.rule.save',{service:'',enabled:true,leadMinutes:60,revision:0,requestId:'synthetic-strap-class-reminders-only'});
    await backdate(h,saved.occurrences[0].id,new Date(Date.now()+30*60_000).toISOString());
    await (await h.mf.getWorker()).scheduled({cron:'* * * * *'});
    assert.equal(sent.length,3,'class reminder rules grant no new private appointment outbound authority');
    const single=async(date)=>confirm(await h.cmd('appointment.reservation.prepare',{...source,startDate:date,endDate:date}));
    await h.setAuth({MAIL_PROVIDER:'development'});await single('2095-01-04');assert.equal(sent.length,3);
    await h.setAuth({MAIL_PROVIDER:'resend'});
    await h.db.prepare("UPDATE st_records SET data=json_set(data,'$.origin',?) WHERE id='member-mail'").bind('https://previous-installation.example').run();
    await single('2095-01-11');assert.equal(sent.length,3);
    await h.cmd('mail.connect',{});
    await h.cmd('mail.preference.save',{optedOut:true,requestId:'synthetic-strap-private-optout'},ana.cookie);
    await single('2095-01-18');assert.equal(sent.length,3);
    deliveries=(await h.db.prepare('SELECT * FROM st_notice_deliveries WHERE person_id=? ORDER BY rowid').bind(ana.id).all()).results;
    assert.deepEqual(deliveries.slice(-3).map(d=>d.status),['not_configured','paused','opted_out']);
    assert.equal((await h.state(ana.cookie)).notices.length,6,'in-app notices continue for every unsent email outcome');
    await h.cmd('mail.preference.save',{optedOut:false,requestId:'synthetic-strap-private-optin'},ana.cookie);
    uncertain=true;
    const unknownPreview=await h.cmd('appointment.reservation.prepare',{...source,startDate:'2095-01-25',endDate:'2095-01-25'});
    await confirm(unknownPreview);assert.equal(sent.length,4);
    const delivery=(await h.state()).noticeDeliveries.filter(d=>d.personId===ana.id&&d.status==='uncertain');assert.equal(delivery.length,1);
    const originalDelivery=delivery[0];assert.equal(originalDelivery.code,'unexpected_response');
    uncertain=false;await confirm(unknownPreview);
    await (await h.mf.getWorker()).scheduled({cron:'* * * * *'});
    const reconciled=(await h.state()).noticeDeliveries.find(d=>d.id===originalDelivery.id);
    assert.deepEqual(reconciled,originalDelivery);assert.equal(sent.length,4,'replay, reads and scheduled reconciliation never resend an uncertain private change');
    assert.equal((await h.state(ana.cookie)).notices.length,7);

  },{auth:{MAIL_PROVIDER:'resend',MAIL_API_KEY:'synthetic-strap-1',MAIL_FROM:'studio@studio.example'},outbound:async request=>{
    assert.equal(request.url,'https://api.resend.com/emails');sent.push(await request.json());if(uncertain)return new Response('Synthetic provider outcome unknown',{status:502});return Response.json({id:'synthetic-strap-message-'+sent.length});
  }});
});

test('Concurrent private saves share the resource and credit fence; stale resource and funding reviews refuse without partial holds',()=>run(async h=>{
  const {coach,ana,ben}=await studio(h);await pack(h,ana,{eligibleServices:['Private Flow']});await pack(h,ben,{eligibleServices:['Private Flow']});
  const source={service:'Private Flow',instructorId:coach.id,room:'Private Flow room',startDate:'2096-10-16',endDate:'2096-12-18',time:'09:00',minutes:50};
  const a=await h.cmd('appointment.reservation.prepare',{...source,personId:ana.id}),b=await h.cmd('appointment.reservation.prepare',{...source,personId:ben.id});
  const responses=await Promise.all([a,b].map(d=>h.send('/api/strap/command',{name:'appointment.reservation.confirm',input:{id:d.id,key:d.key,requestId:'synthetic-strap-concurrent-'+d.id}},h.owner)));
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  let state=await h.state();assert.equal(state.appointments.length,1);assert.equal(state.bookings.length,10);assert.equal(state.packs.reduce((n,p)=>n+p.summary.reserved,0),10);assert.equal(state.packs.reduce((n,p)=>n+p.remaining,0),10);
  const loser=state.appointments[0].personId===ana.id?ben:ana;
  const safe={...source,personId:loser.id,startDate:'2097-01-08',endDate:'2097-03-12'};
  const draft=await h.cmd('appointment.reservation.prepare',safe);
  await h.cmd('scheduling.unavailable.save',{resourceKind:'room',resourceId:source.room,start:draft.occurrences[0].start,end:draft.occurrences[0].end,reason:'Maintenance after review'});
  await refused(h,'appointment.reservation.confirm',{id:draft.id,key:draft.key},h.owner,'appointment_facts_changed',409);
  await refused(h,'appointment.reservation.prepare',{...safe,startDate:'2097-04-02',endDate:'2097-06-11'},h.owner,'private_session_pack_required',409);
  state=await h.state();assert.equal(state.bookings.length,10);assert.equal(state.packs.find(p=>p.personId===loser.id).remaining,10,'failed eleven-session simulation commits no partial holds');
}));

test('Private changes disclose late policy, carry allocations, require separate waivers and restore original fees once',()=>run(async h=>{
  await (await import('./appointment-policy-cases.mjs')).privatePolicy(h);
}));

test('Published private visit prices require sale authority, reject stale quotes and preserve original obligations through cancellation and restore',()=>run(async h=>{
  await (await import('./appointment-policy-cases.mjs')).privatePayment(h);
}));

test('Client appointment invitations race one resource, reserve a package, record one external deposit and preserve funding through member reschedule and cancellation',()=>run(async h=>{
  await (await import('./client-appointment-cases.mjs')).clientCampaign(h);
}));

test('SCHED-015: members filter and book published private slots, and overlapping confirmations reserve one visit',()=>run(async h=>{
  const {coach,ana,ben,cy}=await studio(h);
  const west=await h.cmd('location.save',{name:'West studio',timeZone:'America/Los_Angeles'});
  const eligible=await pack(h,ana,{eligibleServices:['Private Pilates'],eligibleLocations:'all'});
  await pack(h,ben,{eligibleServices:['Private Pilates']});
  await pack(h,cy,{eligibleServices:['Yoga']});
  const submit=async(name,input,cookie,back)=>{
    const url=h.origin+'/app/action?'+new URLSearchParams({name,returnTo:back});
    const response=await h.mf.dispatchFetch(url,{method:'POST',headers:{origin:h.origin,cookie},
      body:new URLSearchParams(input),redirect:'manual'});
    assert.equal(response.status,303,(await response.text()).match(/<div class="notice error"[^>]*>(.*?)<\/div>/)?.[1] ?? name);
    return response.headers.get('location');
  };
  const classesBack='/app/classes#appointment-slots', slotForm={requestId:'private-west',service:'Private Pilates',locationId:west.id,
    instructorId:coach.id,room:'West reformer',startDate:'2090-05-10',time:'09:00',durationMinutes:'50',equipment:'Reformer 1',bufferBeforeMinutes:'10'};
  assert.match((await h.send('/app/classes',undefined,h.owner)).text,/Prepare a private slot/);
  await submit('appointment.offer.save',slotForm,h.owner,classesBack);
  const first=(await h.state()).appointmentSeriesOffers.find(o=>o.requestId===slotForm.requestId);
  assert.equal(first.start,'2090-05-10T16:00:00.000Z','the selected location sets the appointment clock');
  assert.deepEqual((await h.state(ana.cookie)).publishedAppointmentSlots,[]);
  await refused(h,'appointment.client.slot.preview',{id:first.id},ana.cookie,'appointmentOffer_not_found',404);
  await refused(h,'appointment.offer.publish',{id:first.id},ana.cookie,'owner_required',403);
  await submit('appointment.offer.publish',{id:first.id},h.owner,classesBack);
  const makeSlot=async(start,service='Private Pilates')=>{
    const source=await h.cmd('appointment.offer.save',{requestId:start,service,start,durationMinutes:50,instructorId:coach.id,room:'East reformer',equipment:['Reformer 2'],bufferAfterMinutes:10});
    return h.cmd('appointment.offer.publish',{id:source.id});
  };
  const left=await makeSlot('2090-05-11T14:00:00Z'),right=await makeSlot('2090-05-11T14:55:00Z');
  const yoga=await makeSlot('2090-05-12T14:00:00Z','Private Yoga');
  const baseline=await h.state();
  assert.deepEqual(baseline.bookings,[]);
  let page=(await h.send('/app',undefined,ana.cookie)).text;
  for (const slot of [first,left,right,yoga]) assert.ok(page.includes(`data-appointment-slot="${slot.id}"`));
  const listPath='/app?'+new URLSearchParams({appointmentService:'Private Pilates',appointmentLocation:west.id});
  page=(await h.send(listPath,undefined,ana.cookie)).text;
  assert.ok(page.includes(`data-appointment-slot="${first.id}"`));
  for (const slot of [left,right,yoga]) assert.ok(!page.includes(`data-appointment-slot="${slot.id}"`));
  page=(await h.send('/app?appointmentService=Private+Yoga',undefined,ana.cookie)).text;
  assert.ok(page.includes(`data-appointment-slot="${yoga.id}"`) && !page.includes(`data-appointment-slot="${left.id}"`));
  await refused(h,'appointment.client.slot.preview',{id:left.id,personId:ben.id},ana.cookie,'forbidden',403);
  await refused(h,'appointment.client.slot.preview',{id:left.id},cy.cookie,'private_session_pack_required');
  const reviewPath=await submit('appointment.client.slot.preview',{id:first.id},ana.cookie,listPath+'#appointment-slot-'+first.id);
  page=(await h.send(reviewPath.split('#')[0],undefined,ana.cookie)).text;
  const card=page.match(new RegExp(`data-appointment-slot="${first.id}"[^>]*>(.*?)</article>`,'s'))?.[1] ?? '';
  assert.match(card,/Book private appointment/);
  assert.match(card,/10-session pack/);
  assert.match(card,/West studio/);
  const preview=(await h.state(ana.cookie)).clientAppointmentSlotPreviews.find(o=>o.slotId===first.id);
  assert.equal(preview.occurrences[0].packId,eligible.id);
  assert.deepEqual((await h.state(ben.cookie)).clientAppointmentSlotPreviews,[]);
  assert.deepEqual((await h.state()).packCreditEvents,baseline.packCreditEvents);
  await submit('appointment.client.accept',{id:preview.id,key:preview.key,confirm:'yes'},ana.cookie,listPath+'#client-appointments');
  const saved=(await h.state(ana.cookie)).appointments.find(r=>r.clientOfferId===preview.id);
  assert.equal(saved.occurrences[0].status,'booked');
  assert.equal(saved.deposit.status,'not_required');
  assert.equal((await h.state()).packs.find(p=>p.id===eligible.id).remaining,9);
  assert.ok((await h.send(listPath,undefined,ana.cookie)).text.includes(`data-client-appointment="${saved.id}"`));

  const contenders=[await h.cmd('appointment.client.slot.preview',{id:left.id},ana.cookie),
    await h.cmd('appointment.client.slot.preview',{id:right.id},ben.cookie)];
  const beforeRace=await h.state();
  const attempts=contenders.map((o,i)=>({cookie:[ana,ben][i].cookie,input:{id:o.id,key:o.key,confirm:true}}));
  const responses=await Promise.all(attempts.map(({cookie,input})=>h.send('/api/strap/command',{name:'appointment.client.accept',input},cookie)));
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  const winner=responses.findIndex(r=>r.status===200), winningAttempt=attempts[winner];
  const replay=await h.cmd('appointment.client.accept',winningAttempt.input,winningAttempt.cookie);
  assert.equal(replay.occurrences[0].status,'booked');
  const afterRace=await h.state();
  assert.equal(afterRace.bookings.length,beforeRace.bookings.length+1);
  assert.equal(afterRace.appointments.length,beforeRace.appointments.length+1);
  const beforeEventIds=new Set(beforeRace.packCreditEvents.map(e=>e.id));
  const debit=afterRace.packCreditEvents.filter(e=>!beforeEventIds.has(e.id));
  assert.deepEqual(debit.map(e=>[e.type,e.credits,e.bookingId]),[['reserve',-1,replay.occurrences[0].bookingId]]);
  assert.deepEqual(afterRace.payments,baseline.payments);
  assert.deepEqual(afterRace.charges,baseline.charges);
  assert.deepEqual((await h.state(cy.cookie)).publishedAppointmentSlots.map(o=>o.id),[yoga.id]);
}));

test('Client appointment scope, member ownership, changed eligibility and revoked staff rights fence pending changes and committed replay',()=>run(async h=>{
  await (await import('./client-appointment-cases.mjs')).clientRights(h);
}));

test('Member appointment series preserve local DST, explicit skipped dates and occurrence funding through moves and future cancellation',()=>run(async h=>{
  await (await import('./client-appointment-series.mjs')).clientAppointmentSeries(h);
}));

test('Client appointments disclose retained late fees, send configured confirmations once and preserve in-app changes after member opt-out',async()=>{
  const sent=[];
  await run(async h=>{
    await (await import('./client-appointment-cases.mjs')).clientNoticePolicy(h,sent);
  },{auth:{MAIL_PROVIDER:'resend',MAIL_API_KEY:'synthetic-strap-1'},outbound:async request=>{
    assert.equal(request.url,'https://api.resend.com/emails');sent.push(await request.json());return Response.json({id:'synthetic-strap-message-'+sent.length});
  }});
});
