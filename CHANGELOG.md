# Changelog

## 0.1.5 — 2026-12-27

Members see whether they hold a seat, an offer or a place in line, with their position and the cancellation rule saved with that booking. If a spot opens while someone is joining the waitlist, Strap asks before using a credit. An old page can no longer cancel or restore a booking that has since changed. Pack history names the spot and how it was gained.

Keep rer 0.2.245 and your settings. No migrations.

To go back, serve v0.1.4 again on the same data and settings. Bookings, waitlists, credits and pack history stay. Waitlist positions and spot names in pack history go away until you return, and v0.1.4 does not stop an old page from acting on a changed booking. Reload open tabs after either switch.

## 0.1.4 — 2026-12-12

Business can verify the active studio owner after setup. Signed-in owners can open the studio from the welcome page. This release uses rer 0.2.245.

## 0.1.3 — 2026-12-03

- **Pin rer 0.2.179 and refresh deployment health.** Pinned `@runeditrun/rer` moves from `0.2.174` to `0.2.179`, and `src/base/deployment-health.ts` is refreshed so `/health` reports the deployed version.
- **First-run timetable from `rer setup --answers`.** `rer setup --answers FILE` with a `company` object writes `src/first-run.json` and opens the studio's public timetable at `/` and `/classes` on first start (with `rer_first_run` excluded from portable archives so backups restore cleanly on `rer` 0.2.178+); an existing studio or timetable draft takes precedence.

## 0.1.2 — 2026-12-03

- **The browser title follows the studio name.** The page title of the app's React routes reads the name saved during setup instead of "Strap"; the signed-in shell, sign-in and mail already did.

## 0.1.1 — 2026-12-02

- **A public timetable a visitor can open.** `/classes` lists every upcoming class with an approved public description, on the studio's own address and never framed; it is the home page once the owner has finished setup and a schedule is published. A plain visit to `/booking/widget` goes there. The embeddable schedule keeps its exact-origin check.
- **First week without a migration.** `node scripts/first-week.mjs --answers FILE` writes the studio's class types, instructors and weekly timetable to `src/first-run.json`; the app publishes the next two weeks once, on its next start or first request after deploy, with public descriptions and invitation requests on. A studio that already has classes or a public schedule keeps its own. Once rer's `rer setup --answers` writes the same content, the script is that step by hand.
- **The November cloud wave.** Scoped in-app member replies (migration 0046), intro pack checkout from the schedule, WellnessLiving, Vagaro and Mindbody Sales List imports, recovery offers, renewal collections and installation branding.

## 0.1.0 — 2026-11-27

The first release. Strap runs classes, class packs and member balances for a US yoga, Pilates or boutique fitness studio, priced in US dollars, in your own Cloudflare account. Payments stay with your existing processor.

- **Runs on rer 0.2.143.** The pinned platform moves from 0.2.80.
- **Mail optional.** `MAIL_PROVIDER=none` deploys with no sender or mail key: the owner signs in with `rer signin`, members get in-app notices, and document-copy email is refused with `mail_off` without a provider being contacted. Email sign-in, invitations and member emails need a configured provider.
- **Deployable migrations.** Migrations 0021–0045 are renamed from `NNNN-name.sql` to `NNNN_name.sql`, the only form `rer deploy` accepts; no hosted installation had applied them under the old names.
- **Demo follows releases.** The run-demo workflow redeploys the demo at each published release's tag (Base fc087acf), instead of on pushes to main.

### Not in this release

CONTRACT.md tracks the full studio system Strap is growing into: 63 clauses done, 41 partial and 47 missing at this release.
