import { isZone } from './zone.ts'

interface StrapProfile {
  brand?: { name: string; primaryColor: string; purpose: string }
  schedule?: { title: string; item: string; book: string; introduction: string }
  classCategory?: { label: string; options: string[] }
  timeZone?: string
}

declare const __STRAP_PROFILE__: StrapProfile | undefined

const plainText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && value === value.trim() && !/[\x00-\x1f\x7f]/.test(value)

function hasOnlyKeys(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key))
}

/** Used by the build to reject a malformed profile before starting the app. */
export function validateProfile(value: unknown): StrapProfile {
  if (!hasOnlyKeys(value, ['brand', 'schedule', 'classCategory', 'timeZone'])) {
    throw new Error('Use a profile object with only brand, schedule, classCategory and timeZone.')
  }
  const { brand, schedule, classCategory, timeZone } = value
  if (brand !== undefined && (!hasOnlyKeys(brand, ['name', 'primaryColor', 'purpose']) || !plainText(brand.name, 80) || typeof brand.primaryColor !== 'string' || !/^#[0-9a-f]{6}$/i.test(brand.primaryColor)
    || !plainText(brand.purpose, 240) || !brand.purpose.includes('{deployment}'))) {
    throw new Error('Use a brand name, a #rrggbb primaryColor and a purpose containing {deployment}.')
  }
  if (schedule !== undefined && (!hasOnlyKeys(schedule, ['title', 'item', 'book', 'introduction']) || !plainText(schedule.title, 80) || !plainText(schedule.item, 40)
    || !plainText(schedule.book, 80) || !plainText(schedule.introduction, 240))) {
    throw new Error('Use a schedule title, item, book label and introduction.')
  }
  if (classCategory !== undefined && (!hasOnlyKeys(classCategory, ['label', 'options']) || !plainText(classCategory.label, 80) || !Array.isArray(classCategory.options)
    || !classCategory.options.length || classCategory.options.length > 30 || !classCategory.options.every(option => plainText(option, 80))
    || new Set(classCategory.options).size !== classCategory.options.length)) {
    throw new Error('Use a classCategory label and 1–30 distinct names of up to 80 characters.')
  }
  if (timeZone !== undefined && !isZone(timeZone)) throw new Error('Use an IANA time zone such as America/Toronto.')
  return value as StrapProfile
}

export const profile = typeof __STRAP_PROFILE__ === 'undefined' ? {} : __STRAP_PROFILE__
export const scheduleCopy = profile.schedule ?? {
  title: 'Classes',
  item: 'Class',
  book: 'Book a class',
  introduction: 'A booking uses one credit; the waitlist holds none until you move up.',
}
