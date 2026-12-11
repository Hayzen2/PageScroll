import type { CaptureEdits, CaptureFrame, CaptureRecord, Rect } from '../types/capture.js';

export const BACKUP_EXTENSION = '.pagescroll';
const magic = new TextEncoder().encode('PAGESCROLL\n');
const prefixSize = magic.length + 4;
const version = 1;

type BackupFrame = Omit<CaptureFrame, 'blob'> & { bytes: number; type: string };
type BackupCapture = Omit<CaptureRecord, 'frames'> & { frames: BackupFrame[] };

// Prefix: file signature, then a 32-bit little-endian manifest length. The UTF-8 JSON
// manifest lists frame lengths in order, followed by the original blobs in that same order.
export function encodeLibraryBackup(records: CaptureRecord[]): Blob {
  const images: Blob[] = [];
  const captures = records.map(({ frames, ...record }) => ({
    ...record,
    frames: frames.map(({ blob, ...frame }) => {
      images.push(blob);
      return { ...frame, bytes: blob.size, type: blob.type };
    }),
  }));
  const manifest = new TextEncoder().encode(JSON.stringify({ version, captures }));
  const prefix = new Uint8Array(prefixSize);
  prefix.set(magic);
  new DataView(prefix.buffer).setUint32(magic.length, manifest.length, true);
  return new Blob([prefix, manifest, ...images], { type: 'application/octet-stream' });
}

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string';
const coordinate = (value: unknown): value is number =>
  typeof value === 'number' && Math.abs(value) <= Number.MAX_SAFE_INTEGER;
const positive = (value: unknown): value is number => coordinate(value) && value > 0;
const rect = (value: unknown): value is Rect =>
  object(value) && coordinate(value.x) && coordinate(value.y) && positive(value.w) && positive(value.h);
const rectangles = (value: unknown): value is Rect[] => Array.isArray(value) && value.every(rect);
const optional = (value: unknown, check: (value: unknown) => boolean) => value === undefined || check(value);

function edits(value: unknown): value is CaptureEdits {
  if (!object(value) || !object(value.regions) || Object.keys(value.regions).length !== 2 || !rect(value.crop))
    return false;
  if (!['document', 'content', 'a4', 'letter', 'long'].some(layout => layout === value.layout)) return false;
  if (!['lossless', '0.98', '0.82', '0.65'].some(quality => quality === value.quality)) return false;
  if (
    ![value.regions.document, value.regions.content].every(
      region =>
        object(region) &&
        rectangles(region.rects) &&
        ['', 'Partial', 'Detected', 'Suggested', 'Manual'].some(source => source === region.source),
    )
  )
    return false;
  if (value.redactions === undefined) return true;
  if (!Array.isArray(value.redactions)) return false;
  const ids = new Set<string>();
  for (const box of value.redactions as unknown[]) {
    if (!object(box) || !text(box.id) || !box.id || ids.has(box.id) || !rect(box)) return false;
    ids.add(box.id);
  }
  return true;
}

function frame(value: unknown): value is BackupFrame {
  return (
    object(value) &&
    positive(value.bytes) &&
    Number.isSafeInteger(value.bytes) &&
    value.type === 'image/png' &&
    text(value.kind) &&
    [value.left, value.top, value.y, value.totalW].every(coordinate) &&
    [value.w, value.h, value.innerW, value.innerH, value.total].every(positive) &&
    optional(value.docPages, rectangles)
  );
}

function capture(value: unknown): value is BackupCapture {
  return (
    object(value) &&
    text(value.id) &&
    value.id.length > 0 &&
    coordinate(value.created) &&
    Math.abs(value.created) <= 8.64e15 &&
    text(value.title) &&
    text(value.url) &&
    positive(value.width) &&
    positive(value.height) &&
    optional(value.warning, text) &&
    optional(value.kind, text) &&
    optional(value.docPages, rectangles) &&
    optional(value.edits, edits) &&
    Array.isArray(value.frames) &&
    value.frames.length > 0 &&
    value.frames.every(frame)
  );
}

async function validateImage(image: Blob) {
  const signature = new Uint8Array(await image.slice(0, 8).arrayBuffer());
  if (signature.length !== 8 || ![137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => signature[i] === byte))
    throw new Error('The backup contains an invalid screenshot.');
  try {
    (await createImageBitmap(image)).close();
  } catch {
    throw new Error('The backup contains an unreadable screenshot.');
  }
}

export async function decodeLibraryBackup(file: Blob): Promise<CaptureRecord[]> {
  const prefix = new Uint8Array(await file.slice(0, prefixSize).arrayBuffer());
  if (prefix.length !== prefixSize || !magic.every((byte, i) => prefix[i] === byte))
    throw new Error('Choose a PageScroll backup file.');
  const manifestLength = new DataView(prefix.buffer).getUint32(magic.length, true);
  let offset = prefixSize + manifestLength;
  if (offset > file.size) throw new Error('This backup file is incomplete.');
  let manifest: unknown;
  try {
    manifest = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(await file.slice(prefixSize, offset).arrayBuffer()),
    );
  } catch {
    throw new Error('The backup metadata could not be read.');
  }
  if (!object(manifest)) throw new Error('The backup metadata is invalid.');
  if (manifest.version !== version) throw new Error('This backup version is unsupported.');
  const { captures } = manifest;
  if (!Array.isArray(captures) || !captures.every(capture))
    throw new Error('The backup contains invalid capture metadata.');
  if (new Set(captures.map(record => record.id)).size !== captures.length)
    throw new Error('The backup contains duplicate capture IDs.');

  const records = captures.map(({ frames, ...record }) => ({
    ...record,
    frames: frames.map(({ bytes, type, ...metadata }) => {
      if (bytes > file.size - offset) throw new Error('This backup file is incomplete.');
      const blob = file.slice(offset, offset + bytes, type);
      offset += bytes;
      return { ...metadata, blob };
    }),
  }));
  if (offset !== file.size) throw new Error('The backup has unexpected data after the screenshots.');
  for (const record of records) for (const { blob } of record.frames) await validateImage(blob);
  return records;
}
