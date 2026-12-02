// The first-run hook: the company's first content, applied once per database
// before the Worker serves. Strap's copy of rer's modules/first-run (same table,
// same digest, same contract) until the pinned rer ships it; then server.ts
// imports withFirstRun from '@runeditrun/rer/modules/first-run' and this file goes.
// A demo (RER_DEMO=1) seeds its own studio and never applies first content. An
// error is not swallowed: that request fails and the next one tries again, so a
// broken content file shows at setup's own first start, not later.
const table = 'CREATE TABLE IF NOT EXISTS rer_first_run (hash TEXT PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL)'

async function digest(text: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

type Env = { DB: D1Database; RER_DEMO?: string }
export function withFirstRun<E extends Env, H extends ExportedHandler<E>>(worker: H, { content, apply }: { content: unknown; apply: (env: E, content: any) => Promise<void> }): H {
  if (!content || typeof content !== 'object') return worker
  let applied = false, running: Promise<void> | undefined
  async function once(env: E) {
    if (applied || env.RER_DEMO === '1') return
    const hash = await digest(JSON.stringify(content))
    await env.DB.prepare(table).run()
    if (!await env.DB.prepare('SELECT 1 FROM rer_first_run WHERE hash = ?').bind(hash).first()) {
      await apply(env, content)
      await env.DB.prepare('INSERT OR IGNORE INTO rer_first_run(hash, applied_at) VALUES (?, ?)').bind(hash, new Date().toISOString()).run()
    }
    applied = true
  }
  const ready = (env: E) => running ??= once(env).finally(() => { running = undefined })
  return {
    ...worker,
    async fetch(request, env, execution) { await ready(env); return worker.fetch!(request, env, execution) },
    ...(worker.scheduled ? { async scheduled(controller: ScheduledController, env: E, execution: ExecutionContext) { await ready(env); return worker.scheduled!(controller, env, execution) } } : {}),
  } as H
}
