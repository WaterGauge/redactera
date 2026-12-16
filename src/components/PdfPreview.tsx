import { preview } from '../data/document.zh-CN';
import React, { useEffect, useRef, useState } from 'react';
import { getDocument, PDFWorker, type PDFPageProxy, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { Icon } from './Icon';
import type { ReviewRegion } from '../types/processing';

const assets = new URL('./pdf-assets/', document.baseURI).href;
let workerSource: Promise<string> | undefined;
function loadWorkerSource(): Promise<string> {
  return workerSource ??= fetch(assets + 'pdf.worker.mjs', { credentials: 'omit', redirect: 'error' })
    .then(response => { if (!response.ok) throw new Error('Worker read rejected'); return response.text(); })
    .catch(error => { workerSource = undefined; throw error; });
}
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const MAX_PAGE_TEXT_UNITS = 1024 * 1024; // optional auxiliary text, not a PDF processing limit

function previewScale(zoom: string, width: number, height: number, page: { width: number; height: number }) {
  if (zoom !== 'page' && zoom !== 'fit') return Number(zoom);
  const fitWidth = (width - 32) / page.width;
  return Math.max(0.01, zoom === 'page' ? Math.min(fitWidth, (height - 32) / page.height) : fitWidth);
}

export function PdfPreview({ filePath, location, disabled, region, onPageRendered, onPreviewError }: {
  filePath: string;
  location: { page: number; sequence: number } | null;
  disabled: boolean;
  region?: ReviewRegion | null;
  onPageRendered?: (page: number, pageCount: number, regionId?: string) => void;
  onPreviewError?: () => void;
}) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState<string>('page');
  const [size, setSize] = useState({ width: 0, height: 0 });
  const width = zoom === 'page' || zoom === 'fit' ? size.width : 0;
  const height = zoom === 'page' ? size.height : 0;
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const [pageNotice, setPageNotice] = useState('');
  const [rendering, setRendering] = useState(true);
  const [painted, setPainted] = useState<{ source: PDFPageProxy; pdf: PDFDocumentProxy; page: number; zoom: string; width: number; height: number; attempt: number; scale: number; viewWidth: number; viewHeight: number } | null>(null);
  const callbacks = useRef({ onPageRendered, onPreviewError });
  callbacks.current = { onPageRendered, onPreviewError };
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewport = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = viewport.current;
    if (!container) return;
    const measure = () => setSize({ width: container.clientWidth, height: container.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(container); measure();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let stopped = false;
    let task: ReturnType<typeof getDocument> | undefined;
    let worker: PDFWorker | undefined;
    let port: Worker | undefined;
    let workerUrl: string | undefined;
    let startupTimer: ReturnType<typeof setTimeout> | undefined;
    setPdf(null); setError(''); setPage(1); setRendering(true); setPainted(null);
    void (async () => {
      // Main asynchronously reads through the existing exact-file gate. Only
      // this trusted main document can use the bridge; no cross-origin read
      // privileges, synchronous filesystem IO or base64 transport are needed.
      const data = await window.electronAPI.readPdfPreview(filePath);
      if (stopped) return;
      const code = await loadWorkerSource();
      if (stopped) return;
      // A file:// page has an opaque origin. PDF.js's URL wrapper can fall
      // back to parsing on the UI thread there. Supply our own packaged worker
      // bytes so startup either uses a real worker or fails explicitly.
      workerUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      port = new Worker(workerUrl, { type: 'module' });
      worker = PDFWorker.create({ port });
      await Promise.race([worker.promise, new Promise<never>((_resolve, reject) => {
        port?.addEventListener('error', () => reject(new Error('Worker start failed')), { once: true });
        startupTimer = setTimeout(() => reject(new Error('Worker start timed out')), 15_000);
      })]).finally(() => clearTimeout(startupTimer));
      if (stopped) return;
      // PDF.js 6 has removed the eval option and code-generation path. The
      // production CSP continues to prohibit JavaScript eval.
      task = getDocument({ data, worker, enableXfa: false, stopAtErrors: true,
        cMapUrl: assets + 'cmaps/', cMapPacked: true, standardFontDataUrl: assets + 'standard_fonts/',
        wasmUrl: assets + 'wasm/', iccUrl: assets + 'iccs/', useWorkerFetch: false, verbosity: 0 });
      const loaded = await task.promise;
      if (!stopped) setPdf(loaded);
    })().catch(() => {
      if (!stopped) {
        void task?.destroy().catch(() => undefined); worker?.destroy(); port?.terminate();
        if (workerUrl) URL.revokeObjectURL(workerUrl);
        setError(preview.error); setRendering(false);
      }
    });
    return () => {
      stopped = true; clearTimeout(startupTimer);
      void task?.destroy().catch(() => undefined);
      worker?.destroy(); port?.terminate();
      if (workerUrl) URL.revokeObjectURL(workerUrl);
    };
  }, [filePath, attempt]);

  useEffect(() => {
    if (!pdf || !location) return;
    if (Number.isSafeInteger(location.page) && location.page > 0 && location.page <= pdf.numPages) {
      setPage(location.page); setPageNotice('');
      viewport.current?.scrollTo({ top: 0, left: 0 });
    } else setPageNotice(preview.outOfRange);
  }, [pdf, location?.page, location?.sequence]);

  useEffect(() => {
    if (!pdf || (zoom === 'page' && !height) || !canvas.current) return;
    let stopped = false;
    let renderTask: ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']> | undefined;
    const target = canvas.current;
    setRendering(true); setError('');
    void (async () => {
      const source = await pdf.getPage(page);
      if (stopped) return;
      const natural = source.getViewport({ scale: 1 });
      if (!Number.isFinite(natural.width) || !Number.isFinite(natural.height) || natural.width <= 0 || natural.height <= 0) throw new Error('Invalid preview geometry');
      const scale = previewScale(zoom, width, height, natural);
      const view = source.getViewport({ scale });
      if (!Number.isFinite(view.width) || !Number.isFinite(view.height) || view.width <= 0 || view.height <= 0) throw new Error('Invalid preview geometry');
      // Bound the backing bitmap, while preserving the visible aspect ratio.
      const ratio = Math.min(window.devicePixelRatio || 1, 8192 / view.width, 8192 / view.height, Math.sqrt(16_777_216 / (view.width * view.height)));
      target.width = Math.max(1, Math.floor(view.width * ratio)); target.height = Math.max(1, Math.floor(view.height * ratio));
      target.style.width = `${view.width}px`; target.style.height = `${view.height}px`;
      renderTask = source.render({ canvas: target, viewport: view, transform: [ratio, 0, 0, ratio, 0, 0] });
      await renderTask.promise;
      if (stopped) return;
      setPainted({ source, pdf, page, zoom, width, height, attempt, scale, viewWidth: view.width, viewHeight: view.height });
      setRendering(false);
    })().catch(() => { if (!stopped) { setError(preview.error); setRendering(false); } });
    return () => { stopped = true; renderTask?.cancel(); };
  }, [pdf, page, zoom, width, height, attempt]);

  const ready = !error && !rendering && painted?.pdf === pdf && painted?.page === page &&
    painted?.zoom === zoom && painted?.width === width && painted.height === height && painted?.attempt === attempt;
  const visibleRegion = ready && region?.page === page ? region : null;
  useEffect(() => {
    if (ready && pdf) callbacks.current.onPageRendered?.(page, pdf.numPages, visibleRegion?.id);
  }, [ready, pdf, page, visibleRegion?.id, location?.sequence, onPageRendered]);
  useEffect(() => { if (error) callbacks.current.onPreviewError?.(); }, [error]);

  useEffect(() => {
    if (!visibleRegion) return;
    const frame = canvas.current?.parentElement;
    if (!frame || !viewport.current) return;
    const x = visibleRegion.polygon.reduce((sum, point) => sum + point[0], 0) / visibleRegion.polygon.length;
    const y = visibleRegion.polygon.reduce((sum, point) => sum + point[1], 0) / visibleRegion.polygon.length;
    const frameBounds = frame.getBoundingClientRect(), viewportBounds = viewport.current.getBoundingClientRect();
    viewport.current.scrollTo({ left: Math.max(0, viewport.current.scrollLeft + frameBounds.left - viewportBounds.left + x * frameBounds.width - viewport.current.clientWidth / 2),
      top: Math.max(0, viewport.current.scrollTop + frameBounds.top - viewportBounds.top + y * frameBounds.height - viewport.current.clientHeight / 2) });
  }, [visibleRegion, location?.sequence]);

  const changePage = (next: number) => {
    if (!pdf || disabled || !Number.isSafeInteger(next) || next < 1 || next > pdf.numPages) return;
    setPage(next); setPageNotice(''); viewport.current?.scrollTo({ top: 0, left: 0 });
  };
  const scale = painted?.scale ?? 1;
  const smaller = ZOOMS.filter(step => step < scale).pop();
  const larger = ZOOMS.find(step => step > scale);
  return <section className="pdf-viewer" aria-label={preview.name} aria-busy={rendering}>
    <div className="pdf-controls">
      <button type="button" aria-label={preview.previous} disabled={disabled || !pdf || page <= 1} onClick={() => changePage(page - 1)}><Icon name="left"/></button>
      <input aria-label={preview.pageNumber} type="number" min={1} max={pdf?.numPages ?? 1} value={page}
        disabled={disabled || !pdf} onChange={event => changePage(Number(event.target.value))} />
      <span> / {pdf?.numPages ?? '—'}</span>
      <button type="button" aria-label={preview.next} disabled={disabled || !pdf || page >= pdf.numPages} onClick={() => changePage(page + 1)}><Icon name="right"/></button>
      <button type="button" aria-label={preview.zoomOut} disabled={disabled || !ready || !smaller} onClick={() => setZoom(String(smaller))}><Icon name="minus"/></button>
      <select aria-label={preview.zoom} disabled={disabled || !pdf} value={zoom} onChange={event => setZoom(event.target.value)}>
        {(zoom === 'page' || zoom === 'fit') && <option value={zoom} hidden>{painted ? `${Math.round(scale * 100)}%` : '—'}</option>}
        {ZOOMS.map(value => <option key={value} value={value}>{value * 100}%</option>)}
      </select>
      <button type="button" aria-label={preview.zoomIn} disabled={disabled || !ready || !larger} onClick={() => setZoom(String(larger))}><Icon name="plus"/></button>
      <button type="button" aria-label={preview.fitPage} aria-pressed={zoom === 'page'} disabled={disabled || !pdf} onClick={() => setZoom('page')}><Icon name="fit"/>{preview.page}</button>
      <button type="button" aria-label={preview.fitWidth} aria-pressed={zoom === 'fit'} disabled={disabled || !pdf} onClick={() => setZoom('fit')}>{preview.width}</button>
    </div>
    <div className={error || pageNotice ? 'pdf-feedback' : ready ? 'sr-only' : 'pdf-loading'}>
      <div className="pdf-status" role="status" aria-live="polite">{error || pageNotice || (!ready ? preview.loading : preview.pageStatus(page, pdf?.numPages, !!visibleRegion))}</div>
      {error && <button type="button" className="btn-secondary" disabled={disabled} onClick={() => setAttempt(value => value + 1)}>{preview.retry}</button>}
    </div>
    <div ref={viewport} className="pdf-viewport" tabIndex={0} aria-label={preview.viewport}>
      <div className="pdf-page-frame" style={{ width: ready ? painted.viewWidth : undefined, height: ready ? painted.viewHeight : undefined }}>
        <canvas key={`${page}:${zoom}:${width}:${height}:${attempt}`} ref={canvas} role="img" aria-label={preview.pageImage(page)} hidden={!ready} />
        {visibleRegion && <svg className="pdf-region-marker" data-testid="pdf-region-marker" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
          <polygon points={visibleRegion.polygon.map(point => point.join(',')).join(' ')} className="marker-halo" vectorEffect="non-scaling-stroke" />
          <polygon points={visibleRegion.polygon.map(point => point.join(',')).join(' ')} className="marker-outline" vectorEffect="non-scaling-stroke" />
        </svg>}
      </div>
    </div>
    {!error && painted?.pdf === pdf && painted?.page === page &&
      <PageText key={page} source={painted.source} />}
  </section>;
}

function PageText({ source }: { source: PDFPageProxy }) {
  const [text, setText] = useState('');
  const [textNotice, setTextNotice] = useState('');

  useEffect(() => {
    let stopped = false;
    let textReader: ReadableStreamDefaultReader<{ items: Array<{ str?: string; hasEOL?: boolean }> }> | undefined;
    void (async () => {
      // Stream optional reading text instead of collecting an unbounded page
      // object graph. Do not show a partial string as if it were the full page.
      const reader = source.streamTextContent().getReader() as ReadableStreamDefaultReader<{ items: Array<{ str?: string; hasEOL?: boolean }> }>;
      textReader = reader;
      let pageText = '', overLimit = false;
      try {
        while (!stopped) {
          const { done, value } = await reader.read();
          if (done || stopped) break;
          for (const item of value.items) {
            if (typeof item.str !== 'string') continue;
            if (item.str.length + 1 > MAX_PAGE_TEXT_UNITS - pageText.length) { overLimit = true; break; }
            pageText += item.str + (item.hasEOL ? '\n' : ' ');
          }
          if (overLimit) { await reader.cancel(); break; }
        }
      } finally {
        textReader = undefined;
        reader.releaseLock();
      }
      if (stopped) return;
      if (overLimit) setTextNotice(preview.textLimit);
      else setText(pageText);
    })().catch(() => {
      if (!stopped) setTextNotice(preview.textError);
    });
    return () => { stopped = true; void textReader?.cancel().catch(() => undefined); };
  }, [source]);

  return <>
    {textNotice && <p role="status">{textNotice}</p>}
    {text && <details className="pdf-page-text"><summary>{preview.text}</summary><p>{preview.textHelp}</p><pre>{text}</pre></details>}
  </>;
}
