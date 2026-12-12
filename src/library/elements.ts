import { byId } from '../shared/dom.js';
interface Elements {
  summary: HTMLParagraphElement;
  search: HTMLInputElement;
  sort: HTMLSelectElement;
  clear: HTMLButtonElement;
  status: HTMLOutputElement;
  items: HTMLElement;
  pagination: HTMLElement;
  pageNumber: HTMLOutputElement;
  previousPage: HTMLButtonElement;
  nextPage: HTMLButtonElement;
  empty: HTMLElement;
  emptyTitle: HTMLHeadingElement;
  emptyText: HTMLParagraphElement;
  clearSearch: HTMLButtonElement;
  error: HTMLElement;
  errorText: HTMLParagraphElement;
  retry: HTMLButtonElement;
  backup: HTMLButtonElement;
  restore: HTMLButtonElement;
  backupFile: HTMLInputElement;
  backupStatus: HTMLOutputElement;
}
export const $ = <K extends keyof Elements>(id: K): Elements[K] => byId<Elements[K]>(id);
