// The test Worker with a company's first-run content bundled, as src/server.ts wraps the app.
import worker from './worker'
import { withFirstRun } from '@runeditrun/rer/modules/first-run'
import { applyFirstRun } from '../src/strap/first-run/apply'
import { runtimeBindings, type Bindings } from '../src/auth.server'

export const content = {
  name: 'Lakeside Dock Studio', timeZone: 'America/Los_Angeles', email: 'hello@lakeside.example', website: 'https://lakeside.example', weeks: 1,
  offers: [{ name: 'Dock yoga', minutes: 60, capacity: 12, description: 'An all-levels flow on the dock. Mats provided.' }, { name: 'Paddleboard', minutes: 90, capacity: 8 }],
  people: [{ name: 'Ana Cruz', bio: 'Ana teaches every morning class on the dock.' }, { name: 'Lee Park' }],
  timetable: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(day => day === 'sun'
    ? { day, time: '19:30', offer: 'Paddleboard', instructor: 'Lee Park' }
    : { day, time: '10:00', offer: 'Dock yoga' }),
}
export default withFirstRun<Bindings, ExportedHandler<Bindings>>(worker as ExportedHandler<Bindings>, { content, apply: (env, given) => applyFirstRun(runtimeBindings(env), given) })
