# Strap: agent instructions

Strap is a Run Edit Run seed at just-every/run-strap with the run site run-strap.com.
Run commands from the seed root. Use the exact `@runeditrun/rer` version in
`package.json` for package-mode seeds. For example, run
`npx -y --cache .rer-home/npm @runeditrun/rer@PIN dev` with the recorded pin.

## Launch for review

Run `rer dev` for a local look. It sets up a fresh checkout on its own.
Share the ready address and keep `RER_OPEN`, a sign-in credential, private to
the owner. Stop with `rer dev --stop` before building or verifying.

## Set up for a company

Run `rer install`, then `rer setup --answers PATH --non-interactive` with
a private mode-0600 JSON file keyed by `rer-setup.json`. Use the company's
approved details and owner mailbox. Keep answers, credentials and sign-in
links out of Git and logs. Use `rer dev` to check setup and sign-in locally.
Follow [bring-it-up](https://github.com/runeditrun/agent-harness/blob/main/skills/bring-it-up/SKILL.md)
for handover and owner approvals.

## Change, deploy and prove

Read `CONTRACT.md` and the seed notes below. Change the UI, rules, schema or
infrastructure to meet the company’s requirements. Run typecheck, the affected
journeys and `rer build`. Use the owner-approved account and settings for
`rer deploy`. After an authorized deployment, run `rer smoke` against that
environment and check the declared job and its cleanup. Use synthetic records
and local mail sinks during development. The owner handles provider sign-in
and payments.

## Take an update

Follow [take-update](https://github.com/runeditrun/agent-harness/blob/main/skills/take-update/SKILL.md)
to merge the release tag and rehearse schema changes on restored data.
For a rer pin move, run `node /path/to/base/foundation/pin-move.mjs --to VERSION`
from the seed root. Review the reported migrations and run the door tests.
Regenerate the edition source lock after the last source or documentation change.

## Agent door and data

Keep the shared [agent door](https://github.com/runeditrun/base/blob/main/modules/agent-door/ADOPTING.md)
and its declared conformance journey current with the rer pin. Enforce live
authority, scoped grants and consent at the server. Require native human
approval when the door declares it. Preserve audit and erasure guarantees.

Keep applied migrations byte-for-byte and put schema changes in new numbered
files. Back up before destructive work and rehearse restore in an empty
destination. Use the product’s signed-in move-in flow to review and reconcile
incoming records. Keep exports private and follow
[backup-and-restore](https://github.com/runeditrun/agent-harness/blob/main/skills/backup-and-restore/SKILL.md).
List new Markdown in `docs/site.json` as a page or GitHub-only file.

<!-- The sections above are Base's, regenerated from Base's foundation/template/AGENTS.md. Everything below is this seed's own and is kept as it is. -->

## Strap agent instructions

Read [the product contract](CONTRACT.md) and [acceptance](ACCEPTANCE.md). Follow
[the company setup example](README.md#publish-it-from-what-you-already-know)
for the `company` answers that seed the studio name, class types, instructors
and timetable. Existing studio settings, classes and drafts take precedence.

Use [Adapt Strap](docs/ADAPT-STRAP.md) for branding and inquiries, or
[Adapting Strap](docs/ADAPTING.md) for schedule terms and categories. Keep
example company profiles under `examples/`. Keep the seed, project, Worker,
D1 and package identities stable on an update.

Product routes live in `src/strap/http.ts` and services in `src/strap/domain`.
Every handler checks native authority. Agent keys prepare drafts through the
native API. A human owner approves the exact draft. The [MCP door](docs/agents.md)
reads studio identity and the public timetable. Migrations in `migrations/core`
are append-only. Keep credentials, sessions, outboxes and private exports out
of source and portable backups.

Run `pnpm run test:strap` and `pnpm run test:archive` for touched flows,
`pnpm run typecheck` for source and `CI=true rer verify` for the full local
plan. The outer CI setting enables nested archive transfers. Keep the tests
under the cap in `test-budget.json`. Regenerate the agent guide with
`node scripts/agent-docs.mjs write` after editing `agent-surface.json`.

Refresh the source lock with `node scripts/edition-authoring/cli.mjs lock` and
check it with the same CLI's `check` verb. Before a public push, use Gitleaks
8.30.1 and run the pinned rer package's `node_modules/@runeditrun/rer/scripts/publish-check.mjs` on a clean
detached worktree, with the public main ref as the base. Require a complete scan
with zero findings and no exclusions.

Lander-Regenerate: `node scripts/contract-docs.mjs write`, then `node scripts/contract-docs.mjs check`.
