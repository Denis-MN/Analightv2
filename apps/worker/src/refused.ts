/** A job that can never succeed. It goes to the dead queue without a retry. */
export class JobRefused extends Error {
  override readonly name = 'JobRefused';
  constructor(readonly code: 'OUTBOX_NOT_FOUND' | 'SEALED_UNREADABLE') {
    super(code);
  }
}
