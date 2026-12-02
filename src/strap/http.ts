import { errorText } from './ui/errors'
import { localDate } from './zone'
import { actionResult, actionResultRedirect } from './action-result'
import { payoutAccessAvailable } from './payout-access';
import { payoutReport, payoutCsv } from './payout-reconciliation';
import { publicSchedule, selectWidgetClass, widgetSelection, widgetSettingsView, widgetAdult, widgetPrerequisites, requestWidgetSignup, widgetPublication } from './domain/booking-widget';
import { renderTimetable, renderWidget, timetableUnavailable, widgetPage, widgetReview, widgetHeaders, widgetSignup } from './ui/booking-widget';
import { baseOwnerClaim } from '../base/setup-state';
import { widgetReturn, widgetReturnCookie } from './widget-return';
import { selectedCheckout } from './billing/checkout';
import { billingWebhook } from './billing/webhooks';
import { billingStaffHandoffs, delegatedBillingRight } from './billing';
import { locations } from './domain/locations';
import { hasStaffRight } from './domain/staff-rights';
import { delegatedCommandRight } from './domain/staff-command-access';
import { waiverEvidence, renderWaiverCopy } from './waiver-evidence'
import { taxCommand, taxState, taxFilingCsv } from './tax'
import { billingCommand, billingCommandCatalogue, billingState, agreementEvidence, renderAgreementCopy } from './billing'
import { timeSnapshot, approvedHours } from './domain/time-clock'
import { giftSnapshot } from './domain/gift-cards'
import { inventorySnapshot } from './domain/inventory'
import { deskCartOptions } from './domain/desk'
import { drawerSnapshot, tenderDay } from './domain/drawer'
import { intakeTabletResponse } from './intake-tablet'
import { evidenceCopyPath, evidenceCopyResponse, evidenceCopyMailStatus, reviewEvidenceCopyMail } from './evidence-copy'
import { smsConsentWebhook } from './consent-webhook'
import { smsTestCommand, smsTestState } from './twilio/test-transport'
import { smsTestWebhook } from './twilio/webhooks'
import { preferenceExport } from './domain/preferences'
import { memberHistory, requireMemberRecord } from './domain/member-records'
import { replyPreparations, replyWork } from './domain/member-replies'
import { profileSaveStatus } from './domain/profiles'
import { historyExport, historyCsv } from './staff-history'
import { retentionReport } from './retention-report'
import { leadReport } from './lead-report'
import { submitWebsiteInquiry } from './domain/leads'
import { inquiryPage } from './ui/leads'
import { renewalWorklist } from './domain/renewals'
import { reconcileReminderFailures } from './domain/class-reminders'
import { teachingPayFor } from './domain/teaching-pay'
import { DomainError, list } from './domain/types'
import { load, loadSystem, Transaction } from './domain/store'
import { operatorAuth, runtimeBindings, type Bindings } from '../auth.server'
import { inquiryDownload, reportDownload, nativeReportDownload } from './report-exports'
import { revenueReport, recurringRevenueSources } from './revenue-report'
import { financeReport, financeDownload } from './finance-report'
import { attendanceReport } from './attendance-report'
import { cancellationsCsv } from './cancellations'
import { sendWaiverLaunch, waiverLaunchStatuses } from './waiver-launch'
import { deskRetailSnapshot, commandCatalogue, command, financeSnapshot, managerSnapshot, snapshot, sweep, type Actor } from './domain'
import { importCommand, listMemberImports } from './movein'
import { memberUpload } from './movein/upload'
import { mindbodyCommandCatalogue, mindbodyCommands, mindbodyStudio } from './movein/mindbody-studio'
import { agentKeys, credentialCommand, fail, principal } from './credentials'
import { inAppOnly, integrationCommand, integrationKeys } from './integrations'
import { integrationResponse } from './integration-api'
import { renderApp } from './ui'
import { unavailablePage } from './ui/unavailable'
import { formInput } from './forms'
import { exitExport } from './exit-export'
import { privacyCommand,privacyCommandCatalogue } from './privacy'
import { kioskResponse } from './kiosk/http'
import { kioskDeviceCommand, kioskDevices } from './kiosk/devices'
import { memberMailConfigured, noticeDeliveries, sendNotices } from './notice-mail'
import { cleared, financeRoute, managerRoute, mfaHold, privilegedCommand, privilegedRoute, privilegedState, reportStaff, staffRightsCommand } from './security/gate'
import { auditEvents, factorCounts, mfaCommand, mfaView } from './security/mfa'
import { financeCommand, financeUsers } from './security/finance'
import { managerCommand, managers } from './security/manager'

const downloadName = (name: string) => name.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,80) || 'member'

const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' }
const json = (value: unknown, status = 200) => Response.json(value, { status, headers })
const pages = new Set(['/app/payouts','/app/widget','/app/courses','/app/time-clock', '/app/retail', '/app/referrals', '/app/offers', '/app/intake', '/app/tuition', '/app/households', '/app/household', '/app/makeups', '/app', '/app/classes', '/app/people', '/app/packs', '/app/import', '/app/agent', '/app/studio', '/app/reports', '/app/revenue', '/app/renewals', '/app/retention', '/app/teaching-pay', '/app/recognition', '/app/leads', '/app/substitutions', '/app/profile', '/app/integrations', '/app/security'])
const preparations = ['plan.cancellation.prepare','lead.success.prepare','attendance.plan.prepare','recommendation.prepare', 'classes.prepare', 'pack.prepare', 'reminder.prepare', 'booking.change.prepare', 'series.prepare', 'series.change.prepare']

/** The owner's list of people who can sign in, with their factor counts, for resets and finance grants. */
async function access(env: Bindings) {
  const counts = await factorCounts(env)
  const operators = (await env.DB.prepare("SELECT id,email,display_name AS name,role FROM oa_operators WHERE status='active' ORDER BY email").all()).results as any[]
  return { operators: operators.map(o => ({ ...o, factors: counts[o.id] ?? 0 })), finance: await financeUsers(env), managers: await managers(env) }
}

async function activeLeadOwners(db: D1Database) {
  return (await db.prepare("SELECT id,display_name AS name FROM oa_operators WHERE role='owner' AND status='active'").all<{id: string; name: string}>()).results
}

async function state(env: Bindings, who: Actor, report = false): Promise<Record<string, any>> {
  const human = ['owner', 'finance', 'manager', 'front-desk', 'member', 'instructor'].includes(who.role)
  const mfa = human ? await mfaView(env, who) : null
  if (who.role === 'front-desk' || !report && who.staffAccess && ['manager','instructor'].includes(who.role)) return {...await snapshot(env.DB,who,env.AUTH_ORIGIN),displayName:(await env.DB.prepare('SELECT display_name AS name FROM oa_operators WHERE id=?').bind(who.id).first<{name:string}>())?.name ?? '',mfa};
  if (who.role === 'finance') {
    const operator = await env.DB.prepare('SELECT display_name AS name FROM oa_operators WHERE id=?').bind(who.id).first<{ name: string }>()
    const loaded=await load(env.DB,who)
    return { ...await financeSnapshot(env.DB, who), payoutAccessAvailable:await payoutAccessAvailable(env,loaded.state,loaded.who), classes: [], displayName: operator?.name ?? '', mfa }
  }
  if (who.role === 'manager') {
    const operator = await env.DB.prepare('SELECT display_name AS name FROM oa_operators WHERE id=?').bind(who.id).first<{ name: string }>()
    return { ...await managerSnapshot(env.DB, who), displayName: operator?.name ?? '', mfa }
  }
  const importJobs = await listMemberImports(env.DB, who)
  const operator = await env.DB.prepare('SELECT display_name AS name FROM oa_operators WHERE id=?').bind(who.id).first<{ name: string }>()
  const current = await snapshot(env.DB, who, env.AUTH_ORIGIN), deliveries = await noticeDeliveries(env, who.role)
  const actorNames = who.role === 'owner' ? (await env.DB.prepare('SELECT id,display_name AS name FROM oa_operators').all()).results as {id:string;name:string}[] : []
  const bookingActions = current.bookingActions.map(action => { const mail = deliveries.find((d: any) => d.sourceId === (action.mailSourceId ?? action.id)); return {...action,actorName:actorNames.find(a => a.id === action.actorId)?.name ?? (action.actorRole === 'system' ? 'Studio automation' : 'Former studio user'),...(mail ? {notice:{...action.notice,mailStatus:mail.status}} : {})} })
  const launches = who.role === 'owner' ? await waiverLaunchStatuses(env) : []
  const leadOwners = who.role === 'owner' ? await activeLeadOwners(env.DB) : []
  const hidden = who.role === 'owner' && !await cleared(env, who) ? Object.fromEntries([...privilegedState,'retail','drawers','gifts','timeClock'].map(key => [key, key === 'teachingPay' || key === 'memberMail' || key === 'smsTest' ? null : []])) : {}
  return { ...current, smsTest: await smsTestState(env,who), mfa, ...(who.role === 'owner' ? { access: await access(env), widget: await widgetSettingsView(env.DB,(await load(env.DB,who)).state,who) } : {}), leadOwners, waiverLaunches:current.waiverLaunches.map(launch => ({...launch,status:launches.find((row: any) => row.id === launch.id)?.status ?? launch.status})), bookingActions, agentKeys: await agentKeys(env, who), integrations: await integrationKeys(env, who), kiosks: await kioskDevices(env, who), noticeDeliveries: deliveries, origin: who.role === 'owner' ? env.AUTH_ORIGIN : null, importJobs, displayName: operator?.name ?? '', ...hidden }
}

async function revenueState(env: Bindings, who: Actor) {
  const current = await state(env,who,true), loaded = await load(env.DB,who)
  return {...current,locations:current.locations ?? locations(loaded.state).filter(l => !loaded.who.staffAccess || hasStaffRight(loaded.state,loaded.who,'exports',undefined,l.id)),recurringRevenueSources:recurringRevenueSources(loaded.state,loaded.who)}
}

async function appState(env: Bindings, who: Actor, target: string) {
  const url = new URL(target,env.AUTH_ORIGIN)
  if (url.pathname === '/app/retail') {
    const current = await state(env,who), loaded = await load(env.DB,who);
    return {...current,deskCartClasses:current.retail?.skus ? deskCartOptions(loaded.state,loaded.who) : []};
  }
  if (url.pathname === '/app/teaching-pay') {
    await guard(env, who, url.pathname);
    const loaded = await load(env.DB, who), query = url.searchParams;
    // The HTML form uses UTC wall times. The report API takes explicit instants.
    for (const key of ['from', 'to']) {
      const value = query.get(key);
      if (value === '') query.delete(key);
      else if (value && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?$/.test(value)) query.set(key, value + 'Z');
    }
    let teachingPay;
    try {
      teachingPay = teachingPayFor(loaded.state, loaded.who, query);
    } catch (error) {
      if (!(error instanceof DomainError) || !['invalid_from', 'invalid_to', 'invalid_pay_date_range'].includes(error.message)) throw error;
      return { ...await state(env, who), teachingPay: null,
        invalidPayPeriod: { from: query.get('from'), to: query.get('to'), instructorId: query.get('instructorId') } };
    }
    return { ...await state(env, who), teachingPay,
      commissionRules: loaded.who.role === 'owner' ? list(loaded.state, 'retailCommissionRule') : [] };
  }
  if(url.pathname==='/app/payouts')return {...await state(env,who),payoutReconciliation:await payoutReport(env,who)}
  if (url.pathname === '/app/revenue') {
    const current = await revenueState(env,who)
    if (who.role !== 'owner') return current
    const loaded = await load(env.DB,who)
    return {...current,financeReport:financeReport(loaded.state,url.searchParams)}
  }
  if(url.pathname === '/app/people' && who.staffAccess && ['front-desk','manager'].includes(who.role))return {...await state(env,who),billingHandoffs:await billingStaffHandoffs(env,who)}
  if (who.role === 'instructor' && who.staffAccess && url.pathname !== '/app/people') return {...await snapshot(env.DB,who,env.AUTH_ORIGIN,false),mfa:await mfaView(env,who),displayName:(await env.DB.prepare('SELECT display_name AS name FROM oa_operators WHERE id=?').bind(who.id).first<{name:string}>())?.name ?? ''}
  if (who.role === 'manager' && ['/app/reports','/app/time-clock'].includes(url.pathname)) return state(env,who,true)
  if (url.pathname === '/app/classes' && who.role==='owner') {
    const loaded=await load(env.DB,who)
    return {...await state(env,who),evidenceCopyMail:await cleared(env,who) ? await evidenceCopyMailStatus(env,loaded.state) : null}
  }
  if (url.pathname === '/app/packs' && ['owner','member'].includes(who.role)) return {...await state(env,who),billing:await cleared(env,who) ? await billingState(env,who) : null}
  if (who.role === 'owner' && url.pathname === '/app/studio') return {...await state(env,who),tax:await cleared(env,who) ? await taxState(env,who) : null,billing:await cleared(env,who) ? await billingState(env,who) : null}
  if (who.role !== 'owner' || !['/app/renewals','/app/retention','/app/leads'].includes(url.pathname)) return state(env,who)
  const loaded = await load(env.DB,who)
  if (url.pathname === '/app/leads') return {...await state(env,who),leadReport:leadReport(loaded.state,loaded.who,url.searchParams)}
  const retentionQuery = new URLSearchParams(url.searchParams)
  // Native GET forms submit blank optional fields; API query validation remains strict.
  for (const key of ['month','offer','churnFrom','churnTo']) if (retentionQuery.get(key) === '') retentionQuery.delete(key)
  return {...await state(env,who),...(url.pathname === '/app/renewals' ? {renewalWorklist:renewalWorklist(loaded.state,loaded.who,url.searchParams)} : {retentionReport:retentionReport(loaded.state,loaded.who,retentionQuery)})}
}

async function execute(request: Request, env: Bindings, who: Actor, name: string, input: Record<string, unknown>) {
  if (name==='waiver.copy.mail.review') {
    const loaded=await load(env.DB,who),tx=new Transaction(env.DB,loaded.state,loaded.who)
    const result=await reviewEvidenceCopyMail(tx,env,input);await tx.commit();return {result}
  }
  if (name.startsWith('billing.')) return {result:await billingCommand(env,who,name,input)}
  if (name.startsWith('tax.')) return {result:await taxCommand(env,who,name,input)}
  if (name.startsWith('sms.test.')) return smsTestCommand(env, who, name, input)
  if (name.startsWith('mfa.')) return mfaCommand(request, env, who, name, input)
  if (name.startsWith('finance.')) return financeCommand(env, who, name, input)
  if (name.startsWith('manager.')) return managerCommand(env, who, name, input)
  if (name.startsWith('agent.') || name === 'person.invite' || name === 'member.record.invite') return credentialCommand(request, env, who, name, input)
  if (name.startsWith('integration.')) return integrationCommand(env, who, name, input)
  if (mindbodyCommands.includes(name)) return mindbodyStudio(env.DB, who, name, input, env.AUTH_ORIGIN)
  if (name.startsWith('import.')) return importCommand(env.DB, who, name, input)
  if (name.startsWith('privacy.')) return privacyCommand(env.DB, who, name, input)
  if (name.startsWith('kiosk.')) return kioskDeviceCommand(env, who, name, input)
  if (name === 'booking.bulk.cancel') {
    if (who.role !== 'owner') fail('owner_required',403)
    if (!Array.isArray(input.ids) || !input.ids.length || input.ids.length > 200) fail('Choose 1–200 bookings')
    const outcomes = []
    for (const id of [...new Set(input.ids as unknown[])]) {
      try { await execute(request,env,who,'booking.cancel',{...input,id,mode:'early'}); outcomes.push({id,ok:true}) }
      catch (error) { if (Number((error as any).status) >= 500 || !(error as any).status) throw error; outcomes.push({id,ok:false,error:(error as Error).message}) }
    }
    return {bulk:{outcomes}}
  }
  const context = { mailConfigured: memberMailConfigured(env), origin: env.AUTH_ORIGIN, queued: [] as string[] }
  const result = await command(env.DB, who, name, input, context)
  // Emails go out only after the change and their reservations commit.
  await sendNotices(env, context.queued)
  return name === 'waiver.launch' ? sendWaiverLaunch(request,env,result) : result
}

/** SEC-004: finance users reach their report only; a second factor is asked for before a privileged door and at every door once enrolled. */

async function guard(env: Bindings, who: Actor, path: string, name = '', input: Record<string, unknown> = {}) {
  const ownPay = path === '/app/teaching-pay' || path === '/api/strap/teaching-pay';
  if (!ownPay && (who.role === 'front-desk' || who.staffAccess && who.role === 'manager') && !['/app/widget','/app/revenue','/app/reports','/api/strap/reports/revenue','/api/strap/reports/revenue.csv','/api/strap/reports/revenue.xlsx','/api/strap/reports/attendance','/api/strap/reports/attendance.csv','/api/strap/reports/attendance.xlsx','/app/courses','/app/retail','/api/strap/retail','/app/referrals','/app','/app/intake','/app/people','/app/profile','/app/security','/api/strap/state','/api/strap/member-history','/api/strap/profile-save','/api/strap/preferences.json','/api/strap/mfa','/app/action','/api/strap/command'].includes(path)) fail('member_record_right_required',403);
  if (who.role === 'front-desk' && name && !delegatedCommandRight(name) && !delegatedBillingRight(name) && !['waiver.launch','waiver.tablet.launch','attendance.availability.launch','attendance.plan.prepare','attendance.plan.accept.staff','appointment.client.accept','appointment.client.move.prepare','appointment.client.cancel.prepare','appointment.client.change.confirm','appointment.reservation.prepare','appointment.reservation.confirm','appointment.move.prepare','appointment.cancel.prepare','appointment.change.confirm','appointment.restore.prepare','lead.referral.record','lead.capture.desk','retail.cart.preview','retail.cart.checkout','intake.tablet.launch','intake.submit.staff','member.record.create','member.record.invite','profile.save.staff','preferences.save.staff','member.message.send.staff','session.signout'].includes(name) && !name.startsWith('mfa.') && !['retail.sell','retail.return','retail.gift.issue','retail.gift.adjust','retail.gift.refund'].includes(name)) fail('member_record_right_required',403);
  if (who.role === 'finance' && !(who.staffAccess && delegatedBillingRight(name) === 'collection' && ['/api/strap/command','/app/action'].includes(path)) && !financeRoute(path) && !name.startsWith('mfa.') && name !== 'session.signout') fail('finance_reports_only', 403)
  if (who.role === 'manager' && !who.staffAccess && !ownPay && !managerRoute(path) && !['/app/time-clock','/api/strap/time-clock'].includes(path) && name !== 'clock.approve' && !name.startsWith('mfa.') && name !== 'session.signout') fail('manager_reports_only', 403)
  if (who.staffAccess && /^\/api\/strap\/reports\/.*\.(csv|xlsx)$/.test(path)) {const current=await load(env.DB,who);if(!hasStaffRight(current.state,current.who,'exports'))fail('staff_right_required',403);}
  const hold = await mfaHold(env, who, { path, name, privileged: who.role === 'front-desk' || who.staffAccess === true || privilegedRoute(path) || path==='/app/retail' || path==='/app/time-clock' || path.startsWith('/api/strap/time-clock') || name.startsWith('clock.') || path.startsWith('/api/strap/retail') || /^(retail|drawer)\./.test(name) || (privilegedCommand(name) || ['appointment.client.deliver','appointment.client.deposit.record'].includes(name) || (name.startsWith('billing.') && name.endsWith('.launch')) || name.startsWith('plan.cancellation.refund.') || name.startsWith('contract.authority.') || name.startsWith('contract.copy.') || name==='contract.jurisdiction.save' || name==='contract.service-value.record') || await staffRightsCommand(env, name, input) })
  if (hold) fail(hold.code, 403)
}

async function inputBody(request: Request): Promise<Record<string, unknown>> {
  const raw = await request.text()
  if (new TextEncoder().encode(raw).length > 9_100_000) fail('Request is too large', 413)
  if (request.headers.get('content-type')?.includes('application/json')) {
    let input; try { input = JSON.parse(raw) } catch { fail('Invalid JSON') }
    if (!input || Array.isArray(input) || typeof input !== 'object') fail('Expected an object')
    return input
  }
  if (!request.headers.get('content-type')?.includes('application/x-www-form-urlencoded')) fail('Use JSON or a form', 415)
  return Object.fromEntries(new URLSearchParams(raw))
}

/** The Cron Trigger: expire unclaimed waitlist offers and move each seat on. */
export async function strapScheduled(original: Bindings) {
  const env = runtimeBindings(original), context = { mailConfigured: memberMailConfigured(env), origin: env.AUTH_ORIGIN, queued: [] as string[] }
  await sweep(env.DB, context)
  await sendNotices(env, context.queued)
  await reconcileReminderFailures(env.DB)
}

export async function strapResponse(request: Request, original: Bindings): Promise<Response | null> {
  const url = new URL(request.url), path = url.pathname
  if (path === '/inquiry') {
    const env = runtimeBindings(original)
    try {
      if (url.origin !== env.AUTH_ORIGIN || request.headers.has('host') && request.headers.get('host') !== url.host) fail('wrong_origin',403)
      if (request.method === 'GET') return inquiryPage()
      if (request.method !== 'POST') fail('method_not_allowed',405)
      if (request.headers.get('origin') !== env.AUTH_ORIGIN || request.headers.get('sec-fetch-site') === 'cross-site') fail('Cross-site request refused',403)
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded') fail('Unsupported inquiry form',415)
      const body = request.body
      if (!body) return inquiryPage(400)
      const reader = body.getReader()
      const decoder = new TextDecoder()
      let raw = '', bytes = 0
      for (;;) {
        const {done,value} = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > 4096) { await reader.cancel(); fail('Request too large',413) }
        raw += decoder.decode(value,{stream:true})
      }
      const fields = new URLSearchParams(raw + decoder.decode())
      const allowed = fields.get('contactAllowed')
      if (allowed !== 'true' && allowed !== 'false') fail('Choose a contact option',400)
      await submitWebsiteInquiry(env.DB,{...Object.fromEntries(fields),contactAllowed:allowed === 'true'})
      return inquiryPage(200,true)
    } catch (error) {
      return inquiryPage(Number((error as any).status) || 500)
    }
  }
  if(path==='/booking/join') {
    const env=runtimeBindings(original);
    try {
      if(url.origin!==env.AUTH_ORIGIN || request.headers.has('host') && request.headers.get('host')!==url.host)fail('wrong_origin',403);
      if(request.headers.get('sec-fetch-dest')==='iframe')fail('open_booking_in_top_level_page',403);
      const token=url.searchParams.get('selection')??'',loaded=await loadSystem(env.DB),settings=await widgetPublication(env.DB,loaded.state);
      if(!settings.signupRequests)fail('invitation_requests_disabled',403);
      const selected=await widgetSelection(env.DB,loaded.state,token);
      if(request.method==='GET')return widgetSignup(selected,token);
      if(request.method!=='POST')fail('method_not_allowed',405);
      if(request.headers.get('origin')!==env.AUTH_ORIGIN || request.headers.get('sec-fetch-site')==='cross-site')fail('Cross-site request refused',403);
      const body=await request.text();if(body.length>4000)fail('Request too large',413);
      await requestWidgetSignup(env.DB,token,new URLSearchParams(body));
      return widgetPage('<h1>Invitation request recorded</h1><p>The owner must review your request and separately invite you. No account, class place, purchase or consent has been created. If this selection expires before review, choose the class again after receiving your invitation.</p>');
    } catch(error) {return widgetPage('<h1>Invitation request unavailable</h1><p>Return to the studio for a current invitation or class selection.</p>',[],Number((error as any).status)||500);}
  }
  // The plain public timetable: /classes always, and the home page once the owner has claimed the studio and a schedule is published (the Lobby otherwise).
  if (path==='/classes' || path==='/') {
    const env=runtimeBindings(original);
    if(url.origin!==env.AUTH_ORIGIN || request.headers.has('host') && request.headers.get('host')!==url.host)return path==='/'?null:widgetPage('<h1>Schedule unavailable</h1>',[],404);
    if(request.method!=='GET' && request.method!=='HEAD')return path==='/'?null:new Response(null,{status:405,headers:{...widgetHeaders,allow:'GET, HEAD'}});
    try {
      if(path==='/' && !await baseOwnerClaim(env.DB))return null;
      return renderTimetable(await publicSchedule(env.DB,env.AUTH_ORIGIN,env.AUTH_ORIGIN),env.AUTH_ORIGIN,url.searchParams.get('service')??'');
    } catch(error) {
      if(path==='/')return null;
      return timetableUnavailable(Number((error as any).status)||500);
    }
  }
  if (path==='/booking/widget' || path==='/booking/select') {
    const env=runtimeBindings(original);
    try {
      if(url.origin!==env.AUTH_ORIGIN || request.headers.has('host') && request.headers.get('host')!==url.host)fail('wrong_origin',403);
      if(request.method!=='GET')fail('method_not_allowed',405);
      // A plain visit (no embedding page named) goes to the studio's own timetable; the embed keeps its exact-origin check.
      if(path==='/booking/widget' && !url.searchParams.has('embeddingOrigin'))return new Response(null,{status:303,headers:{...widgetHeaders,location:'/classes'+(url.searchParams.get('service')?'?'+new URLSearchParams({service:url.searchParams.get('service')!}):'')}});
      if(path==='/booking/widget')return renderWidget(await publicSchedule(env.DB,url.searchParams.get('embeddingOrigin')??''),url.searchParams.get('embeddingOrigin')??'',url.searchParams.get('service')??'');
      if(request.headers.get('sec-fetch-dest')==='iframe')fail('open_booking_in_top_level_page',403);
      const selected=await selectWidgetClass(env.DB,url.searchParams,env.AUTH_ORIGIN);
      if(url.searchParams.get('join')==='true') {
        const loaded=await loadSystem(env.DB);if(!(await widgetPublication(env.DB,loaded.state)).signupRequests)fail('invitation_requests_disabled',403);
      }
      return new Response(null,{status:303,headers:{...widgetHeaders,location:(url.searchParams.get('join')==='true'?'/booking/join':'/app/widget')+'?selection='+selected.token,'content-security-policy':"frame-ancestors 'none'"}});
    } catch(error) {return widgetPage('<h1>Schedule unavailable</h1><p>This class or selection is unavailable. Return to the studio website for the current schedule.</p>',[],Number((error as any).status)||500);}
  }
  if (path==='/api/strap/billing/webhook') return billingWebhook(request,runtimeBindings(original))
  if (path===evidenceCopyPath) return evidenceCopyResponse(request,runtimeBindings(original))
  if (path === '/intake/tablet' || path === '/intake/tablet/start') return intakeTabletResponse(request,runtimeBindings(original))
  if (path === '/api/strap/sms/test/status' || path === '/api/strap/sms/test/inbound') return smsTestWebhook(request,runtimeBindings(original))
  if (path === '/api/strap/consent/twilio') return smsConsentWebhook(request,runtimeBindings(original))
  if (path === '/kiosk' || path.startsWith('/kiosk/')) return kioskResponse(request, runtimeBindings(original))
  if (path.startsWith('/api/strap/integration/')) return integrationResponse(request, runtimeBindings(original))
  if (!path.startsWith('/api/strap/') && path !== '/app' && !path.startsWith('/app/')) return null
  const env = runtimeBindings(original), isAgent = path.startsWith('/api/strap/agent/')
  let who: Actor | undefined
  // Back to the page (and its view, such as one person or one class) the form came from.
  const returnTo = url.searchParams.get('returnTo') ?? ''
  const back = /^\/app[\w/-]*(?:\?[\w=&%+.-]*)?(?:#[\w-]+)?$/.test(returnTo) && pages.has(returnTo.split(/[?#]/)[0]) ? returnTo : '/app'
  try {
    if (url.origin !== env.AUTH_ORIGIN || (request.headers.has('host') && request.headers.get('host') !== url.host)) fail('Wrong application origin', 403)
    if (!['GET', 'POST'].includes(request.method)) return json({ error: 'Method not allowed' }, 405)
    if (request.method === 'POST' && !isAgent && (request.headers.get('origin') !== env.AUTH_ORIGIN || request.headers.get('sec-fetch-site') === 'cross-site')) fail('Cross-site request refused', 403)
    // Ending a native session must still work after studio access has ended.
    if (request.method === 'POST' && path === '/app/action' && url.searchParams.get('name') === 'session.signout') {
      await inputBody(request)
      const response = await operatorAuth(env).signOut(request)
      return new Response(null, { status: 303, headers: { ...headers, 'set-cookie': response.cookie, location: '/signin' } })
    }
    who = await principal(request, env, isAgent)
    if (isAgent && who.agentScope === 'member-replies' && request.method === 'GET' && path === '/api/strap/agent/context') {
      return json({ inquiries: replyWork((await load(env.DB, who)).state) })
    }
    if (!isAgent && path !== '/app/action' && path !== '/api/strap/command') await guard(env, who, path)
    if (request.method === 'GET') {
      if(path==='/app/widget') {
        const loaded=await load(env.DB,who),token=url.searchParams.get('selection')??'',selected=await widgetSelection(env.DB,loaded.state,token);
        const staff=who.role!=='member';
        if(staff && !['owner','front-desk','manager'].includes(who.role))fail('member_required',403);
        if(!staff)widgetAdult(loaded.state,who.personId!);
        const members=loaded.state.people.filter(p=>p.role==='member'&&p.active&&!p.erasedAt && (loaded.who.role==='owner'||hasStaffRight(loaded.state,loaded.who,'booking',p.id,selected.entry.locationId??'studio','class')));
        const prerequisites=staff?null:widgetPrerequisites(loaded.state,who,selected.entry,url.searchParams.get('introPreview'));
        if(url.searchParams.has('invoice')) {
          if(staff)fail('member_required',403);
          await guard(env,who,'/api/strap/billing');
          Object.assign(prerequisites!,{payment:await selectedCheckout(env,who,token,url.searchParams.get('invoice')!)});
        }
        const page=widgetReview(selected,token,members,staff,prerequisites);
        if(!staff)page.headers.set('set-cookie',await widgetReturnCookie(env,who,token,selected.selection.expires_at));
        return page;
      }
      if(path==='/api/strap/billing/payouts.json' || path==='/api/strap/billing/payouts.csv') {
        const report=await payoutReport(env,who)
        return new Response(path.endsWith('.csv')?payoutCsv(report):JSON.stringify(report,null,2)+'\n',{headers:{...headers,'content-type':path.endsWith('.csv')?'text/csv; charset=utf-8':'application/json; charset=utf-8','content-disposition':'attachment; filename=strap-payout-reconciliation.'+(path.endsWith('.csv')?'csv':'json')}})
      }
      if(path==='/api/strap/billing')return json(await billingState(env,who))
      if(path==='/api/strap/billing/agreement.json' || path==='/api/strap/billing/agreement.html') {
        const loaded=await load(env.DB,who)
        const evidence=agreementEvidence(loaded.state,loaded.who,url.searchParams.get('id'))
        if(path.endsWith('.html'))return new Response(renderAgreementCopy(evidence),{headers:{...headers,'content-type':'text/html; charset=utf-8','content-disposition':'attachment; filename=strap-membership-agreement.html','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"}})
        return Response.json(evidence,{headers:{...headers,'content-disposition':'attachment; filename=strap-membership-agreement.json'}})
      }
      if(path==='/api/strap/tax' || path==='/api/strap/tax/filing.csv') {
        if(who.role!=='owner' || !who.isOwner)fail('owner_required',403)
        if(path.endsWith('.csv')) {const loaded=await load(env.DB,who);return new Response(taxFilingCsv(loaded.state,url.searchParams),{headers:{...headers,'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename=strap-tax-evidence.csv'}})}
        return json(await taxState(env,who))
      }
      if(path==='/api/strap/time-clock' || path==='/api/strap/time-clock.csv') {
        if(path.endsWith('.csv') && who.role!=='owner') fail('owner_required',403)
        if(!['owner','instructor','manager'].includes(who.role)) fail('staff_clock_required',403)
        const loaded=await load(env.DB,who)
        if(path.endsWith('.csv')) return new Response('approvalId,shiftId,employeeId,locationId,job,startAt,endAt,breakMinutes,minutes,approvedBy\n'+approvedHours(loaded.state).map(r=>[r.id,r.shiftId,r.employeeId,r.locationId,r.job,r.startAt,r.endAt,r.breakMinutes,r.minutes,r.approvedBy].map(v=>'"'+JSON.stringify(v).replace(/"/g,'""')+'"').join(',')).join('\n')+'\n',{headers:{...headers,'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename="approved-hours.csv"'}})
        return json(timeSnapshot(loaded.state,who))
      }
      if(path==='/app/retail') {
        if(!['owner','front-desk','manager'].includes(who.role)) fail('owner_required',403)
        if(who.role!=='owner' && !('saleGrant' in deskRetailSnapshot((await load(env.DB,who)).state,who))) fail('retail_right_required',403)
      }
      if(path.startsWith('/api/strap/retail')) {
        if(!['owner','front-desk','manager'].includes(who.role)) fail('owner_required',403)
        const loaded=await load(env.DB,who)
        if(who.role!=='owner') {if(path!=='/api/strap/retail') fail('owner_required',403); const view=deskRetailSnapshot(loaded.state,who); if(!('saleGrant' in view)) fail('retail_right_required',403); return json(view)}
        if(path==='/api/strap/retail') {const inventory=inventorySnapshot(loaded.state),barcode=url.searchParams.get('barcode');return json({...inventory,...drawerSnapshot(loaded.state),gifts:giftSnapshot(loaded.state),lookup:barcode ? inventory.skus.find(s=>s.barcode===barcode) ?? null : null})}
        if(path==='/api/strap/retail/day' || path==='/api/strap/retail/day.csv') {
          const report=tenderDay(loaded.state,url.searchParams.get('date') ?? '')
          if(path.endsWith('.csv')) return new Response('id,kind,tender,amountCents,locationId\n'+report.sources.map(r=>[r.id,r.kind,r.tender,r.amountCents,r.locationId].join(',')).join('\n')+'\n',{headers:{...headers,'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename="tenders.csv"'}})
          return json(report)
        }
      }
      if (reportStaff(who) && path === '/app') return new Response(null, { status: 303, headers: { ...headers, location: '/app/revenue' } })
      if (path === '/api/strap/waiver-evidence.json' || path === '/api/strap/waiver-evidence.html') {
        const loaded=await load(env.DB,who), evidence=waiverEvidence(loaded.state,loaded.who,url.searchParams.get('id'))
        if(path.endsWith('.html'))return new Response(renderWaiverCopy(evidence),{headers:{...headers,'content-type':'text/html; charset=utf-8','content-disposition':'attachment; filename=strap-waiver-evidence.html','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"}})
        return Response.json(evidence,{headers:{...headers,'content-disposition':'attachment; filename=strap-waiver-evidence.json'}})
      }
      if (path === '/api/strap/preferences.json') {const loaded=await load(env.DB,who);return Response.json(preferenceExport(loaded.state,loaded.who,url.searchParams.get('personId') ?? who.personId ?? ''),{headers:{...headers,'content-disposition':'attachment; filename=strap-preferences.json'}});}
      if (path === '/api/strap/member-history') {
        const loaded = await load(env.DB,who);return json(memberHistory(loaded.state,loaded.who,url.searchParams.get('personId') ?? ''));
      }
      if (path === '/api/strap/staff-history' || path === '/api/strap/staff-history.csv') {
        if (who.role !== 'owner') fail('owner_required',403)
        // The security audit (factor enrollment, resets, finance grants) joins the staff-made actions in the owner's history.
        const current = await state(env,who)
        current.staffActions = [...current.staffActions,...await auditEvents(env)]
        return path.endsWith('.csv')
          ? new Response(historyCsv(current,url.searchParams),{headers:{...headers,'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename="strap-staff-history.csv"'}})
          : json(historyExport(current,url.searchParams))
      }
      const exportPath = path.match(/^\/api\/strap\/reports\/(revenue|attendance)\.(csv|xlsx)$/) ?? path.match(/^\/api\/strap\/(cancellations)\.(xlsx)$/)
      if (exportPath) {
        if (who.role !== 'owner' && !(reportStaff(who) && (exportPath[1] === 'revenue' || (who.role === 'manager' && exportPath[1] === 'attendance')))) fail('owner_required',403)
        return reportDownload(exportPath[1] === 'revenue' ? await revenueState(env,who) : await state(env,who,true),exportPath[1],exportPath[2],url.searchParams)
      }
      const nativeExport = path.match(/^\/api\/strap\/reports\/(retention|renewals)\.(csv|xlsx)$/) ?? path.match(/^\/api\/strap\/(teaching-pay)\.(csv|xlsx)$/)
      if (nativeExport) {
        if (who.role !== 'owner') fail('owner_required',403)
        const loaded = await load(env.DB,who)
        return nativeReportDownload(loaded.state,loaded.who,nativeExport[1],nativeExport[2],url.searchParams)
      }
      if (path === '/api/strap/teaching-pay') {
        const loaded = await load(env.DB,who)
        return json(teachingPayFor(loaded.state,loaded.who,url.searchParams))
      }
      if (path === '/api/strap/reports/leads') {
        if (who.role !== 'owner') fail('owner_required',403)
        const loaded = await load(env.DB,who)
        return json(leadReport(loaded.state,loaded.who,url.searchParams))
      }
      if (path === '/api/strap/inquiries.xlsx') {
        if (who.role !== 'owner' || !who.isOwner) fail('owner_required',403)
        const loaded = await load(env.DB,who)
        return inquiryDownload(loaded.state,loaded.who,url.searchParams,await activeLeadOwners(env.DB))
      }
      if (path === '/api/strap/reports/retention') {
        if (who.role !== 'owner') fail('owner_required',403)
        const loaded = await load(env.DB,who), report = retentionReport(loaded.state,loaded.who,url.searchParams)
        return json(report)
      }
      if (path === '/api/strap/reports/renewals') {
        if (who.role !== 'owner') fail('owner_required',403)
        const loaded = await load(env.DB,who), report = renewalWorklist(loaded.state,loaded.who,url.searchParams)
        return json(report)
      }
      if (/^\/api\/strap\/reports\/finance(?:\.(csv|xlsx))?$/.test(path)) {
        if (who.role !== 'owner' || !who.isOwner) fail('owner_required',403)
        const loaded=await load(env.DB,who), report=financeReport(loaded.state,url.searchParams)
        return path.endsWith('.csv') ? financeDownload(report,'csv') : path.endsWith('.xlsx') ? financeDownload(report,'xlsx') : json(report)
      }
      if (path === '/api/strap/reports/revenue') {
        if (who.role !== 'owner' && !reportStaff(who)) fail('owner_required',403)
        return json(revenueReport(await revenueState(env,who),url.searchParams))
      }
      if (path === '/api/strap/reports/attendance') {
        if (who.role !== 'owner' && who.role !== 'manager') fail('owner_required',403)
        return json(attendanceReport(await state(env,who,true),url.searchParams))
      }
      if (path === '/api/strap/cancellations.csv') {
        if (who.role !== 'owner') fail('owner_required',403)
        return new Response(cancellationsCsv(await state(env,who),url.searchParams),{headers:{...headers,'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename=strap-cancellations.csv'}})
      }
      if (path === '/api/strap/mfa') return json(await mfaView(env, who))
      if (path === '/api/strap/exit.json') return await exitExport(env.DB, who)
      if (path === '/api/strap/profile-save') {
        const loaded = await load(env.DB, who);
        return json(profileSaveStatus(loaded.state, loaded.who, Object.fromEntries(url.searchParams)));
      }
      if (pages.has(path)) {
        const flash = await actionResult(request, env, who)
        let notice = flash.notice;
        if (['/app/profile','/app/people'].includes(path) && url.searchParams.has('profileSave')) {
          const loaded = await load(env.DB, who);
          const receipt = profileSaveStatus(loaded.state, loaded.who, {
            command: path === '/app/profile' ? 'profile.save' : 'profile.save.staff',
            personId: path === '/app/profile' ? who.personId : url.searchParams.get('person'),
            requestId: url.searchParams.get('profileSave'),
          });
          notice = receipt.status === 'saved' ? { message: 'Profile saved. Verified against the current studio record.' } : { error: 'That save is not the current profile. Review the current details before editing.' };
        }
        const current=await appState(env, who, path + url.search);
        const page = await renderApp({...current,...(path==='/app/packs'?{widgetReturn:await widgetReturn(request,env,who)}:{})}, path + url.search, notice);
        if (flash.clear) page.headers.append('set-cookie', flash.clear)
        return page;
      }
      if (path === '/api/strap/state' || path === '/api/strap/agent/context') return json(await state(env, who))
      if (path === '/api/strap/commands') return json({ commands:[...commandCatalogue(),...billingCommandCatalogue(),...privacyCommandCatalogue(), ...mindbodyCommandCatalogue()], preparations: [...preparations, ...replyPreparations], approval: 'Native owner session required; agent keys cannot approve.', human: ['classes.publish', 'pack.approve', 'reminder.approve', 'member.reply.send'] })
      const reminderFile = path.match(/^\/api\/strap\/reminders\/([\w-]+)\.txt$/)
      if (reminderFile) {
        if (who.role !== 'owner') fail('Only the owner exports reminders', 403)
        const current = await snapshot(env.DB, who, env.AUTH_ORIGIN)
        const draft = current.drafts.find((d: any) => d.id === reminderFile[1] && d.type === 'reminder' && d.status === 'approved')
        if (!draft) fail('Approved reminder not found', 404)
        return new Response(`To: ${draft!.recipient}\nSubject: ${draft!.subject}\n\n${draft!.body}\n`, { headers: { ...headers, 'content-type': 'text/plain; charset=utf-8', 'content-disposition': `attachment; filename="balance-reminder-${downloadName(current.people.find((p: any) => p.id === draft!.personId)?.name ?? 'member')}-${localDate(draft!.createdAt,current.studio?.timeZone ?? 'UTC')}.txt"` } })
      }
    } else {
      if (path === '/app/action') {
        const name = url.searchParams.get('name') ?? ''
        await guard(env, who, path, name)
        if (name === 'import.preview' && who.role !== 'owner') fail('owner_required', 403)
        const current = await state(env, who)
        const memberFileUpload = name === 'import.preview' && /^multipart\/form-data\b/i.test(request.headers.get('content-type') ?? '')
        if (memberFileUpload && who.role !== 'owner') fail('owner_required', 403)
        const raw = memberFileUpload ? await memberUpload(request) : await inputBody(request)
        const input = formInput(name, raw, current.studio?.timeZone, current.locations)
        if (name === 'person.save' && !('active' in input)) input.active = false
        await guard(env, who, path, name, input)
        const selectedBooking=(name==='booking.book'||name==='booking.desk') && typeof input.selection==='string';
        const widgetIntro=(name==='intro.preview'||name==='intro.purchase') && back.startsWith('/app/widget?selection=')
          ? new URL(back,env.AUTH_ORIGIN) : null;
        if (widgetIntro && (input.selection!==widgetIntro.searchParams.get('selection')
          || name==='intro.purchase' && input.id!==widgetIntro.searchParams.get('introPreview'))) fail('selection_changed',409);
        const result = await execute(request, env, who, name, input)
        if (name === 'retail.cart.preview') return renderApp(await appState(env,who,'/app/retail'),'/app/retail',{result});
        if (name === 'retail.cart.checkout') return new Response(null,{status:303,headers:{...headers,location:'/app/retail?receipt='+encodeURIComponent((result as {id:string}).id)+'#desk-cart-receipt'}});
        if(selectedBooking && (result as any)?.status==='booked')return new Response(null,{status:303,headers:{...headers,location:'/app'}});
        if (widgetIntro) {
          if (name==='intro.preview') widgetIntro.searchParams.set('introPreview',(result as {id: string}).id);
          else widgetIntro.searchParams.delete('introPreview');
          return new Response(null,{status:303,headers:{...headers,location:widgetIntro.pathname+widgetIntro.search}});
        }
        if (['profile.save','profile.save.staff'].includes(name) && request.headers.get('accept') === 'application/json') return json(result);
        if (name === 'booking.book' && (result as any).status === 'waitlisted') {
          const target = new URL(back,env.AUTH_ORIGIN); target.searchParams.set('bookingResult',(result as any).id)
          return new Response(null,{status:303,headers:{...headers,location:target.pathname+target.search+target.hash}})
        }
        // Enrollment and recovery results belong to Security even when the
        // person arrived from another page. Keep that page as the continuation,
        // and carry private material across the redirect only in a sealed cookie.
        if (['mfa.totp.start','mfa.totp.confirm','mfa.recovery.renew'].includes(name)) {
          const target = back.split(/[?#]/)[0] === '/app/security' ? back : `/app/security?returnTo=${encodeURIComponent(back)}`
          return actionResultRedirect(env, who, target, { result })
        }
        if (['agent.create','integration.create','integration.rotate','kiosk.pair'].includes(name)) return actionResultRedirect(env, who, back, { result })
        if (name === 'person.invite') return actionResultRedirect(env, who, back, { message: (result as { message: string }).message })
        if (name === 'lead.capture.desk') return actionResultRedirect(env, who, back, { message: 'Desk inquiry recorded for owner review.' })
        if (name === 'lead.capture.review') return actionResultRedirect(env, who, '/app/leads?lead='+encodeURIComponent((result as { id: string }).id)+'#lead', { message: 'Inquiry reviewed and linked to the member profile.' })
        if (name === 'payment.record') return actionResultRedirect(env, who, back, { message: `Payment ${(result as { reference: string }).reference} recorded.` })
        if (name === 'person.erase') return actionResultRedirect(env, who, back, { message: 'Personal data erased.' })
        if(name==='privacy.export' || name==='privacy.retained')return new Response(JSON.stringify(result,null,2)+'\n',{headers:{...headers,'content-type':'application/json; charset=utf-8','content-disposition':'attachment; filename="strap-privacy.json"'}})
        // A refresh after booking or approving must read the result, rather
        // than resubmit the mutation. These commands need an immediate
        // private result document (source review or journal). Credentials redirect above.
        const personalBillingLaunch=name.startsWith('billing.')&&name.endsWith('.launch')
        const freezeLaunch=['freeze.accept.launch','freeze.end.accept.launch'].includes(name)
        if (!personalBillingLaunch && !freezeLaunch && !['billing.setup.start','billing.checkout.start','waiver.tablet.launch','intake.tablet.launch', 'import.preview', 'import.journal', 'booking.bulk.cancel', 'recognition.launch', 'mfa.totp.start', 'mfa.totp.confirm', 'mfa.recovery.renew', 'mfa.reset', 'mfa.remove', 'mfa.step-up'].includes(name)) return new Response(null, { status: 303, headers: { ...headers, location: back } })
        return renderApp(await appState(env, who, back), back, { message: personalBillingLaunch || ['import.preview','import.journal'].includes(name) ? undefined : 'Saved.', result: name === 'import.preview' ? { ...(result as object), csv: input.csv, csvBase64: input.csvBase64, formatKey: input.format, workbook: input.workbook, report: input.report } : result })
      }
      if (path === '/api/strap/command' || path === '/api/strap/agent/command') {
        const body = await inputBody(request)
        if (typeof body.name !== 'string' || !body.input || typeof body.input !== 'object' || Array.isArray(body.input)) fail('Provide a command name and input object')
        const allowed = who.agentScope === 'member-replies' ? replyPreparations : preparations
        if (isAgent && !allowed.includes(String(body.name))) fail('Command is outside this agent key’s scope', 403)
        if (!isAgent) await guard(env, who, path, String(body.name), body.input as Record<string, unknown>)
        if (inAppOnly.includes(String(body.name))) fail('integration_secret_in_app_only', 403)
        return json(await execute(request, env, who, String(body.name), body.input as Record<string, unknown>))
      }
    }
    return json({ error: 'Not found' }, 404)
  } catch (error) {
    const status = Number((error as any)?.status) || 500
    const message = status < 500 ? (error as Error).message : 'Could not complete this change. Refresh and try again.'
    const held = status === 403 && /^mfa_(required|enrollment_required)$/.test(message)
    if (path === '/app/action' && status === 403 && message === 'Cross-site request refused' && request.headers.get('accept')?.includes('text/html')) return unavailablePage('/app', 'cross-site')
    if ((pages.has(path) || path === '/app/action') && status === 403 && message === 'active_person_required' && request.headers.get('accept')?.includes('text/html')) return unavailablePage('/app', 'ended')
    if (path === '/app/action' && who) {
      if (['profile.save','profile.save.staff'].includes(url.searchParams.get('name') ?? '') && request.headers.get('accept') === 'application/json') return json({ error: message }, status);
      if (status >= 500) return unavailablePage(back, 'uncertain')
      if(!held && back.startsWith('/app/widget?selection=')) {
        try {
          const query=new URL(back,env.AUTH_ORIGIN).searchParams,token=query.get('selection')??'',loaded=await load(env.DB,who),selected=await widgetSelection(env.DB,loaded.state,token),staff=who.role!=='member';
          if(staff && !['owner','front-desk','manager'].includes(who.role))fail('member_required',403);
          if(!staff)widgetAdult(loaded.state,who.personId!);
          const members=loaded.state.people.filter(p=>p.role==='member'&&p.active&&!p.erasedAt && (loaded.who.role==='owner'||hasStaffRight(loaded.state,loaded.who,'booking',p.id,selected.entry.locationId??'studio','class')));
          return widgetReview(selected,token,members,staff,staff?null:widgetPrerequisites(loaded.state,who,selected.entry,query.get('introPreview')),message.replace(/_/g,' '));
        } catch(selectionError) {
          return widgetPage('<h1>Selection unavailable</h1><p>The selected class changed, filled or expired. Return to the studio website to choose again.</p>',[],Number((selectionError as any).status)||500);
        }
      }
      const target = held ? `/app/security?returnTo=${encodeURIComponent(back)}&hold=${message}` : back
      let page: Response
      try { page = await renderApp(await appState(env, who, target), target, { error: errorText(message) }) }
      catch { return unavailablePage(back, 'uncertain') }
      return held || message === 'step_up_required' ? new Response(page.body, { status: 403, headers: { ...Object.fromEntries(page.headers), 'x-strap-refusal': message } }) : page
    }
    if (pages.has(path) && held && who) {
      const target = `/app/security?returnTo=${encodeURIComponent(path === '/app/widget' ? path + url.search : path)}&hold=${message}`
      const page = await renderApp(await appState(env, who, target), target)
      return new Response(page.body, { status: 403, headers: { ...Object.fromEntries(page.headers), 'x-strap-refusal': message } })
    }
    if (pages.has(path) && status === 401) return new Response(null, { status: 303, headers: { ...headers, location: '/signin?returnTo=' + encodeURIComponent(path === '/app/widget' ? path + url.search : path) } })
    if (pages.has(path) && status === 403 && request.headers.get('accept')?.toLowerCase().includes('text/html')) return unavailablePage('/app', 'denied')
    if (pages.has(path) && status >= 500) return unavailablePage(path + url.search)
    return json({ error: message }, status)
  }
}
