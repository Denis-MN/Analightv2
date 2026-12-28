// W-09 in a lab without a separate approval (REQ-SET-09, REQ-LAB-09): only old links get here.
import { useTitle } from '../../shared/lib/hooks.js';

export function ApprovalsOff() {
  useTitle('Approvals');
  return (
    <div>
      <h1 className="text-h1">Approvals</h1>
      <p className="text-muted">
        Your lab doesn&apos;t use separate approval. Technicians release results.
      </p>
    </div>
  );
}
