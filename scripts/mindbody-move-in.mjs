#!/usr/bin/env node
import { readFile, stat } from 'node:fs/promises'
import { parseArgs } from 'node:util'

try {
  const {values} = parseArgs({options:{
    origin:{type:'string'}, capture:{type:'string'}, 'session-file':{type:'string'}, 'apply-fingerprint':{type:'string'},
  }})
  if (!values.origin || !values.capture || !values['session-file']) {
    throw new Error('Usage: node scripts/mindbody-move-in.mjs --origin ORIGIN --capture FILE --session-file FILE [--apply-fingerprint FINGERPRINT]')
  }
  const origin = new URL(values.origin)
  if (origin.origin !== values.origin || !['http:', 'https:'].includes(origin.protocol)) throw new Error('Provide the exact Strap origin')
  const mode = values['apply-fingerprint'] === undefined ? 'preview' : 'apply'
  const {mode:sessionMode} = await stat(values['session-file'])
  if (sessionMode & 0o077) throw new Error('The session file must be private (chmod 600)')
  const cookie = (await readFile(values['session-file'], 'utf8')).trim()
  if (!cookie || /[\r\n]/.test(cookie)) throw new Error('Expected the native owner Cookie header in the session file')
  const capture = JSON.parse(await readFile(values.capture, 'utf8'))
  const start = performance.now()
  const response = await fetch(new URL('/api/strap/command', origin), {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(45_000),
    headers:{origin:origin.origin, cookie, 'content-type':'application/json'},
    body:JSON.stringify({name:`import.mindbody.${mode}`, input:{capture, fingerprint:values['apply-fingerprint']}}),
  })
  const result = await response.json()
  if (!response.ok) {
    throw new Error(`Strap rejected Mindbody ${mode} (HTTP ${response.status}): ${result.error ?? 'request failed'}`)
  }
  process.stdout.write(JSON.stringify({...result, elapsedMs:Math.round(performance.now() - start)}, null, 2) + '\n')
} catch (error) {
  // Parsing exceptions can include private source text.
  console.error(error instanceof SyntaxError ? 'Invalid JSON in the capture file or response' : error.message)
  process.exitCode = 1
}
