// Saving a settings page (W-20 shared shell).
import { updateLabSettings, type FieldError, type SentBodyOf } from '@labflow/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { actionError } from '../../shared/lib/step-up.js';
import { LinkButton } from '../../shared/ui/button.js';
import { ErrorNote } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import { settingsQuery, type LabSettings } from './data.js';

export type Changes = Omit<SentBodyOf<typeof updateLabSettings>, 'version'>;

export interface FormProps {
  readonly settings: LabSettings;
  readonly readOnly: boolean;
  readonly onSaved: () => Promise<void>;
}

export function useSave({ settings, onSaved }: Pick<FormProps, 'settings' | 'onSaved'>) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const { queryKey } = settingsQuery(settings.id);

  const save = async (changes: Changes): Promise<readonly FieldError[]> => {
    setBusy(true);
    setError(null);
    setConflict(false);
    try {
      const saved = await call(updateLabSettings, {
        params: { labId: settings.id },
        body: { version: settings.version, ...changes },
      });
      client.setQueryData(queryKey, saved);
      toast('Settings saved');
      await onSaved();
      return [];
    } catch (e) {
      if (isApiError(e, 'VALIDATION_FAILED') && e.fields.length > 0) return e.fields;
      setConflict(isApiError(e, 'VERSION_CONFLICT'));
      setError(actionError(e));
      return [];
    } finally {
      setBusy(false);
    }
  };

  const problem = error && (
    <>
      <ErrorNote>{error}</ErrorNote>
      {conflict && (
        <LinkButton
          className="self-start"
          onClick={() => void client.invalidateQueries({ queryKey })}
        >
          Load the latest
        </LinkButton>
      )}
    </>
  );
  return { save, busy, problem };
}
