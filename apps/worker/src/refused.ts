/** A job that can never succeed. It goes to the dead queue without a retry. */
export class JobRefused extends Error {
  override readonly name = 'JobRefused';
  constructor(
    readonly code:
      | 'OUTBOX_NOT_FOUND'
      | 'SEALED_UNREADABLE'
      | 'WRONG_QUEUE'
      | 'REPORT_NOT_FOUND'
      | 'INVOICE_NOT_FOUND'
      | 'ANCHOR_MISSING'
      | 'ANCHOR_UNREADABLE'
      | 'BAD_ADDRESS'
      | 'NO_SUCH_MAILBOX',
  ) {
    super(code);
  }
}
