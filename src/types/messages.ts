export interface CaptureJob {
  phase: 'selecting' | 'capturing' | 'finishing';
  stopRequested: boolean;
  percent: number;
  screens: number;
  title: string;
}
export type CaptureStatus =
  | {
      running: false;
      notice?: string;
      phase?: never;
      stopRequested?: never;
      percent?: never;
      screens?: never;
      title?: never;
    }
  | ({ running: true } & CaptureJob);
export type PopupRequest =
  { type: 'start' | 'visible' | 'region'; tabId: number } | { type: 'status' } | { type: 'stop' } | { type: 'library' };
export type PopupResponse = { ok: false; error: string } | ({ ok: true } & (CaptureStatus | { opened: true }));
