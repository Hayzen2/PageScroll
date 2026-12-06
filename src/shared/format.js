/** Decimal file sizes, matching common download-manager units. */
export function formatSize(bytes) {
  if (bytes >= 1e9)
    return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6)
    return `${(bytes / 1e6).toFixed(2)} MB`;
  if (bytes >= 1e3)
    return `${(bytes / 1e3).toFixed(1)} KB`;
  return `${bytes} B`;
}
export const QUALITY_VALUES = Object.freeze(['lossless', '0.98', '0.82', '0.65']);
export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** Normalize display text without altering the saved capture. NFC keeps
 * Vietnamese base letters and combining marks together when possible. */
export const displayTitle = title => String(title || 'Untitled capture').normalize('NFC');
export const searchKey = text => String(text ?? '').normalize('NFC').toLocaleLowerCase();
