// Domain records, original imports and their journals travel together. Credentials
// (agent keys, kiosk device tokens, API-002 integration keys with their secrets, logs and
// rate counts) do not: a restored studio re-pairs its kiosks and recreates its integrations.
// Second factors (SEC-004: sealed authenticator secrets, passkey keys, recovery-code hashes, session checks)
// are credentials too: a restored studio sends every person back to enrollment.
// Payout and card balance observations live in st_records as inert history;
// st_payment_connections stays excluded, including refresh replay authority.
export default {
  product: 'studio/strap',
  includeTables: ['oa_operators', 'oa_bootstrap', 'oa_invitation_cancellations'],
  excludeTables: ['rer_first_run', 'bs_settings', 'bs_team', 'bs_logo', 'bs_overrides', 'bs_audit', 'bs_assert',
    'agent_door_state', 'agent_door_agents', 'agent_door_calls', 'agent_door_approvals',
    'agent_door_reviews', 'agent_door_events', 'agent_door_usage', 'agent_door_replay_aliases', 'agent_door_relay', 'st_widget_signup_requests', 'st_widget_connections', 'st_widget_selections', 'st_automation_reviews', 'st_automation_connections', 'st_payment_control', 'st_evidence_copy_mail', 'st_evidence_copies', 'st_payment_connections', 'st_tax_connections', 'st_sms_connections', 'st_disclosure_connections', 'st_intake_tablets', 'st_contract_connections', 'st_agent_keys', 'st_kiosks', 'st_waiver_launch_dispatches', 'st_integrations', 'st_integration_secrets', 'st_integration_requests', 'st_integration_rate', 'st_mfa_factors', 'st_mfa_recovery', 'st_mfa_sessions', 'st_mfa_challenges'],
  // A restored studio obtains new agent grants and Business pairing. The
  // consent-linked relay and pending decisions belong to the source installation.
  // Audit history and value-free retirement digests can travel with studio data.
  replaceableTables: ['st_meta'],
  requiredConfiguration: ['OWNER_EMAIL', 'SESSION_SECRET', 'SETUP_TOKEN', 'AUTH_ORIGIN', 'MAIL_PROVIDER', 'MAIL_FROM'],
}
