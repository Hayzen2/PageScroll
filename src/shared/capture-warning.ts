/** Condense both legacy and current capture notices without losing their cause. */
export function captureWarning(warning = '') {
  if (!warning) return '';
  const text = String(warning);
  const notes = [];
  if (/stopped by you|capture stopped|capture interrupted/i.test(text)) notes.push('Partial capture saved.');
  if (/240.screen|stopped scrolling|viewer was not detected|one screen/i.test(text) && !notes.length)
    notes.push('Capture may be incomplete.');
  if (/visible horizontal width|clipped width|edges may be clipped/i.test(text))
    notes.push('Edges may be clipped. Zoom out and recapture.');
  // Page boundary issues have their own actionable status in the layout section.
  if (!notes.length && !/page boundaries could not be verified|page edges not verified/i.test(text)) return text;
  return notes.join(' ');
}
