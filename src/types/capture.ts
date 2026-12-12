import type { Layout, Quality, RegionLayout } from './export.js';

/** CSS-pixel geometry in capture frames; native-pixel geometry in the editor. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Measurement {
  left: number;
  top: number;
  w: number;
  h: number;
  y: number;
  innerW: number;
  innerH: number;
  total: number;
  totalW: number;
  docPages?: Rect[];
  kind: string;
}
export interface CaptureFrame extends Measurement {
  blob: Blob;
}
export interface Redaction extends Rect {
  id: string;
}
export type RedactionChange = { add: Redaction } | { update: Redaction } | { remove: string };
export interface CaptureEdits {
  crop: Rect;
  layout: Layout;
  quality: Quality;
  regions: Record<RegionLayout, { rects: Rect[]; source: PageSource }>;
  redactions?: Redaction[];
}
export interface CaptureRecord {
  id: string;
  created: number;
  title: string;
  url: string;
  width: number;
  height: number;
  frames: CaptureFrame[];
  warning?: string;
  docPages?: Rect[];
  kind?: string;
  edits?: CaptureEdits;
}
export interface CaptureSummary extends Omit<CaptureRecord, 'frames' | 'docPages' | 'edits'> {
  screenCount: number;
  bytes: number;
  thumbnailKey: string | null;
}
export interface PageMetadata {
  width: number;
  height: number;
  docPages?: Rect[];
  frames?: { docPages?: Rect[] }[];
}
export interface Tile {
  start: number;
  end: number;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  blob: Blob;
}
export type PageSource = '' | 'Partial' | 'Detected' | 'Suggested' | 'Manual';
export type PageCommand = 'init' | 'viewport' | 'measure' | 'scroll' | 'settle' | 'keepalive' | 'restore';
