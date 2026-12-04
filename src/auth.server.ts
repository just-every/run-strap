import { createOwnerMailProofHandler } from '@runeditrun/rer/modules/operator-auth'
import { authMfaResponse } from './strap/security/auth-gate'
import { rejectedResponse } from './base/rejected-response'
import { createDependencies } from './modules/dependencies/index.mjs'
import { createIdpOwnerClaimHandler, createOwnerClaimHandler } from './modules/owner-claim/index.mjs'
import { firstRunResponse } from './base/setup'
import { fontHead } from './base/font-head'
import { fontDocumentResponse } from './base/font-response'
import { themeFrame } from './base/theme-frame'
import { createOperatorAuth, defaultRolePolicy, createAuthHandler, createSignInHandler, type AuthConfig } from './modules/operator-auth/index.mjs'
import { operatorMail } from './mail.server.mjs'
import { branding, themePath } from './strap/brand'

// The edition's declared theme (public/rer-theme.css), as Base frames link it.
const theme = { href: themePath, productName: branding.name, accentColor: branding.primaryColor }

export interface Bindings {
 STRIPE_TAX_TEST_KEY?: string
 STRIPE_BILLING_TEST_KEY?: string
 STRIPE_BILLING_WEBHOOK_SECRET?: string
 TWILIO_AUTH_TOKEN?: string
 TWILIO_PHONE_NUMBER?: string
 DB: D1Database
 /** Built browser files; hosted deploys run the Worker first (staticAssetResponse). */
 ASSETS?: Fetcher
 RER_DEPLOY_SOURCE?: string
 RER_DEPLOY_FINGERPRINT?: string
 RER_DEPLOY_VERSION?: string
 RER_VERSION?: { id: string }
 IDENTITY_PROVIDER?: string
 AUTH_ORIGIN: string
 AUTH_LOCAL?: string
 RER_DEV_ORIGIN?: string
 /** Local runtimes only: the checkout's key gate and dev identity switch. Deploy refuses both. */
 RER_MODELS_SERVICE?: string
 RER_MODELS_KEY?: string
 RER_DEMO?: string
 RER_BUSINESS_TRUST?: string
 RER_OWNER_CLAIM_ISSUER?: string
 RER_OWNER_CLAIM_INSTALLATION_ID?: string
 RER_OWNER_CLAIM_PUBLIC_KEYS?: string
 RER_DEV_KEY?: string
 RER_DEV_IDENTITY?: string
 RER_INSTALLATION_ID?: string
 RER_MANAGEMENT_ORIGIN?: string
 OWNER_EMAIL: string
 SESSION_SECRET: string
 SETUP_TOKEN?: string
 /** Seals authenticator-app secrets (SEC-004); never the session secret. */
 MFA_KEY?: string
 MAIL_PROVIDER?: 'none' | 'development' | 'rer' | 'resend' | 'sendgrid' | 'cloudflare'
 MAIL_FROM?: string
 MAIL_API_KEY?: string
 MAIL_RELAY_URL?: string
 MAIL_ACCOUNT_ID?: string
}

export const runtimeBindings = (env: Bindings): Bindings => env.RER_DEV_ORIGIN && env.AUTH_LOCAL === 'true' ? { ...env, AUTH_ORIGIN: env.RER_DEV_ORIGIN } : env
export const authConfig = (env: Bindings): AuthConfig => ({ dependencies: true, origin: env.AUTH_ORIGIN, local: env.AUTH_LOCAL === 'true', OWNER_EMAIL: env.OWNER_EMAIL, SESSION_SECRET: env.SESSION_SECRET, SETUP_TOKEN: env.SETUP_TOKEN, MAIL_FROM: env.MAIL_FROM, branding: { productName: branding.name, accentColor: branding.primaryColor, signInPath: '/signin', theme: theme.href } })
export function operatorAuth(env: Bindings) {
 return createOperatorAuth({ db: env.DB, config: authConfig(env), mailSender: operatorMail(env), rolePolicy: async input => {
   if (defaultRolePolicy(input)) return true;
   if (input.actor.status !== 'active' || input.action !== 'operators:invite' || input.role !== 'member') return false;
   // authMfaResponse unconditionally refuses every generic management route for front desk.
   // The product service checks MFA, exact member scope and explicit request provenance before invite().
   // Base confirmation also uses this live grant check; revocation invalidates the issuer's version.
   return !!await env.DB.prepare("SELECT 1 FROM st_people p JOIN st_records r ON r.id='staff-access:'||p.id WHERE lower(p.email)=lower(?) AND p.active=1 AND p.erased_at IS NULL AND json_extract(r.data,'$.enabled')=1 AND json_extract(r.data,'$.rights.member-record.enabled')=1").bind(input.actor.email).first();
 }, clientIp: request => request.headers.get('CF-Connecting-IP') ?? '' })
}

const ownerMailProof = createOwnerMailProofHandler((env: Bindings) => ({
 db: env.DB, config: authConfig(env), mailSender: operatorMail(env), mailProofDeployment: env,
}))

const privateHeaders = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow' }
const escape = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
async function html(body: string) {
 const frame = await themeFrame(theme)
 return new Response(`<!doctype html><html lang="en"${frame.htmlClass}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(branding.name)}</title>${fontHead}${frame.head}</head><body><main>${frame.brand}${body}</main></body></html>`, { headers: { ...privateHeaders, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; ${frame.policy}` } })
}

async function handleAuthResponse(request: Request, original: Bindings): Promise<Response | null> {
 const env = runtimeBindings(original), url = new URL(request.url)
 const proof = await ownerMailProof(request, env)
 if (proof) return proof
 const hold = await authMfaResponse(request, env)
 if (hold) return hold
 if (url.pathname.startsWith('/.well-known/rer-') || url.pathname.startsWith('/auth/dependencies/')) {
  const linked = await createDependencies({ db: env.DB, origin: env.AUTH_ORIGIN, name: branding.name, provider: env.IDENTITY_PROVIDER, local: env.AUTH_LOCAL === 'true', auth: operatorAuth(env), claimOwner: token => createIdpOwnerClaimHandler({db:env.DB,authConfig:authConfig(env),clientIp:()=>request.headers.get('CF-Connecting-IP')??''})(new Request(env.AUTH_ORIGIN+'/auth/owner-claim',{method:'POST',headers:{Host:new URL(env.AUTH_ORIGIN).host,Origin:env.AUTH_ORIGIN,'Content-Type':'application/json'},body:JSON.stringify({token})})) }).handle(request)
  if (linked) return linked
 }
 if (url.pathname === '/auth/owner-claim') {
  const config = { db: env.DB, authConfig: authConfig(env), clientIp: (req: Request) => req.headers.get('CF-Connecting-IP') ?? '' }
  return env.RER_OWNER_CLAIM_PUBLIC_KEYS
   ? createOwnerClaimHandler({ ...config, issuer: env.RER_OWNER_CLAIM_ISSUER!, installationId: env.RER_OWNER_CLAIM_INSTALLATION_ID!, appOrigin: env.AUTH_ORIGIN, expectedEmail: env.OWNER_EMAIL, publicKeys: JSON.parse(env.RER_OWNER_CLAIM_PUBLIC_KEYS) })(request)
   : createIdpOwnerClaimHandler(config)(request)
 }
 // The shared server-rendered sign-in page: plain forms that work before any script.
 if (url.pathname === '/signin') {
  const page = await createSignInHandler(operatorAuth(env), {
   defaultReturnTo: '/setup',
  })(request)
  if (page) return fontDocumentResponse(page)
 }
 if (url.pathname.startsWith('/auth/')) return fontDocumentResponse(await createAuthHandler(operatorAuth(env))(request))
 if (url.pathname === '/setup' || url.pathname === '/app' || url.pathname.startsWith('/app/')) {
  const setup = await firstRunResponse(request, env, operatorAuth(env), { theme })
  if (setup) return setup
 }
 return null
}

export async function authResponse(request: Request, original: Bindings): Promise<Response | null> {
 const response = await handleAuthResponse(request, original)
 return response ? rejectedResponse(request, response) : null
}
