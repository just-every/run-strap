// The test Worker with a company's first-run content bundled, as src/server.ts wraps the app.
import worker from './worker'
import { withFirstRun } from '@runeditrun/rer/modules/first-run'
import { applyFirstRun } from '../src/strap/first-run/apply'
import { runtimeBindings, type Bindings } from '../src/auth.server'

export const content = {
  name: 'Lakeside Dock Studio', timeZone: 'America/Los_Angeles', email: 'hello@lakeside.example', website: 'https://lakeside.example', weeks: 1,
  offers: [{ name: 'Dock yoga', minutes: 60, capacity: 12, description: 'An all-levels flow on the dock. Mats provided.' }, { name: 'Paddleboard', minutes: 90, capacity: 8 }],
  people: [{ name: 'Ana Cruz', email: 'ana@lakeside.example', bio: 'Ana teaches every morning class on the dock.' }, { name: 'Lee Park' }],
  timetable: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(day => day === 'sun'
    ? { day, time: '19:30', offer: 'Paddleboard', instructor: 'Lee Park' }
    : { day, time: '10:00', offer: 'Dock yoga' }),
}
const variants = {
  standard: content,
  noWebsite: { ...content, website: undefined },
  noOffers: { ...content, offers: [], timetable: [{ day: 'sun', time: '19:30' }] },
  noPeople: { ...content, people: [], timetable: [{ day: 'sun', time: '19:30' }] },
  noTimetable: { ...content, timetable: [] },
  duplicateOffer: { ...content, offers: [...content.offers, { name: 'Dock yoga', minutes: 45 }] },
  duplicateEmail: { ...content, people: [{ ...content.people[0] }, { name: 'Lee Park', email: 'ana@lakeside.example' }] },
  clockChange: { ...content, timetable: [{ day: 'sun', time: '02:30' }] },
}
type TestBindings = Bindings & { STRAP_FIRST_RUN_CASE?: keyof typeof variants }
const install = (given: typeof variants[keyof typeof variants]) => withFirstRun<TestBindings, typeof worker>(worker, {
  content: given, apply: (env, content) => applyFirstRun(runtimeBindings(env), content),
})
const installs = new Map(Object.entries(variants).map(([key, given]) => [key, install(given)]))
export default {
  fetch(request: Request, env: TestBindings) {
    return installs.get(env.STRAP_FIRST_RUN_CASE ?? 'standard')!.fetch(request, env)
  },
}
