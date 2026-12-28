// Makes a photo small enough to send. A phone takes pictures of 5 to 15 MB. Drawing
// one again at 2000 pixels keeps small print readable in well under 1 MB, and leaves
// out where it was taken. The API makes it new once more: what a browser says is
// never trusted.
import { base64Of } from './files.js';

const SIDE = 2000;
const MOST = 30 * 1024 * 1024;

/** The picture as a JPEG in base64, or null when it can't be opened as a picture. */
export async function smallPhoto(file: File, maxBytes: number): Promise<string | null> {
  if (!/^image\/(png|jpeg)$/.test(file.type) || file.size > MOST) return null;
  const picture = await createImageBitmap(file).catch(() => null);
  if (!picture) return null;
  const scale = Math.min(1, SIDE / Math.max(picture.width, picture.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(picture.width * scale));
  canvas.height = Math.max(1, Math.round(picture.height * scale));
  const pen = canvas.getContext('2d');
  if (!pen) return null;
  pen.fillStyle = 'white';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  for (const quality of [0.85, 0.7, 0.5, 0.3]) {
    const small = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, 'image/jpeg', quality);
    });
    if (small && small.size <= maxBytes) return base64Of(small);
  }
  return null;
}
