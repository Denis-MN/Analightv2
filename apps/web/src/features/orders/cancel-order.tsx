// Cancels one order of a visit (REQ-ORD-06, D-114). Also opened from the workbench
// (W-07). Once a test has a result it is too late, and the API says so.
import { cancelOrder } from '@labflow/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { visitsKey, type Visit } from '../../shared/data/visits.js';
import { call, isApiError } from '../../shared/lib/api.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Field } from '../../shared/ui/field.js';
import { FormDialog } from '../../shared/ui/form-dialog.js';
import { toast } from '../../shared/ui/toast.js';

export function CancelOrderDialog({
  labId,
  order,
  last,
  onClose,
}: {
  readonly labId: string;
  readonly order: Pick<Visit['orders'][number], 'id' | 'name' | 'isPackage'>;
  /** The only one left on the visit. */
  readonly last: boolean;
  readonly onClose: () => void;
}) {
  const client = useQueryClient();
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<{ reason?: string }>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => client.invalidateQueries({ queryKey: visitsKey(labId) });
  const submit = async (): Promise<void> => {
    const short = reason.trim().length < 3;
    setErrors(short ? { reason: 'Say why, in a few words.' } : {});
    if (short) return;
    setBusy(true);
    setProblem(null);
    try {
      await call(cancelOrder, { params: { labId, orderId: order.id }, body: { reason } });
      await refresh();
      toast('Order cancelled');
      onClose();
    } catch (error) {
      if (isApiError(error, 'VALIDATION_FAILED')) setErrors({ reason: 'Check the reason.' });
      else setProblem(actionError(error));
      if (isApiError(error, 'ORDER_STATE_CONFLICT', 'ORDER_PAID', 'ORDER_HAS_RESULTS'))
        void refresh();
      setBusy(false);
    }
  };
  return (
    <FormDialog
      title={`Cancel ${order.name}?`}
      description={
        last
          ? 'This is the last order on the visit, so the invoice is cancelled too. The order stays on the visit, with your reason.'
          : `It comes off the invoice. ${order.isPackage ? 'All its tests are cancelled. ' : ''}The order stays on the visit, with your reason.`
      }
      place="small"
      dirty={false}
      busy={busy}
      problem={problem}
      submitLabel="Cancel order"
      closeLabel="Keep it"
      errors={errors}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      <Field
        label="Reason"
        maxLength={200}
        hint="Finance can see this. Don't write clinical details."
        value={reason}
        error={errors.reason}
        onChange={(e) => {
          setReason(e.target.value);
          setErrors({});
        }}
      />
    </FormDialog>
  );
}
