// The two parts of two-step setup that the first setup (O-07) and Your account
// (A-01) share: the key for the app, and the backup codes. REQ-ACC-15, 17.
import { PRODUCT_NAME } from '@labflow/contracts';
import { useBlocker } from '@tanstack/react-router';
import { useState } from 'react';
import { Button } from './button.js';
import { Checkbox } from './field.js';

export function AuthenticatorKey({
  qrImage,
  secret,
}: {
  readonly qrImage: string;
  readonly secret: string;
}) {
  return (
    <>
      <img src={qrImage} alt="QR code for your authenticator app" width={168} height={168} />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-muted">Key</p>
        <p className="text-mono break-words">{secret}</p>
      </div>
    </>
  );
}

export function BackupCodes({
  codes,
  heading: Heading = 'h1',
  onDone,
}: {
  readonly codes: readonly string[];
  /** h2 on a page that has its own h1. */
  readonly heading?: 'h1' | 'h2';
  readonly onDone: () => void;
}) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  // Shown once, so leaving early needs a yes.
  useBlocker({
    shouldBlockFn: () =>
      !window.confirm("You haven't saved your backup codes. Leave this page anyway?"),
    enableBeforeUnload: true,
  });
  const text = `${PRODUCT_NAME} backup codes. Each one works once.\n\n${codes.join('\n')}\n`;
  const download = (): void => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'laki-health-backup-codes.txt';
    link.click();
    URL.revokeObjectURL(url);
  };
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('Copied.');
    } catch {
      setCopied('Your browser blocked copying. Download the codes instead.');
    }
  };
  return (
    <>
      <div>
        <Heading className="text-h2">Save your backup codes</Heading>
        <p className="text-muted">
          Use one if you lose your phone. Each works once. They won't be shown again.
        </p>
      </div>
      <ul className="grid grid-cols-2 gap-2">
        {codes.map((code) => (
          <li key={code} className="text-mono rounded-sm bg-sunken px-3 py-2 text-center">
            {code}
          </li>
        ))}
      </ul>
      <div className="no-print flex flex-wrap gap-2">
        <Button variant="secondary" onClick={download}>
          Download
        </Button>
        <Button variant="secondary" onClick={() => void copy()}>
          Copy
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            window.print();
          }}
        >
          Print
        </Button>
      </div>
      <p role="status" className="text-muted empty:hidden">
        {copied}
      </p>
      <Checkbox
        label="I've saved them somewhere safe"
        checked={saved}
        onChange={(e) => {
          setSaved(e.target.checked);
        }}
      />
      <Button className="no-print" disabled={!saved} onClick={onDone}>
        Done
      </Button>
    </>
  );
}
