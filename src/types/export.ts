import type { Rect, Tile } from './capture.js';
export type Quality = 'lossless' | '0.98' | '0.82' | '0.65';
export type RegionLayout = 'document' | 'content';
export type Layout = RegionLayout | 'a4' | 'letter' | 'long';
export interface PageGeometry {
  height: number;
  pageW: number;
  pageH: number;
  drawW: number;
  drawH: number;
  left: number;
  top: number;
}
export interface BandPlan extends PageGeometry {
  start: number;
}
export interface PagePlan extends PageGeometry {
  x: number;
  y: number;
  w: number;
}
export type EncodedImage<T = Uint8Array> = { rgb: T; jpeg?: never } | { jpeg: T; rgb?: never };
export type PDFPage<T = Uint8Array> = PageGeometry & { pixelW: number; pixelH: number } & EncodedImage<T>;
export interface TileSource {
  tiles: Tile[];
  W: number;
  redactions?: Rect[];
}
export type ExportRequest = TileSource &
  (
    | { type: 'sizes'; plan: PagePlan[]; quality: Quality }
    | { type: 'pdf'; plan: PagePlan[]; quality: Quality }
    | { type: 'edges'; H: number }
    | { type: 'content'; area: Rect }
    | { type: 'png'; area: Rect }
  );
export type ExportProgress = { type: 'exportProgress'; page: number; pages: number };
export type ExportResponse =
  | { type: 'progress'; done: number; total: number; page: number; pages: number; quality: Quality }
  | { type: 'size'; quality: Quality; bytes: number | null; file?: Blob }
  | { type: 'edgeProgress'; done: number; total: number }
  | { type: 'edges'; rects: Rect[] }
  | ExportProgress
  | { type: 'file'; blob: Blob }
  | { type: 'done' }
  | { type: 'error'; message: string };
export interface ExportWorker extends Worker {
  postMessage(message: ExportRequest): void;
  onmessage: ((event: MessageEvent<ExportResponse>) => void) | null;
}
