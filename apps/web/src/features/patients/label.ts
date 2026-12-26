// The patient's QR and its tube label. REQ-PAT-05, SEC-A-12. The code holds the
// record's random id and nothing about the person. The label adds the patient ID.
import { encode } from 'uqr';

const QUIET = 4;
const MODULE = 8;
const TEXT = 56;

export interface QrShape {
  /** In modules, quiet zone included. */
  readonly size: number;
  /** An SVG path of the dark modules. */
  readonly path: string;
  readonly dark: readonly (readonly [x: number, y: number])[];
}

export function qrOf(patientId: string): QrShape {
  const { size, data } = encode(patientId, { ecc: 'M', border: QUIET });
  const dark = data.flatMap((row, y) => row.flatMap((on, x) => (on ? [[x, y] as const] : [])));
  return { size, dark, path: dark.map(([x, y]) => `M${String(x)} ${String(y)}h1v1h-1z`).join('') };
}

/** Saves the label as a picture. Drawn here, so nothing about it leaves the computer. */
export async function downloadLabel(patientId: string, patientNumber: string): Promise<void> {
  const { size, dark } = qrOf(patientId);
  const side = size * MODULE;
  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side + TEXT;
  const pen = canvas.getContext('2d');
  if (!pen) throw new Error('This browser cannot draw the label');
  // Black on white whatever the theme: scanners and label printers need it.
  pen.fillStyle = 'white';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.fillStyle = 'black';
  for (const [x, y] of dark) pen.fillRect(x * MODULE, y * MODULE, MODULE, MODULE);
  pen.font = '500 30px "JetBrains Mono", monospace';
  pen.textAlign = 'center';
  pen.fillText(patientNumber, side / 2, side + 24, side - 16);
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, 'image/png');
  });
  if (!blob) throw new Error('The label could not be made');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${patientNumber}-label.png`;
  link.click();
  URL.revokeObjectURL(url);
}
