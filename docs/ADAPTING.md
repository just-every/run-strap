# Adapting Strap

Start a clean checkout with [Run it locally](../RUN-LOCALLY.md). Follow the [Juniper Legal example](../examples/juniper-legal/README.md) to try an installed profile with a native owner and a published workshop.

When adding a guide under `docs/`, register it in `docs/site.json`. Use a page under `sections` for the served docs or `githubOnly` for guides that refer to files in the checkout.

## Choose where the change lives

- **Installation identity and schedule copy.** Copy the [example profile](../examples/juniper-legal/profile.json) and pass its checkout-relative or absolute path as `STRAP_PROFILE` when you run `rer dev` or build with `rer build`. Use `brand` for the installed Lobby, sign-in and app name, accent and Lobby purpose. Keep `{deployment}` in that purpose so the Lobby can insert the name. Use `schedule` for the tab and heading, the singular item label, the member booking panel label and its introduction. Each section is optional. The profile is public build input and must contain only display copy and choices. See `src/site` for marketing run-site changes. To set the name during setup, see `APP_NAME` in `rer-setup.json`.
- **Location and rule.** Configure the location in **Studio settings**. A profile's `timeZone` adds an IANA zone to the picker. Set the actual zone in the UI to persist it. For a booking rule, search **Booking and cancellation rules** on that page. Leave the service and plan blank to save a studio-wide rule. A service rule overrides the studio rule and a plan rule overrides both. Save rules as the owner so the ordinary booking and review paths enforce them.
- **Schedule category.** Add `classCategory` with a label and distinct option names. The optional picker appears in both class-week and repeating-timetable creation. The corresponding JSON commands accept `category` on each `classes.prepare` entry or at the top level of `series.prepare`. Draft review shows the category before publication. Owner, instructor and member schedules can filter their visible entries by exact category. Use **Service** to set eligibility and booking rules. Uncategorized records appear under **All categories**.

The category is stored as `st_records.data.category` on each occurrence and is retained when a repeating timetable occurrence is rescheduled. Existing rows need no backfill. Recorded names survive option changes and native restore. The schedule filter uses **Category** if a restored installation has no `classCategory` profile. For the owner download, CSV encoding and independent receiver see [Portable studio exit bundle](EXIT-EXPORT.md).

For another kind of field, follow the same path from the form adapter (`src/strap/forms.ts`) through the JSON domain command, draft review, role-filtered state and list. Check the portable exit and native archive policies before adding a table or introducing data that identifies a person. Keep the seeded project, Worker and D1 identities from [AGENTS.md](../AGENTS.md).

Restart the development server after changing the profile path or contents. Omit `STRAP_PROFILE` to use the default build. A native archive carries the saved location, booking rule and category names. Pass the profile file again to restore the brand, wording and picker choices. Keep a separate checkout and local database for each business.
