import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const library = vi.hoisted(() => ({ getDocument: vi.fn(), PDFWorker: { create: vi.fn(() => ({ promise: Promise.resolve(), destroy: vi.fn() })) } }));
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => library);
import { PdfPreview } from '../PdfPreview';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}
const paint = () => ({
  getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
  render: vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() })),
  streamTextContent: vi.fn(() => new ReadableStream({ start(controller) {
    controller.enqueue({ items: [{ str: 'CURRENT FILE TEXT', hasEOL: true }] }); controller.close();
  } })),
});
let resize: () => void;
let viewportHeight: number;
let source: ReturnType<typeof paint>;
let pdf: { numPages: number; getPage: ReturnType<typeof vi.fn> };
let destroy: ReturnType<typeof vi.fn>;
beforeEach(() => {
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
  HTMLElement.prototype.scrollTo = vi.fn();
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
  await waitFor(() => expect(source.render).toHaveBeenCalledWith(expect.objectContaining({ viewport: { width: 1200, height: 1600 } })));
  view.rerender(<PdfPreview filePath="/fixture/中文 #?.pdf" location={null} disabled />);
  expect(screen.getByLabelText('预览缩放')).toBeDisabled(); expect(screen.getByLabelText('预览页码')).toBeDisabled();
});

it('navigates to real warning pages without inventing a page when the backend location is outside the document', async () => {
  const view = mount(); await loaded();
  view.rerender(<PdfPreview filePath="/fixture/中文 #?.pdf" location={{ page: 2, sequence: 1 }} disabled={false} />);
  await waitFor(() => expect(pdf.getPage).toHaveBeenLastCalledWith(2));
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

it('cancels stale page rendering and never retains its auxiliary text in the current page', async () => {
  const first = deferred<void>(); const cancel = vi.fn();
  source.render.mockReturnValueOnce({ promise: first.promise, cancel });
  mount(); await waitFor(() => expect(source.render).toHaveBeenCalled());
  fireEvent.click(screen.getByRole('button', { name: '下一页' })); await loaded();
  expect(cancel).toHaveBeenCalled();
  await act(async () => first.resolve());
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
  await screen.findByText(/本页文字量超过辅助阅读容量/);
  expect(cancel).toHaveBeenCalledOnce(); expect(rendered).toHaveBeenCalledWith(1, 2, undefined);
  expect(failed).not.toHaveBeenCalled(); expect(document.body).not.toHaveTextContent('PRIVATE PARTIAL');
});

it('paints without waiting for text and keeps one stream across zoom changes until navigation', async () => {
  const cancel = vi.fn();
  source.streamTextContent.mockReturnValueOnce(new ReadableStream({ cancel }));
  mount(); await waitFor(() => expect(source.streamTextContent).toHaveBeenCalled());
  const canvas = screen.getByRole('img', { name: 'PDF 第 1 页' });
  expect(canvas).toBeVisible();
  expect(canvas.style.width).toBe('300px');
  act(() => { viewportHeight = 632; resize(); });
  await waitFor(() => expect(screen.getByRole('img').style.width).toBe('450px'));
  fireEvent.change(screen.getByLabelText('预览缩放'), { target: { value: 'fit' } });
  await waitFor(() => expect(screen.getByRole('img').style.width).toBe('568px'));
  expect(source.streamTextContent).toHaveBeenCalledOnce();
  expect(cancel).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '下一页' }));
  await loaded(); expect(cancel).toHaveBeenCalledOnce();
});

it('rejects nonfinite preview geometry before canvas rendering', async () => {
  source.getViewport = () => ({ width: Infinity, height: 800 });
  mount(); await screen.findByText(/无法预览 PDF/);
  expect(source.render).not.toHaveBeenCalled();
});

it('keeps the page visible when auxiliary reading fails', async () => {
  source.streamTextContent.mockReturnValueOnce(new ReadableStream({ start(controller) {
    controller.error(new Error('PRIVATE TEXT ERROR'));
  } }));
  mount(); await screen.findByText(/无法读取本页文字/);
  expect(screen.getByRole('img')).toBeVisible();
  expect(document.body).not.toHaveTextContent('PRIVATE TEXT ERROR');
});
