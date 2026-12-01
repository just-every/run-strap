# Source adaptation

Strap starts from Base's committed foundation at `c7cb0613120074c5ffca63f610533802afbda6bd`, generated as family `studio`, edition `strap`, then converted to package mode. Base runtime, native authentication, themes, portability and import-kit remain attributed in their source. MIT licence retained.

Worked package-mode applications Satchel, Barrow and Lanyard informed the launcher, local lifecycle, native invitations, owner-bound preparation keys and archive policy. No sibling source repository was edited.

The domain adapts Dial's availability and date and admission rules (`66d22da8d5c4d7fe2c368ae8d21a2615875abfe4`), Nectar's human-approved changes and reviewed balance reminders (`7f38865a4d41e13e24c1cb16a07ae489c9184cea`), and Willow's version-specific document acknowledgement (`5b116dba308ab2bad264a7662705c87b29304b1e`). Source comments identify the precise mechanisms. Class credits, seat capacity and FIFO promotion are new studio-specific behavior.

The Mindbody member CSV kit is a documented-shape, synthetic-only mapping, with no real export supplied or vendor API integration. Base import-kit owns durable plans, originals, journals, atomic native writes and conflict-preserving undo; Strap supplies member mapping and current-session SQL authorization.

The native demo adoption refreshes the recorded Base copies together to rer-v0.2.50 (`0ed18342a1ca240f1ae698bb50e18385b6f509ec`). `base-copies.json` records their exact bytes and origins; copied migrations remain append-only and outside that record.

Hosted installation preparation refreshes the recorded copies through the edition authoring CLI to `rer-v0.2.79` (`4280971d7c0295b8a88c3e1179048efcbbe14f30`), matching the package pin. The delivery producer and its setup schema come from that same revision. The authoring manifest retains comparison snapshots for the adapted mail sender, portable setup-schema imports and publication wording. Native sign-in tracking, scheduled-policy storage and dependency key custody use new forward migrations; existing migration bytes stay unchanged.

## Adapt and upgrade Strap

Keep a Git branch for your installation. Record the upstream tag or exact commit it started from. Put source customizations in small commits and configure locations, booking policies and staff access through the app. Branding starts in `src/branding.json`; the installed theme also reads `public/rer-theme.css` and `public/fonts/fonts.css`. Use setup answers for the name and colour when they cover your needs. Save the committed source revision and a private native data archive together. [Harbour & Vine worked example](../examples/harbour-and-vine/README.md), [backup and restore](backup-and-restore.md).

Use `src/strap/presentation.json` for installation-specific wording and time zone choices. Set `lobbyPurpose` to the signed-out Lobby sentence with `{deployment}` where the installation name belongs. Set `memberScheduleTitle` and `memberScheduleIntro` for the heading and introduction on the member's schedule. Add IANA names to `timeZones` to offer more choices in Studio and Locations. Existing saved zones still appear on their forms. Omit any of these settings to use the seed defaults. Setup updates `src/branding.json`, so keep the presentation settings in their own file.

### Rehearse the release first

Stop the local server and export from the current installation. Use a separate checkout and [restore the archive at the old adapted commit](backup-and-restore.md#restore). This gives the rehearsal its own data. Stop the rehearsal server before changing revisions.

Fetch the release from your Strap upstream remote. Substitute the actual upstream remote and tag. From the rehearsal checkout:

```sh
git fetch upstream tag v0.1.0
git show --stat v0.1.0
git merge --no-commit --no-ff v0.1.0
git status --short
git diff --name-only --diff-filter=U
```

Read the release notes and diff the migrations from the old upstream revision to the new tag. Confirm that previously applied migration names and bytes are preserved, and review additions. A clean Git merge establishes source compatibility only. Existing data keeps its saved location settings, booking rules and grants. A new code default may affect only a fresh installation or records without an explicit setting.

For conflicts, resolve the authored source first. Preserve local business behavior and review the upstream runtime pin and corresponding dependency lock together. If the contract changed, run `node scripts/contract-docs.mjs write` and `node scripts/contract-docs.mjs check` to regenerate and validate the contract views. Regenerate `sources.lock.json` from the resulting tree with `node scripts/edition-authoring/cli.mjs lock` and validate it with `node scripts/edition-authoring/cli.mjs check`. Stage the resolutions before committing. If you need to retry an unresolved merge, run `git merge --abort` in the rehearsal checkout.

Run `rer install` after changes to dependency pins and run `rer setup --owner-email ORIGINAL_OWNER_EMAIL` to apply supported local migrations. Start with `rer dev`. Check an owner workflow, a member workflow, a scoped staff action and a refused action. Download another exit bundle and compare settings and stable record IDs with the original. Keep the original source revision and pre-upgrade archive until you confirm recovery. To roll back, restore that archive at its matching revision in a fresh checkout.

### Local databases from just before v0.1.0

The v0.1.0 release renamed 22 migration files by changing the separator after the numeric prefix. The SQL bytes stayed the same. An older local Wrangler ledger records the old names and can try to execute the renamed SQL again. A fresh v0.1.0 install already records the new names.

On a stopped rehearsal database with the complete pre-release ledger, run the following from an upgraded checkout that contains this script and the v0.1.0 Git history. The first command reads the ledger and checks the migration bytes. The second updates only the matching names in one transaction:

```sh
node scripts/upgrade-local-v0.1.mjs .wrangler/state
node scripts/upgrade-local-v0.1.mjs .wrangler/state --apply
```

Use the actual local persistence directory if you set a custom one. Then run the setup and runtime checks above. If a prior attempt partly applied renamed entries or the ledger differs from the complete pre-release inventory, restore the pre-upgrade backup at its matching commit and rehearse from there. The command covers local Wrangler state.
