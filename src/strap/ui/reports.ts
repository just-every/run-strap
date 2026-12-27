import { attendanceReport } from '../attendance-report'
import { resourceLabel, roomOf } from '../domain/scheduling'
import { body, cell, field, h, panel, person, select, table } from './shared'

type Report = ReturnType<typeof attendanceReport>

function roomFilter(classes: any[], requested: string) {
  // Match the report's room comparison. Pick a spelling before filtering, independent of class order.
  const rooms = new Map<string,string>()
  for (const label of classes.map(roomOf).map(resourceLabel).filter(Boolean).sort()) {
    const key = label.toLowerCase()
    if (!rooms.has(key)) rooms.set(key,label)
  }
  const requestedKey = resourceLabel(requested).toLowerCase()
  // Keep an old link to a missing room selected. Reapplying it must not widen the report.
  if (requested && !rooms.has(requestedKey)) rooms.set(requestedKey,requested)
  const selected = rooms.get(requestedKey) ?? ''
  const label = (room: string) => resourceLabel(room) || 'Unnamed room'
  const options: [string,string][] = [['','All rooms']]
  for (const [key,room] of rooms) options.push([room,key === 'all rooms' ? `“${room}”` : label(room)])
  return {
    control: select('room','Room',options,selected,''),
    scope: selected ? `Room “${label(selected)}”` : 'All rooms',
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

function totalsPanel(report: Report, query: URLSearchParams, room: string) {
  const total = report.totals
  const time = query.get('time'), service = query.get('service')
  const location = query.get('location') ? `Location “${report.location}”` : report.location
  const scope = [
    time ? `Class time ${time}` : 'All class times',
    service ? `Service “${service}”` : 'All services',
    query.get('instructorId') ? 'Instructor filter applied' : 'All instructors',
    report.locations.length > 1 ? location : `${location} (${report.timeZone})`,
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
  return `<section class="panel" id="report-totals"><div class="panel-head"><div><h2>Applied totals · ${h(room)} · ${period(query)}</h2><p>${h(scope)}</p></div></div>`
    + body('<p class="meta">Dates are inclusive and follow each class’s local start time.</p>'
      + (note ? `<p><strong>${note}</strong></p>` : '') + summary
      + '<p>Occupied seats include held offers. Attended visits reflect corrections. A repeat visitor can make several visits but counts as one unique visitor.</p>' + check)
    + '</section>'
}

export function reportsPage(s: any, query: URLSearchParams) {
  const report = attendanceReport(s,query)
  const room = roomFilter(s.classes,query.get('room') ?? '')
  const choices = (name: string, label: string, values: [unknown,unknown][]) => select(name,label,[['','All'],...values],query.get(name) ?? '',`aria-label="${h(label)}"`)
  const unique = (values: string[]) => [...new Set(values.filter(Boolean))].sort().map(v => [v,v] as [unknown,unknown])
  const filters = `<form method="get" class="form" action="/app/reports" autocomplete="off"><div class="row2">${field('from','From date',query.get('from'),'date')}${field('to','Through date',query.get('to'),'date')}${field('time','Class time',query.get('time'),'time')}</div><div class="row2">`
    + choices('instructorId','Instructor',s.people.filter((p: any) => p.role === 'instructor').map((p: any) => [p.id,p.name]))
    + room.control + choices('service','Service',unique(s.classes.map((c: any) => c.service)))
    + choices('location','Location',report.locations.length > 1 ? report.locations.map((l: any) => [l.name,l.name]) : [[report.location,report.location]]) + '</div><div class="actions"><button class="btn" type="submit">Apply report filters</button><a href="/app/reports">Clear filters</a></div></form>'
  const downloads = `<p class="actions"><a class="btn quiet" href="/api/strap/reports/attendance.csv?${h(query.toString())}">Download CSV</a> <a class="btn quiet" href="/api/strap/reports/attendance.xlsx?${h(query.toString())}">Download XLSX</a></p><p class="meta">XLSX includes totals and definitions. CSV data cells use JSON values. Scheduled delivery is not available.</p>`
  return `<link rel="stylesheet" href="/brand/app/attendance-report.css"><div class="page single" id="attendance-report"><div class="page-main"><div class="page-title"><h1>Attendance and demand</h1><a href="#report-filters">Change filters</a></div>`
    + totalsPanel(report,query,room.scope)
    + panel('Report filters',body('<p>Edits take effect when you apply them. Printouts and downloads use the selection shown in Applied totals.</p>'+filters+downloads),{id:'report-filters',icon:'report'})
    + sources(s,report) + '</div></div><script src="/brand/app/attendance-report.js" defer></script>'
}

function sources(s: any, report: Report) {
  const rows = report.rows.map((r: any) => `<tr data-class-id="${h(r.classId)}">`
    + cell('Session',`<strong>${h(r.title)}</strong><small>${h(r.date)} ${h(r.time)} (${h(r.timeZone)}) · ${h(r.status)}</small><small><span class="session-instructor">${h(person(s,r.instructorId))} · </span>${h(r.room)} · ${h(r.service)} · ${h(r.location)}</small>`)
    + cell('Demand',`${r.booked} booked · ${r.waitlisted} waitlisted<small>${r.attended} attended · ${r.noShow} no-show · ${r.uniqueVisitors} visitors</small>`)
    + cell('Cancellations',`${r.earlyCancelled} early · ${r.lateCancelled} late<small>${r.memberCancelled} member (${r.memberEarlyCancelled} early / ${r.memberLateCancelled} late) · ${r.staffCancelled} staff (${r.staffEarlyCancelled} early / ${r.staffLateCancelled} late) · ${r.systemCancelled} system</small>`)
    + cell('Seats',`${r.occupiedSeats} occupied / ${r.usableSeats} usable · ${r.occupancyPercent === null ? 'Unavailable' : r.occupancyPercent+'%'}<small>${r.configuredSeats} configured · ${r.disabledSpots} out of service</small><small>${r.onlineSeats} online · ${r.heldSeats} desk-held · ${r.offeredSeats} offered</small>${r.status === 'cancelled' ? '<small>Canceled session excluded from seat denominator</small>' : ''}`)
    + cell('Sources',`<a href="${h(r.rosterUrl)}">Roster and bookings</a><small><a href="${h(r.cancellationsUrl)}">Cancellation actions (${r.cancellationIds.length})</a></small>`)+'</tr>').join('')
  const byLocation = report.locationTotals.length ? panel('By location',`<div class="table-wrap">${table(['Location','Time zone','Classes','Booked','Attended','Occupied / usable seats'],report.locationTotals.map((l: any) => `<tr data-location-id="${h(l.locationId)}">${cell('Location',h(l.name))}${cell('Time zone',h(l.timeZone))}${cell('Classes',String(l.classes))}${cell('Booked',String(l.booked))}${cell('Attended',String(l.attended))}${cell('Occupied / usable seats',`${l.occupiedSeats} / ${l.usableSeats}`)}</tr>`).join(''))}</div>`,{id:'report-locations'}) : ''
  return byLocation + panel('Class sources',`<div class="table-wrap">${table(['Session','Demand','Cancellations','Seats','Sources'],rows || '<tr><td colspan="5">No sessions match these filters.</td></tr>')}</div>`,{id:'report-sources'})
    + panel('Metric definitions',body(`<p>${h(report.definitions)}</p><p>${h(report.inventory.status)} · ${report.inventory.aggregatorSeats} aggregator seats.</p>`))
}
