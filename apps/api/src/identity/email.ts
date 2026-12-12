// Identity emails (architecture/21 section 7). P0-07 defines the messages and
// the sender interface. P0-11 adds the SMTP adapter and the reviewed wording.
// No patient data in any email (D-34, REQ-CMP-04). Links carry their token
// after "#", so it never reaches a server log.
export type AuthEmail =
  | { kind: 'verify_email'; to: string; link: string }
  | { kind: 'account_exists'; to: string; signInLink: string; resetLink: string }
  | { kind: 'reset_password'; to: string; link: string }
  | { kind: 'password_changed'; to: string }
  | { kind: 'failed_sign_ins'; to: string }
  | { kind: 'session_reuse'; to: string }
  // P0-08. Lab name and inviter name only, never patient data.
  | { kind: 'invitation'; to: string; link: string; labName: string; inviterName: string };

export interface EmailSender {
  send(message: AuthEmail): Promise<void>;
}

/** Tests read what would have been sent. */
export class MemoryOutbox implements EmailSender {
  readonly sent: AuthEmail[] = [];
  send(message: AuthEmail): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }
  last(kind: AuthEmail['kind'], to?: string): AuthEmail | undefined {
    return this.sent.filter((m) => m.kind === kind && (to === undefined || m.to === to)).at(-1);
  }
}

/** Until P0-11: accepts and drops every message. */
export const notSending: EmailSender = { send: () => Promise.resolve() };
