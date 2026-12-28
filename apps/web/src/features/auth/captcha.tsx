// "I'm not a robot" (P-06, REQ-ACC-14). ALTCHA proof of work from our own API.
// Ticking the box makes the browser do a short sum. No picture, no third party.
import { captchaChallenge } from '@labflow/contracts';
import { solveChallenge, type Challenge } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/web/pbkdf2';
import { useState } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { Checkbox } from '../../shared/ui/field.js';

export async function solveCaptcha(): Promise<string> {
  const challenge = (await call(captchaChallenge)) as Challenge;
  const solution = await solveChallenge({ challenge, deriveKey });
  if (!solution) throw new Error('The captcha could not be solved');
  return btoa(JSON.stringify({ challenge, solution }));
}

/** Mount it again (a new key) after each try, because an answer works once. */
export function Captcha({ onSolved }: { readonly onSolved: (answer: string) => void }) {
  const [state, setState] = useState<'idle' | 'working' | 'done' | 'failed'>('idle');
  const [problem, setProblem] = useState('');
  const start = async (): Promise<void> => {
    setState('working');
    try {
      onSolved(await solveCaptcha());
      setState('done');
    } catch (e) {
      // Says so when Laki Health can't be reached, instead of blaming the tick.
      setProblem(isApiError(e) ? e.message : "That didn't work. Tick the box to try again.");
      setState('failed');
    }
  };
  const hints = {
    idle: undefined,
    working: 'Checking…',
    done: 'Done.',
    failed: problem,
  } as const;
  const hint = hints[state];
  return (
    <div className="rounded-sm border border-line bg-bg p-3" aria-live="polite">
      <Checkbox
        label="I'm not a robot"
        checked={state === 'working' || state === 'done'}
        disabled={state === 'working' || state === 'done'}
        onChange={() => void start()}
        {...(hint ? { hint } : {})}
      />
    </div>
  );
}
