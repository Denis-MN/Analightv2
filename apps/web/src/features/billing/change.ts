// Every change of an invoice goes the same way: send, load again, say so, close.
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { billingKey } from '../../shared/data/billing.js';
import { visitsKey } from '../../shared/data/visits.js';
import { isApiError, type ApiError } from '../../shared/lib/api.js';
import { actionError } from '../../shared/lib/step-up.js';
import { toast } from '../../shared/ui/toast.js';

export function useChange(labId: string) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: billingKey(labId) }),
      // The visit shows the total and the status too.
      client.invalidateQueries({ queryKey: visitsKey(labId) }),
    ]);
  /** wrong: what a field did, when the API names one. */
  const run = async (
    send: () => Promise<unknown>,
    said: string,
    wrong: (error: ApiError) => void,
  ): Promise<boolean> => {
    setBusy(true);
    setProblem(null);
    try {
      await send();
      await refresh();
      toast(said);
      return true;
    } catch (error) {
      if (isApiError(error, 'VALIDATION_FAILED')) wrong(error);
      else setProblem(actionError(error));
      // Someone else changed it. Show it as it is now.
      if (isApiError(error) && error.status >= 400 && error.status < 500) void refresh();
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, problem, run };
}
