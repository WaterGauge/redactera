import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const library = vi.hoisted(() => ({ getDocument: vi.fn(), PDFWorker: { create: vi.fn(() => ({ promise: Promise.resolve(), destroy: vi.fn() })) } }));
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => library);
vi.mock('pdfjs-dist/legacy/web/pdf_viewer.mjs', () => {
  class EventBus {
    listeners = new Map<string, Set<(event: unknown) => void>>();
    on(name: string, fn: (event: unknown) => void) {
      if (!this.listeners.has(name)) this.listeners.set(name, new Set());
      this.listeners.get(name)?.add(fn);
    }
    off(name: string, fn: (event: unknown) => void) { this.listeners.get(name)?.delete(fn); }
    emit(name: string, event?: unknown) { this.listeners.get(name)?.forEach(fn => fn(event)); }
  }
  // Keep rendering under test control. Layout and native scrolling run in Electron.
  class PDFViewer {
    currentPageNumber = 1;
    currentScale = 1;
    pagesPromise = pagesReady;
    pagesCount = 0;
    views = new Map<number, { div: HTMLElement; canvas: HTMLCanvasElement; renderingState: number; pdfPage: typeof source }>();
    eventBus: EventBus;
    container: HTMLElement;
    constructor(options: { eventBus: EventBus; container: HTMLElement }) {
      this.eventBus = options.eventBus;
      this.container = options.container;
    }
    set currentScaleValue(value: string) {
      this.currentScale = value === 'page-width' ? .7 : viewportHeight / 1000;
    }
    setDocument(doc: typeof pdf | null) {
      if (!doc) { this.views.clear(); return; }
      this.pagesCount = doc.numPages;
      this.eventBus.emit('pagesinit');
    }
    getPageView(index: number) { return this.views.get(index + 1); }
    scrollPageIntoView() { this.update(); }
    update() {
      const n = this.currentPageNumber;
      if (this.views.has(n)) { this.eventBus.emit('updateviewarea'); return; }
      const div = document.createElement('div'), canvas = document.createElement('canvas');
      div.className = 'page'; div.append(canvas); this.container.firstElementChild?.append(div);
      const view = { div, canvas, renderingState: 0, pdfPage: source };
      this.views.set(n, view);
      void pdf.getPage(n).then(async page => {
        view.pdfPage = { ...page, pageNumber: n };
        try {
          await page.render().promise;
          view.renderingState = 3;
          this.eventBus.emit('pagerendered', { source: view, pageNumber: n });
        } catch (error) {
          this.eventBus.emit('pagerendered', { source: view, pageNumber: n, error });
        }
      });
    }
  }
  return { EventBus, PDFViewer, RenderingStates: { FINISHED: 3 } };
});
import { PdfPreview } from '../PdfPreview';
import { PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}
const paint = () => ({
  pageNumber: 1,
  render: vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() })),
  streamTextContent: vi.fn(() => new ReadableStream({ start(controller) {
    controller.enqueue({ items: [{ str: 'CURRENT FILE TEXT', hasEOL: true }] }); controller.close();
  } })),
});
let resize: () => void;
let pagesReady: Promise<void>;
let viewportHeight: number;
let source: ReturnType<typeof paint>;
let pdf: { numPages: number; getPage: (n: number) => Promise<typeof source> };
let destroy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  pagesReady = Promise.resolve();
  source = paint(); pdf = { numPages: 2, getPage: vi.fn().mockResolvedValue(source) };
  destroy = vi.fn().mockResolvedValue(undefined);
  library.getDocument.mockReset().mockReturnValue({ promise: Promise.resolve(pdf), destroy });
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(new Uint8Array([37, 80, 68, 70]))));
  vi.stubGlobal('electronAPI', { readPdfPreview: vi.fn().mockResolvedValue(new Uint8Array([37, 80, 68, 70])) });
  vi.stubGlobal('Worker', class { addEventListener() { /* PDFWorker is mocked in unit tests. */ } terminate() { /* Native worker shutdown is checked in Electron. */ } });
  const OriginalURL = URL;
  vi.stubGlobal('URL', class extends OriginalURL { static createObjectURL() { return 'blob:unit-worker'; } static revokeObjectURL() { /* No native URL in jsdom. */ } });
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resize = callback; } observe() { /* Measured on mount. */ } disconnect() { /* No observer survives unmount. */ } });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
  viewportHeight = 432;
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => viewportHeight);
  HTMLElement.prototype.scrollBy = vi.fn();
  document.elementFromPoint = vi.fn().mockReturnValue(null);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const mount = () => render(<PdfPreview filePath="/fixture/中文 #?.pdf" location={null} disabled={false} />);
const loaded = () => screen.findByText('CURRENT FILE TEXT');

it('fails explicitly if the real worker cannot start, without parsing on the UI thread', async () => {
  const startup = Promise.reject(new Error('WORKER PRIVATE ERROR')); void startup.catch(() => undefined);
  library.PDFWorker.create.mockReturnValueOnce({ promise: startup, destroy: vi.fn() });
  mount(); await screen.findByText(/无法预览 PDF/);
  expect(library.getDocument).not.toHaveBeenCalled();
  expect(document.body).not.toHaveTextContent('WORKER PRIVATE ERROR');
});

it('requests the exact filename through the asynchronous bridge and uses packaged resources', async () => {
  mount(); await loaded();
  expect(window.electronAPI.readPdfPreview).toHaveBeenCalledExactlyOnceWith('/fixture/中文 #?.pdf');
  expect(vi.mocked(fetch).mock.calls.every(([url]) => !String(url).startsWith('pdf-safe:'))).toBe(true);
  expect(library.PDFWorker.create).toHaveBeenCalledWith({ port: expect.any(Worker) });
  expect(library.getDocument).toHaveBeenCalledWith(expect.objectContaining({ cMapUrl: expect.stringMatching(/\/pdf-assets\/cmaps\/$/), wasmUrl: expect.stringMatching(/\/pdf-assets\/wasm\/$/) }));
  expect(library.getDocument).toHaveBeenCalledWith(expect.objectContaining({ data: expect.any(Uint8Array), enableXfa: false, stopAtErrors: true, useWorkerFetch: false, cMapPacked: true }));
  expect(screen.getByRole('img', { name: 'PDF 第 1 页' })).toBeVisible();
});

it('has bounded, labelled page and zoom controls and disables them during final writes', async () => {
  const view = mount(); await loaded();
  expect(screen.getByRole('button', { name: '上一页' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '下一页' }));
  await waitFor(() => expect(pdf.getPage).toHaveBeenLastCalledWith(2));
  expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('预览页码'), { target: { value: '999' } });
  expect(pdf.getPage).not.toHaveBeenCalledWith(999);
  fireEvent.change(screen.getByLabelText('预览缩放'), { target: { value: '2' } });
  expect(screen.getByLabelText('预览缩放')).toHaveValue('2');
  view.rerender(<PdfPreview filePath="/fixture/中文 #?.pdf" location={null} disabled />);
  expect(screen.getByLabelText('预览缩放')).toBeDisabled(); expect(screen.getByLabelText('预览页码')).toBeDisabled();
});

it('keeps the page offset and zoom when switching to the corresponding result', async () => {
  const view = mount(); await loaded();
  const area = screen.getByLabelText('PDF 页面滚动区');
  area.scrollLeft = 63;
  area.scrollTop = 318;
  fireEvent.change(screen.getByLabelText('预览缩放'), { target: { value: '2' } });
  view.rerender(<PdfPreview filePath="/fixture/result.pdf" location={null} disabled={false} />);
  await loaded();
  const result = screen.getByLabelText('PDF 页面滚动区');
  expect(result).not.toBe(area);
  expect(result.scrollLeft).toBe(63);
  expect(result.scrollTop).toBe(318);
  expect(screen.getByLabelText('预览缩放')).toHaveValue('2');
});

it('keeps a manual jump made during page initialization until a new location is requested', async () => {
  const pending = deferred<void>();
  pagesReady = pending.promise;
  pdf.numPages = 250;
  const preview = (sequence: number) =>
    <PdfPreview filePath="/result.pdf" location={{ page: 80, sequence }} disabled={false} />;
  const view = render(preview(1));
  await loaded();
  const input = screen.getByLabelText('预览页码');
  fireEvent.change(input, { target: { value: '3' } });
  await act(async () => pending.resolve());
  expect(input).toHaveValue(3);
  view.rerender(preview(2));
  await waitFor(() => expect(input).toHaveValue(80));
});

it('navigates to real warning pages without inventing a page when the backend location is outside the document', async () => {
  const view = mount(); await loaded();
  await act(async () => {
    view.rerender(<PdfPreview filePath="/fixture/中文 #?.pdf" location={{ page: 2, sequence: 1 }} disabled={false} />);
  });
  expect(pdf.getPage).toHaveBeenLastCalledWith(2);
  view.rerender(<PdfPreview filePath="/fixture/中文 #?.pdf" location={{ page: 20, sequence: 2 }} disabled={false} />);
  expect(screen.getByRole('status')).toHaveTextContent('提示中的页码超出这份 PDF'); expect(pdf.getPage).not.toHaveBeenCalledWith(20);
});

it('does not parse a rejected read, does not expose its error detail, and permits an explicit retry', async () => {
  vi.mocked(window.electronAPI.readPdfPreview).mockRejectedValueOnce(new Error('PRIVATE ERROR DETAIL'));
  mount(); await screen.findByText(/无法预览 PDF/);
  expect(library.getDocument).not.toHaveBeenCalled(); expect(document.body).not.toHaveTextContent('PRIVATE ERROR DETAIL');
  fireEvent.click(screen.getByRole('button', { name: '重新加载' })); await loaded();
});

it('destroys old loads and cannot show late original text after switching to a result', async () => {
  const old = deferred<typeof pdf>();
  library.getDocument.mockReturnValueOnce({ promise: old.promise, destroy });
  const view = mount(); await waitFor(() => expect(library.getDocument).toHaveBeenCalledTimes(1));
  view.rerender(<PdfPreview filePath="/fixture/result.pdf" location={null} disabled={false} />);
  await loaded(); expect(destroy).toHaveBeenCalled();
  const stale = { numPages: 50, getPage: vi.fn().mockResolvedValue({ ...paint(), streamTextContent: () => new ReadableStream({ start(controller) { controller.enqueue({ items: [{ str: 'OLD ORIGINAL SECRET' }] }); controller.close(); } }) }) };
  await act(async () => old.resolve(stale));
  expect(stale.getPage).not.toHaveBeenCalled(); expect(document.body).not.toHaveTextContent('OLD ORIGINAL SECRET');
});

it('ignores late painting of a page that is no longer current', async () => {
  const first = deferred<void>();
  source.render.mockReturnValueOnce({ promise: first.promise, cancel: vi.fn() });
  mount(); await waitFor(() => expect(source.render).toHaveBeenCalled());
  fireEvent.click(screen.getByRole('button', { name: '下一页' })); await loaded();
  await act(async () => first.resolve());
  expect(source.streamTextContent).toHaveBeenCalledOnce();
  expect(screen.getByLabelText('预览页码')).toHaveValue(2);
});

it('reports only a painted result page, including a selected mask on the same page', async () => {
  const pending = deferred<void>(); source.render.mockReturnValueOnce({ promise: pending.promise, cancel: vi.fn() });
  const rendered = vi.fn(), failed = vi.fn();
  const view = render(<PdfPreview filePath="/result.pdf" location={null} disabled={false} onPageRendered={rendered} onPreviewError={failed} />);
  await waitFor(() => expect(source.render).toHaveBeenCalled()); expect(rendered).not.toHaveBeenCalled();
  await act(async () => pending.resolve()); await waitFor(() => expect(rendered).toHaveBeenCalledWith(1, 2, undefined));
  const region = { id: 'r1', page: 1, origin: 'keyword' as const, keywords: ['SECRET'], polygon: [[.1, .2], [.4, .2], [.4, .3], [.1, .3]] as Array<[number, number]> };
  view.rerender(<PdfPreview filePath="/result.pdf" location={{ page: 1, sequence: 1 }} disabled={false} region={region} onPageRendered={rendered} />);
  await waitFor(() => expect(rendered).toHaveBeenLastCalledWith(1, 2, 'r1'));
  expect(screen.getByTestId('pdf-region-marker').querySelector('polygon')).toHaveAttribute('points', '0.1,0.2 0.4,0.2 0.4,0.3 0.1,0.3');
  expect(document.body).not.toHaveTextContent('SECRET'); expect(failed).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '下一页' })); await waitFor(() => expect(rendered).toHaveBeenLastCalledWith(2, 2, undefined));
  expect(screen.queryByTestId('pdf-region-marker')).not.toBeInTheDocument();
});

it('does not count a failed preview as a visited page', async () => {
  const rendered = vi.fn(), failed = vi.fn();
  vi.mocked(window.electronAPI.readPdfPreview).mockRejectedValueOnce(new Error('private error'));
  render(<PdfPreview filePath="/result.pdf" location={null} disabled={false} onPageRendered={rendered} onPreviewError={failed} />);
  await waitFor(() => expect(failed).toHaveBeenCalledOnce()); expect(rendered).not.toHaveBeenCalled();
});


it('does not parse bytes from a superseded asynchronous bridge read', async () => {
  const old = deferred<Uint8Array>();
  vi.mocked(window.electronAPI.readPdfPreview).mockReturnValueOnce(old.promise);
  const view = mount();
  view.rerender(<PdfPreview filePath="/fixture/result.pdf" location={null} disabled={false} />);
  await loaded(); expect(library.getDocument).toHaveBeenCalledTimes(1);
  await act(async () => old.resolve(new Uint8Array([1, 2, 3])));
  expect(library.getDocument).toHaveBeenCalledTimes(1);
});


it('bounds auxiliary text and still reports the successfully painted page', async () => {
  const cancel = vi.fn();
  source.streamTextContent.mockReturnValueOnce(new ReadableStream({ start(controller) {
    controller.enqueue({ items: [{ str: 'PRIVATE PARTIAL' }, { str: 'x'.repeat(1024 * 1024) }] });
  }, cancel }));
  const rendered = vi.fn(), failed = vi.fn();
  render(<PdfPreview filePath="/result.pdf" location={null} disabled={false} onPageRendered={rendered} onPreviewError={failed} />);
  await screen.findByText(/本页文字过多/);
  expect(cancel).toHaveBeenCalledWith(expect.any(Error)); expect(rendered).toHaveBeenCalledWith(1, 2, undefined);
  expect(failed).not.toHaveBeenCalled(); expect(document.body).not.toHaveTextContent('PRIVATE PARTIAL');
});

it('paints without waiting for text and keeps one stream across zoom changes until navigation', async () => {
  const cancel = vi.fn();
  source.streamTextContent.mockReturnValueOnce(new ReadableStream({ cancel }));
  mount(); await waitFor(() => expect(source.streamTextContent).toHaveBeenCalled());
  const canvas = screen.getByRole('img', { name: 'PDF 第 1 页' });
  expect(canvas).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '适合整页' }));
  act(() => { viewportHeight = 632; resize(); });
  expect(screen.getByLabelText('预览缩放')).toHaveDisplayValue('84.3%');
  fireEvent.click(screen.getByRole('button', { name: '适合宽度' }));
  expect(screen.getByLabelText('预览缩放')).toHaveDisplayValue('93.3%');
  expect(source.streamTextContent).toHaveBeenCalledOnce();
  expect(cancel).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '下一页' }));
  await loaded(); expect(cancel).toHaveBeenCalledWith(expect.any(Error));
});

it('fits the requested page even if scaling selects a neighbour, without refitting on scroll', async () => {
  mount(); await loaded();
  const scroll = vi.spyOn(PDFViewer.prototype, 'scrollPageIntoView');
  const scale = vi.spyOn(PDFViewer.prototype, 'currentScaleValue', 'set')
    .mockImplementation(function (this: PDFViewer) { this.currentPageNumber = 2; });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '适合整页' }));
  });
  expect(scroll).toHaveBeenCalledWith({ pageNumber: 1 });
  // The neighbouring page changes the height of the auxiliary text panel.
  act(() => { viewportHeight = 632; resize(); });
  expect(scale).toHaveBeenCalledOnce();
});

it('does not report a failed canvas as a viewed result', async () => {
  const rendered = vi.fn();
  source.render.mockImplementationOnce(() => { throw Error('private render detail'); });
  render(<PdfPreview filePath="/result.pdf" location={null} disabled={false} onPageRendered={rendered} />);
  await screen.findByText(/无法预览 PDF/);
  expect(rendered).not.toHaveBeenCalled();
  expect(document.body).not.toHaveTextContent('private render detail');
});

it('keeps the page visible when auxiliary reading fails', async () => {
  source.streamTextContent.mockReturnValueOnce(new ReadableStream({ start(controller) {
    controller.error(new Error('PRIVATE TEXT ERROR'));
  } }));
  mount(); await screen.findByText(/无法读取本页文字/);
  expect(screen.getByRole('img')).toBeVisible();
  expect(document.body).not.toHaveTextContent('PRIVATE TEXT ERROR');
});

it('leaves native scrolling alone and combines fine wheel deltas without snapping to presets', async () => {
  mount(); await loaded();
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  const area = screen.getByLabelText('PDF 页面滚动区');
  expect(fireEvent.wheel(area, { deltaY: 50 })).toBe(true);
  const zoom = screen.getByLabelText<HTMLSelectElement>('预览缩放');
  const start = Number(zoom.selectedOptions[0].textContent?.replace('%', '')) / 100;
  for (let i = 0; i < 10; i++) {
    expect(fireEvent.wheel(area, { ctrlKey: true, deltaY: -7 })).toBe(false);
  }
  await waitFor(() => expect(Number(zoom.value)).toBeCloseTo(start * Math.exp(.14), 2));
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
  expect(fireEvent.wheel(area, { metaKey: true, deltaY: 70 })).toBe(false);
  await waitFor(() => expect(Number(zoom.value)).toBeCloseTo(start, 2));
  fireEvent.wheel(area, { ctrlKey: true, deltaY: -100 * Math.log(1.25) });
  await waitFor(() => expect(Number(zoom.value)).toBeCloseTo(start * 1.25, 2));
});
