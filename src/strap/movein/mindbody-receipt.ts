import { fingerprint, key, type Row, type SourceRow } from './mindbody-capture';

const entities = ['clients', 'staff', 'locations', 'classes', 'classPacks', 'bookings', 'attendance', 'waitlist', 'balances'] as const;
export type Entity = (typeof entities)[number];
type Count = { in: number; carried: number; reportedNotCarried: number };

export class MindbodyReceipt {
  counts = Object.fromEntries(entities.map(entity => [entity, {in:0, carried:0, reportedNotCarried:0}])) as Record<Entity, Count>;
  readonly issues = new Map<string, {entity: Entity; reason: string; fields?: string[]; locations: string[]}>();

  report(entity: Entity, location: string, reason: string, fields?: string[]) {
    const group = JSON.stringify([entity, reason, fields]);
    const existing = this.issues.get(group);
    if (existing) existing.locations.push(location);
    else this.issues.set(group, {entity, reason, ...(fields ? {fields} : {}), locations:[location]});
  }

  unused(entity: Entity, source: SourceRow, mapped: string[], row: Row = source.row) {
    const fields = Object.keys(row).filter(field => !mapped.includes(field) && row[field] != null && row[field] !== '' &&
      !(Array.isArray(row[field]) && (row[field] as unknown[]).length === 0)).sort();
    if (fields.length) this.report(entity, source.location, 'fields_without_native_mapping', fields);
  }

  count(entity: Entity, location: string, reason?: string) {
    const count = this.counts[entity];
    count.in++;
    if (reason) {
      count.reportedNotCarried++;
      this.report(entity, location, reason);
    } else count.carried++;
  }

  /** Repeated rows are accounted for. Conflicting copies are all withheld. */
  unique(entity: Entity, sources: SourceRow[], identify: (row: Row) => string | null = row => key(row.Id), rejected?: (location: string, reason: string) => void) {
    const reject = (location: string, reason: string) => {
      this.count(entity, location, reason);
      rejected?.(location, reason);
    };
    const groups = new Map<string, SourceRow[]>();
    for (const source of sources) {
      const id = identify(source.row);
      if (!id) {
        reject(source.location, 'invalid_source_id');
        continue;
      }
      const group = groups.get(id) ?? [];
      group.push(source);
      groups.set(id, group);
    }
    const unique = new Map<string, SourceRow>();
    for (const [id, [first, ...repeats]] of groups) {
      if (repeats.some(source => fingerprint(source.row) !== fingerprint(first.row))) {
        for (const source of [first, ...repeats]) reject(source.location, 'conflicting_source_id');
        continue;
      }
      unique.set(id, first);
      for (const source of repeats) reject(source.location, 'duplicate_source_row');
    }
    return unique;
  }

  result() {
    return {counts:this.counts, issues:[...this.issues.values()]};
  }
}
