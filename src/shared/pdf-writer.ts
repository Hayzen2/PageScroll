import type { PDFPage } from '../types/export.js';
/* A compact PDF 1.4 writer for RGB lossless or JPEG images, using standard PDF objects. */
export function buildImagePDF(pages: PDFPage[], sizeOnly?: false): Blob;
export function buildImagePDF(pages: PDFPage<{ byteLength: number }>[], sizeOnly: true): number;
export function buildImagePDF(pages: PDFPage<{ byteLength: number }>[], sizeOnly = false): Blob | number {
  const encoder = new TextEncoder(),
    parts: Uint8Array[] = [],
    offsets = [0];
  let length = 0;
  const push = (v: string | { byteLength: number }) => {
    const bytes = typeof v === 'string' ? encoder.encode(v) : v;
    if (!sizeOnly) {
      if (!(bytes instanceof Uint8Array)) throw new Error('Missing encoded PDF bytes.');
      parts.push(bytes);
    }
    length += bytes.byteLength;
  };
  const obj = (n: number, body: (string | { byteLength: number })[]) => {
    offsets[n] = length;
    push(`${n} 0 obj\n`);
    for (const p of body) push(p);
    push('\nendobj\n');
  };
  const fmt = (n: number) => Number(n.toFixed(4)).toString();
  push('%PDF-1.4\n');
  push(new Uint8Array([37, 226, 227, 207, 211, 10]));
  const ids = pages.map((_, i) => 3 + i * 3);
  obj(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
  obj(2, [`<< /Type /Pages /Count ${pages.length} /Kids [${ids.map(n => `${n} 0 R`).join(' ')}] >>`]);
  pages.forEach((p, i) => {
    const n = ids[i],
      img = n + 1,
      stream = n + 2;
    obj(n, [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(p.pageW)} ${fmt(p.pageH)}] /Resources << /XObject << /Im0 ${img} 0 R >> >> /Contents ${stream} 0 R >>`,
    ]);
    const pixels = p.rgb || p.jpeg,
      filter = p.rgb ? 'FlateDecode' : 'DCTDecode';
    obj(img, [
      `<< /Type /XObject /Subtype /Image /Width ${p.pixelW} /Height ${p.pixelH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /${filter} /Interpolate false /Length ${pixels.byteLength} >>\nstream\n`,
      pixels,
      '\nendstream',
    ]);
    const data = encoder.encode(
      `q\n${fmt(p.drawW)} 0 0 ${fmt(p.drawH)} ${fmt(p.left)} ${fmt(p.pageH - p.top - p.drawH)} cm\n/Im0 Do\nQ\n`,
    );
    obj(stream, [`<< /Length ${data.byteLength} >>\nstream\n`, data, 'endstream']);
  });
  const xref = length;
  push(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (let i = 1; i < offsets.length; i++) push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return sizeOnly ? length : new Blob(parts, { type: 'application/pdf' });
}
