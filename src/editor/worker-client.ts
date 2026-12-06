import type { ExportProgress, ExportRequest, ExportWorker } from '../types/export.js';
export function createExportWorker(): ExportWorker {
  return new Worker(new URL('../workers/export.js', import.meta.url), { type: 'module' }) as ExportWorker;
}
/** A one-shot worker request. Always releases the worker after completion. */
export function requestFile(request: ExportRequest, onProgress: (message: ExportProgress) => void = () => {
}): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const worker = createExportWorker();
    const finish = <T>(callback: (value: T) => void, value: T) => {
      worker.terminate();
      callback(value);
    };
    worker.onerror = event => finish(reject, new Error(event.message || 'Export failed.'));
    worker.onmessage = ({ data: message }) => {
      if (message.type === 'file')
        finish(resolve, message.blob);
      else if (message.type === 'error')
        finish(reject, new Error(message.message));
      else if (message.type === 'exportProgress')
        onProgress(message);
    };
    try {
      worker.postMessage(request);
    }
    catch (error) {
      finish(reject, error);
    }
  });
}
