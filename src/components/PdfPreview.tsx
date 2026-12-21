import { preview } from '../data/document.zh-CN';
import React, { useEffect, useRef, useState } from 'react';
import { getDocument, PDFWorker, type PDFPageProxy, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { EventBus, PDFViewer, RenderingStates } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs';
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

// Preserve the existing 100% preset (one CSS pixel per PDF point).
const CSS_UNITS = 96 / 72;
// PDF.js updateScale rounds each gesture to 0.01. Keep the exact scale and
// use its delayed page redraw so cancelling intermediate renders cannot
// remove the last painted canvas while the gesture is still in progress.
class PreviewViewer extends PDFViewer {
  private gestureScale?: number;
  private redraw?: number;

  zoomDuringGesture(scale: number) {
    this.gestureScale = scale;
    this.currentScale = scale;
    this.gestureScale = undefined;
  }

  override refresh(noUpdate = false, options?: { scale?: number; drawingDelay?: number }) {
    window.clearTimeout(this.redraw);
    if (this.gestureScale !== undefined && options?.scale === this.gestureScale) {
      const drawingDelay = 150;
      super.refresh(noUpdate, { ...options, drawingDelay });
      this.redraw = window.setTimeout(() => this.refresh(), drawingDelay);
    } else {
      super.refresh(noUpdate, options);
    }
  }

  override setDocument(doc: PDFDocumentProxy | null) {
    window.clearTimeout(this.redraw);
    super.setDocument(doc);
  }
}

type Position = { page: number; left: number; top: number; zoom: string; scale: number };
type Props = {
  filePath: string;
  location: { page: number; sequence: number } | null;
  disabled: boolean;
  region?: ReviewRegion | null;
  onPageRendered?: (page: number, pageCount: number, regionId?: string) => void;
  onPreviewError?: () => void;
};

export function PdfPreview(props: Props) {
  const position = useRef<Position | null>(null);
  return <DocumentPreview key={props.filePath} {...props} position={position} />;
}

function DocumentPreview({ filePath, location, disabled, region, onPageRendered, onPreviewError, position }:
  Props & { position: React.MutableRefObject<Position | null> }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [viewer, setViewer] = useState<PreviewViewer | null>(null);
  const [page, setPage] = useState(1);
  const [painted, setPainted] = useState(false);
  const [lastPainted, setLastPainted] = useState<PDFPageProxy | null>(null);
  const source = lastPainted?.pageNumber === page ? lastPainted : null;
  const [zoom, setZoom] = useState(position.current?.zoom ?? 'fit');
  const [scale, setScale] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const [pageNotice, setPageNotice] = useState('');
  const viewport = useRef<HTMLDivElement>(null);
  const marker = useRef<SVGSVGElement>(null);
  const mode = useRef(zoom);
  const fittedPage = useRef(1);
  const initial = useRef(position.current);
  const navigation = useRef(0);
  const selected = useRef(region);
  selected.current = region;

  useEffect(() => {
    let stopped = false;
    let task: ReturnType<typeof getDocument> | undefined;
    let worker: PDFWorker | undefined;
    let port: Worker | undefined;
    let workerUrl: string | undefined;
    let startupTimer: ReturnType<typeof setTimeout> | undefined;
    setPdf(null); setError(''); setViewer(null); setLastPainted(null);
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
        setError(preview.error);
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
    if (!pdf || !viewport.current) return;
    const container = viewport.current;
    const events = new EventBus();
    const controller = new AbortController();
    const options = {
      container, eventBus: events, abortSignal: controller.signal,
      textLayerMode: 0, annotationMode: 1, annotationEditorMode: -1,
      maxCanvasPixels: 4_194_304, maxCanvasDim: 8192, enableDetailCanvas: true, capCanvasAreaFactor: -1,
    };
    const reader = new PreviewViewer(options);
    const failed = new Set<number>();
    const sync = () => {
      if (controller.signal.aborted) return;
      const n = reader.currentPageNumber;
      const view = reader.getPageView(n - 1);
      if (!view) return;
      setPage(n);
      if (failed.has(n)) setError(preview.error);
      const complete = view.renderingState === RenderingStates.FINISHED && !failed.has(n);
      setPainted(complete);
      if (complete) setLastPainted(view.pdfPage);
      position.current = {
        page: n, zoom: mode.current, scale: reader.currentScale,
        left: container.scrollLeft, top: container.scrollTop - view.div.offsetTop,
      };
    };
    events.on('pagerendered', ({ source: view, pageNumber, error: failure, isDetailView }: {
      source: { canvas?: HTMLCanvasElement }; pageNumber: number; error?: unknown; isDetailView: boolean;
    }) => {
      // The high-resolution tile overlays an already painted page.
      if (isDetailView) return;
      if (failure) failed.add(pageNumber);
      view.canvas?.setAttribute('role', 'img');
      view.canvas?.setAttribute('aria-label', preview.pageImage(pageNumber));
      if (pageNumber === reader.currentPageNumber) sync();
    });
    // PDF.js 6.4 computes outputScale on zoom even for first-page-sized
    // placeholders. Let draw() compute it from the actual page instead.
    events.on('scalechanging', () => {
      for (let i = 1; i < reader.pagesCount; i++) {
        const view = reader.getPageView(i);
        if (!view.pdfPage) view.outputScale = undefined;
      }
    });
    events.on('updateviewarea', sync);
    events.on('pagesinit', () => {
      if (controller.signal.aborted) return;
      setViewer(reader);
    });
    reader.setDocument(pdf);
    void reader.pagesPromise.catch(() => { if (!controller.signal.aborted) setError(preview.error); });
    return () => {
      controller.abort();
      reader.setDocument(null);
    };
  }, [pdf, position]);

  const fitPage = (reader: PDFViewer) => {
    // PDF.js may select a shorter neighbour while applying the new scale.
    fittedPage.current = reader.currentPageNumber;
    reader.currentScaleValue = 'page-fit';
  };

  React.useLayoutEffect(() => {
    if (!viewer) return;
    const container = viewer.container;
    const resize = () => {
      if (mode.current === 'fit' || mode.current === 'page') {
        if (mode.current === 'page') fitPage(viewer);
        else viewer.currentScaleValue = 'page-width';
        setScale(viewer.currentScale * CSS_UNITS);
        viewer.update();
      }
    };
    // In mixed-size PDFs, the page used to fit the width may not be page one.
    const saved = initial.current;
    const restoredScale = mode.current === 'fit' ? saved?.scale : Number(mode.current) / CSS_UNITS;
    if (restoredScale) {
      viewer.currentScale = restoredScale;
      setScale(viewer.currentScale * CSS_UNITS);
      viewer.update();
    } else resize();
    // Auxiliary text changes the height as we scroll. Fitting the new page here
    // can switch back to its neighbour and repeatedly toggle the text panel.
    let width = container.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === container.clientWidth &&
          (mode.current === 'fit' || fittedPage.current !== viewer.currentPageNumber)) return;
      width = container.clientWidth;
      resize();
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [viewer]);

  const goToPage = (reader: PDFViewer, n: number) => {
    reader.currentPageNumber = n;
    if (mode.current === 'page') {
      fitPage(reader);
      setScale(reader.currentScale * CSS_UNITS);
      reader.scrollPageIntoView({ pageNumber: n });
    }
  };

  useEffect(() => {
    if (!viewer || !pdf) return;
    const saved = initial.current;
    initial.current = null;
    const n = location?.page ?? saved?.page;
    if (!n && !location) return;
    if (!n || !Number.isSafeInteger(n) || n < 1 || n > pdf.numPages) {
      if (location) setPageNotice(preview.outOfRange);
      return;
    }
    const request = navigation.current;
    const locate = () => {
      if (request !== navigation.current) return;
      setPageNotice('');
      goToPage(viewer, n);
      const polygon = selected.current?.page === n ? selected.current.polygon : null;
      const container = viewer.container;
      if (polygon) {
        const x = polygon.reduce((sum, p) => sum + p[0], 0) / polygon.length;
        const y = polygon.reduce((sum, p) => sum + p[1], 0) / polygon.length;
        const box = viewer.getPageView(n - 1).div.getBoundingClientRect();
        const area = container.getBoundingClientRect();
        // Keep the target page in view: PDF.js otherwise may select a shorter
        // neighbour when the region is close to the top or bottom edge.
        const top = Math.max(0, Math.min(y * box.height - area.height / 2, box.height - area.height));
        container.scrollBy(box.left + x * box.width - area.left - area.width / 2, box.top - area.top + top);
      } else if (!location && saved) {
        // Page heights can round differently before the new canvas is painted.
        container.scrollLeft = saved.left;
        container.scrollTop = viewer.getPageView(n - 1).div.offsetTop + saved.top;
      }
      viewer.update();
    };
    // Mixed-size documents begin with placeholders sized from the first page.
    if (n === 1) locate();
    else void viewer.pagesPromise.then(locate, () => undefined);
    return () => { navigation.current++; };
  }, [viewer, pdf, location?.page, location?.sequence]);

  const ready = painted && !!source && !!viewer && !error;
  const visibleRegion = !error && source && region?.page === page ? region : null;
  React.useLayoutEffect(() => {
    if (!marker.current || !viewer) return;
    const frame = viewer.getPageView(page - 1).div;
    const place = () => {
      if (!marker.current) return;
      Object.assign(marker.current.style, { left: frame.offsetLeft + 'px', top: frame.offsetTop + 'px',
        width: frame.offsetWidth + 'px', height: frame.offsetHeight + 'px' });
    };
    place();
    viewer.eventBus.on('updateviewarea', place);
    return () => viewer.eventBus.off('updateviewarea', place);
  }, [viewer, page, visibleRegion]);
  useEffect(() => {
    if (ready && pdf) onPageRendered?.(page, pdf.numPages, visibleRegion?.id);
  }, [ready, pdf, page, visibleRegion?.id, location?.sequence, onPageRendered]);
  useEffect(() => { if (error) onPreviewError?.(); }, [error]);

  const changePage = (next: number) => {
    if (!viewer || disabled || !Number.isSafeInteger(next) || next < 1 || next > viewer.pagesCount) return;
    // Manual navigation supersedes a location still waiting for pagesPromise.
    navigation.current++;
    setPageNotice('');
    goToPage(viewer, next);
    viewer.update();
  };
  const applyZoom = React.useCallback((value: string, x?: number, y?: number) => {
    if (!viewer) return;
    const container = viewer.container;
    const area = container.getBoundingClientRect();
    const px = x ?? area.left + area.width / 2;
    const pointed = y === undefined ? null : document.elementFromPoint(px, y)?.closest('.page');
    const frame = pointed ?? viewer.getPageView(viewer.currentPageNumber - 1).div;
    const old = frame.getBoundingClientRect();
    // Toolbar zoom keeps the first visible line; gestures keep the pointer.
    const py = y ?? Math.max(area.top, old.top);
    mode.current = value;
    if (x !== undefined) viewer.zoomDuringGesture(Number(value) / CSS_UNITS);
    else if (Number(value)) viewer.currentScale = Number(value) / CSS_UNITS;
    else if (value === 'fit') viewer.currentScaleValue = 'page-width';
    else fitPage(viewer);
    const box = frame.getBoundingClientRect();
    if (value === 'page') viewer.scrollPageIntoView({ pageNumber: fittedPage.current });
    else container.scrollBy(Number(value) ? box.left + (px - old.left) * box.width / old.width - px : -container.scrollLeft,
      box.top + (py - old.top) * box.height / old.height - py);
    setZoom(value);
    setScale(viewer.currentScale * CSS_UNITS);
    viewer.update();
  }, [viewer]);

  useEffect(() => {
    const container = viewport.current;
    if (!container) return;
    let frame = 0, pending = 0;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      if (!viewer || disabled || !event.deltaY) return;
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? container.clientHeight : 1;
      const current = pending || viewer.currentScale * CSS_UNITS;
      // Chromium encodes Mac pinch distances as Ctrl + pixel deltas of
      // -100 * ln(scale). Command-wheel and Windows Ctrl-wheel use wheel gain.
      const pinch = navigator.platform.startsWith('Mac') && event.ctrlKey && event.deltaMode === 0;
      const next = current * Math.exp(-event.deltaY * units * (pinch ? .01 : .002));
      pending = Math.max(Math.min(.2, current), Math.min(Math.max(4, current), next));
      if (!frame) frame = requestAnimationFrame(() => {
        applyZoom(String(pending), event.clientX, event.clientY);
        frame = pending = 0;
      });
    };
    container.addEventListener('wheel', wheel, { passive: false });
    return () => { cancelAnimationFrame(frame); container.removeEventListener('wheel', wheel); };
  }, [viewer, disabled, applyZoom]);

  const smaller = ZOOMS.filter(step => step < scale).pop();
  const larger = ZOOMS.find(step => step > scale);
  return <section className="pdf-viewer" aria-label={preview.name} aria-busy={!ready && !error}>
    <div className="pdf-controls">
      <button type="button" aria-label={preview.previous} disabled={disabled || !viewer || page <= 1} onClick={() => changePage(page - 1)}><Icon name="left"/></button>
      <input aria-label={preview.pageNumber} type="number" min={1} max={pdf?.numPages ?? 1} value={page}
        disabled={disabled || !viewer} onChange={event => changePage(Number(event.target.value))} />
      <span> / {pdf?.numPages ?? '—'}</span>
      <button type="button" aria-label={preview.next} disabled={disabled || !viewer || page >= viewer.pagesCount} onClick={() => changePage(page + 1)}><Icon name="right"/></button>
      <button type="button" aria-label={preview.zoomOut} disabled={disabled || !ready || !smaller} onClick={() => applyZoom(String(smaller))}><Icon name="minus"/></button>
      <select aria-label={preview.zoom} disabled={disabled || !viewer} value={zoom} onChange={event => applyZoom(event.target.value)}>
        {(!ZOOMS.includes(Number(zoom))) && <option value={zoom} hidden>{viewer ? `${Math.round(scale * 1000) / 10}%` : '—'}</option>}
        {ZOOMS.map(value => <option key={value} value={value}>{value * 100}%</option>)}
      </select>
      <button type="button" aria-label={preview.zoomIn} disabled={disabled || !ready || !larger} onClick={() => applyZoom(String(larger))}><Icon name="plus"/></button>
      <button type="button" aria-label={preview.fitPage} aria-pressed={zoom === 'page'} disabled={disabled || !viewer} onClick={() => applyZoom('page')}><Icon name="fit"/>{preview.page}</button>
      <button type="button" aria-label={preview.fitWidth} aria-pressed={zoom === 'fit'} disabled={disabled || !viewer} onClick={() => applyZoom('fit')}>{preview.width}</button>
    </div>
    <div className={error || pageNotice ? 'pdf-feedback' : source ? 'sr-only' : 'pdf-loading'}>
      <div className="pdf-status" role="status" aria-live="polite">{error || pageNotice || (!ready ? preview.loading : preview.pageStatus(page, pdf?.numPages, !!visibleRegion))}</div>
      {error && <button type="button" className="btn-secondary" disabled={disabled} onClick={() => setAttempt(value => value + 1)}>{preview.retry}</button>}
    </div>
    <div className="pdf-scroll-frame">
      <div ref={viewport} className="pdf-viewport" tabIndex={0} aria-label={preview.viewport}>
        <div className="pdf-pages" />
        {visibleRegion && <svg ref={marker} className="pdf-region-marker" data-testid="pdf-region-marker" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
          <polygon points={visibleRegion.polygon.map(point => point.join(',')).join(' ')} className="marker-halo" vectorEffect="non-scaling-stroke" />
          <polygon points={visibleRegion.polygon.map(point => point.join(',')).join(' ')} className="marker-outline" vectorEffect="non-scaling-stroke" />
        </svg>}
      </div>
    </div>
    {!error && source && <PageText key={page} source={source} />}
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
          if (overLimit) { await reader.cancel(new Error('Preview text limit')); break; }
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
    return () => { stopped = true; void textReader?.cancel(new Error('Preview page changed')).catch(() => undefined); };
  }, [source]);

  return <>
    {textNotice && <p role="status">{textNotice}</p>}
    {text && <details className="pdf-page-text"><summary>{preview.text}</summary><p>{preview.textHelp}</p><pre>{text}</pre></details>}
  </>;
}
