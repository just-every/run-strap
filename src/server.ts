import { agentResponse } from './strap/agent-door/index.ts'
import { withDemo } from '@runeditrun/rer/modules/demo'
import { seedDemo } from './demo'
import { rejectedResponse } from './base/rejected-response'
import start from '@tanstack/react-start/server-entry'
import { Hono } from 'hono'
import { dispatch } from './base/dispatch'
import { staticAssetResponse } from './base/static-assets'
import { deploymentHealth } from './base/deployment-health'
import { lobbyResponse } from './base/lobby'
import { setupStateResponse } from './base/setup-state'
import { authResponse, runtimeBindings, type Bindings } from './auth.server'
import { installedIdentity } from './identity'
import { strapResponse, strapScheduled } from './strap/http'
import { withFirstRun } from '@runeditrun/rer/modules/first-run'
import { applyFirstRun, type FirstRunContent } from './strap/first-run/apply'
import firstRun from './first-run.json'
import { installationTheme } from './strap/brand'

const api = new Hono<{ Bindings: Bindings }>()
api.get('/health', (context) => context.json({ status: 'ok', ...deploymentHealth(context.env) }))

// Start documents keep their own cache policy and add no-transform, so no proxy
// rewrites the HTML React hydrates (Cloudflare's email address obfuscation
// honours it; src/base/hydration/README.md).
function noTransform(response: Response): Response {
  const headers = new Headers(response.headers), policy = headers.get('cache-control')
  headers.set('cache-control', policy ? `${policy}, no-transform` : 'no-transform')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

// Setup writes the first timetable before the Worker is built.
export default withDemo<Bindings, ExportedHandler<Bindings>>(withFirstRun<Bindings, ExportedHandler<Bindings>>({
  async fetch(request, env, execution) {
    const theme = installationTheme(request)
    if (theme) return theme
    const asset = await staticAssetResponse(request, env)
    if (asset) return asset
    const agent = await agentResponse(request, env)
    if (agent) return agent
    const auth = await authResponse(request, env)
    if (auth) return auth
    const app = await strapResponse(request, env)
    if (app) return app
    // The installed variant: the Lobby at / and the public claim state it reads.
    // Local dev serves the saved origin's data at its own port (RER_DEV_ORIGIN).
    const state = await setupStateResponse(request, runtimeBindings(env))
    if (state) return state
    const lobby = await lobbyResponse(request, runtimeBindings(env), installedIdentity)
    if (lobby) return lobby
    return rejectedResponse(request, await dispatch(request, () => api.fetch(request, env, execution), async () => noTransform(await start.fetch(request))))
  },
  // Every minute: MSG-004 waitlist offers expire on time and the seat moves on.
  async scheduled(_controller, env) {
    await strapScheduled(env)
  },
} satisfies ExportedHandler<Bindings>, { content: (firstRun as { content?: FirstRunContent }).content, apply: (env, content) => applyFirstRun(runtimeBindings(env), content) }), { seed: seedDemo })
