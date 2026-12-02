import { branding, themePath } from '../brand';
import { fontHead } from '../../base/font-head';
import { body, field, form, h, hidden, panel, select, textarea } from './shared';
import { money } from './format';
import { introPurchaseForm, introPurchaseTerms } from './intro-offers';
import type { widgetPrerequisites } from '../domain/booking-widget';

export const widgetHeaders = { 'cache-control':'no-store','referrer-policy':'strict-origin','x-content-type-options':'nosniff','x-robots-tag':'noindex, nofollow' };
export function widgetPage(content: string, origins: string[]=[], status=200, title='Class schedule', brandHref='/booking/widget', top='') {
  return new Response(`<!doctype html><html lang="en-US"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${h(title)} · ${h(branding.name)}</title><link rel="stylesheet" href="${themePath}">${fontHead}<link rel="stylesheet" href="/brand/app/shell.css"><link rel="stylesheet" href="/brand/app/today.css"><link rel="stylesheet" href="/brand/app/pages.css"><link rel="stylesheet" href="/brand/booking-widget.css"></head><body><main class="widget">${top||`<a class="brand" href="${h(brandHref)}" target="_top"><img src="/brand/mark.svg" width="46" height="46" alt=""><span>${h(branding.name)}</span></a>`}${content}</main></body></html>`,{status,headers:{...widgetHeaders,'content-type':'text/html; charset=utf-8','content-security-policy':`default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors ${origins.length ? origins.join(' ') : "'none'"}`}});
}
const details=(entry: any)=>`<p>${h(new Intl.DateTimeFormat('en-US',{timeZone:entry.timeZone??'UTC',dateStyle:'full',timeStyle:'short'}).format(new Date(entry.start)))} · ${h(entry.timeZone??'UTC')}</p><p>${h(entry.description)}</p>${entry.instructor ? `<h3>${h(entry.instructor.name)}</h3><p>${h(entry.instructor.bio)}</p>` : '<p>Instructor biography not published.</p>'}`;
// The published classes with their select links; `action` is the page the service filter returns to.
function classList(schedule: any, origin: string, service: string, action: string) {
  const services=[...new Set<string>(schedule.classes.map((c: any)=>c.service))].sort();
  return `<form class="form" method="get" action="${h(action)}">${action==='/booking/widget'?hidden('embeddingOrigin',origin):''}${select('service','Service',[['','All services'],...services.map(s=>[s,s] as [string,string])],service,'')}<button class="btn-quiet" type="submit">Show classes</button></form><div class="widget-classes">${schedule.classes.filter((c: any)=>!service||c.service===service).map((c: any)=>panel(c.title,body(`${details(c)}${c.available ? `<a class="btn" target="_top" rel="noreferrer" href="/booking/select?${h(new URLSearchParams({embeddingOrigin:origin,classId:c.id,publicationKey:c.publicationKey}).toString())}">Select class</a>${schedule.settings.signupRequests?`<p><a target="_top" rel="noreferrer" href="/booking/select?${h(new URLSearchParams({embeddingOrigin:origin,classId:c.id,publicationKey:c.publicationKey,join:'true'}).toString())}">Request an invitation</a></p>`:''}` : '<p>Online places currently full.</p>'}`))).join('')||'<p>No published classes for this service.</p>'}</div><p><a href="/inquiry" target="_top">Ask about studio classes</a></p>`;
}
export function renderWidget(schedule: any, origin: string, service='') {
  return widgetPage(`<h1>Class schedule</h1><p>Choose a class, then continue in a private page. Selection holds no seat and grants no payment, waiver or consent authority. Invited adults book for themselves after signing in.</p>${classList(schedule,origin,service,'/booking/widget')}`,schedule.settings.origins);
}
// The plain public timetable (/classes, and / once published): a top-level page on the studio's own origin, never framed.
const timetableTop=()=>`<div class="widget-top"><a class="brand" href="/"><img src="/brand/mark.svg" width="46" height="46" alt=""><span>${h(branding.name)}</span></a><a class="btn-quiet" href="/app">Staff sign in</a></div>`;
function timetablePage(content: string, status=200) {
  const page=widgetPage(content,[],status,'Class timetable','/',timetableTop()),headers=new Headers(page.headers);
  headers.delete('x-robots-tag');
  return new Response(page.body,{status,headers});
}
export function renderTimetable(schedule: any, origin: string, service='') {
  const intro=schedule.settings.signupRequests
    ? 'Choose a class to book. Members sign in to book with their pack. New here? Request an invitation and the studio invites you to book.'
    : 'Choose a class to book. Members sign in to book with their pack.';
  return timetablePage(`<h1>Class timetable</h1><p>${h(intro)}</p>${classList(schedule,origin,service,'/classes')}`);
}
export function timetableUnavailable(status: number) {
  return timetablePage(`<h1>Class timetable</h1><p>This studio has not published its timetable yet.</p><p>Owner: publish a week in <strong>Classes</strong>, then the public schedule in <strong>Studio → Public schedule settings</strong>.</p>`,status);
}
export function widgetSignup(selected: any,token: string) {
  const c={...selected.entry,description:selected.publication.description,instructor:selected.bio?{name:selected.bio.publicName,bio:selected.bio.bio}:null};
  return widgetPage(`<h1>Request a studio invitation</h1>${panel(c.title,body(details(c)))}<p>The owner reviews each request before creating a member record and separately inviting you. An invitation still requires personal sign-in. No seat, purchase, waiver or marketing permission is granted.</p><form class="form" method="post" action="/booking/join?selection=${h(token)}">${field('name','Your full name','','text','required maxlength="160" autocomplete="name"')}${field('email','Your email','','email','required maxlength="254" autocomplete="email"')}<label class="check"><input type="checkbox" name="adultConfirmed" value="yes" required>I am an adult requesting an invitation for myself.</label><label class="check"><input type="checkbox" name="confirm" value="yes" required>I ask the studio owner to review these details and invite me to sign in.</label><button class="btn" type="submit">Request my invitation</button></form><p><a href="/signin?returnTo=${encodeURIComponent('/app/widget?selection='+token)}">Already invited? Sign in</a></p>`);
}
type Prerequisites = ReturnType<typeof widgetPrerequisites> & {payment?: {amountCents: number; url: string}};

export function widgetReview(selected: any, token: string, members: any[]=[], staff=false, prerequisites: Prerequisites|null=null, error='') {
  const c={...selected.entry,description:selected.publication.description,instructor:selected.bio?{name:selected.bio.publicName,bio:selected.bio.bio}:null};
  const back='/app/widget?selection='+encodeURIComponent(token);
  const preview=prerequisites?.preview;
  const continuation=preview ? back+'&introPreview='+encodeURIComponent(preview.id) : back;
  const selection=hidden('selection',token);
  const documents=(prerequisites?.documents??[]).map((w)=>panel(w.service?`${w.service} policy`:'Studio waiver',body(
    `<p>Version ${h(w.version)}</p><p class="letter">${h(w.text)}</p>`+(w.completed?'<p role="status">Current document completed.</p>':form('waiver.acknowledge',continuation,
      hidden('id',w.id)+(w.requiresSignature?hidden('documentHash',w.documentHash)+field('signerName','Your full name',prerequisites?.memberName,'text','required maxlength="160"')+'<label class="check"><input type="checkbox" name="confirm" value="yes" required>I personally affirm this exact document. This does not authorize a payment.</label>':''),w.requiresSignature?'Sign this document':'I acknowledge this waiver version'))))).join('');
  const intake=(prerequisites?.forms??[]).map((f)=>panel(f.title,body(`<p>Required intake · version ${h(f.version)}</p>`+form('intake.submit',continuation,
    hidden('formId',f.id)+hidden('requestId',crypto.randomUUID())+f.questions.map((q: any)=>textarea('answer_'+q.key,q.label,'',`${q.required?'required':''} maxlength="2000"`)).join(''),'Save my intake answers')))).join('');
  const complete=!prerequisites || !prerequisites.forms.length && prerequisites.documents.every(w=>w.completed);
  const ready=complete && (!prerequisites || prerequisites.hasAccess);
  const intro=preview ? panel(`${preview.offerName} · exact purchase preview`,body(introPurchaseTerms(preview)+
    (complete ? introPurchaseForm(preview,continuation,selection) : '<p>Complete the required documents and intake above to confirm.</p>')+`<p><a href="${h(back)}">Back to intro offers</a></p>`))
    : complete && prerequisites?.offers.length ? panel('Intro packs for this class',body(prerequisites.offers.map(o=>
      `<h3>${h(o.name)}</h3><p>${o.credits} visits · ${o.days} days · ${money(o.amountCents)} on your studio balance</p>`+
      form('intro.preview',back,selection+hidden('offerId',o.id)+hidden('requestId',crypto.randomUUID()),'Preview intro purchase')).join(''))) : '';
  const payment=prerequisites?.payment ? panel('Approved test payment',body(`<p>${money(prerequisites.payment.amountCents)} USD for your owner-approved pack. Complete payment personally with Stripe. Returning does not confirm payment or reserve a class.</p><a class="btn" rel="noreferrer" href="${h(prerequisites.payment.url)}">Continue approved test payment</a>`))
    : (prerequisites?.invoices??[]).map((i: any)=>`<p><a href="${h(back+'&invoice='+encodeURIComponent(i.id))}">Review approved test payment · ${money(i.amountCents)}</a></p>`).join('');
  const noAccess=prerequisites && !prerequisites.hasAccess && !prerequisites.offers.length
    ? `<p role="status">${prerequisites.introVerificationNeeded
      ? 'Ask the studio to verify your intro eligibility, then return to this selection before it expires.'
      : 'No eligible pack currently covers this class. Ask the studio about access, then return to this selection before it expires.'}</p>`
    : '';
  const fields=hidden('classId',c.id)+selection+(staff ? select('personId','Invited adult member',[['','Choose a member'],...members.map(p=>[p.id,p.name] as [string,string])])+hidden('pay','auto')+hidden('channel','desk')+field('requestId','Booking reference','','text','required maxlength="100"') : '<label class="check"><input type="checkbox" name="adultConfirmed" value="yes" required>I am an adult booking for myself.</label>');
  return widgetPage(`<h1>Review selected class</h1>${error?`<p class="notice error" role="alert">${h(error)}</p>`:''}${panel(c.title,body(details(c)))}<p>No seat is reserved. Your current access, waiver, eligible credits and capacity are checked when you book. Selection expires ${h(new Intl.DateTimeFormat('en-US',{timeZone:c.timeZone??'UTC',timeStyle:'short'}).format(new Date(selected.selection.expires_at)))} · ${h(c.timeZone??'UTC')}.</p>${documents}${intake}${intro}${payment}${noAccess}${ready?form(staff?'booking.desk':'booking.book',back,fields,staff?'Book for member':'Book my class'):'<p>Complete the required steps above before booking. Your class choice stays here; no seat is held.</p>'}<p><a href="/app">Open ordinary booking</a></p>`);
}
export function widgetSettingsPanel(s: any) {
  const w=s.widget;if(!w)return '';
  const settings=w.settings;
  return panel('Public schedule settings',body(`<p>${settings?.enabled && w.connected ? 'Public schedule enabled.' : 'Public schedule disconnected or disabled. Review and publish to enable it.'} Publish only descriptions and instructor biographies approved for everyone to read.</p>${form('widget.settings.save','/app/studio',textarea('origins','Allowed embedding origins',(settings?.origins??[]).join('\n'),'required placeholder="https://studio.example"')+select('enabled','Public schedule',[['true','Enabled'],['false','Disabled']],String(settings?.enabled??false))+select('signupRequests','Adult invitation requests',[['false','Disabled'],['true','Owner review required']],String(settings?.signupRequests??false))+'<label class="check"><input type="checkbox" name="confirm" value="yes" required>I approve these exact public embedding origins.</label>','Save public schedule')}${settings?.enabled ? settings.origins.map((origin: string)=>`<p><a href="/booking/widget?embeddingOrigin=${encodeURIComponent(origin)}" target="_blank" rel="noreferrer">Open public schedule for ${h(origin)}</a></p><p class="token">${h(`<iframe title="Class schedule" src="${s.origin}/booking/widget?embeddingOrigin=${encodeURIComponent(origin)}" width="100%" height="800"></iframe>`)}</p>`).join('') : ''}<h3>Invitation requests</h3><p>Review the adult's request before creating a member. Creating a record sends no invitation; review and invite the new member separately below. Unknown age or authority requires private owner review.</p>${(w.signupRequests??[]).map((r: any)=>r.personId?form('person.invite','/app/studio',hidden('id',r.personId)+hidden('widgetSelection',r.selectionToken)+`<p>Reviewed member: ${h(r.name)} · ${h(r.email)}. Invitation returns to their selected class if it is still available.</p>`,'Invite reviewed member'):form('widget.signup.approve','/app/studio',hidden('id',r.id)+hidden('name',r.name)+hidden('email',r.email)+hidden('requestId','signup-'+r.id)+`<p>${h(r.name)} · ${h(r.email)}</p><label class="check"><input type="checkbox" name="confirm" value="yes" required>I reviewed this personal adult request and approve creating this member record.</label>`,'Create reviewed member')).join('')||'<p>No current invitation requests.</p>'}<h3>Publish a class description</h3>${form('widget.class.publish','/app/studio',select('classId','Public class',s.classes.filter((c: any)=>c.status==='published' && !c.privatePersonId).map((c: any)=>[c.id,c.title]))+textarea('description','Public description','','required maxlength="2000"')+select('approved','Publication',[['true','Publish'],['false','Withdraw']]),'Save public class')}<h3>Approve an instructor biography separately</h3>${form('widget.instructor.publish','/app/studio',select('instructorId','Instructor',s.people.filter((p: any)=>p.active&&p.role==='instructor').map((p: any)=>[p.id,p.name]))+field('publicName','Approved public name','','text','required maxlength="160"')+textarea('bio','Approved public biography','','required maxlength="2000"')+select('approved','Biography publication',[['true','Publish'],['false','Withdraw']]),'Save public biography')}`));
}
