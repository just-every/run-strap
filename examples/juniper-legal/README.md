# Juniper Legal workplace training

Juniper Legal is a fictional 25-lawyer Toronto employment-law firm. Its workplace training team uses Strap to publish workshops for Ontario employers, invite HR professionals and managers, and track seats and attendance.

## Run the example

From the repository root, stop any running dev server with `rer dev --stop`. If it was started in the foreground, wait for that command to exit. Start with this profile:

```sh
STRAP_PROFILE=examples/juniper-legal/profile.json rer dev
```

Open the private `RER_OPEN` link on the same computer. Use the local owner to do the following:

1. Open **Studio settings** via the location under the logo. Save **Toronto · Financial District** as the location and **America/Toronto** as the time zone. Under **Booking and cancellation rules**, leave **Service** and **Or a plan name** blank, set **Booking closes (minutes before)** to `1440`, and choose **Credit returns**. Save the booking rule. The training coordinator has one day to confirm the attendee list and send materials. This is the studio-wide rule for workshops without a service or plan override.
2. Open **Security** and enroll an authenticator app or passkey. Open **People**, add an instructor and set their status to **Active**. Open **Workshops** and use the week editor to prepare **Conducting a fair investigation** with **Workplace investigations** as its **Training topic**. Use a date more than 24 hours away. Review and publish the draft. Prepare a second workshop under **Respectful workplaces**, then use **Search schedule** to show one topic at a time. The member's schedule has the same filter.
3. Add and invite a member and approve a pack for them. Sign in as that member and view **Workshops**. The booking line shows the cutoff in the selected time zone. A workshop starting within 24 hours shows **Booking closed**.
4. As owner, open **Import → Take your studio records with you** and download the portable bundle. In `tables.st_records`, select the published workshop by ID and parse its `data` JSON string. The `category` property contains `Workplace investigations`. The same JSON is in the `data` column of `csv["st_records.csv"]`. See the [exit format](../../docs/EXIT-EXPORT.md).

This example covers scheduled training. Use synthetic participants in the trial. The seed's billing is in USD, so leave payment collection and provider integrations out of this Toronto trial.

The profile is part of the build. Stop the dev server before switching profiles. A separate checkout keeps each installation's local owner, workshops and booking rules independent. See [Adapting Strap](../../docs/ADAPTING.md).
