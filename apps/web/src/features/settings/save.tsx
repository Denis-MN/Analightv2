// Saving a settings page (W-20 shared shell).
import { updateLabSettings, type FieldError, type SentBodyOf } from '@labflow/contracts';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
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

/**
 * Runs one save at a time and keeps what the API answers. Returns the fields it
 * refused, for the form to mark. `problem` says everything else.
 */
export function useSave<Body, Saved>({
  queryKey,
  send,
  onSaved,
}: {
  readonly queryKey: QueryKey;
  readonly send: (body: Body) => Promise<Saved>;
  readonly onSaved?: () => Promise<void>;
}) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);

  const save = async (body: Body): Promise<readonly FieldError[]> => {
    setBusy(true);
    setError(null);
    setConflict(false);
    try {
      const saved = await send(body);
      client.setQueryData(queryKey, saved);
      toast('Settings saved');
      await onSaved?.();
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
          onClick={() => void client.invalidateQueries({ queryKey, exact: true })}
        >
          Load the latest
        </LinkButton>
      )}
    </>
  );
  return { save, busy, problem };
}

/** Profile and Region: two pages of one record. */
export function useSaveLab({ settings, onSaved }: Pick<FormProps, 'settings' | 'onSaved'>) {
  return useSave({
    queryKey: settingsQuery(settings.id).queryKey,
    send: (changes: Changes) =>
      call(updateLabSettings, {
        params: { labId: settings.id },
        body: { version: settings.version, ...changes },
      }),
    onSaved,
  });
}
