// What is typed in the test editor, and what it becomes (W-17). The contract
// checks it, so the page and the API never disagree. REQ-CAT-01, 02, D-64, D-105.
import {
  createCatalogItem,
  rangeProblems,
  type RangeProblem,
  type SentBodyOf,
  type TestKind,
} from '@labflow/contracts';
import type { Item } from '../../shared/data/catalogue.js';

export type Details = SentBodyOf<typeof createCatalogItem>;

export interface RangeForm {
  /** For React only. */
  readonly key: string;
  /** '' is Everyone. */
  readonly sex: string;
  readonly from: string;
  readonly to: string;
  readonly ages: string;
  readonly low: string;
  readonly high: string;
  readonly veryLow: string;
  readonly veryHigh: string;
}
export interface TestForm {
  readonly code: string;
  readonly name: string;
  readonly kind: TestKind;
  readonly categoryId: string;
  readonly subcategoryId: string;
  readonly unit: string;
  readonly specimen: string;
  /** Typing one that isn't on the list. */
  readonly otherSpecimen: boolean;
  readonly explanation: string;
  readonly turnaround: string;
  readonly price: string;
  readonly ranges: readonly RangeForm[];
  readonly tests: readonly string[];
}
/** By field, and "ranges/0" for the first range. */
export type FormErrors = Readonly<Record<string, string>>;

export const newRange = (): RangeForm => ({
  key: crypto.randomUUID(),
  sex: '',
  from: '0',
  to: '',
  ages: 'years',
  low: '',
  high: '',
  veryLow: '',
  veryHigh: '',
});
export const emptyTest = (categoryId: string): TestForm => ({
  code: '',
  name: '',
  kind: 'number',
  categoryId,
  subcategoryId: '',
  unit: '',
  specimen: '',
  otherSpecimen: false,
  explanation: '',
  turnaround: '',
  price: '',
  ranges: [],
  tests: [],
});

export function formOf(item: Item): TestForm {
  return {
    code: item.code,
    name: item.name,
    kind: item.kind,
    categoryId: item.categoryId,
    subcategoryId: item.subcategoryId ?? '',
    unit: item.unit ?? '',
    specimen: item.specimen ?? '',
    otherSpecimen: false,
    explanation: item.explanation ?? '',
    turnaround: item.turnaroundHours === null ? '' : String(item.turnaroundHours),
    price: item.price?.replace(/\.00$/, '') ?? '',
    ranges: item.ranges.map((r, i) => {
      const years = r.fromMonths % 12 === 0 && (r.toMonths ?? 0) % 12 === 0;
      const age = (months: number): string => String(years ? months / 12 : months);
      return {
        key: String(i),
        sex: r.sex ?? '',
        from: age(r.fromMonths),
        to: r.toMonths === null ? '' : age(r.toMonths),
        ages: years ? 'years' : 'months',
        low: r.low ?? '',
        high: r.high ?? '',
        veryLow: r.veryLow ?? '',
        veryHigh: r.veryHigh ?? '',
      };
    }),
    tests: item.tests.map((t) => t.id),
  };
}

const TEXT: Readonly<Record<string, string>> = {
  code: 'Enter a code, 20 characters at most',
  name: 'Enter the name of the test',
  categoryId: 'Pick a category',
  subcategoryId: 'Pick a subcategory of this category',
  unit: 'Check the unit, 30 characters at most',
  specimen: 'Enter the specimen, 60 characters at most',
  explanation: 'Use 40 lines and 2,000 characters at most',
  turnaroundHours: 'Enter whole hours, from 1 to 2160',
  price: 'Enter an amount like 1500 or 1500.50',
  tests: 'Add at least one test',
};
const RANGE_TEXT: Readonly<Record<RangeProblem, string>> = {
  age_order: 'The second age must be higher than the first',
  no_limits: 'Enter a low or a high',
  limit_order: 'Check the limits. They must go up: critical low, low, high, critical high',
  overlap: 'This overlaps another range for the same sex',
};
const AGES = 'Enter ages as whole numbers, 130 years at most';
const LIMITS = 'Enter limits as numbers, like 4.5';

/** The key in FormErrors for a path in the body, ours or the API's. */
export const fieldAt = (path: string): string => {
  const [field = '', at] = path.split('/');
  return field === 'ranges' && at !== undefined ? `ranges/${at}` : field;
};
export const errorText = (path: string, fallback: string): string =>
  TEXT[path] ?? (/\/(from|to)Months$/.test(path) ? AGES : path.startsWith('ranges/') ? LIMITS : fallback); // prettier-ignore

const orNull = (typed: string): string | null => (typed.trim() === '' ? null : typed.trim());
/** NaN is refused by the contract, so a word typed as an age is an error there. */
const whole = (typed: string): number => (/^\d{1,5}$/.test(typed.trim()) ? Number(typed) : NaN);
export const priceOf = (typed: string): string | null => orNull(typed.replace(/[,\s]/g, ''));

export type Checked =
  | { readonly ok: true; readonly details: Details }
  | { readonly ok: false; readonly errors: FormErrors };

export function check(form: TestForm): Checked {
  const { kind } = form;
  const parsed = createCatalogItem.body.safeParse({
    code: form.code,
    name: form.name,
    kind,
    categoryId: form.categoryId,
    subcategoryId: orNull(form.subcategoryId),
    unit: kind === 'number' ? orNull(form.unit) : null,
    // Asked to type one and left it empty: '' is refused, null would pass.
    specimen:
      kind === 'package' ? null : form.otherSpecimen ? form.specimen : orNull(form.specimen),
    explanation: orNull(form.explanation),
    turnaroundHours: form.turnaround.trim() === '' ? null : whole(form.turnaround),
    price: priceOf(form.price),
    ranges:
      kind === 'number'
        ? form.ranges.map((r) => {
            const months = (typed: string) => whole(typed) * (r.ages === 'years' ? 12 : 1);
            return {
              sex: orNull(r.sex),
              fromMonths: r.from.trim() === '' ? 0 : months(r.from),
              toMonths: r.to.trim() === '' ? null : months(r.to),
              low: orNull(r.low),
              high: orNull(r.high),
              veryLow: orNull(r.veryLow),
              veryHigh: orNull(r.veryHigh),
            };
          })
        : [],
    tests: kind === 'package' ? form.tests : [],
  });
  const errors: Record<string, string> = {};
  for (const issue of parsed.error?.issues ?? []) {
    const path = issue.path.join('/');
    errors[fieldAt(path)] ??= errorText(path, issue.message);
  }
  if (parsed.success) {
    for (const [i, problem] of rangeProblems(parsed.data.ranges)) {
      errors[`ranges/${String(i)}`] = RANGE_TEXT[problem];
    }
    if (kind === 'package' && form.tests.length === 0) errors['tests'] = TEXT['tests'] ?? '';
  }
  return parsed.success && Object.keys(errors).length === 0
    ? { ok: true, details: parsed.data }
    : { ok: false, errors };
}
