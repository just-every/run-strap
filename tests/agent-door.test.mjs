import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { run } from './harness.mjs'

const surface = JSON.parse(readFileSync(new URL('../agent-surface.json', import.meta.url), 'utf8'))
const errorCode = response => response.value.result._meta['com.runeditrun/error'].code

test('MCP challenges an unauthenticated caller, lists the declared tools, and honors owner grants, pause and revocation', () => run(async h => {
  const rpc = (method, params, token, cookie) => h.send('/mcp', { jsonrpc: '2.0', id: 1, method, params }, cookie, {
    accept: 'application/json',
    ...(token ? { authorization: 'Bearer ' + token } : {}),
  })
  await h.confirmSetup(h.owner)
  const unauthorized = await rpc('tools/list')
  assert.equal(unauthorized.status, 401)
  assert.equal(unauthorized.headers.get('www-authenticate'), `Bearer resource_metadata="${h.origin}/.well-known/oauth-protected-resource/mcp"`)
  assert.equal((await rpc('tools/list', {}, undefined, h.owner)).status, 401)
  assert.equal((await h.send('/.well-known/oauth-protected-resource/mcp')).value.resource, h.origin + '/mcp')

  const replies = await h.cmd('agent.create', { label: 'Replies only', scope: 'member-replies' }, h.owner)
  assert.equal((await rpc('tools/list', {}, replies.token)).status, 401)

  const key = await h.cmd('agent.create', { label: 'Studio coordinator' }, h.owner)
  const listed = await rpc('tools/list', {}, key.token)
  assert.equal(listed.status, 200)
  assert.deepEqual(listed.value.result.tools.map(tool => tool.name).sort(), surface.tools.map(tool => tool.name).sort())

  const call = name => rpc('tools/call', { name, arguments: {} }, key.token)
  const snapshot = await call('strap.workspace.snapshot')
  assert.equal(typeof snapshot.value.result.structuredContent.name, 'string')
  assert.equal(snapshot.value.result.structuredContent.timeZone, 'America/Los_Angeles')
  const timetable = (await call('strap.classes.list')).value.result.structuredContent
  assert.equal(timetable.published, true)
  assert.ok(timetable.classes.some(entry => entry.title === 'Dock yoga'))
  assert.deepEqual(Object.keys(timetable.classes[0]), ['title', 'start', 'end', 'timeZone', 'available'])

  assert.equal((await h.send('/agents/api/pause', { paused: true }, '', { authorization: 'Bearer ' + key.token })).status, 403)
  assert.equal((await h.send('/agents/api/pause', { paused: true }, h.owner, { origin: 'https://elsewhere.example' })).status, 403)
  assert.equal((await h.send('/agents/api/pause', { paused: true }, h.owner)).status, 200)
  assert.equal(errorCode(await call('strap.workspace.snapshot')), 'agents_paused')
  assert.equal((await h.send('/agents/api/pause', { paused: false }, h.owner)).status, 200)

  await h.cmd('agent.revoke', { id: key.id }, h.owner)
  assert.equal((await rpc('tools/list', {}, key.token)).status, 401)
}, { entry: 'tests/first-run-worker.ts', mailEdge: true }))
