# Adapt Strap for a business

Start with [Run it locally](../RUN-LOCALLY.md) and finish the first owner setup. Use a separate checkout for each business so it has its own local database, branding and port. The [Fernleaf example](../examples/fernleaf-field-services/README.md) shows the files to copy and a complete owner workflow.

| Change | Where to make it |
| --- | --- |
| Name in the installed lobby, sign-in and app | Use the installer’s **Application name** or edit `src/branding.json` before running setup. Checkout setup takes its defaults from that file. |
| Accent in the installed lobby, sign-in and app | Set `primaryColor` in `src/branding.json` and the matching theme tokens in `public/instance/brand.css`. The stock CSS takes precedence over the setup **Brand colour** answer on these screens. Copy the example stylesheet as a starting point. |
| Customer navigation, page title and introductory copy | Set `customerHome.title` and `customerHome.description` in `src/strap/customization.json`. These appear on the signed-in customer home. |
| Inquiry category | Set `inquiries.category` to a display `label` and a list of `options` with stable, unique `id` values and readable `label` values. The owner can set or change it in **Lead follow-up**, filter the queue, and download the filtered workbook. |
| Default first task | Set `inquiries.defaultNextAction` to the text shown in **Record an inquiry**. It also fills a missing next action on `lead.create`. The owner can enter a different task and must supply the due time. |

`null` in the customization file selects Strap’s defaults. Build and run from the checkout containing those settings. For other operational settings, use the **Studio** screen, including the location, IANA time zone, and booking rules.

The category is optional. Use the option ID as `category` in `lead.create`, `lead.update`, and the queue’s URL filter. A missing category on update keeps the recorded value, and an empty value clears it. If you retire a choice, historical inquiries remain visible and filterable by their saved ID. The workbook uses the same stage, overdue and category filters as the queue and includes the category’s label and ID. The owner needs to enroll and verify a second factor to download it.

Settings, CSS, and branding are source files. Keep them in the business checkout and reapply the same settings when restoring data there. Stage your changes, run `node scripts/edition-authoring/cli.mjs lock`, then stage the generated `sources.lock.json`. Run `node scripts/edition-authoring/cli.mjs check` and `pnpm run typecheck`.

When you add a guide under `docs/`, list it in `docs/site.json` under a published section or `githubOnly`. The local launcher builds the run site and checks that every guide is listed.
