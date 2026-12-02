// The test Worker with a company's first-run content bundled, as src/server.ts wraps the app.
import worker from './worker'
import { withFirstRun } from '../src/strap/first-run/hook'
import { applyFirstRun } from '../src/strap/first-run/apply'
import { runtimeBindings, type Bindings } from '../src/auth.server'

export const content = {
  name: 'Lakeside Dock Studio', timeZone: 'America/Los_Angeles', email: 'hello@lakeside.example', website: 'https://lakeside.example', weeks: 1,
  offers: [{ name: 'Dock yoga', minutes: 60, capacity: 12, description: 'An all-levels flow on the dock. Mats provided.' }, { name: 'Paddleboard', minutes: 90, capacity: 8 }],
  people: [{ name: 'Ana Cruz', bio: 'Ana teaches every morning class on the dock.' }],
  timetable: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(day => ({ day, time: '10:00', offer: day === 'sat' ? 'Paddleboard' : 'Dock yoga' })),
}
export default withFirstRun<Bindings, ExportedHandler<Bindings>>(worker as ExportedHandler<Bindings>, { content, apply: (env, given) => applyFirstRun(runtimeBindings(env), given) })
