// The letters on a page (P1-11a, REQ-REP-02). Inter, cut into the files the web app
// uses too. No one file has every letter, so a line is drawn in pieces.
import { readFileSync } from 'node:fs';
import PDFDocument from 'pdfkit';

const WEIGHTS = {
  regular: '400-normal',
  medium: '500-normal',
  semibold: '600-normal',
  bold: '700-normal',
  italic: '400-italic',
} as const;
export type Weight = keyof typeof WEIGHTS;
/** The first one that has the letter draws it. */
const SETS = ['latin', 'latin-ext', 'greek', 'vietnamese', 'cyrillic'] as const;

const files = new URL('files/', import.meta.resolve('@fontsource/inter/package.json'));
const bytes = new Map<string, Buffer>();
/** `name` is a weight and a set, "bold/greek". */
export function fontFile(name: string): Buffer {
  let file = bytes.get(name);
  if (!file) {
    const [weight, set] = name.split('/') as [Weight, string];
    file = readFileSync(new URL(`inter-${set}-${WEIGHTS[weight]}.woff`, files)); // prettier-ignore
    bytes.set(name, file);
  }
  return file;
}

// Inter's files have none of these. Said in other words, never left out: "< 5" where
// the lab wrote "≤ 5" would be another result.
const RAISED = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const LOWERED = '₀₁₂₃₄₅₆₇₈₉';
const OTHER_WORDS: Readonly<Record<string, string>> = {
  '≥': '>=',
  '≤': '<=',
  '≠': '!=',
  '≈': '~',
  '→': '->',
  '←': '<-',
  '−': '-',
  '‑': '-',
  '\t': ' ',
  '✓': 'Yes',
};
/** Printed for a letter no file has, so a gap is seen. */
const UNKNOWN = '\uFFFD';

/** What will be printed for this text. */
export function printable(text: string): string {
  return (
    text
      .normalize('NFC')
      // 10⁹ is 10^9. A single ¹, ² or ³, as in m², is in the files.
      .replace(/⁻?[⁰¹²³⁴⁵⁶⁷⁸⁹]+/gu, (s) =>
        /^[¹²³]$/u.test(s)
          ? s
          : `^${Array.from(s, (c) => (c === '⁻' ? '-' : String(RAISED.indexOf(c)))).join('')}`,
      )
      .replace(/[₀-₉]/gu, (c) => String(LOWERED.indexOf(c)))
      .replace(/[≥≤≠≈→←−‑\t✓]/gu, (c) => OTHER_WORDS[c] ?? c)
  );
}

export interface Piece {
  readonly font: string;
  readonly text: string;
  readonly width: number;
}

interface OpenFont {
  readonly font: { hasGlyphForCodePoint(point: number): boolean };
}

/** Measures with the same code that draws, so a line breaks where it will on paper. */
export class Type {
  readonly #doc = new PDFDocument({ autoFirstPage: false });
  readonly #fonts = new Map<string, OpenFont>();
  readonly #widths = new Map<string, number>();

  #has(name: string, point: number): boolean {
    let open = this.#fonts.get(name);
    if (!open) {
      this.#doc.registerFont(name, fontFile(name));
      this.#doc.font(name);
      // pdfkit's types leave out the font it just opened.
      open = (this.#doc as unknown as { _font: OpenFont })._font;
      this.#fonts.set(name, open);
    }
    return open.font.hasGlyphForCodePoint(point);
  }

  /** One line, cut where the font file changes. `spacing` is added after every letter. */
  pieces(text: string, weight: Weight, size: number, spacing = 0): Piece[] {
    const runs: { font: string; text: string }[] = [];
    for (const letter of printable(text)) {
      const set = SETS.find((s) => this.#has(`${weight}/${s}`, letter.codePointAt(0) ?? 0));
      const font = `${weight}/${set ?? 'latin'}`;
      const last = runs.at(-1);
      const shown = set ? letter : UNKNOWN;
      if (last?.font === font) last.text += shown;
      else runs.push({ font, text: shown });
    }
    return runs.map((run) => ({ ...run, width: this.#width(run, size, spacing) }));
  }

  #width({ font, text }: { font: string; text: string }, size: number, spacing: number): number {
    const key = `${font}|${text}`;
    let em = this.#widths.get(key);
    if (em === undefined) {
      this.#has(font, 32);
      em = this.#doc.font(font).fontSize(1000).widthOfString(text) / 1000;
      this.#widths.set(key, em);
    }
    return em * size + spacing * Array.from(text).length;
  }

  width(text: string, weight: Weight, size: number, spacing = 0): number {
    return this.pieces(text, weight, size, spacing).reduce((sum, p) => sum + p.width, 0);
  }

  /** The text in lines no wider than `room`. A word that is too long is cut. */
  lines(text: string, weight: Weight, size: number, room: number, spacing = 0): string[] {
    const fits = (s: string): boolean => this.width(s, weight, size, spacing) <= room;
    const out: string[] = [];
    for (const paragraph of printable(text).split('\n')) {
      let line = '';
      for (const word of paragraph.split(/ +/)) {
        const longer = line === '' ? word : `${line} ${word}`;
        if (fits(longer)) {
          line = longer;
          continue;
        }
        if (line !== '') out.push(line);
        line = '';
        for (const letter of word) {
          if (line !== '' && !fits(line + letter)) {
            out.push(line);
            line = '';
          }
          line += letter;
        }
      }
      out.push(line);
    }
    return out;
  }
}
