import type { Transaction } from './store';
import { id, instant, integer, insist, humanOwner, list, now, record, type RecordData } from './types';

export function saveRetailCommissionRule(tx: Transaction, input: Record<string, unknown>) {
  humanOwner(tx.who);
  insist(input.id === undefined, 'commission_rules_are_immutable', 409);
  const sku = record(tx.state, input.skuId, 'sku');
  const mode = input.mode;
  insist(mode === 'flat' || mode === 'percentage', 'invalid_commission_mode');
  const rate = mode === 'flat'
    ? { amountCents: integer(input.amountCents, 'commission_cents', 0, 100_000_000) }
    : { basisPoints: integer(input.basisPoints, 'commission_basis_points', 0, 10_000) };
  const effectiveAt = instant(input.effectiveAt, 'effective_at'), createdAt = now();
  insist(effectiveAt > createdAt, 'commission_rule_must_be_future', 409);
  insist(!list(tx.state, 'retailCommissionRule').some(rule => rule.skuId === sku.id && rule.effectiveAt === effectiveAt),
    'commission_rule_effective_at_exists', 409);
  const rule = { id: id(), skuId: sku.id, mode, ...rate, effectiveAt, createdAt, createdBy: tx.who.id };
  tx.future(effectiveAt);
  tx.put('retailCommissionRule', rule);
  return rule;
}

const commissionId = (sourceId: string) => 'retail-commission:' + sourceId;

/** Round a nonnegative proportion half up in whole cents. */
function proportionalCents(amountCents: number, part: number, whole: number) {
  const denominator = BigInt(whole);
  return Number((BigInt(amountCents) * BigInt(part) + denominator / 2n) / denominator);
}

export function earnRetailCommission(tx: Transaction, sale: RecordData) {
  const rule = list(tx.state, 'retailCommissionRule')
    .filter(rule => rule.skuId === sale.skuId && rule.effectiveAt <= sale.createdAt)
    .sort((a, b) => b.effectiveAt.localeCompare(a.effectiveAt))[0];
  if (!rule) return;

  const amountCents = rule.mode === 'flat'
    ? rule.amountCents * sale.quantity
    : proportionalCents(sale.amountCents, rule.basisPoints, 10_000);
  tx.put('retailCommission', {
    id: commissionId(sale.id), kind: 'retail-sale', retailSaleId: sale.id, retailReturnId: null,
    commissionRuleId: rule.id, skuId: sale.skuId, name: sale.name, variant: sale.variant,
    staffId: tx.who.personId ?? null, actorId: sale.actorId,
    mode: rule.mode, amountPerUnitCents: rule.amountCents ?? null, basisPoints: rule.basisPoints ?? null,
    quantity: sale.quantity, netRetailCents: sale.amountCents, amountCents, createdAt: sale.createdAt,
  });
}

export function reverseRetailCommission(tx: Transaction, sale: RecordData, returned: RecordData, priorQuantity: number) {
  const original = tx.state.records.get(commissionId(sale.id))?.data;
  if (!original) return;

  // Cumulative rounding returns every cent of the original earning on a full return.
  const previous = proportionalCents(original.amountCents, priorQuantity, sale.quantity);
  const cumulative = proportionalCents(original.amountCents, priorQuantity + returned.quantity, sale.quantity);
  tx.put('retailCommission', {
    ...original, id: commissionId(returned.id), kind: 'retail-return', retailReturnId: returned.id,
    quantity: returned.quantity, netRetailCents: -returned.amountCents,
    amountCents: previous - cumulative, createdAt: returned.createdAt,
  });
}
