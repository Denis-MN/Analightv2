// @vitest-environment jsdom
// "Export CSV" (W-13, W-14, W-29, security/70). REQ-FIN-01, REQ-CMP-02. Made-up data only.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/shared/lib/api.js';
import { saveFile } from '../src/shared/lib/save-file.js';
import { stepUpRequest } from '../src/shared/lib/step-up.js';
import { ExportButton } from '../src/shared/ui/export-button.js';
import { Toasts } from '../src/shared/ui/toast.js';

vi.mock('../src/shared/lib/save-file.js', () => ({ saveFile: vi.fn() }));
afterEach(() => {
  cleanup();
  stepUpRequest.set(null);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
function show(ask: () => Promise<{ csv: string; rows: number }>) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ExportButton name="invoices" ask={ask} />
      <Toasts />
    </QueryClientProvider>,
  );
}
const click = () => userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));

describe('Export CSV', () => {
  it('asks for a fresh code first, then saves the file and says how many rows', async () => {
    const ask = vi
      .fn<() => Promise<{ csv: string; rows: number }>>()
      .mockRejectedValueOnce(new ApiError('MFA_REQUIRED', 403, 'x'))
      .mockResolvedValue({ csv: '\uFEFF"A"\r\n"é"\r\n', rows: 1200 });
    show(ask);
    await click();
    await waitFor(() => {
      expect(stepUpRequest.get()).not.toBeNull();
    });
    expect(saveFile).not.toHaveBeenCalled();
    stepUpRequest.get()?.done();
    expect(await screen.findByText('Your file is ready. 1,200 rows.')).toBeTruthy();
    const [blob, name] = vi.mocked(saveFile).mock.calls[0] ?? [];
    expect(name).toBe('invoices.csv');
    expect(blob?.type).toBe('text/csv;charset=utf-8');
  });

  it('says why there is no file, and nothing when the person closed the dialog', async () => {
    const ask = vi
      .fn<() => Promise<{ csv: string; rows: number }>>()
      .mockRejectedValueOnce(
        new ApiError('EXPORT_TOO_LARGE', 422, 'Too many rows. Choose fewer days.'),
      ) // prettier-ignore
      .mockRejectedValueOnce(new ApiError('MFA_REQUIRED', 403, 'x'));
    show(ask);
    await click();
    expect(await screen.findByText('Too many rows. Choose fewer days.')).toBeTruthy();
    await click();
    await waitFor(() => {
      expect(stepUpRequest.get()).not.toBeNull();
    });
    stepUpRequest.get()?.cancel();
    await waitFor(() => {
      expect(screen.queryByText('Too many rows. Choose fewer days.')).toBeNull();
    });
    expect(saveFile).not.toHaveBeenCalled();
  });

  it('is not on a phone', () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    show(vi.fn());
    expect(screen.queryByRole('button')).toBeNull();
  });
});
