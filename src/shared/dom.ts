/** HTML IDs are mapped in each view so callers get the correct DOM type. */
export function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing UI element: ${id}`);
  return element as T;
}
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
