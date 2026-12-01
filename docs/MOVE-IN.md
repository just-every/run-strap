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

## Vagaro Customer List

In Vagaro on a computer, sign in as the business owner and go to **Reports → Customers → Export → Excel**. In Strap, open **Import**, choose the `.xlsx` workbook under **Vagaro Customer List**, then select **Preview Vagaro customers**. Review the skipped rows, approve the import and select **Resume** until it finishes. Use **View journal → Download original workbook** to retrieve the retained file. [Vagaro export instructions](https://support.vagaro.com/hc/en-us/articles/360006371094-Export-Your-Customer-List)

Strap uses **Name** and **Email** from the first worksheet to create inactive members. The documented report has no customer ID, so Strap derives its own ID from the normalized email. A row with a missing or invalid name or email is skipped. If an email is repeated, the first valid row is used. Existing member or sign-in conflicts are flagged for review. Preview lists the columns omitted from member records. Those columns and any other worksheets stay in the original workbook. The limit is 1,000 customer rows and 1 MB. Tests use a synthetic workbook based on Vagaro's published report. [Vagaro report columns](https://support.vagaro.com/hc/en-us/articles/115004772554-Run-the-Customer-List-Report)

## Review and apply

Sign in as the owner and open **Import**. Paste the CSV or choose the workbook, then preview it. Check the member names, counts, diagnostics and conflicts before applying. Apply requires the fingerprint from that exact preview. Any source-byte change requires another preview. Preview changes no member records.

On a laptop, scroll the sidebar to reach **Import**, **Agent access**, **Integrations**, **Security**, **Sign-in settings** and **Sign out**. On a phone, open **Menu** and scroll its navigation list.

Each apply or resume request processes at most ten records. Continue with **Resume** until the job is completed. Resume uses the retained plan. The job belongs to the human owner identity that created it, and every transaction rechecks that this owner is still active.

Imports create inactive members only. They grant no access, send no invitation, add no credit and charge or bill nothing. Review and activate members through People, then invite them separately when appropriate. Records for erased identities cannot be imported again.

## Journal, undo and rollback

The private journal retains the original file, reviewed plan, batches, checkpoints and reversal dispositions. It contains personal data and must stay within the owner interface. Use **Undo** for a completed job and **Rollback** for an unfinished job, then **Resume** while a reversal is in progress.

Choose **View journal** beside an import. **Original CSV** shows the retained UTF-8 source as readable, selectable text; select and copy it to save your own CSV. This read-only view does not alter the source. After undo or rollback, open **View journal** again to read the row-by-row **Undo report**, including which records were reversed and which were preserved because of later edits or related work.

Undo removes untouched imported members. It preserves native edits, activation, invitations, active access and dependent work such as bookings, attendance, credits and billing. Unknown record kinds containing the member ID are conservatively treated as dependent work. The journal explains which members were preserved. Undo and rollback retain the original file and audit journal. Use a verified privacy request for personal-data erasure.

Verified erasure withdraws a retained Vagaro workbook if it contains the erased member's email, including in a skipped row. Strap keeps the journal and the other members. A workbook containing an erased email cannot be imported again. Export a file without that address and preview the new file.
