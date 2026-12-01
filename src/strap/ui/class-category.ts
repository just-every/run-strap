import { profile } from '../profile'
import { h, select } from './shared'

export function categoryField(name: string) {
  const category = profile.classCategory
  return category ? select(name, category.label, [['', 'None'], ...category.options.map(option => [option, option] as [string, string])], '', '') : ''
}

export function categoryLine(entry: { category?: string }) {
  return entry.category ? `<small>${h(profile.classCategory?.label ?? 'Category')}: ${h(entry.category)}</small>` : ''
}

export function categorySearch<T extends { category?: string }>(entries: T[], query: URLSearchParams, path: string) {
  const category = profile.classCategory
  const choices = [...new Set([...(category?.options ?? []), ...entries.flatMap(entry => entry.category ? [entry.category] : [])])]
  if (!choices.length) return { entries, form: '', active: false }
  const selected = query.get('category') ?? ''
  const label = category?.label ?? 'Category'
  return {
    entries: selected ? entries.filter(entry => entry.category === selected) : entries,
    form: `<form class="form" method="get" action="${h(path)}#schedule" role="search" aria-label="Schedule">${select('category', label, [['', 'All categories'], ...choices.map(option => [option, option] as [string, string])], selected, '')}<button class="btn-quiet" type="submit">Search schedule</button></form>`,
    active: selected !== '',
  }
}
