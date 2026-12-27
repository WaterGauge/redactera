import { describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { registerCoreHandlers, registerIpcHandlers } from './ipcHandlers';
import { type WriteTarget, createPathValidator } from './pathValidator';
import { DEFAULT_SETTINGS, type AppSettings } from '../types/settings';

type IpcHandler = (...args: any[]) => any;

function createValidSettings(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...overrides,
  };
}

function createHarness() {
  const handlers = new Map<string, IpcHandler>();
  const ipcMain = {
    handle: vi.fn((channel: string, handler: IpcHandler) => {
      handlers.set(channel, handler);
    }),
  };

  const settingsState = createValidSettings();
  const settingsManager = {
    readSettings: vi.fn(() => settingsState),
    readPreferences: vi.fn(() => settingsState),
    writeSettings: vi.fn(),
    writePreferences: vi.fn(),
    validateBaiduKeys: vi.fn().mockResolvedValue(true),
  };

  const exportFileImpl = vi.fn<(source: string, target: WriteTarget) => Promise<void>>();
  const sender = { mainFrame: {} };
  const dependencies = {
    ipcMain,
    session: { directory: '/tmp', isManagedPath: () => false },
    trackWrite: (write: () => Promise<unknown>) => write(),
    dialog: {
      showOpenDialog: vi.fn().mockResolvedValue({ canceled: true, filePaths: [] }),
      showSaveDialog: vi.fn().mockResolvedValue({ canceled: true, filePath: undefined }),
    },
    mainWindowProvider: vi.fn(() => ({ isDestroyed: vi.fn(() => false), webContents: sender })),
    pathValidator: {
      addAllowedPath: vi.fn(),
      revokePath: vi.fn(),
      setWriteTarget: vi.fn(),
      clearWriteTarget: vi.fn(),
      claimWriteTarget: vi.fn((file: string | null): WriteTarget | null => file ? ({filePath: file, realParent: path.dirname(file)}) : null),
      resolveUserPath: vi.fn((value: string) => value),
      isResolvedPathAllowed: vi.fn(() => true),
      getDraggedFilesDirectory: vi.fn((tempRoot: string) => `${tempRoot}/dragged`),
      isPathInsideDirectory: vi.fn(() => true),
    },
    settingsManager,
    pythonProcessManager: {
      start: vi.fn(),
      stop: vi.fn(),
      send: vi.fn().mockResolvedValue({ review: { version: 1, pageCount: 1, regions: [] }, output_path: '/tmp/out.pdf' }),
    },
    logger: {
      log: vi.fn(),
      initialize: vi.fn(),
    },
    exportFileImpl,
    revealFile: vi.fn(),
    fsImpl: {
      existsSync: vi.fn(() => true),
      promises: {
        mkdtemp: vi.fn().mockResolvedValue('/tmp/result-one'),
        realpath: vi.fn(async (file: string) => file),
        lstat: vi.fn(async () => ({ isFile: (): boolean => true })),
        copyFile: vi.fn().mockResolvedValue(undefined),
        mkdir: vi.fn().mockResolvedValue(undefined),
        writeFile: vi.fn().mockResolvedValue(undefined),
      },
    },
  };

  exportFileImpl.mockImplementation((source, target) => dependencies.fsImpl.promises.copyFile(source, target.filePath));
  registerCoreHandlers(dependencies as any);
  return { handlers, dependencies, settingsState, sender };
}

describe('registerCoreHandlers', () => {
  it('opens files, validates main window, and tracks allowed paths', async () => {
    const { handlers, dependencies } = createHarness();
    dependencies.dialog.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['/tmp/a.pdf'],
    });

    const result = await handlers.get('dialog:openFile')?.({}, { title: 'Pick PDF' });

    expect(result).toEqual(['/tmp/a.pdf']);
    expect(dependencies.pathValidator.addAllowedPath).toHaveBeenCalledWith('/tmp/a.pdf');
    expect(dependencies.dialog.showOpenDialog.mock.calls[0][1].properties).toEqual(['openFile']);
    dependencies.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/tmp/a.pdf', '/tmp/b.pdf'] });
    dependencies.pathValidator.addAllowedPath.mockClear();
    await expect(handlers.get('dialog:openFile')?.({})).rejects.toThrow('请一次选择一个 PDF 文件');
    expect(dependencies.pathValidator.addAllowedPath).not.toHaveBeenCalled();
    expect(dependencies.dialog.showOpenDialog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ title: 'Pick PDF' })
    );

    dependencies.mainWindowProvider.mockReturnValueOnce(null as any);
    await expect(handlers.get('dialog:openFile')?.({}, {})).rejects.toThrow(
      'Main window not available'
    );
  });

  it('handles save dialog path registration and cancellation', async () => {
    const { handlers, dependencies } = createHarness();
    dependencies.dialog.showSaveDialog.mockResolvedValueOnce({
      canceled: false,
      filePath: '/tmp/export/output.pdf',
    });

    await expect(handlers.get('dialog:saveFile')?.({}, {})).resolves.toBe('/tmp/export/output.pdf');
    expect(dependencies.pathValidator.setWriteTarget).toHaveBeenCalledWith({
      filePath: '/tmp/export/output.pdf', realParent: path.dirname('/tmp/export/output.pdf'),
    });

    dependencies.dialog.showSaveDialog.mockResolvedValueOnce({
      canceled: true,
      filePath: undefined,
    });
    await expect(handlers.get('dialog:saveFile')?.({}, {})).resolves.toBeNull();
  });

  it('processes an authorized PDF and grants its result', async () => {
    const { handlers, dependencies } = createHarness();
    dependencies.pythonProcessManager.send.mockResolvedValueOnce({ review: { version: 1, pageCount: 1, regions: [] }, output_path: '/tmp/report.pdf' });

    const processResult = await handlers.get('pdf:process')?.({}, { operationId: 'ui-1', action: 'desensitize', payload: { file_path: '/tmp/allowed.pdf', keywords: ['TARGET'] } });
    expect(processResult).toEqual({ review: { version: 1, pageCount: 1, regions: [] }, output_path: path.join('/tmp/result-one', '0.pdf') });
    expect(dependencies.pythonProcessManager.send).toHaveBeenCalledWith('desensitize', { file_path: '/tmp/allowed.pdf', keywords: ['TARGET'], settings: expect.objectContaining({ ocr_mode: 'local' }) }, expect.any(Object));
    expect(dependencies.pathValidator.addAllowedPath).toHaveBeenCalledWith(path.join('/tmp/result-one', '0.pdf'));
  });

  it('reads/saves settings and toggles developer mode', async () => {
    const { handlers, dependencies, settingsState } = createHarness();

    expect(handlers.get('settings:get')?.({})).toEqual(settingsState);

    expect(handlers.get('settings:get')?.({}, false)).toEqual(settingsState);
    expect(dependencies.settingsManager.readPreferences).toHaveBeenCalledOnce();

    const newSettings = createValidSettings({ developer_mode: true });
    await expect(handlers.get('settings:save')?.({}, newSettings)).resolves.toEqual({
      success: true,
    });
    expect(dependencies.settingsManager.writeSettings).toHaveBeenCalledWith(newSettings, undefined);
    await handlers.get('settings:save')?.({}, newSettings, false);
    expect(dependencies.settingsManager.writePreferences).toHaveBeenCalledWith(newSettings, undefined);

    dependencies.settingsManager.validateBaiduKeys.mockResolvedValueOnce(false);
    await expect(
      handlers.get('settings:validateBaidu')?.({}, { apiKey: 'a', secretKey: 'b' })
    ).resolves.toEqual({ valid: false });

    expect(dependencies.logger.initialize).toHaveBeenCalledWith('', true);
  });

  it('selects a log folder without persisting or switching the logger', async () => {
    const { handlers, dependencies } = createHarness();
    dependencies.dialog.showOpenDialog.mockResolvedValueOnce({
      canceled: true,
      filePaths: [],
    });
    await expect(handlers.get('select-log-folder')?.({})).resolves.toEqual({ success: false });

    dependencies.dialog.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['/tmp/logs'],
    });
    await expect(handlers.get('select-log-folder')?.({})).resolves.toEqual({
      success: true,
      path: '/tmp/logs',
    });
    expect(dependencies.settingsManager.writeSettings).not.toHaveBeenCalled();
    expect(dependencies.logger.initialize).not.toHaveBeenCalled();
  });

  it('copies files only when source and destination are allowlisted', async () => {
    const { handlers, dependencies } = createHarness();

    dependencies.pathValidator.resolveUserPath
      .mockReturnValueOnce('/tmp/source.pdf')
      .mockReturnValueOnce('/tmp/dest.pdf');
    dependencies.pathValidator.isResolvedPathAllowed.mockReturnValueOnce(true);
    await expect(
      handlers.get('file:copy')?.({}, '/tmp/source.pdf', '/tmp/dest.pdf')
    ).resolves.toEqual({ success: true });

    expect(dependencies.fsImpl.promises.copyFile).toHaveBeenCalledWith(
      '/tmp/source.pdf',
      '/tmp/dest.pdf'
    );
    expect(dependencies.pathValidator.addAllowedPath).toHaveBeenCalledWith('/tmp/dest.pdf');

    dependencies.pathValidator.resolveUserPath
      .mockReturnValueOnce('/tmp/blocked-source.pdf')
      .mockReturnValueOnce('/tmp/dest.pdf');
    dependencies.pathValidator.isResolvedPathAllowed.mockReturnValueOnce(false);
    await expect(
      handlers.get('file:copy')?.({}, '/tmp/blocked-source.pdf', '/tmp/dest.pdf')
    ).rejects.toThrow('Access denied: source file is not allowlisted');

    dependencies.pathValidator.resolveUserPath
      .mockReturnValueOnce('/tmp/source.pdf')
      .mockReturnValueOnce('/tmp/blocked-dest.pdf');
    dependencies.pathValidator.isResolvedPathAllowed.mockReturnValueOnce(true);
    dependencies.pathValidator.claimWriteTarget.mockReturnValueOnce(null);
    await expect(
      handlers.get('file:copy')?.({}, '/tmp/source.pdf', '/tmp/blocked-dest.pdf')
    ).rejects.toThrow('Access denied: destination was not selected for this export');
  });


  it('keeps the copy request pending beyond the Python deadline until the disk operation settles', async () => {
    const { handlers, dependencies } = createHarness();
    const copy = handlers.get('file:copy');
    if (!copy) throw new Error('Copy handler was not registered');
    let finishCopy!: () => void;
    dependencies.fsImpl.promises.copyFile.mockReturnValueOnce(new Promise<void>(resolve => { finishCopy = resolve; }));
    vi.useFakeTimers();
    try {
      let settled = false;
      const copying = copy({}, '/tmp/source.pdf', '/tmp/dest.pdf');
      copying.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(300001);
      expect(settled).toBe(false);
      expect(dependencies.pythonProcessManager.send).not.toHaveBeenCalled();
      finishCopy();
      await expect(copying).resolves.toEqual({ success: true });
    } finally { vi.useRealTimers(); }
  });

  it('exports byte-identical data through the real returned-path and save-dialog grants', async () => {
    const { handlers, dependencies } = createHarness();
    Object.assign(dependencies.pathValidator, createPathValidator());
    dependencies.fsImpl.promises.copyFile.mockImplementation((source: string, target: string) => fs.promises.copyFile(source, target));
    const directory = fs.mkdtempSync(path.join(process.env.CR004_TEST_TMPDIR ?? os.tmpdir(), 'cr004-copy-'));
    try {
      const processed = path.join(directory, 'processed.pdf');
      const exported = path.join(directory, 'exported.pdf');
      const bytes = Buffer.from('%PDF-1.7\nSynthetic byte-copy fixture\n%%EOF\n');
      fs.writeFileSync(processed, bytes);
      const selected = path.join(directory, 'selected.pdf');
      fs.writeFileSync(selected, bytes);
      dependencies.pathValidator.addAllowedPath(selected);
      dependencies.session.directory = directory;
      dependencies.fsImpl.promises.mkdtemp.mockImplementation((prefix: string) => fs.promises.mkdtemp(prefix));
      dependencies.pythonProcessManager.send.mockResolvedValueOnce({ review: { version: 1, pageCount: 1, regions: [] }, output_path: processed });
      const processPDF = handlers.get('pdf:process'), save = handlers.get('dialog:saveFile'), copy = handlers.get('file:copy');
      if (!processPDF || !save || !copy) throw new Error('Export handlers were not registered');
      const result = await processPDF({}, { operationId: 'ui-1', action: 'desensitize', payload: { file_path: selected, keywords: ['TARGET'] } }) as { output_path: string };
      dependencies.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: exported });
      expect(await save({}, {})).toBe(exported);
      await expect(copy({}, result.output_path, exported)).resolves.toEqual({ success: true });
      expect(fs.readFileSync(exported)).toEqual(bytes);
      dependencies.pythonProcessManager.send.mockRejectedValueOnce(new Error('第2页内容解析失败，已停止处理。'));
      await expect(processPDF({}, { operationId: 'ui-2', action: 'desensitize',
        payload: { file_path: selected, keywords: ['SECOND'] } })).rejects.toThrow('第2页');
      await expect(copy({}, result.output_path, exported)).rejects.toThrow('source file is not allowlisted');
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });
});

describe('registerIpcHandlers default update service', () => {
  it('opens offline document links through the application frame for supported destinations', async () => {
    const { handlers, dependencies } = createHarness();
    const pageUrl = 'file:///C:/Program Files/页隐/resources/app.asar/index.html';
    const sender = { mainFrame: { url: new URL(pageUrl).href }, isDestroyed: () => false };
    const openExternal = vi.fn().mockResolvedValue(undefined);
    registerIpcHandlers({ ...dependencies, pageUrl, mainWindowProvider: () => ({ webContents: sender, isDestroyed: () => false }),
      app: { getVersion: () => '2.1.1' }, updateAuthority: 'desktop',
      shell: { openExternal } } as any);
    const open = handlers.get('documents:openLink');
    const owner = { sender, senderFrame: sender.mainFrame };
    const link = 'https://github.com/WaterGauge/redactera/security';
    const privacyLinks = ['https://docs.cnb.cool/zh/saas/privacy.html', 'https://docs.cnb.cool/en/saas/privacy.html'];
    expect(await open?.(owner, link)).toBe(true);
    for (const privacyLink of privacyLinks) expect(await open?.(owner, privacyLink)).toBe(true);
    expect(await open?.(owner, 'https://docs.cnb.cool/en/saas/terms.html')).toBe(false);
    expect(await open?.(owner, 'file:///private/fixture')).toBe(false);
    expect(await open?.({ ...owner, senderFrame: { url: pageUrl } }, link)).toBe(false);
    sender.mainFrame.url += '#other';
    expect(await open?.(owner, link)).toBe(false);
    expect(openExternal.mock.calls).toEqual([link, ...privacyLinks].map(href => [href]));
  });

  it('returns a structured error when opening the releases page fails', async () => {
    const handlers = new Map<string, IpcHandler>();
    registerIpcHandlers({
      updateAuthority: 'desktop',
      ipcMain: { handle: (channel: string, handler: IpcHandler) => handlers.set(channel, handler) },
      app: { getVersion: () => '1.2.0' },
      shell: { openExternal: vi.fn().mockRejectedValue(new Error('browser blocked https://synthetic:PRIVATE@proxy.invalid')) },
    } as unknown as Parameters<typeof registerIpcHandlers>[0]);
    expect(await handlers.get('updates:openReleasePage')?.({})).toEqual({
      success: false,
      error: { code: 'OPEN_RELEASE_PAGE_FAILED', message: 'Unable to open release page' },
    });
  });
});

it('reveals only a completed export owned by the current workbench main frame', async () => {
  const { handlers, dependencies, sender } = createHarness();
  const event = { sender, senderFrame: sender.mainFrame };
  const reveal = handlers.get('file:revealExport') as IpcHandler;
  await expect(reveal(event)).rejects.toThrow('Access denied');
  await handlers.get('file:copy')?.(event, '/tmp/source.pdf', '/exports/result.pdf');
  await expect(reveal(event, '/other/file.pdf')).rejects.toThrow('Access denied');
  await expect(reveal({ sender, senderFrame: {} })).rejects.toThrow('Access denied');
  await expect(reveal({ sender: { ...sender }, senderFrame: sender.mainFrame })).rejects.toThrow('Access denied');
  expect(dependencies.revealFile).not.toHaveBeenCalled();
  await expect(reveal(event)).resolves.toEqual({ success: true });
  expect(dependencies.revealFile).toHaveBeenCalledWith(path.normalize('/exports/result.pdf'));
  dependencies.fsImpl.promises.lstat.mockResolvedValueOnce({ isFile: () => false });
  await expect(reveal(event)).rejects.toThrow('no longer available');
});
it('does not grant reveal access before publication or after a failed copy', async () => {
  const { handlers, dependencies, sender } = createHarness();
  const event = { sender, senderFrame: sender.mainFrame };
  let finish!: () => void;
  dependencies.exportFileImpl.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const copy = handlers.get('file:copy')?.(event, '/tmp/source.pdf', '/exports/result.pdf');
  await expect(handlers.get('file:revealExport')?.(event)).rejects.toThrow('Access denied');
  finish(); await copy;
  dependencies.exportFileImpl.mockRejectedValueOnce(new Error('disk full'));
  await expect(handlers.get('file:copy')?.(event, '/tmp/source.pdf', '/exports/failed.pdf')).rejects.toThrow('disk full');
  await handlers.get('file:revealExport')?.(event);
  expect(dependencies.revealFile).toHaveBeenLastCalledWith(path.normalize('/exports/result.pdf'));
});
