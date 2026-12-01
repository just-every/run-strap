# Backup and restore

Use a portable exit bundle to read or move your records and a native archive to recover your Strap installation.
Keep both private. They hold your members' details.

## Download your records

Sign in as the owner and open **Import → Download exit bundle**. Complete any second-factor check when prompted.
The single JSON file contains structured tables, CSV strings, document files and the manifest that describes them.
See [Portable studio exit bundle](EXIT-EXPORT.md) for parsing, null values, preserved IDs and the list of exclusions.
Use the native archive below when you want to run the data in another copy of Strap.

## Export

Install the launcher and configure its PATH using [Getting started](getting-started.md) first. Stop Strap, then export:

```sh
rer dev --stop
rer export --output exports/strap.rer
git rev-parse HEAD
```

If a local stop reports `SyntaxError`, confirm that the printed server PID has exited and that its app address refuses
connections before exporting. In a foreground session, use Ctrl-C and wait for the process to exit.

The archive holds the owner and every member and instructor, classes, packs, bookings, payments, approvals, waiver
acknowledgements, members' check-in codes and phones, staff grants, the location and booking settings, and the
originals and journals of member imports. Record the exact commit alongside the archive. Commit the adapted source
before exporting so you can reproduce it. Sessions,
sign-in links, second factors (authenticator apps, passkeys and recovery codes), agent keys, integration keys with their subscriptions and request logs, paired kiosk devices, provider
credentials and local mail are not included; you sign in again after a restore, create new agent and integration keys
and pair your kiosks again.

## Restore

From the existing Git checkout, create a separate checkout at the recorded commit, including any business source
changes. Substitute the actual commit and absolute archive path. Run import before setup or entering any data:

```sh
git worktree add --detach ../strap-restore YOUR_BACKUP_COMMIT
cd ../strap-restore
rer import --input /private/path/strap.rer --yes
rer setup --owner-email original-owner@example.com
rer dev
```

Use the same owner email the archive was made with. Use `rer setup --port 8899 --owner-email original-owner@example.com`
if the original port is busy. Open the new private launch link and wait for the handoff to complete. If it opens
**Finish setup**, confirm the restored owner before opening other app pages. Compare locations,
booking rules, stock and a few stable record IDs from the old and new exit downloads. In **Security → Staff rights**,
review saved scopes, then have a staff member sign in afresh, enroll a second factor and verify one permitted action and
one expected refusal. The old sessions and factors are excluded by design. Reissue any invitation the recipient had
yet to accept. Complete each provider's connection review
before turning on delivery or payments. A damaged archive or a destination that holds data is refused.

## After erasing someone

Restore the current archive made after the erasure:

```sh
rer import --input /private/path/after-erasure.rer --yes
```

An older archive plus a later journal is not a guaranteed recovery path. The launcher refuses incompatible erasure epochs with `restore_refused` / `erasure_epoch`; do not remove the journal to bypass that refusal. Use the post-erasure archive instead to restore the unaffected studio records and keep the erasure.

If you need to supply a later journal for an otherwise compatible older archive, `--input` accepts an absolute path but `--journal` currently requires a path inside the destination checkout. Copy the later archive into the ignored `exports/` folder first:

```sh
mkdir -p exports
cp /private/path/LATER.rer exports/LATER.rer
chmod 600 exports/LATER.rer
rer import --input /private/path/OLD.rer --journal exports/LATER.rer --yes
```

A containment error in this command refers to `--journal`: use the contained path shown above. A later journal fences erased identities; it does not merge the two archives or promise an older restore. An offline older backup can't know about a later erasure, so protect and retire old copies you no longer need. The documented `exports/` folder is ignored by Git; keep archives private wherever you store them.

## Start over

`rer reset --yes` deletes the local data and settings for this copy. Export first if you want to keep anything.
