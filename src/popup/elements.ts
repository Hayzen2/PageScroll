import { byId } from '../shared/dom.js';
interface Elements {
  target: HTMLElement;
  pageTitle: HTMLParagraphElement;
  pageHost: HTMLParagraphElement;
  progress: HTMLElement;
  phase: HTMLParagraphElement;
  bar: HTMLDivElement;
  screens: HTMLSpanElement;
  percent: HTMLSpanElement;
  source: HTMLSpanElement;
  start: HTMLButtonElement;
  visible: HTMLButtonElement;
  captureActions: HTMLDivElement;
  stop: HTMLButtonElement;
  library: HTMLButtonElement;
  hint: HTMLOutputElement;
}
export const $ = <K extends keyof Elements>(id: K): Elements[K] => byId<Elements[K]>(id);
