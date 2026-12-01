# Harbour & Vine

Harbour & Vine is an invented Melbourne wine bar and bottle shop. Fitzroy has a 10-seat tasting room behind the bar. Carlton runs 8-seat producer flights in the bottle shop. The 18-person team includes the owner, two site leads, five tasting hosts and ten floor and shop staff. This example uses a single floor staff identity and one synthetic customer to check permission boundaries.

## Apply the example

Start from the branch containing this example. Make a separate Git worktree for the adapted install and apply the example patch:

```sh
git worktree add -b harbour-and-vine-local ../harbour-and-vine HEAD
cd ../harbour-and-vine
git apply --check examples/harbour-and-vine/branding.patch
git apply examples/harbour-and-vine/branding.patch
cp examples/harbour-and-vine/presentation.json src/strap/presentation.json
node scripts/edition-authoring/cli.mjs lock
node scripts/edition-authoring/cli.mjs check
git add src/branding.json src/strap/presentation.json public/rer-theme.css public/fonts/fonts.css sources.lock.json
git commit -m "Brand Harbour & Vine [skip ci]"
rer setup --owner-email owner@harbour-and-vine.example --owner-name "Nina Park"
rer dev
```

Open the private launch link. If **Finish setup** appears, check the confirmation box and submit. In **Security**, enroll the owner's second factor before inviting people or granting staff access. The branding patch sets the installation name and colour. The example profile adds the customer schedule heading and introduction and the Melbourne time zone. Check the **Harbour & Vine** name at the signed-out Lobby and the **Wine tastings** heading after signing in as a customer. [Launcher recovery for containers](../../docs/getting-started.md#local-launch-recovery).

## Set up the two sites

In **Studio settings**, enter **Fitzroy**, choose **Australia/Melbourne** and save. In **Locations → Add a location**, enter **Carlton** and choose the same zone. Reload Studio and check the time zone for both sites. Leave the US address, phone and receipt settings empty. Use synthetic USD prices for this exercise. A real Melbourne rollout would need Australian address, phone, AUD, tax and payment support.

In **Studio → Booking and cancellation rules**, leave the service and plan fields blank and set **Booking closes (minutes before)** to **90**. This gives the host time to print the tasting list and set the flights.

In **Inventory and drawers → Receiving and stock controls**, add supplier **Sample Wines** and then add these variants with unique synthetic barcodes and USD prices. Under **Receive purchase**, record six of each at each site and provide a purchase reference.

| SKU | Product | Size | Category |
| --- | --- | --- | --- |
| HV-PINOT-750 | Cool Climate Pinot | 750 mL | Red Wine |
| HV-CHARD-750 | Yarra Valley Chardonnay | 750 mL | White Wine |

Under **Stock by location**, search for **red wine** and confirm only Pinot appears, once per location. Its category also travels in the `sku` record in the portable export and the native archive. The seed needed a new optional SKU category because the existing size or variant field already describes the bottle. Existing SKUs can keep their fields as they are.

## Rehearse ordinary operations and recovery

Add **Leo Tran** and **Maya Chen** as active Member identities with separate `.example` addresses. In **Security → Staff rights**, choose Leo as the staff identity, then select **front desk**, **sale**, **Maya Chen** and **Fitzroy**. Read back that scope and invite both people. In a separate browser profile, Leo signs in and enrolls a second factor. Under **Retail sales → Sell retail**, select Maya, a stocked bottle and **Fitzroy**. Confirm the exact USD total, choose **Externally recorded** and enter a unique tender reference. Check that Carlton is absent from the location picker, refunds are unavailable and `/api/strap/exit.json` refuses Leo's session. [Scoped access instructions](../../docs/people.md#give-a-staff-member-limited-access).

Create an active Instructor identity for a tasting host. Prepare and publish a future tasting at each site in **Classes** with capacities of 10 and 8. Prepare and approve a pack for Maya that is valid at both sites. In a separate member browser profile, check that Maya sees the tasting start times and the booking cutoff 90 minutes before each starts, then book a seat.

In the owner profile, download the portable bundle through **Import → Download exit bundle**. Back up the native archive and restore it at the exact adapted commit. Compare the two locations, 90-minute booking rule, categorized stock, receipt and staff grant. Leo needs a new second factor. Repeat the allowed sale and denied Carlton action after restore. [Recovery commands](../../docs/backup-and-restore.md).

For the release rehearsal, apply only `branding.patch` at `v0.1.0^`, commit it, and merge `v0.1.0`. The older release can read the branding files. The example profile requires the code from this branch. A deliberately diverged runtime pin conflicts in `package.json`; take the release's package pin and dependency lock together. The local migration repair updates 22 ledger entries. Check Wrangler reports no pending migrations and compare the stored SKU IDs before and after. [Upgrade instructions](../../docs/SOURCES.md#local-databases-from-just-before-v010).
