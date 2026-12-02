#!/usr/bin/env node
// node scripts/first-week.mjs --answers FILE
//
// Publishes a fresh Strap's first timetable without a migration: it writes the
// company's classes into src/first-run.json "content", and the app applies that
// content once, on its next start (rer dev) or its first request after rer deploy,
// as the next two weeks of published classes on the public timetable (/classes).
// FILE is the same JSON `rer setup --answers FILE` takes; its "company" object
// (or the file itself, when it has no "company") gives name, timeZone, email,
// address, website, and Strap's own keys:
//   offers     class types: [{ "name": "Dock yoga", "minutes": 60, "capacity": 12, "description": "..." }]
//   people     instructors: [{ "name": "Ana Cruz", "email": "ana@example.com", "bio": "..." }]
//   timetable  the weekly pattern: [{ "day": "mon", "time": "07:30", "offer": "Dock yoga", "instructor": "Ana Cruz" }]
//   weeks      how many weeks ahead to publish (1 to 8; default 2)
// A key left out takes the default src/first-run.json declares, and the script
// says so. Once the pinned rer's `rer setup --answers` writes this content
// itself, this script is the same step by hand.
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const path = fileURLToPath(new URL('../src/first-run.json', import.meta.url))
const fail = message => { console.error(`first-week: ${message}`); process.exit(1) }
const at = process.argv.indexOf('--answers')
if (at < 0 || !process.argv[at + 1]) fail('usage: node scripts/first-week.mjs --answers FILE')
let answers
try { answers = JSON.parse(await readFile(process.argv[at + 1], 'utf8')) } catch (error) { fail(`${process.argv[at + 1]} is not readable JSON (${error.message})`) }
const company = answers?.company ?? answers
if (!company || typeof company !== 'object' || Array.isArray(company)) fail('the answers file is one JSON object, with a "company" object')

const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const named = (value, key) => Array.isArray(value) && value.length && value.every(item => item && typeof item.name === 'string' && item.name.trim()) || fail(`company.${key} is a list of objects, each with a name`)
if (company.timeZone !== undefined) { try { new Intl.DateTimeFormat('en-US', { timeZone: company.timeZone }) } catch { fail(`company.timeZone ${JSON.stringify(company.timeZone)} is not an IANA time zone such as America/Denver`) } }
if (company.offers !== undefined) {
  named(company.offers, 'offers')
  for (const offer of company.offers) {
    if (offer.minutes !== undefined && !(Number.isInteger(offer.minutes) && offer.minutes >= 5 && offer.minutes <= 1440)) fail(`company.offers "${offer.name}" minutes is whole minutes from 5 to 1440`)
    if (offer.capacity !== undefined && !(Number.isInteger(offer.capacity) && offer.capacity >= 1 && offer.capacity <= 1000)) fail(`company.offers "${offer.name}" capacity is a whole number from 1 to 1000`)
  }
}
if (company.people !== undefined) named(company.people, 'people')
if (company.timetable !== undefined) {
  if (!Array.isArray(company.timetable) || !company.timetable.length) fail('company.timetable is a list of { day, time, offer, instructor }')
  for (const slot of company.timetable) {
    if (!days.includes(slot?.day)) fail(`company.timetable day ${JSON.stringify(slot?.day)} is one of ${days.join(', ')}`)
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(slot.time ?? '')) fail(`company.timetable time ${JSON.stringify(slot.time)} is "HH:MM" on the studio's clock`)
    if (slot.offer !== undefined && !(company.offers ?? []).some(o => o.name === slot.offer)) fail(`company.timetable offer "${slot.offer}" is not one of company.offers`)
    if (slot.instructor !== undefined && !(company.people ?? []).some(p => p.name === slot.instructor)) fail(`company.timetable instructor "${slot.instructor}" is not one of company.people`)
  }
}
// One instructor cannot teach two classes at once: Strap refuses that week, so it is refused here, before the app starts.
if (company.timetable !== undefined) {
  const minutes = slot => (company.offers?.find(o => o.name === slot.offer) ?? company.offers?.[0])?.minutes ?? 60
  const teacher = slot => slot.instructor ?? company.people?.[0]?.name ?? 'Studio team'
  const span = slot => { const [h, m] = slot.time.split(':').map(Number); return [h * 60 + m, h * 60 + m + minutes(slot)] }
  for (const [i, a] of company.timetable.entries()) for (const b of company.timetable.slice(i + 1)) {
    const [as, ae] = span(a), [bs, be] = span(b)
    if (a.day === b.day && teacher(a) === teacher(b) && as < be && bs < ae) fail(`company.timetable has ${teacher(a)} teaching ${a.day} ${a.time} and ${b.time} at once; give one of them another instructor or time`)
  }
}
if (company.weeks !== undefined && !(Number.isInteger(company.weeks) && company.weeks >= 1 && company.weeks <= 8)) fail('company.weeks is a whole number from 1 to 8')

const file = JSON.parse(await readFile(path, 'utf8')), content = {}, applied = [], assumed = []
for (const key of ['name', 'timeZone', 'email', 'address', 'website', 'weeks']) if (company[key] !== undefined) content[key] = company[key]
if (!content.timeZone) assumed.push('time zone America/New_York (none given)')
for (const [key, declared] of Object.entries(file.takes)) {
  if (company[key] !== undefined) { content[key] = company[key]; applied.push(`${company[key].length} ${declared.label}`) }
  else { content[key] = declared.default; assumed.push(`${declared.label} ${JSON.stringify(declared.default)} (Strap's default; none given)`) }
}
await writeFile(path, JSON.stringify({ ...file, content }, null, 2) + '\n')
console.log(`First week written to src/first-run.json: ${applied.join(', ') || 'defaults only'}.`)
console.log(`Assumed (tell the owner): ${assumed.join('; ') || 'nothing'}.`)
console.log(`The app publishes it on its next start (rer dev) or first request after rer deploy, and opens ${file.opens}. Commit src/first-run.json before deploying. A studio that already has classes or a public schedule keeps its own.`)
