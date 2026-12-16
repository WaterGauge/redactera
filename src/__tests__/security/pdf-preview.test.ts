// @vitest-environment node
import path from 'node:path';
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { createPathValidator } from '../../main/pathValidator';
import { registerPdfPreviewReader } from '../../main/pdfPreview';
import { createFileLifecycle } from '../../main/fileLifecycle';

describe('trusted asynchronous PDF preview bridge', () => {
  function setup(pageUrl = 'file:///ui/index.html', actualUrl = pageUrl, maxBytes?: number) {
    const validator = createPathValidator();
    const fetchFile = vi.fn(async () => new Response('%PDF-fixture'));
    const state = { destroyed: false };
    const lifecycle = createFileLifecycle();
    const frame = { url: actualUrl };
    const owner = { mainFrame: frame, isDestroyed: () => state.destroyed };
    const window = { webContents: owner, isDestroyed: () => state.destroyed };
    let reader!: Parameters<IpcMain['handle']>[1];
    registerPdfPreviewReader({
      ipcMain: lifecycle.wrap({ handle: (_channel, listener) => { reader = listener; } }),
      mainWindowProvider: () => window as unknown as BrowserWindow,
      pageUrl, maxBytes,
      pathValidator: validator, fetchFile,
    });
    const event = { sender: owner, senderFrame: frame };
    const read = (file: unknown, incoming = event) => reader(incoming as unknown as IpcMainInvokeEvent, file);
    return { validator, fetchFile, lifecycle, state, frame, owner, event, read };
  }
  it('asynchronously returns only the exact selected filename, including literal URL delimiters', async () => {
    const h = setup(), file = '/tmp/中文 100% #? 名称.pdf';
    h.validator.addAllowedPath(file);
    const data = await h.read(file);
    expect(data).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(data)).toBe('%PDF-fixture');
    expect(h.fetchFile).toHaveBeenCalledExactlyOnceWith(pathToFileURL(path.resolve(file)).href);
  });
  it.each([
    'file:///Applications/PDF Desensitization.app/Contents/Resources/app.asar/.webpack/renderer/main_window/index.html',
    'file:///tmp/中文目录/Redactera E2E.app/Contents/Resources/app.asar/.webpack/renderer/main_window/index.html',
  ])('recognizes Chromium serialization of the exact packaged page: %s', async pageUrl => {
    const h = setup(pageUrl, new URL(pageUrl).href);
    h.validator.addAllowedPath('/tmp/selected.pdf');
    expect(new TextDecoder().decode(await h.read('/tmp/selected.pdf'))).toBe('%PDF-fixture');
    expect(h.fetchFile).toHaveBeenCalledOnce();
  });
  it.each(['index.html.evil', 'other.html', 'index.html?other', 'index.html#other'])(
    'does not treat a different packaged document as the trusted page: %s', async name => {
      const base = 'file:///Applications/PDF Desensitization.app/Contents/Resources/app.asar/.webpack/renderer/main_window/';
      const h = setup(base + 'index.html', new URL(base + name).href);
      h.validator.addAllowedPath('/tmp/selected.pdf');
      await expect(h.read('/tmp/selected.pdf')).rejects.toThrow('Preview read rejected');
      expect(h.fetchFile).not.toHaveBeenCalled();
    });
  it.each(['/tmp/secret.pdf', '/tmp/selected.pdf/../secret.pdf', '/tmp/selected.pdf\0', null, {}])(
    'refuses unauthorized or invalid bridge input without reading: %s', async file => {
      const h = setup(); h.validator.addAllowedPath('/tmp/selected.pdf');
      await expect(h.read(file)).rejects.toThrow('Preview read rejected');
      expect(h.fetchFile).not.toHaveBeenCalled();
    });
  it.each(['foreign-window', 'subframe', 'remote-navigation', 'destroyed-window'])(
    'refuses reads from an invalid lifecycle or caller: %s', async condition => {
      const h = setup(); h.validator.addAllowedPath('/tmp/selected.pdf');
      const event = { ...h.event };
      if (condition === 'foreign-window') event.sender = { ...h.owner };
      if (condition === 'subframe') event.senderFrame = { ...h.frame };
      if (condition === 'remote-navigation') h.frame.url = 'https://example.test/';
      if (condition === 'destroyed-window') h.state.destroyed = true;
      await expect(h.read('/tmp/selected.pdf', event)).rejects.toThrow('Preview read rejected');
      expect(h.fetchFile).not.toHaveBeenCalled();
    });
  it('normalizes the selected path and stops reads during shutdown', async () => {
    const h = setup();
    h.validator.addAllowedPath('/tmp/selected.pdf');
    await h.read('/tmp/sub/../selected.pdf');
    expect(h.fetchFile).toHaveBeenCalledWith(pathToFileURL(path.resolve('/tmp/selected.pdf')).href);
    h.lifecycle.beginShutdown();
    expect(() => h.read('/tmp/selected.pdf')).toThrow('shutting down');
    expect(h.fetchFile).toHaveBeenCalledOnce();
  });
  it('does not disclose native file read error details over IPC', async () => {
    const h = setup(); h.validator.addAllowedPath('/tmp/selected.pdf');
    h.fetchFile.mockRejectedValueOnce(new Error('PRIVATE DOCUMENT PATH'));
    await expect(h.read('/tmp/selected.pdf')).rejects.toThrow(/^Preview read rejected$/);
  });
  it('accepts exact-limit streamed bytes and does not trust an absent length', async () => {
    const h = setup(undefined, undefined, 8); h.validator.addAllowedPath('/tmp/selected.pdf');
    h.fetchFile.mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3])); controller.enqueue(new Uint8Array([4, 5, 6, 7, 8])); controller.close();
    } })));
    expect(await h.read('/tmp/selected.pdf')).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
  });
  it.each([undefined, '7', '9', 'invalid'])('rejects oversized streams or lengths (%s), cancels and allows a later read', async length => {
    const h = setup(undefined, undefined, 8); h.validator.addAllowedPath('/tmp/selected.pdf');
    const cancel = vi.fn();
    h.fetchFile.mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new Uint8Array(7)); controller.enqueue(new Uint8Array(2));
    }, cancel }), { headers: length === undefined ? {} : { 'content-length': length } }));
    await expect(h.read('/tmp/selected.pdf')).rejects.toThrow('Preview read rejected');
    expect(cancel).toHaveBeenCalledOnce();
    h.fetchFile.mockResolvedValueOnce(new Response('good'));
    expect(new TextDecoder().decode(await h.read('/tmp/selected.pdf'))).toBe('good');
  });
  it('rejects truncated declared content and read failure', async () => {
    const h = setup(undefined, undefined, 8); h.validator.addAllowedPath('/tmp/selected.pdf');
    h.fetchFile.mockResolvedValueOnce(new Response('short', { headers: { 'content-length': '8' } }));
    await expect(h.read('/tmp/selected.pdf')).rejects.toThrow('Preview read rejected');
    h.fetchFile.mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) { controller.error(new Error('PRIVATE')); } })));
    await expect(h.read('/tmp/selected.pdf')).rejects.toThrow(/^Preview read rejected$/);
  });
  it('skips a superseded selection and continues after an earlier read fails', async () => {
    const h = setup();
    for (const file of ['A', 'B', 'C']) h.validator.addAllowedPath('/tmp/' + file + '.pdf');
    let fail!: (error: Error) => void;
    h.fetchFile.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    const first = h.read('/tmp/A.pdf');
    const skipped = h.read('/tmp/B.pdf');
    const latest = h.read('/tmp/C.pdf');
    fail(new Error('private'));
    await Promise.all([expect(first).rejects.toThrow('Preview read rejected'),
      expect(skipped).rejects.toThrow('Preview read rejected'), latest]);
    expect(h.fetchFile).toHaveBeenCalledTimes(2);
    expect(h.fetchFile).toHaveBeenLastCalledWith(pathToFileURL('/tmp/C.pdf').href);
  });
  it('loads the latest selection automatically after the previous read settles', async () => {
    const h = setup(undefined, undefined, 8); h.validator.addAllowedPath('/tmp/selected.pdf');
    let finish!: (response: Response) => void;
    h.fetchFile.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const first = h.read('/tmp/selected.pdf');
    h.validator.addAllowedPath('/tmp/B.pdf');
    h.fetchFile.mockResolvedValueOnce(new Response('next'));
    const second = h.read('/tmp/B.pdf');
    expect(h.fetchFile).toHaveBeenCalledOnce();
    finish(new Response('first'));
    expect(new TextDecoder().decode(await first)).toBe('first');
    expect(new TextDecoder().decode(await second)).toBe('next');
    expect(h.fetchFile).toHaveBeenLastCalledWith(pathToFileURL('/tmp/B.pdf').href);
  });

});
