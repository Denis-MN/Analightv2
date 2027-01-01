// From a laid out page to a PDF (P1-11a). REQ-REP-04, REQ-REP-05. The same pages give
// the same bytes: nothing here looks at the clock.
import PDFDocument from 'pdfkit';
import { fontFile, type Piece } from './type.js';

/** One step of drawing, in CSS pixels from the top left of an A4 page. */
export type Mark =
  | {
      readonly kind: 'text';
      readonly x: number;
      /** The line the letters stand on. */
      readonly y: number;
      readonly size: number;
      readonly color: string;
      readonly pieces: readonly Piece[];
      readonly spacing?: number;
      /** Degrees, around the start of the text or the point given. */
      readonly turn?: number;
      readonly around?: readonly [x: number, y: number];
      readonly opacity?: number;
    }
  | {
      readonly kind: 'box';
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
      readonly fill?: string;
      readonly line?: string;
      readonly thick?: number;
      /** Round corners, at the top, the bottom or both. */
      readonly round?: readonly [top: number, bottom: number];
      readonly turn?: number;
      readonly around?: readonly [x: number, y: number];
      readonly opacity?: number;
    }
  | {
      readonly kind: 'picture';
      readonly key: string;
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
    }
  | {
      /** A line through points, "M0 0L10 10". */
      readonly kind: 'line';
      readonly d: string;
      readonly x: number;
      readonly y: number;
      readonly scale: number;
      readonly color: string;
      readonly thick: number;
      readonly dash?: number;
    }
  | {
      readonly kind: 'shape';
      readonly d: string;
      readonly x: number;
      readonly y: number;
      readonly scale: number;
      readonly fill: string;
    };

export interface Page {
  readonly marks: readonly Mark[];
}
export const A4 = { width: 794, height: 1123 } as const;
/** CSS pixels to PDF points. */
const PT = 0.75;

/** A box with other corners at the top than at the bottom. */
export function boxPath(m: Extract<Mark, { kind: 'box' }>): string {
  const { x, y, w, h } = m;
  const [t, b] = m.round ?? [0, 0];
  const arc = (r: number, dx: number, dy: number) =>
    r === 0 ? '' : `a${String(r)} ${String(r)} 0 0 1 ${String(dx)} ${String(dy)}`;
  return [
    `M${String(x + t)} ${String(y)}`,
    `L${String(x + w - t)} ${String(y)}${arc(t, t, t)}`,
    `L${String(x + w)} ${String(y + h - b)}${arc(b, -b, b)}`,
    `L${String(x + b)} ${String(y + h)}${arc(b, -b, -b)}`,
    `L${String(x)} ${String(y + t)}${arc(t, t, -t)}Z`,
  ].join('');
}

export interface PdfOptions {
  /** Shown by a PDF reader. Never a patient's name. */
  readonly title: string;
  readonly author: string;
  readonly made: Date;
  readonly pictures: ReadonlyMap<string, Uint8Array>;
}

/** pdfkit has it, its types don't. */
interface Opens {
  openImage(bytes: Buffer): object;
}

/** The size of a PNG or JPEG, in its own pixels. Throws when it is neither. */
export function pictureSize(bytes: Uint8Array): {
  readonly width: number;
  readonly height: number;
} {
  const doc = new PDFDocument({ autoFirstPage: false }) as unknown as Opens;
  const { width, height } = doc.openImage(Buffer.from(bytes)) as { width: number; height: number };
  return { width, height };
}

export async function drawPdf(pages: readonly Page[], options: PdfOptions): Promise<Buffer> {
  const doc = new PDFDocument({
    autoFirstPage: false,
    size: [A4.width * PT, A4.height * PT],
    margin: 0,
    lang: 'en',
    displayTitle: true,
    info: {
      Title: options.title,
      Author: options.author,
      Creator: 'Laki Health',
      Producer: 'Laki Health',
      CreationDate: options.made,
      ModDate: options.made,
    },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    doc.on('error', reject);
  });
  const known = new Set<string>();
  // Opened once, so a logo on every page is in the file once.
  const opened = new Map<string, object>();
  for (const page of pages) {
    doc.addPage();
    doc.scale(PT);
    for (const mark of page.marks) {
      doc.save();
      if (mark.kind === 'text' || mark.kind === 'box') {
        const [x, y] = mark.around ?? [mark.x, mark.y];
        if (mark.turn !== undefined) doc.rotate(mark.turn, { origin: [x, y] });
        if (mark.opacity !== undefined) doc.opacity(mark.opacity);
      }
      switch (mark.kind) {
        case 'text': {
          doc.fillColor(mark.color).fontSize(mark.size);
          let x = mark.x;
          for (const piece of mark.pieces) {
            if (!known.has(piece.font)) doc.registerFont(piece.font, fontFile(piece.font));
            known.add(piece.font);
            doc.font(piece.font).text(piece.text, x, mark.y, {
              lineBreak: false,
              baseline: 'alphabetic',
              characterSpacing: mark.spacing ?? 0,
            });
            x += piece.width;
          }
          break;
        }
        case 'box': {
          doc.path(boxPath(mark)).lineWidth(mark.thick ?? 1);
          if (mark.fill && mark.line) doc.fillAndStroke(mark.fill, mark.line);
          else if (mark.fill) doc.fill(mark.fill);
          else doc.stroke(mark.line);
          break;
        }
        case 'picture': {
          let picture = opened.get(mark.key);
          if (!picture) {
            const bytes = options.pictures.get(mark.key);
            if (!bytes) throw new Error('a picture of the report is missing');
            picture = (doc as unknown as Opens).openImage(Buffer.from(bytes));
            opened.set(mark.key, picture);
          }
          doc.image(picture as never, mark.x, mark.y, { width: mark.w, height: mark.h });
          break;
        }
        case 'line':
          doc.translate(mark.x, mark.y).scale(mark.scale);
          doc.path(mark.d).lineWidth(mark.thick / mark.scale);
          if (mark.dash !== undefined) doc.dash(mark.dash, { space: mark.dash });
          doc.stroke(mark.color);
          break;
        case 'shape':
          doc.translate(mark.x, mark.y).scale(mark.scale);
          doc.path(mark.d).fill(mark.fill);
          break;
      }
      doc.restore();
    }
  }
  doc.end();
  return done;
}
