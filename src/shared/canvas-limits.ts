export function maxCanvasHeight(width: number): number {
  if (width < 1 || width > 32767) return 0;
  return Math.min(32767, Math.floor(80000000 / width));
}
