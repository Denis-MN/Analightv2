// Moving categories and subcategories (W-18, REQ-CAT-03).
import type { Category } from '../../shared/data/catalogue.js';

/** A category, or a subcategory inside its own category. */
export interface Place {
  readonly categoryId: string;
  readonly subcategoryId: string | null;
}
export const samePlace = (a: Place | null, b: Place): boolean =>
  a?.categoryId === b.categoryId && a.subcategoryId === b.subcategoryId;

/** The names next to each other in the list this place is in. */
export function siblings(
  all: readonly Category[],
  { categoryId, subcategoryId }: Place,
): readonly { readonly id: string; readonly name: string }[] {
  return subcategoryId === null ? all : (all.find((c) => c.id === categoryId)?.subcategories ?? []);
}
export const indexOf = (all: readonly Category[], place: Place): number =>
  siblings(all, place).findIndex((s) => s.id === (place.subcategoryId ?? place.categoryId));

function put<T>(list: readonly T[], from: number, to: number): T[] {
  const rest = list.filter((_, i) => i !== from);
  return [...rest.slice(0, to), ...list.slice(from, from + 1), ...rest.slice(to)];
}
/** The same list when it is already there, or can't go further. */
export function moveTo(all: Category[], place: Place, to: number): Category[] {
  const from = indexOf(all, place);
  if (from < 0 || to === from || to < 0 || to >= siblings(all, place).length) return all;
  if (place.subcategoryId === null) return put(all, from, to);
  return all.map((c) =>
    c.id === place.categoryId ? { ...c, subcategories: put(c.subcategories, from, to) } : c,
  );
}
