import assert from 'node:assert/strict'
import { totp } from './mfa-helpers.mjs'

// Drive the hosted verifier's disposable owner through the production auth,
// captured email step-up and native second factor.
export default async function initializeOwner({ request, origin, claim, displayName, mail }) {
  const post = (path, body, cookie = '', type = 'application/json') => request(origin + path, {
    method: 'POST', redirect: 'manual', headers: { Origin: origin, Cookie: cookie, 'Content-Type': type },
    body: type === 'application/json' ? JSON.stringify(body) : body,
  })
  const bootstrap = await post(claim.path, { token: claim.token, displayName, returnTo: '/setup' })
  assert.equal(bootstrap.status, 303, 'native owner bootstrap')
  const cookie = bootstrap.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
  const setup = await post('/setup', 'confirm=yes', cookie, 'application/x-www-form-urlencoded')
  assert.equal(setup.status, 303, 'native first-run confirmation')
  await setup.body?.cancel()

  const stepUp = await post('/auth/step-up', { action: 'credentials:mint', returnTo: '/app/security' }, cookie)
  assert.equal(stepUp.status, 202, 'native step-up mail request')
  await stepUp.body?.cancel()
  const link = mail.read({ limit: 1 }).at(-1)?.text.match(/https?:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)?.[0]
  assert.ok(link, 'step-up link captured by the verifier')
  const proof = await post('/auth/confirm', { token: new URL(link).searchParams.get('token') }, cookie)
  assert.equal(proof.status, 303, 'native step-up confirmation')
  await proof.body?.cancel()

  const command = (name, input) => post('/api/strap/command', { name, input }, cookie)
  const started = await command('mfa.totp.start', { label: 'Verification authenticator' })
  assert.equal(started.status, 200, 'native second-factor enrollment')
  const enrollment = await started.json()
  const { factor, secret } = enrollment.result ?? enrollment
  const verified = await command('mfa.totp.confirm', { factor, code: totp(secret) })
  assert.equal(verified.status, 200, 'native second-factor verification')
  await verified.body?.cancel()
  return bootstrap
}
