// Integrations (API-002, API-003): read-only keys another application uses to read class rosters and, with explicit permission, attendance outcomes.
// The owner creates, rotates and revokes them, sets their event subscriptions and reads
// each key's usage and failures. Strap stores only hashes of the secrets.
import { scopeCatalogue } from '../integrations'
import { rateLimit, schemaVersions } from '../integration-api'
import { when } from './format'
import { body, cell, emptyLine, field, form, h, hidden, panel, result, rows, select, statusPill, table } from './shared'

const check = (name: string, label: string, checked: boolean) => `<label class="check"><input type="checkbox" name="${h(name)}" value="true"${checked ? ' checked' : ''}><span>${label}</span></label>`
const group = (label: string, html: string) => `<div class="field" role="group" aria-label="${h(label)}"><span>${h(label)}</span>${html}</div>`
const permitted = (scopes: string[]) => [...new Set(scopes.flatMap(scope => [...(scopeCatalogue[scope as keyof typeof scopeCatalogue]?.events ?? [])]))]
const eventChoices = (events: string[], chosen: string[]) => group('Event subscriptions', events.map(event => check(`ev_${event}`, `<code>${h(event)}</code>`, chosen.includes(event))).join('') + '<p class="meta">A configured webhook can send booking and attendance events. Class events are recorded only.</p>')

const attemptLabels: Record<string, string> = {
  delivered: 'Accepted', http_error: 'Receiver rejected', network_error: 'Connection failed or timed out', interrupted: 'Interrupted',
  cancelled: 'Cancelled before sending', signing_unavailable: 'Signing unavailable', signing_key_changed: 'Signing secret changed',
}

function webhookPanel(s: any, key: any, live: boolean) {
  const id = hidden('id', key.id), path = '/app/integrations', supported = key.scopes.includes('roster:read') || key.outcomeSharing
  const controls = live && supported && !s.demo ? form('integration.webhook.configure', path, id
    + field('url', 'Webhook URL', key.webhookUrl, 'url', 'required maxlength="2048"', s.localWebhooks ? 'HTTP on 127.0.0.1' : 'Public HTTPS'),
    key.webhookUrl ? 'Save URL and issue a new signing secret' : 'Configure webhook')
    + (key.webhookUrl ? form('integration.webhook.disconnect', path, id, 'Disconnect webhook', 'quiet', 'small') : '') : ''
  const deliveries = new Map<string, any[]>()
  for (const attempt of rows(s, 'webhookHistory').filter(row => row.integrationId === key.id)) {
    const earlier = deliveries.get(attempt.id) ?? []
    earlier.push(attempt)
    deliveries.set(attempt.id, earlier)
  }
  const history = [...deliveries.values()].map(attempts => {
    const event = attempts[0]
    const log = attempts.filter(a => a.startedAt !== null).map(a => `<li>${h(when(s, a.startedAt))} · ${h(attemptLabels[a.result] ?? 'Attempt in progress')}${a.httpStatus ? ` · HTTP ${h(a.httpStatus)}` : ''}</li>`).join('')
    const retry = live && key.webhookUrl && event.status === 'failed' ? form('integration.webhook.retry', path, id + hidden('deliveryId', event.id), 'Retry delivery', 'quiet', 'small') : ''
    return `<tr>${cell('Event', `<code>${h(event.event)}</code><br><code>${h(event.id)}</code>`)}${cell('Occurred', when(s, event.occurredAt))}${cell('Status', statusPill(event.status))}${cell('Attempts', log ? `<ul>${log}</ul>` : '—')}${cell('', retry)}</tr>`
  }).join('')
  const list = history ? `<div class="table-wrap">${table(['Event', 'Occurred', 'Status', 'Attempts', ''], history)}</div>` : emptyLine('No webhook deliveries yet.')
  return `<details class="more"><summary>Webhook and delivery history for ${h(key.label)}</summary><div class="panel-body">${controls}${list}</div></details>`
}

function keyRow(s: any, key: any, fallback: string) {
  const places = rows(s, 'locations'), location = places.length > 1 ? (key.locations as string[]).map(id => places.find(l => l.id === id)?.name ?? id).join(', ') : fallback
  const live = !!key.active, events = key.events.map((e: any) => e.name)
  const subscriptions = events.length ? key.events.map((e: any) => `<code>${h(e.name)}</code> <span class="meta">· ${h(e.delivery.replaceAll('_', ' '))}</span>`).join('<br>') : '<span class="meta">None</span>'
  const actions = live ? form('integration.rotate', '/app/integrations', hidden('id', key.id), 'Rotate secret', 'quiet', 'small') + form('integration.revoke', '/app/integrations', hidden('id', key.id), 'Revoke', 'quiet', 'small') : ''
  const log = key.requests.length
    ? `<div class="table-wrap">${table(['Time', 'Request', 'Status', 'Refusal'], key.requests.map((r: any) => `<tr>${cell('Time', when(s, r.at))}${cell('Request', `<code>${h(r.method)} ${h(r.route)}</code>`)}${cell('Status', h(r.status))}${cell('Refusal', r.code ? h(String(r.code).replace(/_/g, ' ')) : '—')}</tr>`).join(''))}</div>`
    : emptyLine('No requests yet.')
  const subscribe = live ? `<details class="more"><summary>Change event subscriptions</summary><div class="panel-body">${form('integration.events', '/app/integrations', hidden('id', key.id) + eventChoices(permitted(key.scopes), events), 'Save subscriptions')}</div></details>` : ''
  return `<tr>${cell('Label', `<strong>${h(key.label)}</strong>`)}${cell('Scope', key.scopes.map((scope: string) => `<code>${h(scope)}</code>`).join(', '))}${cell('Location', h(location))}${cell('Events', subscriptions)}${cell('Last used', when(s, key.lastUsedAt))}${cell('Status', statusPill(live ? 'active' : 'revoked'))}${cell('', actions, 'right')}</tr>`
    + `<tr class="cancel-row"><td colspan="7"><details class="more"><summary>Usage and failures for ${h(key.label)} (${key.requests.length} of the last 100)</summary><div class="panel-body">${log}</div></details>${subscribe}${webhookPanel(s, key, live)}</td></tr>`
}

export function integrationsPage(s: any, notice: any) {
  const created = result(notice), location = s.studio?.location ?? 'Your studio'
  const secret = created?.token ? panel('Save your integration secret', body(`<p>This secret for <strong>${h(created.label)}</strong> is shown once. Store it in the other application's secret settings before you leave this page. Strap keeps only a hash, and any earlier secret for this key has stopped working.</p><p class="token">${h(created.token)}</p>`), { icon: 'key' }) : ''
  const signing = created?.webhookSecret ? panel('Save your webhook signing secret', body(`<p>This signing secret for <strong>${h(created.label)}</strong> is shown once. Use it in your receiver to verify the signature on each request.</p><p class="token" data-webhook-secret>${h(created.webhookSecret)}</p>`), { icon: 'key' }) : ''
  const keys = rows(s, 'integrations')
  const list = keys.length ? `<div class="table-wrap">${table(['Label', 'Scope', 'Location', 'Events', 'Last used', 'Status', ''], keys.map(key => keyRow(s, key, location)).join(''))}</div>` : emptyLine('No integration keys yet. Create one to grant another application the selected read scopes.')
  const scopes = group('Scope', Object.entries(scopeCatalogue).map(([name, scope]) => check(`sc_${name}`, `${h(scope.label)} (<code>${h(name)}</code>)`, name === 'roster:read') + `<p class="meta">${h(scope.reads)}. ${h(scope.never)}</p>`).join(''))
  const create = form('integration.create', '/app/integrations', field('label', 'Key label', '', 'text', 'required maxlength="80" placeholder="Front desk display"')
    + scopes + '<p class="meta">Attendance is optional and off by default. Scopes are fixed when the key is created; rotation never adds permission.</p>' + (rows(s, 'locations').length > 1 ? group('Locations the key reads', rows(s, 'locations').map((l: any) => check(`lc_${l.id}`, h(l.name), l.id === 'studio')).join('') + '<p class="meta">Locations are fixed when the key is created. A key reads only its own locations’ classes; another location is refused.</p>') : select('location', 'Location', [['studio', location]], 'studio') + '<p class="meta">Your studio has one location; a key reads all of it.</p>')
    + eventChoices(permitted(Object.keys(scopeCatalogue)), []), 'Create integration key')
  const guide = body(`<p>Send <code>GET /api/strap/integration/roster</code> for roster scope or <code>GET /api/strap/integration/attendance</code> for attendance scope with <code>Authorization: Bearer SECRET</code> and <code>strap-schema-version: ${h(schemaVersions.at(-1))}</code>. Pages hold 1–100 classes (<code>limit</code>, default 50); pass the returned <code>page.next</code> as <code>cursor</code> for the next page.</p>`
    + `<p>Each key may make ${rateLimit.requests} requests in any ${rateLimit.windowSeconds} seconds. Beyond that Strap answers <code>429</code> with <code>Retry-After</code> in seconds. Writes and every other kind of data are refused.</p><p><a href="https://github.com/just-every/run-strap/blob/main/docs/INTEGRATIONS.md">Read the integration guide</a></p>`)
  return `<div class="page"><div class="page-main"><div class="page-title"><h1>Integrations</h1></div><p class="lede">Grant another application read access to selected rosters or attendance outcomes, and send signed booking and attendance changes to its webhook.</p>${secret}${signing}`
    + panel('Integration keys', list, { icon: 'key' })
    + panel('How an integration connects', guide, { icon: 'report' })
    + `</div><aside class="rail">${panel('Create an integration key', body(create), { icon: 'plus' })}</aside></div>`
}
