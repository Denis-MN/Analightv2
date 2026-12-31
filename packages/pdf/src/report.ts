// What a report says (P1-11a). REQ-REP-02, REQ-REP-03, REQ-LAB-09, REQ-ORD-07, D-105,
// D-119. The server fills this from the stored snapshot. Every text is plain text and
// ready to print: dates, ages and ranges are written before they come here.

/** The key of a picture that is handed to the PDF next to this, with its size. */
export interface Picture {
  readonly key: string;
  readonly width: number;
  readonly height: number;
}

export type Flag = 'normal' | 'high' | 'low' | 'critical_high' | 'critical_low';

export interface ReportTest {
  readonly name: string;
  readonly specimen: string | null;
  readonly kind: 'number' | 'binary' | 'text';
  /** positive or negative for a binary test. */
  readonly value: string;
  readonly unit: string | null;
  readonly range: string | null;
  readonly flag: Flag | null;
  readonly explanation: string | null;
  readonly note: string | null;
  /** Printed as "was …". null: not changed by this version. */
  readonly was: string | null;
}

export interface Signer {
  readonly name: string;
  readonly title: string | null;
  readonly registrationNumber: string | null;
  /** Only the picture kept with this person's own approval (REQ-REP-03). */
  readonly signature: Picture | null;
  /** Named when the visit has more than one signer on this side. */
  readonly tests: readonly string[];
}
export interface Approver extends Signer {
  /** released: "No separate approval", by the Technician under this Doctor. */
  readonly step: 'approved' | 'released';
  /** Two-step: who checked it, and what the lab calls that role. */
  readonly checkedBy: { readonly name: string; readonly role: string } | null;
}

export interface Report {
  readonly lab: {
    readonly name: string;
    readonly logo: Picture | null;
    readonly header: string | null;
    readonly address: string | null;
    readonly contact: string | null;
    readonly footer: string | null;
  };
  readonly patient: {
    readonly name: string;
    readonly number: string;
    readonly ageAndSex: string;
    readonly phone: string | null;
  };
  readonly referredBy: string;
  readonly facility: string | null;
  readonly collected: string | null;
  readonly reportDate: string;
  readonly sections: readonly {
    readonly title: string;
    readonly tests: readonly ReportTest[];
  }[];
  /** Tests of the visit not approved yet. Any: this is an interim report (D-119). */
  readonly waiting: readonly string[];
  readonly amended: {
    readonly issued: string;
    readonly replaces: { readonly version: number; readonly issued: string };
    readonly changes: readonly { readonly test: string; readonly reason: string }[];
    readonly approvedBy: readonly string[];
  } | null;
  readonly enteredBy: readonly Signer[];
  readonly approvedBy: readonly Approver[];
  /** null: a preview before release. No number, no signatures, no QR. */
  readonly official: {
    readonly number: string;
    readonly version: number;
    readonly issued: string;
    /** What the QR holds: an address with a token, and nothing about the patient. */
    readonly checkUrl: string;
  } | null;
}
