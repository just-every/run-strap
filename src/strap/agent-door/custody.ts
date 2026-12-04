import { checkAgentArtifacts, type AgentArtifactMap } from '../../modules/agent-door/index.ts'

// The native erasure subject is a studio member. The two read tools accept no
// arguments and project studio identity and classes published without a
// private participant. Native owner and agent identities are separate.
const custody: AgentArtifactMap = { artifacts: [
  { table: 'agent_door_state', columns: ['id', 'envelope', 'local_document', 'local_revision', 'local_paused', 'decision_lock', 'decision_until'], unrelated: 'Installation policy and admission leases refer to Business or owner principals.' },
  { table: 'agent_door_agents', columns: ['id', 'name', 'specialist', 'sponsor', 'sponsor_name', 'revoked', 'window', 'requests', 'tombstone'], unrelated: 'Agents and their native owner sponsors.' },
  { table: 'agent_door_audit', columns: ['sequence', 'id', 'at', 'agent', 'classes', 'row', 'evidence'], unrelated: 'Tool names, classes, owner sponsorship and decision evidence from empty argument objects.' },
  { table: 'agent_door_calls', columns: ['agent', 'key', 'digest', 'decision_id', 'created_at', 'state', 'outcome', 'expires_at'], unrelated: 'Decision and replay state for studio-level calls.' },
  { table: 'agent_door_approvals', columns: ['id', 'state', 'saved', 'approvals', 'result', 'version'], unrelated: 'Owner decisions on studio-level reads without member targets.' },
  { table: 'agent_door_reviews', columns: ['id', 'state', 'saved', 'marked_by', 'marked_at'], unrelated: 'Owner review of studio-level calls.' },
  { table: 'agent_door_events', columns: ['sequence', 'id', 'uri', 'event'], unrelated: 'Door policy and decision events without native member subjects.' },
  { table: 'agent_door_usage', columns: ['decision_id', 'at', 'seed', 'specialist', 'agent', 'classes'], unrelated: 'Usage counts grouped by agent and class.' },
  { table: 'agent_door_relay', columns: ['sequence', 'decision_id', 'business'], unrelated: 'Decision identifiers and the installation Business identifier.' },
  { table: 'agent_door_retired_refs', columns: ['digest', 'marker'], unrelated: 'Value-free retirement markers.' },
  { table: 'agent_door_replay_aliases', columns: ['agent', 'alias', 'call_id', 'tombstone'], unrelated: 'Value-free aliases for previously erased decisions.' },
] }

export const verifyMemberAgentCustody = (db: D1Database) => checkAgentArtifacts(db, custody)
