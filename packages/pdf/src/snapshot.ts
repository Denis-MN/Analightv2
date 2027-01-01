// From the stored snapshot to a report ready to print (P1-11b, REQ-REP-02 to 04). The
// snapshot is app.report_snapshot() in migration 0036. The same snapshot always gives
// the same report, so nothing here looks at the clock or at anything else.
import type { Approver, Flag, Picture, Report, ReportTest, Signer } from './report.js';

interface Limits {
  readonly low: string | null;
  readonly high: string | null;
}
interface SnapshotTest {
  readonly name: string;
  readonly category: string | null;
  readonly specimen: string;
  readonly kind: ReportTest['kind'];
  readonly value: string;
  readonly unit: string | null;
  readonly range: Limits | null;
  readonly flag: Flag | null;
  readonly explanation: string | null;
  readonly note: string | null;
  /** Why it was amended, and the value that went out before. null: it wasn't. */
  readonly reason: string | null;
  readonly before: string | null;
  readonly enteredBy: { readonly id: string; readonly name: string; readonly title: string | null };
  readonly approvedBy: {
    readonly step: Approver['step'];
    readonly name: string;
    readonly title: string | null;
    readonly registrationNumber: string | null;
    readonly signatureFileId: string | null;
    readonly checkedBy: string | null;
  };
}
export interface SnapshotLab {
  readonly name: string;
  readonly address: string | null;
  readonly city: string | null;
  readonly poBox: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly logoFileId: string | null;
  readonly header: string | null;
  readonly footer: string | null;
}
export interface Snapshot {
  readonly lab: SnapshotLab & {
    /** What the lab calls whoever checks. */
    readonly labManager: string;
  };
  readonly patient: {
    readonly name: string;
    readonly number: string;
    readonly sex: string;
    readonly phone: string | null;
    readonly ageMonths: number;
    readonly ageEstimated: boolean;
  };
  readonly requestedBy: string | null;
  readonly facility: string | null;
  readonly collected: string;
  readonly reportDate: string;
  readonly issued: string;
  readonly tests: readonly SnapshotTest[];
  readonly waiting: readonly string[];
  readonly replaces: { readonly version: number; readonly issued: string } | null;
}

/** The files a report draws. Their keys in `pictures`. */
export function filesOf({ lab, tests }: Snapshot): string[] {
  const all = [lab.logoFileId, ...tests.map((t) => t.approvedBy.signatureFileId)];
  return [...new Set(all.filter((id) => id !== null))];
}

const joined = (parts: readonly (string | null | false)[], by: string): string | null =>
  parts.filter((p) => p !== null && p !== false && p !== '').join(by) || null;
export const phone = (n: string): string =>
  n.replace(/^(\+254)(\d{3})(\d{3})(\d{3})$/, '$1 $2 $3 $4');
const SEX: Readonly<Record<string, string>> = { female: 'Female', male: 'Male', other: 'Other' };

/** Months for a child under two (REQ-PAT-02), years after that. */
function age(months: number, estimated: boolean): string {
  const [n, unit] = months < 24 ? [months, 'month'] : [Math.floor(months / 12), 'year'];
  return `${estimated ? 'About ' : ''}${String(n)} ${unit}${n === 1 ? '' : 's'}`;
}
const limits = ({ low, high }: Limits): string =>
  low !== null && high !== null
    ? `${low} to ${high}`
    : low !== null
      ? `${low} or more`
      : `Up to ${high ?? ''}`;

/** One block for each person, with the tests that are theirs. */
function grouped<S extends Signer>(
  tests: readonly SnapshotTest[],
  signer: (t: SnapshotTest) => { readonly key: string; readonly who: Omit<S, 'tests'> },
): S[] {
  const found = new Map<string, { who: Omit<S, 'tests'>; tests: string[] }>();
  for (const t of tests) {
    const { key, who } = signer(t);
    const one = found.get(key) ?? { who, tests: [] };
    one.tests.push(t.name);
    found.set(key, one);
  }
  return [...found.values()].map(({ who, tests: names }) => ({ ...who, tests: names }) as unknown as S); // prettier-ignore
}

export interface Issue {
  readonly number: string;
  readonly version: number;
  readonly amended: boolean;
  readonly checkUrl: string;
  /** The size of each picture that filesOf() named. */
  readonly sizes: ReadonlyMap<string, Omit<Picture, 'key'>>;
}

/** The lab as a letterhead prints it. */
export function labOf(
  lab: SnapshotLab,
  sizes: ReadonlyMap<string, Omit<Picture, 'key'>>,
): Report['lab'] {
  const logo = lab.logoFileId === null ? undefined : sizes.get(lab.logoFileId);
  if (lab.logoFileId !== null && !logo) throw new Error('a picture of this report is missing');
  return {
    name: lab.name,
    logo: logo && lab.logoFileId !== null ? { key: lab.logoFileId, ...logo } : null,
    header: lab.header,
    address: joined([lab.address, lab.poBox !== null && `P.O. Box ${lab.poBox}`, lab.city], ', '),
    contact: joined([lab.phone !== null && `Tel: ${phone(lab.phone)}`, lab.email], ' · '),
    footer: lab.footer,
  };
}

export function reportFrom(s: Snapshot, issue: Issue): Report {
  const picture = (key: string | null): Picture | null => {
    if (key === null) return null;
    const size = issue.sizes.get(key);
    // A report without a signature it should have must never be made.
    if (!size) throw new Error('a picture of this report is missing');
    return { key, ...size };
  };
  const changed = (t: SnapshotTest) => issue.amended && t.reason !== null;
  const titles = [...new Set(s.tests.map((t) => t.category ?? 'Other tests'))];
  return {
    lab: labOf(s.lab, issue.sizes),
    patient: {
      name: s.patient.name,
      number: s.patient.number,
      ageAndSex: `${age(s.patient.ageMonths, s.patient.ageEstimated)} / ${SEX[s.patient.sex] ?? 'Other'}`,
      phone: s.patient.phone === null ? null : phone(s.patient.phone),
    },
    referredBy: s.requestedBy ?? 'Self',
    facility: s.facility,
    collected: s.collected,
    reportDate: s.reportDate,
    sections: titles.map((title) => ({
      title,
      tests: s.tests
        .filter((t) => (t.category ?? 'Other tests') === title)
        .map((t) => ({
          name: t.name,
          specimen: t.specimen,
          kind: t.kind,
          value: t.value,
          unit: t.unit,
          range: t.range && limits(t.range),
          flag: t.flag,
          explanation: t.explanation,
          note: t.note,
          was: changed(t) && t.before !== t.value ? t.before : null,
        })),
    })),
    waiting: s.waiting,
    amended:
      issue.amended && s.replaces
        ? {
            issued: s.issued,
            replaces: s.replaces,
            changes: s.tests.filter(changed).map((t) => ({ test: t.name, reason: t.reason ?? '' })),
            approvedBy: [...new Set(s.tests.filter(changed).map((t) => t.approvedBy.name))],
          }
        : null,
    enteredBy: grouped<Signer>(s.tests, ({ enteredBy: { id, name, title } }) => ({
      key: id,
      // They didn't approve, so their signature isn't here (REQ-REP-03).
      who: { name, title, registrationNumber: null, signature: null },
    })),
    approvedBy: grouped<Approver>(s.tests, ({ approvedBy: a }) => ({
      key: JSON.stringify(a),
      who: {
        name: a.name,
        title: a.title,
        registrationNumber: a.registrationNumber,
        signature: picture(a.signatureFileId),
        step: a.step,
        checkedBy: a.checkedBy === null ? null : { name: a.checkedBy, role: s.lab.labManager },
      },
    })),
    official: {
      number: issue.number,
      version: issue.version,
      issued: s.issued,
      checkUrl: issue.checkUrl,
    },
  };
}
