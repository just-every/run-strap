# Move members into Strap

The first named format is **Mindbody member CSV v1**. This is a documented column mapping, not a verified adapter for a real vendor export. The fixture at `tests/fixtures/members.csv` contains synthetic examples only; it was not exported from Mindbody. Prepare and check your own file against the shape below.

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

## Export from WellnessLiving

In WellnessLiving's English staff interface, open **App Drawer → View All → Clients**. On **All Clients**, check the client status and location filters, then choose **Export → CSV**. Include **Client ID**, email and either the client name or first and last name columns. If clients are missing IDs, WellnessLiving can generate them in bulk. [Export the client list](https://help.wellnessliving.com/en/articles/11055902-export-the-client-list) · [Assign client IDs](https://help.wellnessliving.com/en/articles/11498671-assign-a-client-id)

In Strap, sign in as owner, open **Import → WellnessLiving**, select the downloaded UTF-8 CSV and preview it. The preview identifies incomplete or duplicate rows by line. Identical rows count once, and conflicting IDs or emails are skipped for review. Existing Strap records are flagged for review. Apply the valid rows after reviewing them, then resume if the job has more batches. Client IDs retain their leading zeros and use a `wellnessliving-` prefix in Strap. Only member identity fields are loaded. Dates and other report columns are retained in the private original CSV. The [synthetic example](../tests/fixtures/wellnessliving-all-clients.csv) illustrates the mapping.

## Review and apply

Sign in as the owner, open Import and preview the source. Paste the Mindbody CSV or upload the WellnessLiving CSV. Check the member names, counts, diagnostics and conflicts before applying. Apply requires the fingerprint from that exact preview. Any source-byte change, including whitespace or a line ending, requires another preview. Preview changes no member records.

On a laptop, scroll the sidebar to reach **Import**, **Agent access**, **Integrations**, **Security**, **Sign-in settings** and **Sign out**. On a phone, open **Menu** and scroll its navigation list.

Each apply or resume request processes at most ten records. Continue with Resume until the job is completed. Resume reads the retained plan and original CSV; it does not replace the source with a new file. The job belongs to the human owner identity that created it, and every transaction rechecks that this owner is still active.

Imports create inactive members only. They grant no access, send no invitation, add no credit and charge or bill nothing. Review and activate members through People, then invite them separately when appropriate. Records for erased identities cannot be imported again.

## Journal, undo and rollback

The private journal retains the original CSV, reviewed plan, batches, checkpoints and reversal dispositions. It contains personal data and must stay within the owner interface. Use Undo for a completed job and Rollback for an unfinished job, then Resume while a reversal is in progress.

Choose **View journal** beside an import. **Original CSV** shows the retained UTF-8 source as readable, selectable text; select and copy it to save your own CSV. This read-only view does not alter the source. After undo or rollback, open **View journal** again to read the row-by-row **Undo report**, including which records were reversed and which were preserved because of later edits or related work.

Undo removes untouched imported members. It preserves native edits, activation, invitations, active access and dependent work such as bookings, attendance, credits and billing. Unknown record kinds containing the member ID are conservatively treated as dependent work. The journal explains retained members; an undone job can still have retained members. Undo and rollback retain the original CSV and audit journal and are not personal-data erasure.
