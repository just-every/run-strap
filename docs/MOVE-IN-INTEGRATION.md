# Member move-in integration contract

The Mindbody Sales List and member CSV are described in [Move members into Strap](MOVE-IN.md).

`importCommand(db, actor, name, input)` is exported by `src/strap/movein/index.ts`; actor is `{ id, email, role: string }`. The HTTP transport must authenticate a human session, protect request origin and reject machine/delegated credentials. The kit independently checks `oa_operators` for the matching ID/email, active status and owner role inside each transaction. Other human roles cannot import.

| Command | Input | Result |
| --- | --- | --- |
| `import.preview` | `{ csv }`, `{ report }`, `{ format: 'wellnessliving', csv }` or `{ format: 'vagaro', workbook }` | `{ format, fingerprint, counts, diagnostics, members, conflicts }`, plus format-specific review fields |
| `import.apply` | Same source fields as preview, plus `fingerprint` | `{ job }` |
| `import.resume` | `{ jobId }` | `{ job }` |
| `import.undo` | `{ jobId }` | `{ job }` |
| `import.rollback` | `{ jobId }` | `{ job }` |
| `import.journal` | `{ jobId }` | `{ job, originals, batches, undo }` |

The `report` field accepts the original Mindbody Sales List as canonical base64. It uses the same client identity mapping as the legacy member CSV.

The JSON command accepts `workbook` as base64-encoded Excel bytes. The owner's Import form sends the selected file as a multipart preview upload.

Use `format: 'wellnessliving'` for the All Clients CSV. The original member CSV remains the default. The WellnessLiving browser form carries the reviewed file as `csvBase64` in place of `csv` to preserve the bytes across review and apply. Its preview adds `retainedColumns` for headers that only travel in the original and `erasedOriginal` to flag a file that cannot be retained. A new WellnessLiving job cannot start with a native identity conflict. Replaying an already approved file uses its existing job.

Job lists filter `ik_jobs` by `destination='strap:members'`, the registered namespace and mapping version pairs, and the authenticated owner's `principal_id`. Detailed reads also enforce this binding. Render job/checkpoint states from the returned kit job; do not infer completion from an HTTP success.

For Sales Lists, the preview's diagnostics identify skipped rows and name columns retained only in the original. Apply refuses an empty mapping or existing native conflicts on a new job. `blockedOriginal` means an erased identity occurs in the source and a fresh export excluding that client is required.

Migration `0017_import_kit.sql` contains all Base D1 schema exports in initializer order and the native ownership table `st_import_people_revisions`. Product rows live in `st_people`; every import mutation increments `st_meta.version`. Native snapshots cover every person field, import revision, matching complete `st_records` rows and matching active/invited `oa_operators` rows. Both the observed set and dependency absence are fenced in the same transaction as reversal. No payroll identifier is used.

Source: Base import-kit and D1 transport at `c7cb0613120074c5ffca63f610533802afbda6bd`, copied without tests; member adapters follow the worked Lanyard move-in structure at `5316693371c149ffd3eb398a796ba66d83affa03` and add full dependency and invitation snapshots for Strap. Worker runtime requires `nodejs_compat`.
