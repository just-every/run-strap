import { attendanceReport } from '../attendance-report'
import { roomOf } from '../domain/scheduling'
import { attendanceDeliveryPath, attendanceFilterNames } from '../scheduled-attendance'
import { body, cell, field, form, h, hidden, panel, person, select, table } from './shared'

type Totals = ReturnType<typeof attendanceReport>['totals']
const reportDate = (at: number, timeZone: string) => new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeStyle:'short',timeZone}).format(at)
const filterLabels = {from:'From',to:'Through',time:'Class time',instructorId:'Instructor',room:'Room',service:'Service'}
function describedFilters(s: any, filters: URLSearchParams) {
  return attendanceFilterNames.flatMap(key => {
    const value = filters.get(key)
    if (!value) return []
    const shown = key === 'instructorId' ? s.people.find((p: any) => p.id === value)?.name ?? 'Selected instructor' : value
    return [`${filterLabels[key]} ${shown}`]
  }).join(' · ')
}

function reportTotals(total: Totals) {
  const metrics = [['Classes',total.classes],['Booked',total.booked],['Waitlisted',total.waitlisted],['Attended',total.attended],['No-show',total.noShow],['Unique visitors',total.uniqueVisitors],['Early cancels',total.earlyCancelled],['Late cancels',total.lateCancelled],['Member cancels',total.memberCancelled],['Staff cancels',total.staffCancelled],['System cancels',total.systemCancelled],['Occupied / usable',`${total.occupiedSeats} / ${total.usableSeats}`],['Occupancy',total.occupancyPercent === null ? 'Unavailable' : `${total.occupancyPercent}%`]]
  const summary = `<div class="stat-row">${metrics.map(([label,value]) => `<div class="stat"><b>${h(value)}</b><small>${h(label)}</small></div>`).join('')}</div>`
  return panel('Selected totals',`<div class="table-wrap">${summary}</div>`,{id:'report-totals'})
}

function schedulesPanel(s: any, query: URLSearchParams, report: ReturnType<typeof attendanceReport>) {
  const data = s.reportSchedules
  const place = (id: string) => report.locations.find(l => l.id === id)?.name ?? 'Location unavailable'
  if (data?.inbox?.length) {
    return panel('Delivered attendance reports',body(`<ul>${data.inbox.map((run: any) =>
      `<li><a href="${h(attendanceDeliveryPath(run.id))}">${h(place(run.location_id))} · ${h(reportDate(run.scheduled_at,run.time_zone))}</a></li>`).join('')}</ul>`),{id:'report-inbox'})
  }
  if (s.actor.role !== 'owner') return ''
  if (!data) return panel('Weekly attendance reports',body('<a href="/app/security?returnTo=%2Fapp%2Freports">Verify your sign-in to schedule reports</a>'))
  const choices: [string,string][] = data.recipients.filter((r: any) => !query.get('location') || place(r.location_id) === report.location)
    .map((r: any) => [`${r.person_id}:${r.location_id}`,`${r.name} · ${place(r.location_id)}`])
  const returnTo = '/app/reports' + (query.toString() ? `?${query}` : '') + '#report-schedules'
  const selected = describedFilters(s,query)
  const scheduleForm = choices.length ? '<p>Reports run weekly at 9:00 am at the chosen location. The date bounds and other filters below repeat each week.</p>'
    + `<p>${h(selected || 'All dates and classes at the chosen location')}</p>`
    + form('report.attendance.schedule',returnTo,
      select('recipient','Manager and location',[['','Choose a manager and location'],...choices],choices.length === 1 ? choices[0][0] : '')
      + field('firstDate','First delivery date','','date','required')
      + attendanceFilterNames.map(key => hidden(key,query.get(key) ?? '')).join(''),'Schedule weekly report')
    : '<p>Grant a signed-in manager report access for this location in <a href="/app/security">Security</a> to schedule delivery.</p>'
  const labels: Record<string,string> = {blocked:'Delivery blocked',queued:'Email queued',sending:'Email outcome pending',accepted:'Email accepted',not_configured:'Delivered in app',uncertain:'Email outcome unknown',rejected:'Email rejected',rate_limited:'Email rate limited'}
  const rows = data.schedules.map((schedule: any) => `<tr>`
    + cell('Recipient',`${h(person(s,schedule.person_id))}<small>${h(place(schedule.location_id))}</small>`)
    + cell('Filters',h(describedFilters(s,new URLSearchParams(JSON.parse(schedule.filters))) || 'All dates and classes'))
    + cell('Next run',schedule.stopped_at ? 'Stopped' : `${h(reportDate(schedule.next_at,schedule.time_zone))}<small>${h(schedule.time_zone)}</small>`)
    + cell('Latest delivery',h(labels[schedule.email_status] ?? schedule.email_status ?? 'Awaiting first run'))
    + cell('Action',schedule.stopped_at ? '' : form('report.attendance.stop',returnTo,hidden('id',schedule.id),'Stop schedule','quiet')) + '</tr>').join('')
  return panel('Weekly attendance reports',body(scheduleForm) + (rows ? `<div class="table-wrap">${table(['Recipient','Filters','Next run','Latest delivery','Action'],rows)}</div>` : ''),{id:'report-schedules'})
}

export function reportsPage(s: any, query: URLSearchParams) {
  const delivery = s.reportSchedules?.delivery
  if (delivery) {
    const place = s.locations.find((location: any) => location.id === delivery.location_id)?.name
    const filters = describedFilters(s,delivery.filters)
    return `<div class="page single"><div class="page-main"><div class="page-title"><h1>Weekly attendance report</h1><p>${h(place)} · ${h(reportDate(delivery.scheduled_at,delivery.time_zone))} · ${h(delivery.time_zone)}</p></div>`
      + reportTotals(delivery.totals)
      + panel('Report filters',body(`<p>${h(filters || 'All dates and classes at this location')}</p><p><a href="/app/reports?${h(delivery.filters)}">Open live attendance report</a></p><p><a href="/app/reports#report-inbox">See delivered reports</a></p>`)) + '</div></div>'
  }
  const report = attendanceReport(s,query)
  const choices = (name: string, label: string, values: [unknown,unknown][]) => select(name,label,[['','All'],...values],name === 'location' && query.get(name) ? report.location : query.get(name) ?? '',`aria-label="${h(label)}"`)
  const unique = (values: string[]) => [...new Set(values.filter(Boolean))].sort().map(v => [v,v] as [unknown,unknown])
  const filters = `<form method="get" class="form" action="/app/reports">${field('from','From date',query.get('from'),'date')}${field('to','Through date',query.get('to'),'date')}${field('time','Class time',query.get('time'),'time')}`
    + choices('instructorId','Instructor',s.people.filter((p: any) => p.role === 'instructor').map((p: any) => [p.id,p.name]))
    + choices('room','Room',unique(s.classes.map(roomOf))) + choices('service','Service',unique(s.classes.map((c: any) => c.service)))
    + choices('location','Location',report.locations.length > 1 ? report.locations.map((l: any) => [l.name,l.name]) : [[report.location,report.location]]) + '<button class="btn" type="submit">Apply report filters</button><a href="/app/reports">Clear filters</a></form>'
  const rows = report.rows.map((r: any) => `<tr data-class-id="${h(r.classId)}">`
    + cell('Session',`<strong>${h(r.title)}</strong><small>${h(r.date)} ${h(r.time)} (${h(r.timeZone)}) · ${h(r.status)}</small><small>${h(person(s,r.instructorId))} · ${h(r.room)} · ${h(r.service)} · ${h(r.location)}</small>`)
    + cell('Demand',`${r.booked} booked · ${r.waitlisted} waitlisted<small>${r.attended} attended · ${r.noShow} no-show · ${r.uniqueVisitors} visitors</small>`)
    + cell('Cancellations',`${r.earlyCancelled} early · ${r.lateCancelled} late<small>${r.memberCancelled} member (${r.memberEarlyCancelled} early / ${r.memberLateCancelled} late) · ${r.staffCancelled} staff (${r.staffEarlyCancelled} early / ${r.staffLateCancelled} late) · ${r.systemCancelled} system</small>`)
    + cell('Seats',`${r.occupiedSeats} / ${r.usableSeats} usable · ${r.occupancyPercent === null ? 'Unavailable' : r.occupancyPercent+'%'}<small>${r.configuredSeats} configured · ${r.disabledSpots} out of service</small><small>${r.onlineSeats} online · ${r.heldSeats} desk-held · ${r.offeredSeats} offered</small>${r.status === 'cancelled' ? '<small>Canceled session excluded from seat denominator</small>' : ''}`)
    + cell('Sources',`<a href="${h(r.rosterUrl)}">Roster and bookings</a><small><a href="${h(r.cancellationsUrl)}">Cancellation actions (${r.cancellationIds.length})</a></small>`)+'</tr>').join('')
  const byLocation = report.locationTotals.length ? panel('By location',`<div class="table-wrap">${table(['Location','Time zone','Classes','Booked','Attended','Occupied / usable'],report.locationTotals.map((l: any) => `<tr data-location-id="${h(l.locationId)}">${cell('Location',h(l.name))}${cell('Time zone',h(l.timeZone))}${cell('Classes',String(l.classes))}${cell('Booked',String(l.booked))}${cell('Attended',String(l.attended))}${cell('Occupied / usable',`${l.occupiedSeats} / ${l.usableSeats}`)}</tr>`).join(''))}</div>`,{id:'report-locations'}) : ''
  return `<div class="page single"><div class="page-main"><div class="page-title"><h1>Attendance and demand</h1><p>${h(report.timeZone)}</p></div>`
    + panel('Report filters',body(filters+`<p><a class="btn quiet" href="/api/strap/reports/attendance.csv?${h(query.toString())}">Download CSV</a> <a class="btn quiet" href="/api/strap/reports/attendance.xlsx?${h(query.toString())}">Download XLSX</a></p><p class="meta">Current filtered sources. XLSX includes totals and definitions. CSV data cells use JSON values.</p>`),{icon:'report'}) + reportTotals(report.totals)
    + schedulesPanel(s,query,report)
    + byLocation + panel('Class sources',`<div class="table-wrap">${table(['Session','Demand','Cancellations','Seats','Sources'],rows || '<tr><td colspan="5">No sessions match these filters.</td></tr>')}</div>`,{id:'report-sources'})
    + panel('Metric definitions',body(`<p>${h(report.definitions)}</p><p>${h(report.inventory.status)} · ${report.inventory.aggregatorSeats} aggregator seats.</p>`))+'</div></div>'
}
