# Strap

<img src="public/brand/mark.svg" alt="" width="64" height="64">

Classes, class packs and member balances for a US yoga, Pilates or boutique fitness studio, priced in US dollars. You own the records and run the app in your Cloudflare account. Payments stay with your existing processor. MIT licensed. [First release](ACCEPTANCE.md); the [product contract](CONTRACT.md) is the full studio system it is growing into.

The owner guides start at [Getting started](docs/getting-started.md); the run site serves them at `/docs`.

## Run

Strap's run site is live at https://run-strap.com. To run it locally, install Git, then follow the same two steps as https://run-strap.com/run. Node is not required.

1. Install the launcher:

   ```sh
   curl -fsSL https://runeditrun.com/install.sh | sh
   ```

   Before step 2, make the installed command available in this terminal:

   ```sh
   export PATH="$HOME/.local/bin:$PATH"
   rer cli path
   ```

   Run the shell startup line that `rer cli path` prints so `rer` is also available in new terminals. The installer does not change your shell startup file.

2. Clone and start Strap:

   ```sh
   rer dev just-every/run-strap
   ```

From an existing checkout, including a branch you are adapting, run `rer dev` from its root. To start a fresh clone again later, run `cd run-strap && rer dev`.

If you already cloned the repository (for example, to work on a branch), run `rer dev` from that checkout. The repository shorthand above is for a new checkout.

For people who already have Node 22 or later, this is an alternative:

```sh
npx -y @runeditrun/rer dev just-every/run-strap
```

RER installs the pinned dependencies and Node 22.20.0, builds the app, migrates local D1 and prepares a local owner (`owner@run-strap.test` in a checkout named `run-strap`). First launch can take several minutes. Open the private `RER_OPEN` link printed in the terminal. If **Finish setup** appears, tick **I confirm this owner account is ready to use** and submit the form. Keep the link private. `RER_READY` is the ordinary app address. A repeated `rer dev` resumes or reuses the running app. See [Local launch recovery](RUN-LOCALLY.md#local-launch-recovery) if a runtime download fails or the launcher exits before printing `RER_READY`.

If automatic pnpm or Node acquisition fails in a managed shell, follow the [pinned toolchain fallback](RUN-LOCALLY.md#pinned-toolchain-fallback) and retry from the same checkout.

For your own owner email, run `rer install just-every/run-strap`, then from the checkout `rer setup --owner-email you@example.com` and `rer dev`. Local development sends no external email. In a non-interactive shell, the server normally stays in the background after the command returns. Use `rer dev --stop` to stop it, or Ctrl-C for a foreground launch. If a saved port is occupied, run `rer dev --port 8899` with an available port. Never expose local development publicly.

## Adapt Strap

Follow [Adapt Strap](docs/ADAPT-STRAP.md) to set the business name and colors, change the customer home copy, and configure inquiry routing and follow-up. The [Fernleaf Field Services example](examples/fernleaf-field-services/README.md) works through the flow in its own checkout.

For a build-time profile that changes schedule terminology and categories, follow [Adapting Strap](docs/ADAPTING.md) and run the [Juniper Legal workshop example](examples/juniper-legal/README.md).

## Connect an agent

The MCP door reads the studio identity and published timetable with an owner-authorized credential. See the [agent guide](docs/agents.md) for scopes and policy controls.

## Run your first week

### Publish it from what you already know

A fresh Strap can publish its first timetable before anyone signs in, so visitors can see and pick classes on day one. Put what you know about the studio in a JSON file, as its `company` object:

```json
{ "OWNER_EMAIL": "owner@lakeside.example", "company": {
  "name": "Lakeside Dock Studio", "timeZone": "America/Los_Angeles", "email": "hello@lakeside.example", "website": "https://lakeside.example",
  "offers": [{ "name": "Dock yoga", "minutes": 60, "capacity": 12, "description": "An all-levels flow on the dock. Mats provided." }],
  "people": [{ "name": "Ana Cruz", "email": "ana@lakeside.example", "bio": "Ana teaches every morning class." }],
  "timetable": [{ "day": "mon", "time": "07:30", "offer": "Dock yoga", "instructor": "Ana Cruz" }]
} }
```

Run `rer setup --answers FILE`, then `rer dev`. Keep the answers file private, inside the checkout. Setup saves the studio branding and writes the initial timetable to `src/first-run.json`. The app publishes two weeks beginning tomorrow on the studio's clock. Set `company.weeks` to a whole number from 1 to 8 to change that range.

Setup reports the defaults it used. With no timetable, Strap starts with 9:00 a.m. on Monday, Wednesday and Friday. A slot with no named offer or instructor uses the first one supplied. The installer can also supply a 60-minute Studio class with 12 spots and a Studio team instructor when those lists are omitted. Use `timetable` for class times. The shared `hours` field describes business hours and does not set class times.

Visitors can open `/` or `/classes` before the owner signs in. They see the dates, descriptions and instructor names, and can select a class to sign in with a pack or request an invitation. Signed-in staff see the published classes in **Classes**. The owner reviews invitations in **Studio → Public schedule settings**. The first-run publication keeps its installer audit, and existing studio settings, timetable drafts, classes and public schedule settings take precedence.

### Run it in the app

1. Open **People**. Add an instructor with role `instructor` and members with role `member`; activate them, then **Invite to sign in**. Invites establish native sessions, and only the owner grants access. To use a second local browser profile, open the terminal's private `RER_OPEN` link there first, then sign out. In the second profile, open `/signin` and choose the invited person’s one-click sign-in. Local owner access uses the private launch link; local member access uses these invitations. Hosted email sign-in uses the configured mail sender.
2. Open **Studio** (the location under the logo) and save the studio's location and time zone. Open **Packs and payments**. Prepare a pack for a member with its credits, price in dollars and how long it is good for, review it, then approve. The approved amount becomes owed; no card is charged. Record payments only after receiving them through your processor, with a unique receipt reference. Credits and money balances are separate.
3. Open **Classes**. Prepare a Monday-starting week, one row per class: name, room, day, start time on the studio's clock, minutes, spots and instructor. Review the exact draft, then publish it. To show classes to visitors, publish a public description for each in **Studio → Public schedule settings** and enable the public schedule: they appear on `/classes` and the home page, and on your own website through the embed code shown there. Times show in the studio's time zone, the US way ("Tue, Oct 20 · 6:00 am"). For a recurring timetable, open **Repeating timetable → Prepare repeating classes**, then choose its date range and repeat interval. Review and publish the exact occurrences before members can book; publication does not create an endless schedule. A published class cannot be silently edited.
4. Sign in as a member. Acknowledge the current waiver if the owner has published one, then book a class. A full class adds the member to its waitlist without spending a credit. Cancellation before start returns the booked credit once and promotes the first eligible waiting member with a valid credit. Members see their own balances and bookings. An assigned instructor opens **Today** and checks attendees in from the class roster.
5. An owner can prepare a balance reminder and review its exact wording and balance before approving the text export. Balance reminders remain reviewed text exports. Owners can configure class reminder email timing in **Studio**; member opt-out keeps in-app notices, and failed or unavailable email creates a private follow-up task. SMS and push reminders are not available. Strap does not collect payments. [Agent commands](docs/AGENT-COMMANDS.md) can prepare drafts, while native human owner sessions approve them.
6. **Import** accepts Mindbody Sales List `.xls`, WellnessLiving All Clients CSV, Vagaro Customer List `.xlsx` and the documented member CSV shape. Preview the file, review the member rows and apply. Imports start inactive with no credits or charges. The journal retains the original source and supports resume and conflict-preserving undo. [Member import guide](docs/MOVE-IN.md)
7. Open **Leads** and copy the inquiry link to your studio website. Front-desk staff with the member-record creation right can also record an inquiry in **Member records**. In **Leads**, review submissions grouped by email and approve them to link or create the member profile. The profile and reviewed lead show class interest, each source's permission to email about the inquiry, and any linked intro purchase. If the person needs to sign in, send their invitation from **People**.
8. Create a **Member replies** key in **Agent access**. Members can ask about credits or class times in **My profile → Studio conversation**. Review the cited draft or answer a staff request under **People → Member replies**.

Deactivate a person in **People** to revoke studio access immediately. Revoke preparation keys in **Agent access** and integration keys in **Integrations**. Waiver acknowledgement records receipt of the exact version; it is not a legal signature. The unused-identity erasure shortcut and verified owner privacy requests are documented in [People and access](docs/people.md). Supported used and imported member records can be redacted with explicit financial and document retention decisions. Unsupported related work is refused. Erasure blocks the same identity from being recreated or imported.

## Back up and restore

Stop the app, and keep exports private:

```sh
rer dev --stop
rer export --output exports/strap.rer
```

Restore into a fresh clone of the same revision before setup or entering data:

```sh
rer install just-every/run-strap
cd run-strap
rer import --input /private/path/strap.rer --yes
rer setup --owner-email original-owner@example.com
rer dev
```

The original owner/member identities, classes, packs, bookings, payments, approvals, waiver acknowledgements, import originals and journals travel. Sessions, sign-in links, agent keys, integration keys, provider credentials and the development outbox do not. Re-enter private configuration and sign in with the archived owner's email. Use **People** to invite restored members and staff to accept fresh access to their retained records. Damaged archives and populated destinations are refused. After erasure, restore the current post-erasure archive. An older archive plus a later `--journal` may be refused with `erasure_epoch`; the journal is an erasure fence, not a guarantee that older data can be recovered. `--input` accepts an absolute archive path, but this launcher requires `--journal` to name a file inside the destination checkout, such as `exports/LATER.rer`. See [Backup and restore](docs/backup-and-restore.md) for that limited path. Offline older backups cannot discover later erasure; protect and retire old copies. `rer reset --yes` destroys local data and settings; export first if needed.

## Deploy

No domain or provider account is needed locally. For hosting, use your own Cloudflare Workers and D1 account and verified mail sender. Resource identities in `wrangler.jsonc` and `deploy.json` stay stable. Provide `MAIL_FROM` as your verified sender address. Required private deployment inputs are `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `OWNER_EMAIL`, `SESSION_SECRET`, `SETUP_TOKEN`, `MFA_KEY` and `MAIL_API_KEY`; supply them through your secret manager. Assisted hosting can select Resend, SendGrid or Cloudflare Email Sending in rer-setup.json. Cloudflare also needs MAIL_ACCOUNT_ID. Managed hosting assigns MAIL_PROVIDER, MAIL_FROM and MAIL_RELAY_URL and provisions the private MAIL_API_KEY; the sender passes the assigned relay URL. Local development suppresses external delivery. Never put secrets in arguments or source. Commit intended configuration changes before deploying.

```sh
rer dev --stop
rer deploy --dry-run --owner-name "Your name"
rer deploy --owner-name "Your name"
```

Stop local development before deploying: it owns the local state while it runs. Dry run validates and builds, then reads the target secret bindings from Cloudflare. It requires `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`; without them it exits with a credentials error after the local build. Nothing is deployed by a dry run. Real deployment provisions resources, applies migrations, uploads secrets and checks health. It claims the configured owner and retires the setup token. Open the returned workers.dev origin and sign in by email. Its home page is the public class timetable once one is published (see [Run your first week](#run-your-first-week)). A custom domain is optional. `rer signin` provides owner recovery when mail is not working yet; then correct the sender/email configuration. This round verifies local runtime and dry-run behavior; real provider delivery and hosted acceptance remain unverified.

## Develop

The checkout pins its project RER version in [package.json](package.json). The launcher installed above selects that version for project commands. The committed Base foundation was `c7cb0613120074c5ffca63f610533802afbda6bd`. [Source adaptation](docs/SOURCES.md), [operations](RUN-LOCALLY.md), [agent guide](AGENTS.md).

```sh
pnpm run test:strap
pnpm run test:archive
pnpm run typecheck
CI=true rer verify
```

RER checks the original verify caller's CI setting before permitting the archive tests' nested `--no-queue` commands.

Integration tests use real workerd/D1, native invitations/sessions and public HTTP commands, plus the public archive CLI. Build/deploy never run tests. One sharded Verify workflow runs per push commit; the separate lane runs the stranger journey.

For a quick source check, run `SEED_VERIFY_SHARD=source pnpm run verify:app`. The full plan writes browser evidence under the ignored `logs/proof/` directory.

The mark is a sea-glass stability ball with a plum band (`public/brand/mark.svg`; `mark-dark.svg` for dark grounds; hand-tuned `favicon-16.svg` and `favicon-32.svg`). The run site's look (Playfair Display headings in plum, Figtree text, white and sea-glass grounds) has its tokens in `public/site/theme.css`. The app's tokens are in `public/rer-theme.css` (the faces and the theme tokens rer's reader takes) and `public/fonts/fonts.css` (the rest), Strap's shared app components in `public/brand/strap.css`, which also dresses Base's sign-in and setup frames, and the app layout in `src/strap/ui/style.ts`.

## Run site

`rer build --site` writes the static run site to `dist/site`: the homepage (`src/site/landing`), whose **Run Strap** opens `/run`, Base's Run page with the commands in `src/site/run.json`, and the docs rendered from `docs/*.md` in the order `docs/site.json` gives. An installed Strap serves its published timetable or Lobby at `/`. `rer dev` serves the run site too and prints its address as `RER_SITE`; open its `/run` page for the local install commands. `.github/workflows/run-site.yml` publishes it to the domain in `deploy-site.json` only when the repository variable `RUN_SITE_DEPLOY` is `true`.

## Stripe test plan payments

Configure `STRIPE_BILLING_TEST_KEY` as an installation secret and `STRIPE_BILLING_WEBHOOK_SECRET` as the signing secret for the Stripe endpoint at `/api/strap/billing/webhook`. Credentials never appear in the app or portable archives. In Studio settings, an owner with second-factor verification reviews the merchant ID from their own Stripe dashboard and its readiness. A changed credential requires another review of the same merchant. Disconnect keeps all history; restoring an archive requires a fresh review and never reauthorizes historical stored methods.

From Packs, the owner starts a one-time USD card payment for an approved, wholly unpaid plan. The payer enters their own card in Stripe-hosted checkout. Pending or uncertain outcomes are retained; another request never creates a second session. Reconcile with Stripe reads the canonical session, payment intent, captured charge and generated invoice before recording the actual receipt. Stripe can finish its invoice after returning from checkout; review the exception and reconcile again once Stripe has issued it. Existing plan access stays unchanged. Household billing, partial external receipts, recurring autopay and refunds remain their separate contract work.

The exception queue retains unmatched events and failed comparisons. Configure the endpoint for checkout completion and expiry, payment-intent success and failure, and invoice payment events. Signatures and account identity are checked before processing; signed event payloads alone never settle money. The network-edge suite exercises replay, ordering, missing events and forged envelopes. `node tests/payments-sandbox.mjs` runs the held-key live TEST journey through the injector; it completes hosted card checkout and deliberately replays real Stripe events with a controlled local signing secret. It does not claim external endpoint delivery.
