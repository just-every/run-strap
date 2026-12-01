import { form, h, hidden } from './shared'

export const checkinQueueScript = '<script src="/brand/app/checkin-queue.js" defer></script>'

export function queuedCheckin(actorId: string, classId: string, bookingId: string, back: string, label: string, fields = '', size = '') {
  const checkin = form('attendance.checkin', back, hidden('id', bookingId) + hidden('requestId', crypto.randomUUID()) + fields, label, 'quiet', size)
  return `<div data-queued-checkin data-actor="${h(actorId)}" data-class="${h(classId)}">${checkin}<small data-checkin-message role="status" aria-atomic="true"></small></div>`
}
