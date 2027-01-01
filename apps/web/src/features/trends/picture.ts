// The chart on screen as a PNG (REQ-LAB-14). Drawn here, so no result leaves the computer on
// the way. It copies what the page shows: each shape and its colours.
import { HEIGHT, WIDTH } from './layout.js';

const SCALE = 2;
const SIDE = 24;
const LINE = 20;
const HEAD = 76;
const FOOT = 64;

export interface Words {
  /** Above the chart. The first is the lab. */
  readonly head: readonly string[];
  /** The line under the chart, after "Confidential". */
  readonly foot: string;
}

const num = (el: Element, name: string): number => Number(el.getAttribute(name) ?? 0);

/** The shapes TrendChart uses, and no others. */
function copy(pen: CanvasRenderingContext2D, el: Element): void {
  const style = getComputedStyle(el);
  pen.fillStyle = style.fill;
  pen.strokeStyle = style.stroke;
  pen.lineWidth = num(el, 'stroke-width');
  pen.setLineDash((el.getAttribute('stroke-dasharray') ?? '').split(' ').filter(Boolean).map(Number)); // prettier-ignore
  pen.beginPath();
  switch (el.tagName) {
    case 'rect':
      pen.fillRect(num(el, 'x'), num(el, 'y'), num(el, 'width'), num(el, 'height'));
      break;
    case 'line':
      pen.moveTo(num(el, 'x1'), num(el, 'y1'));
      pen.lineTo(num(el, 'x2'), num(el, 'y2'));
      pen.stroke();
      break;
    case 'path':
      pen.stroke(new Path2D(el.getAttribute('d') ?? ''));
      break;
    case 'circle':
      pen.arc(num(el, 'cx'), num(el, 'cy'), num(el, 'r'), 0, 2 * Math.PI);
      pen.fill();
      break;
    case 'text':
      pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      pen.textAlign = style.textAnchor === 'middle' ? 'center' : style.textAnchor === 'end' ? 'right' : 'left'; // prettier-ignore
      pen.fillText(el.textContent, num(el, 'x'), num(el, 'y'));
      break;
  }
}

export async function savePicture(
  chart: SVGSVGElement,
  { head, foot }: Words,
  fileName: string,
): Promise<void> {
  const canvas = document.createElement('canvas');
  canvas.width = (WIDTH + 2 * SIDE) * SCALE;
  canvas.height = (HEAD + HEIGHT + FOOT) * SCALE;
  const pen = canvas.getContext('2d');
  if (!pen) throw new Error('This browser cannot draw the picture');
  const page = getComputedStyle(document.body);
  pen.scale(SCALE, SCALE);
  pen.fillStyle = 'white';
  pen.fillRect(0, 0, WIDTH + 2 * SIDE, HEAD + HEIGHT + FOOT);
  const write = (text: string, y: number, weight: number, size: number): void => {
    pen.fillStyle = page.color;
    pen.font = `${String(weight)} ${String(size)}px ${page.fontFamily}`;
    // Squeezed when it is longer than the picture is wide.
    pen.fillText(text, SIDE, y, WIDTH);
  };
  for (const [i, text] of head.entries()) write(text, 30 + i * LINE, i === 0 ? 600 : 400, 14);
  pen.save();
  pen.translate(SIDE, HEAD);
  for (const el of chart.querySelectorAll('rect, line, path, circle, text')) copy(pen, el);
  pen.restore();
  const under = HEAD + HEIGHT;
  write('In range is blue. High is marked H, low is marked L. The green band is the reference range.', under + 20, 400, 12); // prettier-ignore
  write(`CONFIDENTIAL · ${foot}`, under + 44, 600, 12);
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, 'image/png');
  });
  if (!blob) throw new Error('The picture could not be made');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}
