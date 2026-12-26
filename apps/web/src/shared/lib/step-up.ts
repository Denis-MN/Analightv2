// "Confirm it's you" (S-07, REQ-ACC-16). The API answers MFA_REQUIRED when an
// action needs a fresh code. The dialog asks for it, then the same action runs
// again, once, with what the person typed.
import { isApiError } from './api.js';
import { createStore } from './store.js';

interface StepUpRequest {
  /** Names the action, for example "Changing roles needs a fresh code…". */
  readonly reason: string;
  readonly done: () => void;
  readonly cancel: () => void;
}

export const stepUpRequest = createStore<StepUpRequest | null>(null);

/** The person closed the dialog. Nothing changed, so there is nothing to say. */
class StepUpCancelled extends Error {
  override readonly name = 'StepUpCancelled';
}

export async function withFreshCode<T>(reason: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (!isApiError(error, 'MFA_REQUIRED')) throw error;
  }
  await askForCode(reason);
  return action();
}

/** Asks for a fresh code. Throws when the person closes the dialog. */
export async function askForCode(reason: string): Promise<void> {
  stepUpRequest.get()?.cancel();
  await new Promise<void>((resolve, reject) => {
    const close = (): void => {
      stepUpRequest.set(null);
    };
    stepUpRequest.set({
      reason,
      done: () => {
        close();
        resolve();
      },
      cancel: () => {
        close();
        reject(new StepUpCancelled());
      },
    });
  });
}

/** What to show when an action failed. null when the person cancelled it. */
export function actionError(error: unknown): string | null {
  if (error instanceof StepUpCancelled) return null;
  return isApiError(error) ? error.message : 'Something went wrong. Try again.';
}
