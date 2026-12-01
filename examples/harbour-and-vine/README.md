# Harbour & Vine

Harbour & Vine is an invented Melbourne wine bar and bottle shop. Fitzroy has a 10-seat tasting room behind the bar. Carlton runs 8-seat producer flights in the bottle shop. The 18-person team includes the owner, two site leads, five tasting hosts and ten floor and shop staff. This example uses a single floor staff identity and one synthetic customer to check permission boundaries.

## Apply the example

Start from the branch containing this example. Make a separate Git worktree for the adapted install and apply the example patch:

```sh
git worktree add -b harbour-and-vine-local ../harbour-and-vine HEAD
cd ../harbour-and-vine
git apply --check examples/harbour-and-vine/branding.patch
git apply examples/harbour-and-vine/branding.patch
node scripts/edition-authoring/cli.mjs lock
node scripts/edition-authoring/cli.mjs check
git add src/branding.json src/strap/ui/member.ts public/rer-theme.css public/fonts/fonts.css sources.lock.json
git commit -m "Brand Harbour & Vine [skip ci]"
rer setup --owner-email owner@harbour-and-vine.example --owner-name "Nina Park"
rer dev
```

Open the private launch link and confirm the owner if prompted. The existing branding file supplies the installation name and colour, and the theme files supply the stock styles. The example changes the member heading and introduction in the renderer because those two strings have no setting. Check for the Harbour & Vine name at the signed-out Lobby and the **Wine tastings** heading in the member account.

## Set up the two sites

The current picker lists US zones. For this rehearsal, save the existing IANA time zone settings with the native owner command endpoint. While signed in as the owner on the local **Studio** page, run this in the browser's developer console:

```js
for (const [name, input] of [
  ['studio.save', { location: 'Fitzroy', timeZone: 'Australia/Melbourne' }],
  ['location.save', { name: 'Carlton', timeZone: 'Australia/Melbourne' }],
]) {
  const response = await fetch('/api/strap/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, input }),
  });
  if (!response.ok) throw new Error(name + ' refused with HTTP ' + response.status);
}
```

Reload Studio and confirm both locations display Melbourne time. Leave the US address, phone and receipt settings empty. Use synthetic prices for this exercise. A real Melbourne rollout would need Australian address, phone, AUD, tax and payment support.

In **Studio → Booking and cancellation rules**, leave the service and plan fields blank and set **Booking closes (minutes before)** to **90**. This gives the host time to print the tasting list and set the flights. With a prospective booking and no plan or service override, the member should see booking close 90 minutes before it starts.

In **Inventory and drawers → Receiving and stock controls**, add supplier **Sample Wines** and then add these variants. Enter synthetic barcodes and quantities. Receive six of each at both sites.

| SKU | Product | Size | Category |
| --- | --- | --- | --- |
| HV-PINOT-750 | Cool Climate Pinot | 750 mL | Red Wine |
| HV-CHARD-750 | Yarra Valley Chardonnay | 750 mL | White Wine |

Under **Stock by location**, search for **red wine** and confirm only Pinot appears, once per location. Its category also travels in the `sku` record in the portable export and the native archive. The seed needed a new optional SKU category because the existing size or variant field already describes the bottle. Existing SKUs can keep their fields as they are.

## Rehearse ordinary operations and recovery

Add **Leo Tran** and **Maya Chen** as active Member identities with separate `.example` addresses. Invite them. In **Security → Staff rights**, choose **front desk**, **sale**, **Maya Chen** and **Fitzroy**. Read back that scope before Leo signs in on a separate browser profile and enrolls a second factor. In **Retail sales**, Leo can record an external-tender bottle sale for Maya at Fitzroy. Check the server refuses a Carlton sale, refund and studio exit download with the same sign-in. [Scoped access instructions](../../docs/people.md#give-a-staff-member-limited-access).

In the owner profile, download the portable bundle through **Import → Download exit bundle**. Back up the native archive and restore it at the exact adapted commit. Compare the two locations, 90-minute booking rule, categorized stock, receipt and staff grant. Leo needs a new second factor. Repeat the allowed sale and denied Carlton action after restore. [Recovery commands](../../docs/backup-and-restore.md).

For the release rehearsal, apply the branding patch at `v0.1.0^`, commit it, and merge `v0.1.0`. The branding files are disjoint from the upstream changes. A rehearsal with a separately refreshed downstream source lock also merged cleanly and passed the lock check. A deliberately diverged runtime pin conflicted in `package.json`; taking the release's package pin and dependency lock together resolved it. The local migration rehearsal hit the renamed-file failure. The repair updated 22 ledger entries, Wrangler found no pending migrations, and a stored SKU retained its identity and category. [Upgrade instructions](../../docs/SOURCES.md#local-databases-from-just-before-v010).
