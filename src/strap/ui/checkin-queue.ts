import { form, hidden } from './shared'

export const checkinQueueScript = '<script src="/instance/checkin-queue.js" defer></script>'
export const checkinMessage = '<small data-checkin-message role="status" aria-atomic="true"></small>'

export function queuedCheckin(actorId: string, classId: string, bookingId: string, bookingVersion: string, back: string, label: string, extraFields = '', size = '') {
  const fields = extraFields + hidden('id', bookingId) + hidden('requestId', crypto.randomUUID()) + hidden('queuedBy', actorId)
    + hidden('expectedClassId', classId) + hidden('expectedBookingVersion', bookingVersion)
  return `<div data-queued-checkin>${form('attendance.checkin', back, fields, label, 'quiet', size)}</div>`
}
