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

## Review and apply

Check the member names, counts, diagnostics and conflicts before applying. Apply requires the fingerprint from that exact preview. Any source-byte change, including whitespace or a line ending, requires another preview. Preview changes no member records. Uploading the same Sales List again links to its existing import.

On a laptop, scroll the sidebar to reach **Import**, **Agent access**, **Integrations**, **Security**, **Sign-in settings** and **Sign out**. On a phone, open **Menu** and scroll its navigation list.

Each apply or resume request processes at most ten records. Continue with **Resume** until the job is completed. Resume reads the retained plan and original file. The job belongs to the human owner identity that created it, and every transaction rechecks that this owner is still active.

Imports create inactive members only. They grant no access, send no invitation, add no credit and charge or bill nothing. Review and activate members through People, then invite them separately when appropriate. Records for erased identities cannot be imported again.

## Journal, undo and rollback

The private journal retains the original file, reviewed plan, batches, checkpoints and reversal dispositions. It contains personal data and must stay within the owner interface. Use **Undo** for a completed job and **Rollback** for an unfinished job, then **Resume** while a reversal is in progress.

Enroll a second factor in **Security** to open import journals. Choose **View journal** beside an import to download the original Mindbody file or copy the original CSV. After undo or rollback, open **View journal** again to read the row-by-row **Undo report**, including which records were reversed and which were preserved because of later edits or related work.

Undo removes untouched imported members. It preserves native edits, activation, invitations, active access and dependent work such as bookings, attendance, credits and billing. Unknown record kinds containing the member ID are conservatively treated as dependent work. The journal explains retained members. Undo and rollback retain the original file and audit journal.

For a member listed in a retained workbook, use the verified **Privacy requests** workflow. Erasure withdraws the whole affected original, including when that member was skipped during import. The journal remains available for unaffected members. To import another report after erasure, exclude the erased client when generating it in Mindbody.
