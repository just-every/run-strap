# Fernleaf Field Services

Fernleaf is a fictional 40-person landscaping and grounds-maintenance company in Portland, Oregon. Eastside serves residential routes, Westside handles commercial properties, and the enhancement crew handles seasonal plantings and cleanup projects. The office records estimate requests, assigns a crew route, and calls the customer to arrange a site walk and confirm access.

From the Strap checkout, create a separate local checkout and apply the example before setup:

```sh
git worktree add --detach ../strap-fernleaf HEAD
cd ../strap-fernleaf
cp examples/fernleaf-field-services/branding.json src/branding.json
cp examples/fernleaf-field-services/customization.json src/strap/customization.json
rer dev
```

Finish setup using the private launch link. In **Studio**, set the location to Portland, OR and time zone to `America/Los_Angeles`. Enroll a second factor in **Security**, then add an active customer as a **Member** under **People** and send their invitation. Follow the [local member sign-in steps](../../docs/people.md#invite-someone-to-sign-in) in a separate browser profile to see the Fernleaf customer home.

As the owner, open **Lead follow-up** and record the customer’s inquiry. Choose **Eastside maintenance** for **Crew route**, keep the proposed site-walk task and enter a due time in UTC. Record another inquiry for **Westside commercial**. In **Staff queue**, filter by **Eastside maintenance**, then select **Export filtered inquiries (.xlsx)**. The queue and workbook should show the Eastside inquiry. After recording the first estimate request, the owner can revise its route in the inquiry detail and export the updated queue.

The existing owner-assignment, approvals and appointment controls apply. See [Adapt Strap](../../docs/ADAPT-STRAP.md) for the settings each file controls and the native backup steps.
