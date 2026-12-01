# Inquiry and conversion funnel

Open **Lead follow-up** as the studio owner. An inquiry can retain its actual source, such as a phone inquiry or community event. Leave the source empty when it is unknown. The source is captured with the inquiry and retained in its original event; later follow-up edits do not rewrite it.

The funnel counts each member under their first retained inquiry, ordered by creation instant and then ID. Further inquiries retain their own sources and histories but do not count the member's acquisition or visits again. Source filters match the exact trimmed source. Members without a source remain visible as **Unknown source**. The owner can read the same projection at `GET /api/strap/reports/leads?funnelSource=Phone`.

Recorded intro bookings and external membership outcomes drill through the inquiry history. These are recorded pipeline facts, not intro purchases or native membership conversions. Visits come from current corrected attended bookings whose classes have started since the first retained inquiry, through the report instant inclusive. Two visits constitute repeat attendance; future check-ins, no-shows, excused and canceled bookings do not count. The visit links open their authoritative rosters.

Intro purchases count confirmed sales from the first inquiry through the report time. A purchased finite membership offer tied to that intro or a first recurring invoice issued directly after the intro pack confirms conversion. The report counts converted members once. A member who accepts recurring terms appears as awaiting the first invoice until the invoice issues. An intro lapses at its retained expiry if it has no confirmed conversion or accepted agreement awaiting an invoice. The member rows link to the exact sale, agreement, offer or invoice.

**Billed** totals the original charges for the linked intro sales and conversions. **Collected** totals the positive receipts explicitly allocated to those charges, including partial allocations. Charge and receipt links open the corresponding ledger records. Unallocated receipts, unrelated charges, refunds and later renewal invoices are excluded from these totals.

Incomplete follow-ups are current inquiries outside the membership and lost stages. An overdue follow-up has a due instant before the report time. Lost remains an owner-recorded inquiry outcome. RPT-005 remains partial while campaign execution, cost and campaign-attributed revenue are unavailable.
