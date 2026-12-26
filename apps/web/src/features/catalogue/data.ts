// The lab's catalogue (W-17, W-18). No patient data here. Every key starts with
// ['lab', labId, 'catalog'], so one call brings all of it up to date.
import {
  getCatalog,
  getCatalogItem,
  type AnswerOf,
  type labContext,
  type TestKind,
} from '@labflow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { call } from '../../shared/lib/api.js';

export type ActiveLab = AnswerOf<typeof labContext>;
export type Catalogue = AnswerOf<typeof getCatalog>;
export type Row = Catalogue['items'][number];
export type Category = Catalogue['categories'][number];
export type Item = AnswerOf<typeof getCatalogItem>;

export const catalogueKey = (labId: string) => ['lab', labId, 'catalog'] as const;

export const catalogueQuery = (labId: string) =>
  queryOptions({
    queryKey: [...catalogueKey(labId), 'all'],
    queryFn: () => call(getCatalog, { params: { labId } }),
  });
export const itemQuery = (labId: string, itemId: string) =>
  queryOptions({
    queryKey: [...catalogueKey(labId), 'one', itemId],
    queryFn: () => call(getCatalogItem, { params: { labId, itemId } }),
  });

export const KIND_LABELS: Readonly<Record<TestKind, string>> = {
  number: 'Number with range',
  binary: 'Positive or negative',
  text: 'Text',
  package: 'Package of tests',
};
/** "Number, mmol/L", as in the list. */
export const kindLabel = ({ kind, unit }: Pick<Row, 'kind' | 'unit'>): string =>
  kind === 'number'
    ? `Number${unit === null ? '' : `, ${unit}`}`
    : kind === 'package'
      ? 'Package'
      : KIND_LABELS[kind];

export const testsLabel = (n: number): string => `${String(n)} ${n === 1 ? 'test' : 'tests'}`;

/** "KES 1,500", and "KES 1,500.50" when there are cents. From text, so no rounding. */
export function priceLabel(price: string): string {
  const [whole = '', cents = '00'] = price.split('.');
  return `KES ${whole.replace(/\B(?=(\d{3})+$)/g, ',')}${cents === '00' ? '' : `.${cents}`}`;
}

const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
export const dayLabel = (moment: string): string => day.format(new Date(moment));

/** Whose code or name has the words, in one category or all of them. */
export function find(
  items: readonly Row[],
  words: string,
  categoryId: string | null,
  inactive: boolean,
): Row[] {
  const parts = words.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((i) => {
    const text = `${i.code} ${i.name}`.toLowerCase();
    return (
      (inactive || i.active) &&
      (categoryId === null || i.categoryId === categoryId) &&
      parts.every((p) => text.includes(p))
    );
  });
}
