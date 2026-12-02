import { sha256 } from '../../modules/import-kit/src/d1/index';
import { offsetMinutes } from '../zone';
import { ImportError } from './errors';

export type Row = Record<string, unknown>;
export type SourceRow = { row: Row; location: string };

export const object = (value: unknown): Row | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Row : null;
export const label = (value: unknown, max = 160) =>
  typeof value === 'string' && value.length <= max && value.trim() ? value : null;
export const number = (value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
export const key = (value: unknown): string | null =>
  number(value, 1) !== null || typeof value === 'string' && /^[a-z\d_-]{1,100}$/i.test(value) ? String(value) : null;
export const emailOf = (value: unknown) => {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email) ? email : null;
};

export function captureError(message: string): never {
  throw new ImportError('invalid_mindbody_capture', 422, message);
}

export function rows(value: unknown, location: string): SourceRow[] {
  if (!Array.isArray(value)) captureError(`Expected an array at ${location}`);
  return value.map((value, index) => {
    const path = `${location}[${index}]`;
    const row = object(value);
    if (!row) captureError(`Expected an object at ${path}`);
    return { row, location: path };
  });
}

/** Keep the endpoint responses intact and check that every requested result page is present. */
export function paged(capture: Row, endpoint: string, field: string) {
  const responses = capture[endpoint];
  if (Array.isArray(responses) && Array.isArray(responses[0])) {
    return responses.flatMap((pages, index) => pagedQuery(pages, `${endpoint}[${index}]`, field));
  }
  return pagedQuery(responses, endpoint, field);
}

function pagedQuery(responses: unknown, endpoint: string, field: string) {
  const pages = rows(responses, endpoint);
  if (!pages.length) captureError(`Missing the ${endpoint} response, including an empty page if there were no results`);
  const records: SourceRow[] = [];
  let total: number | null = null;
  for (const {row, location} of pages) {
    const data = rows(row[field], `${location}.${field}`);
    const page = object(row.PaginationResponse);
    const expected = number(page?.TotalResults);
    if (expected === null || number(page?.RequestedOffset) !== records.length ||
      number(page?.PageSize) !== data.length || (total !== null && total !== expected) ||
      (!data.length && (expected !== 0 || pages.length !== 1))) {
      captureError(`Incomplete or inconsistent pagination at ${location}`);
    }
    total = expected;
    records.push(...data);
  }
  if (total !== records.length) captureError(`Missing result pages for ${endpoint}`);
  return records;
}

export function fingerprint(value: unknown) {
  // Commands may serialize the same file with different property order.
  return sha256(JSON.stringify(value, (_, item) => object(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    : item));
}

/** Offset-bearing times are instants. Plain local times must exist exactly once. */
export function dateTime(value: unknown, zone?: string): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(\.\d{1,7})?(Z|[+-]\d\d:\d\d)?$/.exec(value);
  if (!match) return null;
  const [, civil, fraction = '', offset] = match;
  const wall = Date.parse(civil + fraction + 'Z');
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 19) !== civil) return null;
  if (offset) {
    const at = Date.parse(value);
    return Number.isFinite(at) ? new Date(at).toISOString() : null;
  }
  if (!zone) return null;
  const offsets = new Set([-86_400_000, 0, 86_400_000].map(delta => offsetMinutes(new Date(wall + delta), zone)));
  const options = [...offsets].map(minutes => wall - minutes * 60_000).filter(at =>
    at + offsetMinutes(new Date(at), zone) * 60_000 === wall);
  return options.length === 1 ? new Date(options[0]).toISOString() : null;
}

export function cents(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const scaled = value * 100;
  const rounded = Math.round(scaled);
  return Math.abs(rounded) <= 100_000_000_000 && Math.abs(scaled - rounded) < 0.000_01 ? rounded : null;
}
