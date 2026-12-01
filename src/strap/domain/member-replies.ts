import { countsCredits } from './entitlements';
import { placed } from './locations';
import { sendMemberMessage } from './member-records';
import type { Transaction } from './store';
import { humanOwner, id, insist, list, now, record, text, type RecordData, type State } from './types';

export const replyPreparations = ['member.reply.prepare', 'member.reply.handoff'];
export const inquiryTopics = {
  credits: 'How many credits do I have?',
  'class-time': 'When does this class start?',
  staff: 'Message studio staff',
};

export function replyClasses(classes: RecordData[], at = now()) {
  return classes.filter(c => !c.privatePersonId && c.status === 'published' && c.start > at)
    .sort((a, b) => a.start.localeCompare(b.start));
}

export function submitInquiry(tx: Transaction, input: Record<string, unknown>) {
  insist(tx.who.role === 'member', 'member_required', 403);
  const topic = input.topic ?? 'staff';
  insist(topic === 'credits' || topic === 'class-time' || topic === 'staff', 'invalid_inquiry_topic');
  // Free text always goes directly to staff. The agent sees only structured questions.
  insist(topic === 'staff' || input.text === undefined, 'routine_inquiry_uses_studio_records');
  const classId = topic === 'class-time' ? input.classId : null;
  if (topic === 'class-time') {
    insist(typeof classId === 'string', 'choose_reply_class');
    const entry = tx.state.records.get(classId);
    insist(entry?.kind === 'class' && replyClasses([entry.data]).length, 'reply_class_not_found', 404);
  }
  return memberMessageForMember(sendMemberMessage(tx, {
    ...input, text: topic === 'staff' ? input.text : inquiryTopics[topic],
  }, { inquiry: { topic, classId } }));
}

function isOpen(message: RecordData) {
  return message.inquiry && !message.inquiry.responseId;
}

export function memberMessageForMember(message: RecordData) {
  if (!message.inquiry) return message;
  const {inquiry, requestBasis, ...visible} = message;
  return {
    ...visible,
    inquiry: {
      topic: inquiry.topic, classId: inquiry.classId,
      status: inquiry.responseId ? 'answered' : inquiry.topic === 'staff' || inquiry.handoff ? 'staff' : 'pending',
    },
  };
}

function sources(state: State, inquiry: RecordData, at: string) {
  if (inquiry.inquiry.topic === 'credits') {
    const packs = list(state, 'pack').filter(p => p.personId === inquiry.personId &&
      countsCredits(p) && p.remaining > 0 && p.expiresAt > at)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(p => ({ id: p.id, remaining: Number(p.remaining), expiresAt: String(p.expiresAt) }));
    return { kind: 'credits' as const, packs };
  }
  const row = state.records.get(inquiry.inquiry.classId);
  if (row?.kind !== 'class' || !replyClasses([row.data], at).length) return null;
  const {id, title, start, end, status} = row.data;
  const {timeZone, location} = placed(state, row.data);
  return { kind: 'class' as const, id, title, start, end, status, timeZone, location };
}

function answer(facts: NonNullable<ReturnType<typeof sources>>) {
  if (facts.kind === 'credits') {
    const credits = facts.packs.reduce((sum, p) => sum + p.remaining, 0);
    return `You have ${credits} class ${credits === 1 ? 'credit' : 'credits'} remaining in your unexpired packs. You can review your packs under Packs and payments.`;
  }
  const time = new Intl.DateTimeFormat('en-US', {
    timeZone: facts.timeZone, weekday: 'long', month: 'short', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }).format(new Date(facts.start));
  return `${facts.title} starts ${time}${facts.location ? ` at ${facts.location}` : ''}. You can check the current timetable under Classes.`;
}

function draftIsCurrent(state: State, message: RecordData, at: string) {
  const draft = message.inquiry.draft;
  return !!draft && JSON.stringify(sources(state, message, at)) === JSON.stringify(draft.sources);
}

export function replyWork(state: State) {
  const at = now(), active = new Set(state.people.filter(p => p.active && !p.erasedAt && p.role === 'member').map(p => p.id));
  return list(state, 'memberMessage').filter(m => isOpen(m) && active.has(m.personId) &&
    m.inquiry.topic !== 'staff' && !m.inquiry.handoff && !draftIsCurrent(state, m, at))
    .map(m => ({ id: m.id, topic: m.inquiry.topic }));
}

export function replyReviewQueue(state: State) {
  const at = now();
  return list(state, 'memberMessage').filter(isOpen).reverse().map(m => ({
    id: m.id, personId: m.personId, at: m.at, text: m.text, ...m.inquiry,
    stale: !!m.inquiry.draft && !draftIsCurrent(state, m, at),
  }));
}

function openInquiry(tx: Transaction, input: Record<string, unknown>) {
  const row = tx.state.records.get(text(input.id, 'id', 100));
  insist(row?.kind === 'memberMessage' && row.data.inquiry, 'member_inquiry_not_found', 404);
  insist(tx.state.people.some(p => p.id === row.data.personId && p.active && !p.erasedAt && p.role === 'member'),
    'member_inquiry_not_found', 404);
  return row.data;
}

export function prepareReply(tx: Transaction, input: Record<string, unknown>, handoff = false) {
  insist(tx.who.role === 'agent' && tx.who.agentScope === 'member-replies', 'reply_agent_required', 403);
  insist(Object.keys(input).every(k => k === 'id'), 'reply_inquiry_id_only');
  const message = openInquiry(tx, input), inquiry = message.inquiry;
  insist(isOpen(message) && inquiry.topic !== 'staff' && !inquiry.handoff, 'member_inquiry_not_found', 404);
  const at = now(), facts = sources(tx.state, message, at);
  if (handoff || !facts) {
    tx.put('memberMessage', {...message, inquiry: {...inquiry, draft: null, handoff: facts ? 'agent' : 'source-unavailable'}});
    return {id: message.id, status: 'staff'};
  }
  const draft = draftIsCurrent(tx.state, message, at) ? inquiry.draft : { key: id(), text: answer(facts), sources: facts, at };
  if (draft !== inquiry.draft) tx.put('memberMessage', {...message, inquiry: {...inquiry, draft}});
  const {key, ...preview} = draft;
  return {id: message.id, status: 'draft', draft: preview};
}

export function sendInquiryReply(tx: Transaction, input: Record<string, unknown>) {
  humanOwner(tx.who);
  const message = openInquiry(tx, input), inquiry = message.inquiry;
  const requestBasis = input.key === undefined ? text(input.text, 'message', 2000) : text(input.key, 'key', 100);
  insist(input.key === undefined || input.text === undefined, 'reply_review_changed', 409);
  // A retry of the same reviewed send returns the existing conversation entry.
  if (inquiry.responseId) {
    insist(inquiry.sentBy === tx.who.id && inquiry.sentRequest === input.requestId && inquiry.sentBasis === requestBasis, 'reply_already_sent', 409);
    return record(tx.state, inquiry.responseId, 'memberMessage');
  }
  const draft = inquiry.draft, at = now();
  if (input.key !== undefined) {
    insist(!inquiry.handoff && draft?.key === input.key, 'reply_review_changed', 409);
    insist(draftIsCurrent(tx.state, message, at), 'reply_source_changed', 409);
    if (draft.sources.kind === 'class') tx.future(draft.sources.start);
    else for (const pack of draft.sources.packs) tx.future(pack.expiresAt);
  }
  const response = sendMemberMessage(tx, {
    personId: message.personId, text: input.key === undefined ? requestBasis : draft.text,
    channel: 'inbox', requestId: input.requestId,
  }, { inReplyTo: message.id, ...(input.key !== undefined ? { citations: draft.sources } : {}) });
  tx.put('memberMessage', {...message, inquiry: {...inquiry, draft: null, responseId: response.id, sentBy: tx.who.id, sentRequest: input.requestId, sentBasis: requestBasis}});
  return response;
}
