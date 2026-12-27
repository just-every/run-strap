import { attendanceReport } from '../attendance-report'
import { resourceLabel, roomOf } from '../domain/scheduling'
import { body, cell, field, h, panel, person, select, table } from './shared'

type Report = ReturnType<typeof attendanceReport>

function labelFilter(name: 'room' | 'service' | 'location', values: string[], requested: string, display = requested) {
  const label = {room:'Room',service:'Service',location:'Location'}[name]
  const all = name === 'room' ? 'All rooms' : 'All'
  // Use the same case and spacing rules as the report, independent of class order.
  const choices = new Map<string,string>()
  for (const value of values.filter(Boolean).map(resourceLabel).filter(Boolean).sort()) {
    const key = value.toLowerCase()
    if (!choices.has(key)) choices.set(key,value)
  }
  const requestedKey = requested ? resourceLabel(display).toLowerCase() : ''
  // Keep a missing selection from an old link. Applying it again must not widen the report.
  if (requested && !choices.has(requestedKey)) choices.set(requestedKey,display || requested)
  const selected = choices.get(requestedKey) ?? ''
  // A location ID can still match classes recorded under an earlier location name.
  const submitted = name === 'location' ? requested : selected
  const text = (value: string) => resourceLabel(value) || `Unnamed ${name}`
  const options: [string,string][] = [['',all]]
  for (const [key,value] of choices) {
    options.push([key === requestedKey ? submitted : value,key === all.toLowerCase() ? `“${value}”` : text(value)])
  }
  return {
    control: select(name,label,options,submitted,''),
    scope: selected ? `${label} “${text(selected)}”` : `All ${name}s`,
  }
}

function period(query: URLSearchParams) {
  const from = query.get('from'), to = query.get('to')
  const date = (day: string) => `<time datetime="${h(day)}">${h(day)}</time>`
  if (from && to) return from === to ? date(from) : `${date(from)} through ${date(to)}`
  if (from) return `From ${date(from)}`
  if (to) return `Through ${date(to)}`
  return 'All dates'
}

function totalsPanel(report: Report, query: URLSearchParams, room: string, service: string, location: string) {
  const total = report.totals
  const time = query.get('time')
  const firstZone = report.rows[0]?.timeZone ?? (report.locations.length > 1 ? '' : report.timeZone)
  const zone = report.rows.every((r: any) => r.timeZone === firstZone) ? firstZone : 'multiple time zones'
  const scope = [
    time ? `Class time ${time} local` : 'All class times',
    service,
    query.get('instructorId') ? 'Instructor filter applied' : 'All instructors',
    zone ? `${location} (${zone})` : location,
  ].join(' · ')
  const note = !total.classes ? 'No classes match this selection. Check the dates and room or clear the filters.'
    : !total.usableSeats ? 'These classes have no usable seats, so occupancy is unavailable.' : ''
  const metrics = [
    ['Occupied / usable seats',`${total.occupiedSeats} / ${total.usableSeats}`],
    ['Occupancy',total.occupancyPercent === null ? 'Unavailable' : `${total.occupancyPercent}%`],
    ['Attended visits',total.attended],['Unique visitors',total.uniqueVisitors],
    ['Classes',total.classes],['Booked',total.booked],['Waitlisted',total.waitlisted],['No-show',total.noShow],
    ['Early cancels',total.earlyCancelled],['Late cancels',total.lateCancelled],['Member cancels',total.memberCancelled],
    ['Staff cancels',total.staffCancelled],['System cancels',total.systemCancelled],
  ]
  const summary = `<div class="stat-row">${metrics.map(([label,value]) => `<div class="stat"><b>${h(value)}</b><small>${h(label)}</small></div>`).join('')}</div>`
  const check = total.usableSeats ? '<p>To check occupancy, use each row in Class sources once. Divide total occupied seats by total usable seats. Room names that differ only in case or spacing share one filter.</p>' : ''
  return `<section class="panel" id="report-totals"><div class="panel-head"><div class="report-scope"><h2>Applied totals · ${h(room)} · ${period(query)}</h2><p>${h(scope)}</p></div><div class="report-metrics">${summary}</div></div>`
    + body('<p class="meta">Dates are inclusive and follow each class’s local start time.</p>'
      + (note ? `<p><strong>${note}</strong></p>` : '')
      + '<p>Occupied seats include held offers. Attended visits reflect corrections. A repeat visitor can make several visits but counts as one unique visitor.</p>' + check)
    + '</section>'
}

export function reportsPage(s: any, query: URLSearchParams) {
  const report = attendanceReport(s,query)
  const room = labelFilter('room',s.classes.map(roomOf),query.get('room') ?? '')
  const service = labelFilter('service',s.classes.map((c: any) => c.service),query.get('service') ?? '')
  const locations = report.locations.length ? report.locations.map(l => l.name) : [s.studio?.location ?? report.location]
  const location = labelFilter('location',locations,query.get('location') ?? '',report.location)
  const choices = (name: string, label: string, values: [unknown,unknown][]) => select(name,label,[['','All'],...values],query.get(name) ?? '',`aria-label="${h(label)}"`)
  const filters = `<form method="get" class="form" action="/app/reports" autocomplete="off"><div class="row2">${field('from','From date',query.get('from'),'date')}${field('to','Through date',query.get('to'),'date')}${field('time','Class time',query.get('time'),'time')}</div><div class="row2">`
    + choices('instructorId','Instructor',s.people.filter((p: any) => p.role === 'instructor').map((p: any) => [p.id,p.name]))
    + room.control + service.control + location.control + '</div><div class="actions"><button class="btn" type="submit">Apply report filters</button><a href="/app/reports">Clear filters</a></div></form>'
  const downloads = `<p class="actions"><a class="btn quiet" href="/api/strap/reports/attendance.csv?${h(query.toString())}">Download CSV</a> <a class="btn quiet" href="/api/strap/reports/attendance.xlsx?${h(query.toString())}">Download XLSX</a></p><p class="meta">XLSX includes totals and definitions. CSV data cells use JSON values. Scheduled delivery is not available.</p>`
  return `<link rel="stylesheet" href="/brand/app/attendance-report.css"><div class="page single" id="attendance-report"><div class="page-main"><div class="page-title"><h1>Attendance and demand</h1><a href="#report-filters">Change filters</a></div>`
    + totalsPanel(report,query,room.scope,service.scope,query.get('location') ? location.scope : report.location)
    + panel('Report filters',body('<p>Class time matches local starts. When a time repeats, both starts match. Compare their UTC times in Class sources. Edits take effect when you apply them. Printouts and downloads use the selection shown in Applied totals.</p>'+filters+downloads),{id:'report-filters',icon:'report'})
    + sources(s,report) + '</div></div><script src="/brand/app/attendance-report.js" defer></script>'
}

function sessionStart({start,date,time,timeZone}: Report['rows'][number], clocks: Map<string,Intl.DateTimeFormat>) {
  // The same local minute can occur twice. Read the offset at the recorded instant.
  const instant = new Date(start)
  let clock = clocks.get(timeZone)
  if (!clock) {
    clock = new Intl.DateTimeFormat('en-US',{timeZone,timeZoneName:'longOffset'})
    clocks.set(timeZone,clock)
  }
  const zone = clock.formatToParts(instant).find(part => part.type === 'timeZoneName')!.value
  const offset = zone === 'GMT' ? 'UTC+00:00' : zone.replace('GMT','UTC')
  const iso = instant.toISOString()
  const seconds = iso.slice(16,-1).replace(/\.000$/,'').replace(/^:00$/,'')
  return `<time class="session-start" datetime="${h(iso)}"><span>${h(date)} ${h(time)}${seconds} local</span> <span>(${h(offset)})</span> ${h(timeZone)}`
    + ` <strong>${iso.slice(0,10)} ${iso.slice(11,16)}${seconds} UTC</strong></time>`
}

function sources(s: any, report: Report) {
  const clocks = new Map<string,Intl.DateTimeFormat>()
  const rows = report.rows.map((r: any) => `<tr data-class-id="${h(r.classId)}">`
    + cell('Session',`<span><strong>${h(r.title)}</strong> · ${h(r.status)}</span>${sessionStart(r,clocks)}<small><span class="session-instructor">${h(person(s,r.instructorId))} · </span>${h(r.room)} · ${h(r.service)} · ${h(r.location)}</small>`)
    + cell('Demand',`${r.booked} booked · ${r.waitlisted} waitlisted<small>${r.attended} attended · ${r.noShow} no-show · ${r.uniqueVisitors} visitors</small>`)
    + cell('Cancellations',`${r.earlyCancelled} early · ${r.lateCancelled} late<small>${r.memberCancelled} member (${r.memberEarlyCancelled} early / ${r.memberLateCancelled} late) · ${r.staffCancelled} staff (${r.staffEarlyCancelled} early / ${r.staffLateCancelled} late) · ${r.systemCancelled} system</small>`)
    + cell('Seats',`${r.occupiedSeats} occupied / ${r.usableSeats} usable · ${r.occupancyPercent === null ? 'Unavailable' : r.occupancyPercent+'%'}<small>${r.configuredSeats} configured · ${r.disabledSpots} out of service</small><small>${r.onlineSeats} online · ${r.heldSeats} desk-held · ${r.offeredSeats} offered</small>${r.status === 'cancelled' ? '<small>Canceled session excluded from seat denominator</small>' : ''}`)
    + cell('Sources',`<a href="${h(r.rosterUrl)}">Roster and bookings</a><small><a href="${h(r.cancellationsUrl)}">Cancellation actions (${r.cancellationIds.length})</a></small>`)+'</tr>').join('')
  const byLocation = report.locationTotals.length ? panel('By location',`<div class="table-wrap">${table(['Location','Time zone','Classes','Booked','Attended','Occupied / usable seats'],report.locationTotals.map((l: any) => `<tr data-location-id="${h(l.locationId)}">${cell('Location',h(l.name))}${cell('Time zone',h(l.timeZone))}${cell('Classes',String(l.classes))}${cell('Booked',String(l.booked))}${cell('Attended',String(l.attended))}${cell('Occupied / usable seats',`${l.occupiedSeats} / ${l.usableSeats}`)}</tr>`).join(''))}</div>`,{id:'report-locations'}) : ''
  return byLocation + panel('Class sources',`<div class="table-wrap">${table(['Session','Demand','Cancellations','Seats','Sources'],rows || '<tr><td colspan="5">No sessions match these filters.</td></tr>')}</div>`,{id:'report-sources'})
    + panel('Metric definitions',body(`<p>${h(report.definitions)}</p><p>${h(report.inventory.status)} · ${report.inventory.aggregatorSeats} aggregator seats.</p>`))
}
