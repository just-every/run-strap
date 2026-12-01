import { replyClasses } from '../domain/member-replies'
import { attendanceChoices } from './attendance-plan'
import { clock, dayOf, dayShort, when } from './format'
import { body, emptyLine, form, h, hidden, panel, personOf, rows, select, textarea } from './shared'

const conversation = '/app/profile#studio-conversation'
const review = '/app/people#member-replies'
const requestId = () => hidden('requestId', crypto.randomUUID())

function classLabel(s: any, entry: any) {
  return `${entry.title} · ${dayShort(s, dayOf(s, entry.start, entry.timeZone))} · ${clock(s, entry.start, entry.timeZone)}`
}

function sourceRecords(s: any, facts: any) {
  if (facts.kind === 'class') {
    const path = s.actor.role === 'member' ? '/app' : '/app/classes'
    return `<p class="meta">Source <a href="${path}">${h(classLabel(s, facts))}</a> · Class record <code>${h(facts.id)}</code></p>`
  }
  if (!facts.packs.length) return '<p class="meta">Source · No unexpired packs with remaining class credits.</p>'
  return `<p class="meta">Source <a href="/app/packs">Class packs</a></p><ul>${facts.packs.map((p: any) =>
    `<li>${h(p.remaining)} remaining · Expires ${when(s, p.expiresAt)} · Pack record <code>${h(p.id)}</code></li>`).join('')}</ul>`
}

export function studioConversation(s: any) {
  const messages = rows(s, 'memberMessages').map(m => {
    const status = m.inquiry?.status === 'staff' ? ' · With studio staff' : m.inquiry?.status === 'pending' ? ' · Waiting for a reply' : ''
    const entry = m.inquiry?.classId && rows(s, 'classes').find(c => c.id === m.inquiry.classId)
    const offer = s.attendancePlans?.offers.find((o: any) => o.id === m.attendancePlanId)
    return `<article><p class="meta">${m.staffMade ? 'Studio staff' : 'You'} · ${when(s, m.at)}${status}</p>
      <p>${h(m.text)}${entry ? `<br>${h(entry.title)}` : ''}</p>${m.citations ? sourceRecords(s, m.citations) : ''}${offer ? attendanceChoices(s, offer, conversation) : ''}</article>`
  }).join('')
  const classes = replyClasses(rows(s, 'classes')).map(c => [c.id, classLabel(s, c)] as [string, string])
  const classQuestion = classes.length ? form('member.message.send', conversation,
    requestId() + hidden('topic', 'class-time') + select('classId', 'Class to ask about', [['', 'Choose an upcoming class'], ...classes]),
    'Ask about class time', 'quiet') : ''
  return panel('Studio conversation', body(messages +
    form('member.message.send', conversation, requestId() + hidden('topic', 'credits'), 'Ask about my credits', 'quiet') + classQuestion +
    form('member.message.send', conversation, requestId() + hidden('topic', 'staff') +
      textarea('text', 'Reply to studio', '', 'required maxlength="2000"'), 'Send reply')),
  { id: 'studio-conversation' })
}

export function memberReplyQueue(s: any) {
  const items = rows(s, 'memberReplyQueue').map(item => {
    const member = personOf(s, item.personId)
    if (!member?.active) return ''
    const entry = item.classId && rows(s, 'classes').find(c => c.id === item.classId)
    const fields = hidden('id', item.id)
    const draft = item.draft && !item.stale ? `<p><strong>Draft reply</strong></p><p>${h(item.draft.text)}</p>
      ${sourceRecords(s, item.draft.sources)}
      ${form('member.reply.send', review, fields + requestId() + hidden('key', item.draft.key), 'Send reviewed reply')}`
      : item.stale ? '<p class="notice">The cited records changed. Wait for a refreshed draft or reply as staff.</p>'
        : item.handoff || item.topic === 'staff' ? '<p class="meta">Needs a staff reply</p>'
          : '<p class="meta">Waiting for an agent draft</p>'
    return `<article data-member-inquiry="${h(item.id)}">
      <h3><a href="/app/people?person=${encodeURIComponent(member.id)}#person">${h(member.name)}</a></h3>
      <p class="meta">${when(s, item.at)}</p>
      <p>${h(item.text)}${entry ? `<br>${h(classLabel(s, entry))}` : ''}</p>${draft}
      <details class="more"><summary>Reply as staff</summary>
        ${form('member.reply.send', review, fields + requestId() + textarea('text', 'Message to member', '', 'required maxlength="2000"'), 'Send staff reply')}
      </details></article>`
  }).join('')
  return panel('Member replies', body(items || emptyLine('No member requests awaiting a reply.')), { id: 'member-replies', icon: 'users' })
}
