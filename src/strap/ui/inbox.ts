import type { memberInbox } from '../domain/member-records'
import type { RecordData } from '../domain/types'
import { when } from './format'
import { avatar, body, cell, emptyLine, form, h, hidden, panel, select, statusPill, table, textarea } from './shared'

const path = '/app/inbox'
const threadPath = (personId: string) => `${path}?person=${encodeURIComponent(personId)}`

export function conversationTimeline(s: any, messages: RecordData[], memberName: string) {
  if (!messages.length) return emptyLine('No messages yet.')
  return `<div class="records">${messages.map(m => {
    const author = m.actorRole === 'member' ? memberName
      : m.actorRole === 'system' ? 'Studio automation'
      : m.channel === 'in-app-marketing' ? 'Studio campaign' : s.messageAuthors?.[m.actorId] || 'Studio staff'
    return `<article class="record">${avatar(author)}<div><h3>${h(author)}</h3><p><time datetime="${h(m.at)}">${when(s,m.at)}</time></p></div><div class="record-body"><p class="conversation-message">${h(m.text)}</p></div></article>`
  }).join('')}</div>`
}

export function inboxPage(s: any) {
  const {threads,selected}: ReturnType<typeof memberInbox> = s.inbox
  if (!selected) {
    const unread = threads.filter(t => t.unread).length
    const listing = threads.map(t => '<tr>' + cell('Member',`<a href="${threadPath(t.personId)}">${h(t.name)}</a>`)
      + cell('Status',statusPill(t.unread ? 'unread' : 'read')) + cell('Assigned to',h(t.assignee?.name ?? 'Unassigned'))
      + cell('Last message',when(s,t.at)) + '</tr>').join('')
    return `<div class="page single"><div class="page-main"><div class="page-title"><h1>Inbox</h1></div>${
      panel('Member conversations',body(listing ? table(['Member','Status','Assigned to','Last message'],listing) : emptyLine('Member conversations will appear here.')),
        {icon:'chat',note:`${unread} unread`})}</div></div>`
  }
  const back = threadPath(selected.personId)
  const fields = () => hidden('personId',selected.personId) + hidden('channel','inbox') + hidden('requestId',crypto.randomUUID())
  const readThrough = hidden('readThroughMessageId',selected.latestReply ?? '')
  const reply = selected.active ? form('member.message.send.staff',back,fields()+readThrough
    + textarea('text','Reply to member','','required maxlength="2000"'),'Send reply') : emptyLine('This member’s account is inactive.')
  const assign = form('member.inbox.assign',back,fields()+select('assigneePersonId','Assigned to',[
    ['', 'Unassigned'],...selected.assignees.map(({id,name}): [string,string] => [id,name]),
  ],selected.assignee?.id ?? '',''),'Save assignment','quiet')
  const read = selected.unread ? form('member.inbox.read',back,fields()+readThrough,'Mark as read','quiet') : ''
  return `<div class="page"><div class="page-main"><a href="${path}">Back to inbox</a><div class="page-title"><h1>${h(selected.name)}</h1></div>${
    panel('Conversation',conversationTimeline(s,selected.messages,selected.name)+body(reply),{icon:'chat'})}</div><aside class="rail">${
    panel('Conversation details',body(`<p>${statusPill(selected.unread ? 'unread' : 'read')}</p>${read}${assign}`))}</aside></div>`
}
