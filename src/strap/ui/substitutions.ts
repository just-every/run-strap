import { body, cell, emptyLine, field, form, h, hidden, owner, panel, person, rows, select as baseSelect, statusPill, table } from './shared';
import { money, when } from './format';
const select=(name:string,label:string,choices:[unknown,unknown][],value:unknown='',attrs='required')=>baseSelect(name,label,choices,value,attrs+' aria-label="'+h(label)+'"');
const path = '/app/substitutions';
const rateText = (rate: any) => rate.mode === 'tiered'
  ? rate.tiers.map((tier: any) => `${tier.upTo === null ? 'Remaining attendees' : 'Through attendee '+tier.upTo}: ${money(tier.rateCents)} each`).join('; ')
  : `${money(rate.rateCents)} ${({'flat-class':'per class',hourly:'per hour','per-attendee':'per attendee','per-appointment':'per appointment'} as Record<string,string>)[rate.mode]}`;
const invitationStatus = (i: any) => statusPill(i.status === 'invited' ? (i.current ? 'awaiting response' : 'closed') : i.status === 'accepted' && !i.current ? 'offer changed' : i.status);
function receivedInvitation(s: any, i: any) {
  const c = i.offeredClass;
  return `<div data-substitution-invitation="${h(i.id)}"><h3>${h(c.title)} · ${invitationStatus(i)}</h3>`
    + `<p>${when(s,c.start,c.timeZone)} – ${when(s,c.end,c.timeZone)}${c.location ? ` · ${h(c.location)}` : ''}${c.room ? ` · ${h(c.room)}` : ''}</p>`
    + (c.bufferBeforeMinutes || c.bufferAfterMinutes ? `<p>Preparation ${h(c.bufferBeforeMinutes)} min · Cleanup ${h(c.bufferAfterMinutes)} min</p>` : '')
    + (i.current && i.status === 'invited' ? `<div class="actions">${form('substitution.respond',path,hidden('id',i.id)+hidden('response','accept'),'Accept invitation')}${form('substitution.respond',path,hidden('id',i.id)+hidden('response','decline'),'Decline invitation','quiet')}</div>` : '')
    + (i.current && i.status === 'accepted' ? '<p class="meta">Waiting for owner approval.</p>' : '')+'</div>';
}
export function substitutionsPage(s: any, _notice: any = {}) {
  const data = s.substitutions, isOwner = owner(s);
  const classes = rows(s,'classes').filter(c => c.status === 'published' && c.start > new Date().toISOString() && (isOwner || c.instructorId === s.actor.personId));
  const request = panel('Request coverage',body(form('substitution.request',path,
    select('classId','Class',[['','Choose a class'],...classes.map(c => [c.id,`${c.title} · ${when(s, c.start, c.timeZone)} · ${c.instructorName}`] as [unknown,unknown])])
    + field('reason','Coverage request reason','','text','required maxlength="300"') + hidden('requestId',crypto.randomUUID()),'Request substitute')));
  const requests = data.requests.map((r: any) => {
    const c = rows(s,'classes').find(c => c.id === r.classId), candidates = data.candidates.filter((p: any) => p.requestId === r.id);
    const choices = candidates.filter((p: any) => p.available && p.qualified);
    const history = data.invitations.filter((i: any) => i.requestId === r.id), current = history.find((i: any) => i.id === r.invitationId);
    const active = current?.current && ['invited','accepted'].includes(current.status);
    const inviteChoices = choices.filter((p: any) => p.instructorId !== s.actor.personId && (!active || p.instructorId !== current.instructorId));
    const canPreview = active && current.status === 'accepted' && choices.some((p: any) => p.instructorId === current.instructorId);
    return `<div data-substitution-request="${h(r.id)}"><h3>${h(c?.title ?? r.classTitle)} · ${when(s,c?.start ?? r.classStart)}</h3><p>${h(r.reason)} · ${statusPill(r.status)}</p>`
      + `<p class="meta">Original instructor: ${h(r.originalInstructorName)}. The assignment stays unchanged until approval.</p>`
      + (isOwner ? history.map((i: any) => `<p data-substitution-invitation="${h(i.id)}">${h(i.instructorName)} · ${invitationStatus(i)}</p>`).join('') : '')
      + (isOwner && r.status === 'requested' ? `<div class="table-wrap">${table(['Candidate','Studio qualification','Availability'],candidates.map((p: any) => '<tr>'
        + cell('Candidate',h(p.instructorName))+cell('Studio qualification',p.qualified?'Approved for this service':'Not approved for this service')
        + cell('Availability',p.available?'Available':p.conflicts.map((conflict: any) => `${h(conflict.resource.label)}: ${h(conflict.record.title ?? conflict.record.reason)} · ${when(s,conflict.occupiedStart)} – ${when(s,conflict.occupiedEnd)}`).join('<br>'))+'</tr>').join('') || '<tr><td colspan="3">No other active instructors.</td></tr>')}</div>`
        + (!choices.length ? emptyLine('No qualified substitutes are currently available.') : '')
        + (canPreview ? form('substitution.prepare',path,hidden('requestId',r.id)+hidden('instructorId',current.instructorId),'Preview accepted substitution') : '')
        + (inviteChoices.length && !c?.privatePersonId ? form('substitution.invite',path,hidden('requestId',r.id)+hidden('invitationKey',crypto.randomUUID())
          + select('instructorId','Available qualified substitute',inviteChoices.map((p: any) => [p.instructorId,p.instructorName])),active ? 'Replace invitation' : 'Invite substitute') : '')
        + (!current && choices.length ? form('substitution.prepare',path,hidden('requestId',r.id)
          + select('instructorId','Substitute for direct approval',choices.map((p: any) => [p.instructorId,p.instructorName])),'Preview without invitation','quiet') : '') : '')+'</div>';
  }).join('');
  const canApprove = (d: any) => data.requests.some((r: any) => r.id === d.requestId && r.status === 'requested' && r.invitationId === d.invitationId)
    && (!d.invitationId || data.invitations.some((i: any) => i.id === d.invitationId && i.status === 'accepted' && i.current))
    && data.candidates.some((p: any) => p.requestId === d.requestId && p.instructorId === d.instructorId && p.qualified && p.available);
  const drafts = isOwner ? data.drafts.map((d: any) => `<div data-substitution-draft="${h(d.id)}"><h3>${h(d.before.title)} · ${statusPill(d.status)}</h3><p>${h(d.before.instructorName)} → ${h(d.after.instructorName)} · ${when(s, d.after.start, d.after.timeZone)}</p>`
    + `<p>${h(d.reason)}</p><p>Credits unchanged · no money movement · ${h(d.impact.notices)} member notices</p>`
    + `<p>Substitute pay: ${d.pay.rate ? `${h(rateText(d.pay.rate))} · minimum ${money(d.pay.rate.minimumCents)} · rule version ${h(d.pay.ruleVersion)}` : 'Unavailable; configure an applicable substitute rate in Teaching pay.'}</p><p class="meta">${h(d.email)}</p>`
    + d.impact.classes.flatMap((c: any) => c.bookings.map((b: any) => `<details><summary>Notice for ${h(person(s,b.personId))}</summary><p>${h(b.subject)}</p><p>${h(b.body)}</p></details>`)).join('')
    + (d.status === 'approved' ? `<p class="meta">Approved ${when(s,d.approvedAt)}. Delivery outcomes appear with the member notices.</p>`
      : canApprove(d) ? form('substitution.approve',path,hidden('id',d.id)+hidden('impact',d.impact.key),'Approve exact substitution') : emptyLine('This preview can no longer be approved.'))+'</div>').join('') : '';
  const qualification = isOwner ? panel('Studio service qualifications',body(`<p>Record the studio’s approval for an instructor to cover an exact service. This is not a certification record. An instructor without recorded approval is not qualified for substitution.</p>`
    + form('substitution.qualification.save',path,select('instructorId','Instructor',rows(s,'people').filter(p => p.active && p.role === 'instructor').map(p => [p.id,p.name]))
      + field('service','Exact service name','','text','required maxlength="160"')+select('qualified','Studio approval',[['true','Approved'],['false','Not approved']])
      + hidden('requestId',crypto.randomUUID()),'Save studio qualification','quiet')
    + (data.qualifications.map((q: any) => `<p class="meta">${h(person(s,q.instructorId))} · ${h(q.service)} · ${q.qualified?'Approved':'Not approved'} · version ${h(q.version)} · ${when(s,q.createdAt)}</p>`).join('') || emptyLine('No studio qualifications configured.')))) : '';
  return `<div class="page"><div class="page-main"><div class="page-title"><h1>Instructor substitutions</h1></div>`
    + (isOwner ? '' : panel('Coverage invitations',body(data.invitations.map((i: any) => receivedInvitation(s,i)).join('') || emptyLine('No coverage invitations.'))))
    + panel('Coverage requests',body(requests || emptyLine('No coverage requests.')))
    + (isOwner ? panel('Substitution previews',body(drafts || emptyLine('No substitution previews.'))) : '')
    + `</div><aside class="rail">${request}${qualification}</aside></div>`;
}
