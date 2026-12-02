# Move members into Strap

## Mindbody Mailing Lists export

In Mindbody, go to **Insights → Reports → Clients → Mailing Lists**. Select **Sales List** in the email list dropdown, choose the clients you want to move, click **Generate**, then **Export to Excel**. In Strap, sign in as owner, open **Import** and upload the downloaded `.xls` file. Preview and review it before choosing **Import these members**. The limit is 1,000 client rows and 1 MB per file. If the download exceeds either limit, generate separate reports for nonoverlapping creation-date ranges or tagged client groups. [Mindbody report instructions](https://support.mindbodyonline.com/s/article/203256833-Mailing-Lists?language=en_US) · [Mindbody creation-date filters](https://support.mindbodyonline.com/s/article/How-to-search-by-Profile-Creation-Date?language=en_US)

Strap reads the HTML table in the download and creates inactive members from the client ID, first and last names, and email. Preview identifies rows with missing or invalid required values, repeats and conflicting client IDs or emails. A repeat is imported once. Rows with conflicting identities are skipped for you to review in Mindbody. Preview names the report columns kept only in the retained original, such as phone numbers and dates. This report moves member identities. Credits, balances, memberships, bookings, waivers and payment arrangements require separate cutover work.

For a rehearsal, upload the invented fixture at `tests/fixtures/mindbody-sales-list.xls` in the checkout.

## Strap member CSV

You can also use **Paste a Strap member CSV** with the four-column member template. The fixture at `tests/fixtures/members.csv` has example rows.

Use UTF-8 CSV, optionally with a UTF-8 BOM, with exactly these columns in this order:

```csv
MemberId,FirstName,LastName,Email
synthetic-001,Alex,Example,alex.member@example.test
```

| CSV column | Strap field | Rules |
| --- | --- | --- |
| MemberId | Member ID | Stable, unique; 1–100 ASCII letters, digits, underscores or hyphens. Keep leading zeroes. |
| FirstName | First part of display name | Trimmed; joined with LastName by one space. |
| LastName | Last part of display name | Trimmed; at least one name part must be present. Combined name is at most 200 characters, with no control characters. |
| Email | Email | Required, trimmed, lowercased, at most 254 characters, unique within the file. |

The limit is 1–1000 member records and 1,000,000 UTF-8 bytes, including the header. Commas, doubled quotes and quoted line breaks follow CSV quoting rules; names cannot contain line breaks. Empty rows and extra or missing columns are errors. A trailing newline is accepted. Existing members are never overwritten or merged.

## Vagaro Customer List

In Vagaro on a computer, sign in as the business owner and go to **Reports → Customers → Export → Excel**. In Strap, open **Import**, choose the `.xlsx` workbook under **Vagaro Customer List**, then select **Preview Vagaro customers**. Review the skipped rows, approve the import and select **Resume** until it finishes. Use **View journal → Download original workbook** to retrieve the retained file. [Vagaro export instructions](https://support.vagaro.com/hc/en-us/articles/360006371094-Export-Your-Customer-List)

Strap uses **Name** and **Email** from the first worksheet to create inactive members. The documented report has no customer ID, so Strap derives its own ID from the normalized email. A row with a missing or invalid name or email is skipped. If an email is repeated, the first valid row is used. Existing member or sign-in conflicts are flagged for review. Preview lists the columns omitted from member records. Those columns and any other worksheets stay in the original workbook. The limit is 1,000 customer rows and 1 MB. Tests use a synthetic workbook based on Vagaro's published report. [Vagaro report columns](https://support.vagaro.com/hc/en-us/articles/115004772554-Run-the-Customer-List-Report)

## Export from WellnessLiving

In WellnessLiving's English staff interface, open **App Drawer → View All → Clients**. On **All Clients**, check the client status and location filters, then choose **Export → CSV**. Include **Client ID**, email and either the client name or first and last name columns. If clients are missing IDs, WellnessLiving can generate them in bulk. [Export the client list](https://help.wellnessliving.com/en/articles/11055902-export-the-client-list) · [Assign client IDs](https://help.wellnessliving.com/en/articles/11498671-assign-a-client-id)

In Strap, sign in as owner, open **Import → WellnessLiving**, select the downloaded UTF-8 CSV and preview it. Strap accepts up to 1,000 data rows and 1,000,000 bytes, including the header. Client IDs contain 1–85 letters or digits and keep their leading zeros under a `wellnessliving-` prefix in Strap. Strap joins first and last names if both columns are present and uses the full client name when both parts are empty or the export lacks split names. Display names have a 160-character limit. Strap trims names and lowercases emails.

Review the line-by-line skipped rows and the list of columns kept only in the private original CSV. Repeated member identities count once, and conflicting IDs or emails within the file are skipped. If a candidate conflicts with an existing Strap record, resolve the conflict before starting a new job. Apply the reviewed file, then resume the job if it has further batches. The client-list import creates identities. Memberships and passes, family links, balances, bookings, attendance, payments and waivers require separate migration. The [synthetic example](../tests/fixtures/wellnessliving-all-clients.csv) illustrates the mapping.

## Review and apply

Sign in as the owner, open Import and preview the source. Upload the Mindbody Sales List, WellnessLiving CSV or Vagaro workbook, or paste the compatible member CSV. Check the member names, counts, diagnostics and conflicts before applying. Apply requires the fingerprint from that exact preview. Any source-byte change, including whitespace or a line ending, requires another preview. Preview changes no member records. Uploading the same Sales List again links to its existing import.

On a laptop, scroll the sidebar to reach **Import**, **Agent access**, **Integrations**, **Security**, **Sign-in settings** and **Sign out**. On a phone, open **Menu** and scroll its navigation list.

Each apply or resume request processes at most ten records. Continue with **Resume** until the job is completed. Resume uses the retained plan. The job belongs to the human owner identity that created it, and every transaction rechecks that this owner is still active.

Imports create inactive members only. They grant no access, send no invitation, add no credit and charge or bill nothing. Review and activate members through People, then invite them separately when appropriate. Records for erased identities cannot be imported again.

## Journal, undo and rollback

The private journal retains the original file, reviewed plan, batches, checkpoints and reversal dispositions. It contains personal data and must stay within the owner interface. Use **Undo** for a completed job and **Rollback** for an unfinished job, then **Resume** while a reversal is in progress.

Enroll a second factor in **Security** to open import journals. Choose **View journal** beside an import to download the original Mindbody file or copy the original CSV. After undo or rollback, open **View journal** again to read the row-by-row **Undo report**, including which records were reversed and which were preserved because of later edits or related work.

Undo removes untouched imported members. It preserves native edits, activation, invitations, active access and dependent work such as bookings, attendance, credits and billing. Unknown record kinds containing the member ID are conservatively treated as dependent work. The journal explains which members were preserved. Undo and rollback retain the original file and audit journal. Use a verified privacy request for personal-data erasure.

Verified erasure withdraws a retained Vagaro workbook if it contains the erased member's email, including in a skipped row. Strap keeps the journal and the other members. A workbook containing an erased email cannot be imported again. Export a file without that address and preview the new file.

Erasure also withdraws a WellnessLiving original containing the person’s Client ID or email, including a skipped row.

For Mindbody, verified erasure withdraws Sales Lists containing the client even when their row was skipped. Exclude the erased client when generating another report.

## Move a Mindbody studio from a Public API v6 capture

The Sales List report above is an identity-only export. For studio operations, a Mindbody-authorized reader can save the JSON responses of the following read-only Public API v6 requests. Mindbody also offers a support-assisted export service. This door reads API responses, and the rehearsal uses a synthetic set built from Mindbody's published response models. Use a single US-dollar site and capture it while bookings and balances are stable. [Mindbody Public API](https://developers.mindbodyonline.com/ui/documentation/public-api) · [Mindbody's v6 SDK response models](https://github.com/mindbody/Mindbody-API-SDKs/tree/main/PublicAPI) · [Mindbody's data export options](https://www.mindbodyonline.com/en-au/business/education/blog/mindbody-contracts-cancellation-data)

Put the unchanged JSON response bodies in a single file. Use these keys for the response arrays.

| File key | GET endpoint | Include |
| --- | --- | --- |
| `clients` | `/public/v6/client/clients` | All pages and client statuses, with `AccountBalance` and contact choices. |
| `staff` | `/public/v6/staff/staff` | All staff pages, including instructors referenced by historical classes. |
| `locations` | `/public/v6/site/locations` | All pages of site locations. |
| `classes` | `/public/v6/class/classes` | All pages for the chosen date window, including hidden and cancelled classes. |
| `clientServices` | `/public/v6/client/clientservices` | All pages for the same site's clients, including expired/returned packs, across the chosen snapshot scope. |
| `classVisits` | `/public/v6/class/classvisits` | One full response per class ID, even for an empty roster. Omit the last-modified filter. |
| `waitlistEntries` | `/public/v6/class/waitlistentries` | All pages for the captured classes, including an empty response for a site with none. |

For a paged endpoint, include each response from offset zero through `PaginationResponse.TotalResults`, including an empty page for a zero count. If an endpoint required separate filtered queries, supply an array of page arrays, one per query. Keep every response body unchanged. Set the pricing-option purchase-date filters explicitly because their vendor default is the current day. Include standard capture metadata at the top level.

| Key | Value |
| --- | --- |
| `schema` | `mindbody-public-api-v6` |
| `siteId` | The numerical Mindbody SiteId |
| `currency` | `USD` |
| `capturedAt` | Offset-bearing snapshot timestamp |
| `primaryLocationId` | Mindbody location ID that is the Strap studio's primary location |
| `locationTimeZones` | Object keyed by location ID with IANA time zones from the studio's settings |
| `publishTimetable` | `true` to publish the source-visible upcoming classes to Strap's public timetable, `false` to hold public publication |

The [Harborlight fixture](../tests/fixtures/mindbody/harborlight-studio.json) shows the complete file. Keep the company's source and restore archive private. In a fresh Strap installation, finish owner setup and take a restore point before applying. An authorized agent can operate the native owner session to preview, show the receipt for review and apply with the reviewed fingerprint. The ordinary preparation key cannot apply. The session file contains the native owner Cookie header value, with file mode 0600.

```sh
node scripts/mindbody-move-in.mjs --origin "$STRAP_ORIGIN" --session-file "$STRAP_SESSION_FILE" --capture "$MINDBODY_CAPTURE"
node scripts/mindbody-move-in.mjs --origin "$STRAP_ORIGIN" --session-file "$STRAP_SESSION_FILE" --capture "$MINDBODY_CAPTURE" --apply-fingerprint "$REVIEWED_FINGERPRINT"
```

The commands are `import.mindbody.preview` and `import.mindbody.apply` on `POST /api/strap/command`. Both take the parsed file in `input.capture`. Apply also takes `input.fingerprint`. Preview writes nothing. Review `counts` per entity and the grouped `issues`, whose locations point to zero-based rows in the supplied file. A carried record can have a field exception. Apply writes the opening snapshot in one transaction. Repeating the same capture returns its saved receipt without modifying any records, including subsequent studio changes. A different capture requires a new empty installation or restoration of the pre-import archive. Strap retains the private receipt and stable native IDs. Keep the source capture separately.

### Field and behavior mapping

| Mindbody | Strap |
| --- | --- |
| Client `Id`, name, email, `Active` | Stable site-scoped member ID, name, normalized email and active status. Active people receive an existing native sign-in account. The member signs in via their usual email on demand. The import sends no invitations or messages and creates no sessions. The Mindbody login itself does not transfer. |
| `SendScheduleEmails`, `SendPromotionalEmails` | Schedule email choice carries. Marketing opt-outs stay denied. An opt-in flag without email-confirmation evidence stays pending and is reported. |
| Client `AccountBalance` | Opening adjustment in cents. Mindbody's negative amount owed becomes Strap's positive receivable; a Mindbody positive credit becomes a negative receivable. A missing amount is reported and flagged on Packs. An opening balance is an adjustment, with no payment or charge at a provider. |
| Staff, location and room | Class instructors, source location names and room names. Owner-supplied location zones interpret offsetless class timestamps. A repeated or absent DST wall-clock instant is reported. |
| Class description, time, capacity and status | Title, description, staff-only class notes, local time, total and online capacity, published/cancelled/archived status. Each reconciled visit retains its class and pricing-option reference. Late cancels and no-shows are historical outcomes. Check-in time uses the class start for history and is labeled unavailable on the roster. |
| Finite `ClientServices` | Purchased quantity, opening remaining credits, start, expiry, named program's classes in the capture, and returned/unavailable status. Existing allocations do not spend the snapshot a second time. The API response provides no purchase price or complete eligibility policy. |
| `WaitlistEntries` | Queue by request time, using source response order for ties. New vacancies follow the Strap studio's waitlist and cancellation policy. The capture should be taken before the new studio accepts bookings. |

Vendor-hosted links, unsupported fields, duplicate or conflicting IDs, missing relationships and invalid values appear in the receipt. This door does not transfer recurring contracts, payment methods, sales, signed waivers, early cancellations absent from the class roster, or Mindbody membership eligibility evidence. Data acquisition, confirming missing balances, validating location and class eligibility, and deciding what to cut over remain the studio's work. [Mindbody account balance sign conventions](https://support.mindbodyonline.com/s/article/203254193-Account-Payments-Apply-Payments?language=en_US)
