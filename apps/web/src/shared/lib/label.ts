// The patient's QR and its tube label. REQ-PAT-05, SEC-A-12. The code holds the
// record's random id and nothing about the person. The label adds the patient ID,
// and on a tube the specimen and the visit (W-06).
import { encode } from 'uqr';

const QUIET = 4;
const MODULE = 8;
const TEXT = 56;
const LINE = 32;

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

/**
 * Saves labels for one patient as one picture, below each other. Each has the QR
 * and its own lines of text. Drawn here, so nothing about it leaves the computer.
 */
export async function downloadLabels(
  patientId: string,
  ...labels: readonly (readonly [patientNumber: string, ...more: string[]])[]
): Promise<void> {
  const { size, dark } = qrOf(patientId);
  const side = size * MODULE;
  const heights = labels.map((lines) => side + TEXT + (lines.length - 1) * LINE);
  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = heights.reduce((sum, h) => sum + h, 0);
  const pen = canvas.getContext('2d');
  if (!pen) throw new Error('This browser cannot draw the label');
  // Black on white whatever the theme: scanners and label printers need it.
  pen.fillStyle = 'white';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.fillStyle = 'black';
  pen.textAlign = 'center';
  let top = 0;
  for (const [i, lines] of labels.entries()) {
    for (const [x, y] of dark) pen.fillRect(x * MODULE, top + y * MODULE, MODULE, MODULE);
    for (const [n, text] of lines.entries()) {
      pen.font = `500 ${n === 0 ? '30' : '22'}px "JetBrains Mono", monospace`;
      pen.fillText(text, side / 2, top + side + 24 + n * LINE, side - 16);
    }
    top += heights[i] ?? 0;
  }
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, 'image/png');
  });
  if (!blob) throw new Error('The label could not be made');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${labels[0]?.[0] ?? 'patient'}-label.png`;
  link.click();
  URL.revokeObjectURL(url);
}
