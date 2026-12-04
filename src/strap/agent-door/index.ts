import surface from '../../../agent-surface.json'
import { operatorAuth, runtimeBindings, type Bindings } from '../../auth.server.ts'
import { createAgentDoor, operatorAuthPeople, type AgentDoorOptions, type Capability, type Trust } from '../../modules/agent-door/index.ts'
import { createBusinessSettings } from '../../modules/business-settings/index.ts'
import { activeAgentKey, activeAgentKeyById, agentBearer } from '../credentials.ts'
import { cleared } from '../security/gate.ts'
import { branding } from '../brand.ts'
import { studioTools } from './tools.ts'

function trust(env: Bindings): Trust | null {
  const { RER_OWNER_CLAIM_ISSUER: issuer, RER_OWNER_CLAIM_INSTALLATION_ID: installationId, RER_OWNER_CLAIM_PUBLIC_KEYS: keys } = env
  if (!issuer && !installationId && !keys) return null
  if (!issuer || !installationId || !keys) throw new Error('Incomplete agent door trust configuration')
  return { issuer, installationId, appOrigin: env.AUTH_ORIGIN, publicKeys: JSON.parse(keys) }
}

const scope = 'studio:read'

export async function agentResponse(request: Request, original: Bindings): Promise<Response | null> {
  const path = new URL(request.url).pathname
  const env = runtimeBindings(original)
  if (path === '/api/rer/business-settings') {
    return createBusinessSettings({
      db: env.DB, trust: env.RER_BUSINESS_TRUST,
      business: { settings: 1, values: ['display_name'] },
    }).handle(request)
  }
  if (!['/mcp', '/agents', '/api/rer/agent-policy', '/api/rer/agent-decisions', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'].includes(path)
    && !path.startsWith('/agents/api/') && !/^\/agents\/approvals\/[^/]+$/.test(path)) return null

  const people = operatorAuthPeople({
    db: env.DB,
    async session(request) {
      const session = await operatorAuth(env).getSession(request)
      if (session?.operator.role !== 'owner') return null
      const { id, email } = session.operator
      const owner = { id, email, role: 'owner' as const, isOwner: true, sessionId: session.id }
      return await cleared(env, owner) ? session : null
    },
  })
  return createAgentDoor({
    seed: surface.seed, name: branding.name, specialist: surface.specialist, origin: env.AUTH_ORIGIN, db: env.DB,
    trust: trust(env), people, tools: studioTools, capabilities: surface.capabilities as Capability[],
    notTools: surface.notTools as AgentDoorOptions['notTools'],
    async localCredentials(request) {
      const token = agentBearer(request)
      if (!token) return null
      const key = await activeAgentKey(env, token)
      if (key?.scope !== 'studio') return null
      return { sponsor: { id: key.owner_id }, agent: { id: key.id, name: key.label }, scopes: [scope], clientId: 'strap-key:' + key.id }
    },
    async currentScopes(who) {
      if (who.source !== 'local') return who.scopes
      const key = await activeAgentKeyById(env, who.agent.id, who.person.id)
      return key?.scope === 'studio' ? [scope] : []
    },
  }).handle(request)
}
