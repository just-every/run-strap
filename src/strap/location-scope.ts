// STUDIO-002: which location a ledger row or class belongs to, from the retained records alone.
// A charge or receipt belongs to the location named on it, else the class of the booking it was assessed on,
// else the sale location of its pack, else the original location. Reports and the manager's scope share this.
import { list, type RecordData, type State } from './domain/types'

type Row = RecordData
export interface Ledger { classes: Row[]; bookings: Row[]; packs: Row[]; charges: Row[]; renewalLocations?: Map<string,string|null> }
const byId = (rows: Row[], id: unknown) => rows.find(row => row.id === id)

export function renewalInvoiceLocation(state: State, invoice: Row): string | null {
  const charge = state.records.get(invoice.chargeId)?.data
  const pack = state.records.get(invoice.packId)?.data
  const terms = state.records.get(invoice.recurringTermsId)?.data
  const original = terms && state.records.get(terms.packId)?.data
  return invoice.locationId ?? charge?.locationId ?? pack?.locationId ?? terms?.locationId ?? original?.locationId ?? null
}

/** Existing native renewals may retain their sale location only on the original pack. */
export function renewalPackLocations(state: State): Map<string,string|null> {
  return new Map(list(state,'recurringInvoice').map(invoice => [invoice.packId,renewalInvoiceLocation(state,invoice)]))
}

export function ledgerLocation(row: Row, ledger: Ledger): string | null {
  if (row.locationId) return row.locationId
  const charge = row.chargeId ? byId(ledger.charges, row.chargeId) : row.reversesChargeId ? byId(ledger.charges, row.reversesChargeId) : row
  const booking = byId(ledger.bookings, row.bookingId ?? charge?.bookingId)
  const entry = byId(ledger.classes, row.classId ?? charge?.classId ?? booking?.classId)
  if (entry) return entry.locationId ?? 'studio'
  const packId = row.packId ?? charge?.packId ?? booking?.packId
  const pack = byId(ledger.packs,packId)
  const renewalLocation = ledger.renewalLocations?.get(packId ?? row.id)
  return renewalLocation === undefined ? pack?.locationId ?? 'studio' : renewalLocation
}
export const zoneOfLocation = (locations: Row[] | undefined, id: string | null, fallback: string) => locations?.find(l => l.id === id)?.timeZone ?? fallback
