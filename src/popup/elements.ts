import { byId } from '../shared/dom.js';
interface Elements {
  progress: HTMLElement;
  phase: HTMLParagraphElement;
  bar: HTMLDivElement;
  screens: HTMLSpanElement;
  percent: HTMLSpanElement;
  source: HTMLParagraphElement;
  start: HTMLButtonElement;
  stop: HTMLButtonElement;
  library: HTMLButtonElement;
  hint: HTMLParagraphElement;
}
export const $ = <K extends keyof Elements>(id: K): Elements[K] => byId<Elements[K]>(id);
