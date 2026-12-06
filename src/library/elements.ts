import { byId } from '../shared/dom.js';
interface Elements {
  summary: HTMLParagraphElement;
  source: HTMLParagraphElement;
  search: HTMLInputElement;
  sort: HTMLSelectElement;
  clear: HTMLButtonElement;
  status: HTMLParagraphElement;
  items: HTMLElement;
  empty: HTMLDivElement;
}
export const $ = <K extends keyof Elements>(id: K): Elements[K] => byId<Elements[K]>(id);
