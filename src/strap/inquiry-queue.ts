import { customization } from './customization'
import type { RecordData } from './domain/types'

export const inquiryCategory = customization.inquiries.category

export function inquiryCategoryLabel(id?: string) {
  return inquiryCategory?.options.find(option => option.id === id)?.label ?? id ?? null
}

export function filterInquiries<T extends RecordData>(leads: T[], query: URLSearchParams) {
  const stage = query.get('stage')
  const overdue = query.get('overdue') === 'true'
  const category = query.get('category')
  return leads.filter(lead =>
    (!stage || lead.stage === stage) &&
    (!overdue || lead.overdue) &&
    (!category || lead.category === category))
    .sort((a, b) => (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999') || a.id.localeCompare(b.id))
}
