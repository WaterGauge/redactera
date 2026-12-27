import { actionErrors } from '../data/errors.zh-CN';
import fs from 'fs';
import { parseReviewReport } from '../types/processing';
import path from 'path';
import type { App, BrowserWindow, Dialog, IpcMain, IpcMainInvokeEvent, Shell, WebContents } from 'electron';
import { compare } from 'semver';
import { changelogEntries, chineseReleaseNotes } from '../data/changelog';
import type { PathValidator, WriteTarget } from './pathValidator';
import { type FileExportResult, captureWriteTarget, writeExportFile } from './fileExport';
import type { FileSession } from './sessionFiles';
import type { SettingsManager } from './settingsManager';
import type { UpdateAuthority } from './distribution';
import type { PythonProcessManager } from './pythonProcessManager';
import { diagnosticErrorKind } from './diagnostics';
import { createDroppedPdfImporter, PdfImportLimitError } from './fileImport';
import { BAIDU_OCR_ORIGIN, cloudOcrRecipient, supportsScope } from '../types/settings';
import { RELEASES_PAGE_URL, RELEASES_REPOSITORY, TENCENT_RELEASES_PAGE_URL,
  type ChangelogEntry, type UpdateCheckResult, type UpdateDownload, type UpdateDownloadResult,
  type UpdateInstallResult, type VersionInfo } from '../types/updates';
import { validateSettings } from '../utils/validation';
import { isStableVersion } from './updateVersion';
import { checkTrustedUpdates, type TrustedInstaller, type TrustedUpdateConfig } from './trustedUpdateQuery';
import { downloadTrustedInstaller } from './trustedUpdateDownload';
import { WindowsUpdateError, type DownloadedInstaller, type prepareWindowsUpdate } from './windowsUpdateLauncher';

const UPDATE_TIMEOUT_MS = 10000;

interface LoggerLike {
  log(message: string, level?: 'INFO' | 'ERROR' | 'WARN' | 'DEBUG'): void;
  initialize(logFolderPath: string, enabled: boolean): void;
}

interface CoreIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>;
  dialog: Pick<Dialog, 'showOpenDialog' | 'showSaveDialog' | 'showMessageBox'>;
  mainWindowProvider: () => BrowserWindow | null;
  pathValidator: PathValidator;
  settingsManager: SettingsManager;
  pythonProcessManager: PythonProcessManager;
  logger: LoggerLike;
  session: FileSession;
  pageUrl?: string;
  trackWrite: <T>(write: () => Promise<T>) => Promise<T>;
  exportFileImpl?: (sourcePath: string, target: WriteTarget) => Promise<void | FileExportResult>;
  revealFile?: (filePath: string) => void;
  fsImpl?: Pick<typeof fs, 'readFileSync' | 'promises' | 'existsSync'>;
}

interface UpdateIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>;
  app: Pick<App, 'getVersion'>;
  shell: Pick<Shell, 'openExternal'>;
  updateAuthority: UpdateAuthority;
  getUpdateRegion?: () => string;
  trustedUpdates?: TrustedUpdateConfig;
  prepareUpdateInstall?: typeof prepareWindowsUpdate;
  quitForUpdate?: (commit: () => Promise<void>) => void;
}

export type RegisterIpcHandlersDependencies = CoreIpcDependencies & UpdateIpcDependencies;

function createStructuredError(code: string, message: string) {
  return { code, message };
}

function getChangelogForVersion(currentVersion: string): ChangelogEntry[] {
  return changelogEntries.filter(entry => compare(entry.version, currentVersion) <= 0)
    .sort((left, right) => compare(left.version, right.version));
}

function downloadPage({ source, tag }: UpdateDownload): string {
  const releases = source === 'tencent' ? TENCENT_RELEASES_PAGE_URL : RELEASES_PAGE_URL;
  return tag ? `${releases}/tag/${tag}` : releases;
}

type PdfAction = 'desensitize' | 'export';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function owningPage(event: IpcMainInvokeEvent, window: BrowserWindow | null, pageUrl?: string): WebContents | undefined {
  const owner = window && !window.isDestroyed() ? window.webContents : null;
  const frame = event.senderFrame;
  if (!pageUrl || !owner || owner.isDestroyed() || event.sender !== owner || !frame || frame !== owner.mainFrame) return;
  try {
    // Chromium serializes spaces and Unicode in the installed page URL.
    if (new URL(frame.url).href === new URL(pageUrl).href) return owner;
  } catch {
    return;
  }
}

function validateProcessingRequest(request: unknown, validator: PathValidator): {
  action: PdfAction; payload: Record<string, unknown> & { file_path: string }; operationId: string;
} {
  if (!isRecord(request) || !isRecord(request.payload) ||
      Object.keys(request).some(key => !['action', 'payload', 'operationId'].includes(key))) {
    throw new Error('Invalid PDF request');
  }
  const { action, payload } = request;
  if (typeof request.operationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(request.operationId)) {
    throw new Error('Invalid operation identity');
  }
  if (action !== 'desensitize' && action !== 'export') {
    throw new Error('Unsupported PDF action');
  }
  const fields = action === 'desensitize' ? ['file_path', 'keywords', 'settings'] : ['file_path', 'format', 'dpi'];
  // Renderer-chosen output paths never reach Python. Final copies use the
  // separate Main file:copy operation and its save-dialog authorization.
  if (Object.keys(payload).some(key => !fields.includes(key))) {
    throw new Error('Unsupported PDF payload field');
  }
  const source = typeof payload.file_path === 'string' ? validator.resolveUserPath(payload.file_path) : null;
  if (!source || !validator.isResolvedPathAllowed(source)) {
    throw new Error('Access denied: source file is not allowlisted');
  }
  const forwarded: Record<string, unknown> & { file_path: string } = { file_path: source };
  if (action === 'desensitize') {
    if (!Array.isArray(payload.keywords) || !payload.keywords.length ||
        payload.keywords.some(keyword => typeof keyword !== 'string' || !keyword.trim())) {
      throw new Error('Invalid PDF keywords');
    }
    if (payload.settings !== undefined && !isRecord(payload.settings)) {
      throw new Error('Invalid PDF settings');
    }
    forwarded.keywords = [...payload.keywords];
    forwarded.settings = payload.settings ?? {};
  } else {
    if (payload.format !== 'png_zip') {
      throw new Error('Unsupported export format');
    }
    forwarded.format = payload.format;
    if (payload.dpi !== undefined) {
      if (typeof payload.dpi !== 'number' || !Number.isInteger(payload.dpi) || ![150, 200, 300].includes(payload.dpi)) {
        throw new Error('Invalid export DPI');
      }
      forwarded.dpi = payload.dpi;
    }
  }
  return { action, payload: forwarded, operationId: request.operationId };
}

export function registerCoreHandlers({
  ipcMain,
  dialog,
  mainWindowProvider,
  pathValidator,
  settingsManager,
  pythonProcessManager,
  logger,
  fsImpl = fs,
  session,
  trackWrite,
  exportFileImpl = (source, target) => writeExportFile(source, target, fsImpl, session),
  revealFile,
  pageUrl,
}: CoreIpcDependencies): void {
  let saveSequence = 0;
  let copying = false;
  let lastExport: { sender: WebContents; filePath: string } | null = null;
  const requirePersistentLogFolder = (folder: unknown): void => {
    if (typeof folder === 'string' && folder.trim() &&
        session.isManagedPath(path.join(folder, 'application-log.txt'))) {
      throw new Error('Please choose a log folder outside application temporary storage');
    }
  };
  ipcMain.handle('dialog:openFile', async (_event, options) => {
    const mainWindow = mainWindowProvider();
    if (!mainWindow || mainWindow.isDestroyed()) {
      throw new Error('Main window not available');
    }

    const result = await dialog.showOpenDialog(mainWindow, {
      ...options,
      properties: ['openFile'],
      filters: [{ name: 'PDF 文件', extensions: ['pdf'] }],
    });

    if (!result.canceled && result.filePaths.length > 1) throw new Error(actionErrors.onePdf);
    if (!result.canceled && result.filePaths.length === 1) {
      pathValidator.addAllowedPath(result.filePaths[0]);
    }

    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle('dialog:saveFile', async (_event, options) => {
    if (copying) throw new Error('An export is already in progress');
    const sequence = ++saveSequence;
    pathValidator.clearWriteTarget();
    const mainWindow = mainWindowProvider();
    if (!mainWindow || mainWindow.isDestroyed()) {
      throw new Error('Main window not available');
    }

    const result = await dialog.showSaveDialog(mainWindow, {
      filters: [{ name: 'PDF Files', extensions: ['pdf'] }],
      ...options,
    });

    if (sequence !== saveSequence || result.canceled || !result.filePath) return null;
    const selectedPath = pathValidator.resolveUserPath(result.filePath);
    if (!selectedPath) throw new Error('Invalid save destination');
    const target = await captureWriteTarget(selectedPath, fsImpl);
    if (session.isManagedPath(selectedPath)) throw new Error('Please save outside application temporary storage');
    if (sequence !== saveSequence) return null;
    pathValidator.setWriteTarget(target);
    return selectedPath;
  });

  type OwnedOperation = { id: string; sender: WebContents; cloudRecipient?: string; cancelled: boolean; done: Promise<void>; settled: () => void };
  const generatedPaths = new Set<string>();
  let processing: OwnedOperation | null = null;
  let completed: OwnedOperation | null = null;
  ipcMain.handle('pdf:cancel', async (event, operationId: unknown) => {
    if (typeof operationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(operationId)) throw new Error('Invalid operation identity');
    const work = processing;
    if (!work) return completed?.id === operationId && completed.sender === event.sender
      ? pythonProcessManager.cancel() : { confirmed: false };
    if (work.id !== operationId || work.sender !== event.sender) return { confirmed: false };
    work.cancelled = true;
    const result = await pythonProcessManager.cancel();
    await work.done;
    return result;
  });
  ipcMain.handle('pdf:process', async (event, request: unknown) => {
    const { action, payload, operationId } = validateProcessingRequest(request, pathValidator);
    if (processing) throw new Error('Python backend is busy');
    let cloudRecipient: string | undefined;
    if (action === 'desensitize') {
      const { ocr_mode, paddle_api_url, export_dpi, fuzzy_match_enabled,
        fuzzy_match_threshold, redaction_scope } = payload.settings as Record<string, unknown>;
      const ocr = ocr_mode === 'paddle' || ocr_mode === 'baidu'
        ? settingsManager.readProcessingOcr({ ocr_mode, paddle_api_url: typeof paddle_api_url === 'string' ? paddle_api_url : '' })
        : { ocr_mode: 'local' as const };
      if (!supportsScope(ocr.ocr_mode, redaction_scope)) throw new Error('Unsupported OCR redaction scope');
      cloudRecipient = cloudOcrRecipient({ ocr_mode: ocr.ocr_mode, paddle_api_url: ocr.paddle_api_url ?? '' });
      payload.settings = { export_dpi, fuzzy_match_enabled, fuzzy_match_threshold, redaction_scope, ...ocr };
    }
    if (action === 'desensitize') {
      for (const generated of generatedPaths) pathValidator.revokePath(generated);
      generatedPaths.clear();
    }
    let settled!: () => void;
    const work = { id: operationId, sender: event.sender, cloudRecipient, cancelled: false,
      done: new Promise<void>(resolve => { settled = resolve; }), settled: () => settled() };
    processing = work;
    let retainedDirectory: string | undefined;
    let published = false;
    try {
      logger.log(`Processing PDF action: ${action}`);
      logger.log(`PDF request accepted; keywords=${Array.isArray(payload.keywords) ? payload.keywords.length : 0}`, 'DEBUG');
      const result = await pythonProcessManager.send(action, payload, { onProgress: progress => {
        if (processing === work && !work.cancelled && !work.sender.isDestroyed()) {
          work.sender.send('pdf:progress', { ...progress, operationId });
        }
      } });
      if (work.cancelled) throw new Error('Request cancelled');
      if (!isRecord(result)) throw new Error('Invalid PDF response');

      if (action === 'desensitize') result.review = parseReviewReport(result.review);
      const field = action === 'desensitize' ? 'output_path' : 'zip_path';
      const output = result[field];
      if (typeof output !== 'string' || !path.isAbsolute(output) || output.includes('\0')) {
        throw new Error('Invalid generated path');
      }
      const tempRoot = await fsImpl.promises.realpath(session.directory);
      const verified = await fsImpl.promises.realpath(output);
      const info = await fsImpl.promises.lstat(output);
      if (!info.isFile() || !pathValidator.isPathInsideDirectory(verified, tempRoot)) {
        throw new Error('Access denied: invalid generated file');
      }
      if (work.cancelled) throw new Error('Request cancelled');
      // Keep completed results outside the worker generation that cancellation removes.
      const retained = await trackWrite(async () => {
        const directory = await fsImpl.promises.mkdtemp(path.join(tempRoot, 'result-'));
        retainedDirectory = directory;
        const target = path.join(directory, field === 'output_path' ? '0.pdf' : '0.zip');
        await fsImpl.promises.copyFile(verified, target, fs.constants.COPYFILE_EXCL);
        return target;
      });
      if (work.cancelled) throw new Error('Request cancelled');
      pathValidator.addAllowedPath(retained);
      generatedPaths.add(retained);
      published = true;
      logger.log(`PDF action completed: ${action}`);
      return { ...result, [field]: retained };
    } finally {
      if (retainedDirectory && !published) {
        try { await fsImpl.promises.rm(retainedDirectory, { recursive: true, force: true }); }
        catch (error) { logger.log(`Unpublished result retained for session cleanup: ${diagnosticErrorKind(error)}`, 'WARN'); }
      }
      if (processing === work) { completed = work; processing = null; }
      work.settled();
    }
  });

  ipcMain.handle('settings:get', (_event, includeCredentials?: boolean) =>
    includeCredentials === false ? settingsManager.readPreferences() : settingsManager.readSettings());

  let confirmingCloud = false;
  ipcMain.handle('settings:save', async (event, settings: unknown, includeCredentials?: boolean, requestCloudConsent?: boolean) => {
    if (!validateSettings(settings)) throw new Error('Invalid settings format');
    requirePersistentLogFolder(settings.log_folder_path);
    if (confirmingCloud) throw new Error(actionErrors.staleSettings);
    const recipient = cloudOcrRecipient(settings);
    let approvedRecipient: string | undefined;
    if (requestCloudConsent === true && recipient) {
      const current = settingsManager.readPreferences();
      if (!current.cloud_ocr_authorized || cloudOcrRecipient(current) !== recipient) {
        const isPaddle = settings.ocr_mode === 'paddle';
        const address = isPaddle ? settings.paddle_api_url.trim() : BAIDU_OCR_ORIGIN;
        const parsed = URL.parse(address);
        if (!address.startsWith('https://') || /[\s\\?#]/u.test(address) || !parsed || parsed.username || parsed.password) {
          throw new Error(actionErrors.ocrAddress);
        }
        const window = mainWindowProvider();
        if (!window || window.isDestroyed() || event.sender !== window.webContents ||
            event.senderFrame !== window.webContents.mainFrame) throw new Error('Main window not available');
        const contents = isPaddle ? '需要云识别时，页隐会将含打码前原文的静态 PDF 副本发送至该地址，可能包含整份文档。请求会随附访问令牌。'
          : '需要云识别时，页隐会将打码前需要识别的页面图像发送至百度 OCR。';
        confirmingCloud = true;
        try {
          const { response } = await dialog.showMessageBox(window, {
            type: 'warning', title: '云识别授权', message: `启用${isPaddle ? ' PaddleOCR 服务' : '百度 OCR'}？`,
            detail: `接收方 · ${address}\n\n${contents}\n\n请确认你有权向该服务提供这些数据，并查阅《隐私说明》和服务方的数据处理规则。`,
            buttons: ['取消', '同意并启用'], defaultId: 0, cancelId: 0, noLink: true,
          });
          if (response !== 1 || window.isDestroyed()) return { success: false, cancelled: true };
          approvedRecipient = recipient;
        } finally { confirmingCloud = false; }
      }
    }
    if (processing?.cloudRecipient && processing.cloudRecipient !== recipient) {
      throw new Error(actionErrors.cloudBusy);
    }
    if (includeCredentials === false) settingsManager.writePreferences(settings, approvedRecipient);
    else settingsManager.writeSettings(settings, approvedRecipient);
    logger.initialize(settings.log_folder_path, settings.developer_mode);
    return { success: true };
  });

  ipcMain.handle(
    'settings:validateBaidu',
    async (_event, { apiKey, secretKey }: { apiKey: string; secretKey: string }) => ({
      valid: await settingsManager.validateBaiduKeys(apiKey, secretKey),
    })
  );

  ipcMain.handle('select-log-folder', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
      title: '选择日志文件夹',
      buttonLabel: '选择',
    });

    if (result.canceled || result.filePaths.length === 0) {
      return { success: false };
    }

    const folderPath = result.filePaths[0];
    requirePersistentLogFolder(folderPath);
    return { success: true, path: folderPath };
  });

  ipcMain.handle('file:copy', async (event, sourcePath: string, destPath: string) => {
    if (copying) throw new Error('An export is already in progress');
    const resolvedSourcePath = pathValidator.resolveUserPath(sourcePath);
    const resolvedDestPath = pathValidator.resolveUserPath(destPath);

    if (!resolvedSourcePath || !pathValidator.isResolvedPathAllowed(resolvedSourcePath)) {
      throw new Error('Access denied: source file is not allowlisted');
    }

    // Consent is consumed synchronously before the first disk await.
    const target = pathValidator.claimWriteTarget(resolvedDestPath);
    if (!target) throw new Error('Access denied: destination was not selected for this export');
    copying = true;
    try {
      const exported = await exportFileImpl(resolvedSourcePath, target);
      if (exported?.cleanupWarning) logger.log('Export completed; temporary directory cleanup failed', 'WARN');
      pathValidator.addAllowedPath(target.filePath);
      lastExport = { sender: event.sender, filePath: path.join(target.realParent, path.basename(target.filePath)) };
      return { success: true };
    } finally {
      copying = false;
    }
  });

  ipcMain.handle('file:revealExport', async (event, payload: unknown) => {
    const window = mainWindowProvider(), exported = lastExport;
    if (payload !== undefined || !revealFile || !window || window.isDestroyed() ||
        event.sender !== window.webContents || !event.senderFrame || event.senderFrame !== event.sender.mainFrame ||
        !exported || exported.sender !== event.sender) throw new Error('Access denied: no export for this window');
    if (!(await fsImpl.promises.lstat(exported.filePath)).isFile() || lastExport !== exported) {
      throw new Error('Exported file is no longer available');
    }
    revealFile(exported.filePath);
    return { success: true };
  });

  const importDropped = createDroppedPdfImporter({
    temporaryRoot: () => session.directory, pathValidator, fsImpl,
    onFailure: reason => logger.log(`Dropped PDF import failed: ${reason}`, 'WARN'),
  });
  ipcMain.handle('file:saveDragged', async (event, payload: unknown) => {
    const isOwner = () => Boolean(owningPage(event, mainWindowProvider(), pageUrl));
    if (!isOwner()) return null;
    try { return await importDropped(payload, isOwner); }
    catch (error) {
      if (error instanceof PdfImportLimitError) throw new Error(error.message);
      return null;
    }
  });
}

export function registerIpcHandlers(dependencies: RegisterIpcHandlersDependencies): () => void {
  const { ipcMain, app, shell, updateAuthority, settingsManager } = dependencies;

  const currentVersion = app.getVersion();
  const trustedUpdates = updateAuthority === 'desktop' ? dependencies.trustedUpdates : undefined;
  let checkedOnStartup = false;
  let offeredVersion: string | undefined;
  let trustedCheck: Promise<UpdateCheckResult> | undefined;
  let checkedInstaller: TrustedInstaller | undefined;
  let updateDownload: AbortController | undefined;
  let updateInstall: AbortController | undefined;
  let downloadedInstaller: DownloadedInstaller | undefined;
  const cancelUpdateDownload = () => updateDownload?.abort();

  registerCoreHandlers(dependencies);

  const updateOwner = (event: IpcMainInvokeEvent) => owningPage(event, dependencies.mainWindowProvider(), dependencies.pageUrl);

  ipcMain.handle('documents:openLink', async (event, href: unknown): Promise<boolean> => {
    if (!updateOwner(event) || typeof href !== 'string') return false;
    try {
      const url = new URL(href);
      const project = `/${RELEASES_REPOSITORY.toLowerCase()}`;
      const pathname = url.pathname.toLowerCase();
      const supported = (url.origin === 'https://github.com' && (pathname === project || pathname.startsWith(project + '/'))) ||
        (url.origin === 'https://cloud.baidu.com' && pathname === '/doc/agreements/index.html') ||
        (url.origin === 'https://docs.github.com' && pathname.startsWith('/site-policy/privacy-policies/')) ||
        (url.origin === 'https://docs.cnb.cool' && /^\/(zh|en)\/saas\/privacy\.html$/.test(pathname));
      if (!supported || url.username || url.password) return false;
      await shell.openExternal(url.href);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('updates:getVersionInfo', (): VersionInfo => ({
    entries: getChangelogForVersion(currentVersion),
    currentVersion,
    ...(trustedUpdates && dependencies.prepareUpdateInstall ? { canInstallUpdate: true } : {}),
  }));

  function checkTrusted(config: TrustedUpdateConfig): Promise<UpdateCheckResult> {
    if (!trustedCheck) {
      checkedInstaller = undefined;
      trustedCheck = checkTrustedUpdates(config, {
        currentVersion, timeoutMs: UPDATE_TIMEOUT_MS, region: dependencies.getUpdateRegion?.(),
      }).then(checked => {
        checkedInstaller = checked.installer;
        const { releaseNotes } = checked.result;
        return releaseNotes ? { ...checked.result, releaseNotes: chineseReleaseNotes(releaseNotes) } : checked.result;
      }).finally(() => { trustedCheck = undefined; });
    }
    return trustedCheck;
  }

  ipcMain.handle('updates:checkOnStartup', async (event): Promise<UpdateCheckResult | undefined> => {
    if (!trustedUpdates || checkedOnStartup || !updateOwner(event) || !settingsManager.readLegalStatus().acknowledged) {
      return;
    }
    const preferences = settingsManager.readPreferences();
    if (!preferences.automatic_update_checks || preferences.credential_storage_status === 'read-error') return;
    checkedOnStartup = true;
    try {
      const result = await checkTrusted(trustedUpdates);
      if (result.updateAvailable && !settingsManager.isUpdateIgnored(result.latestVersion)) {
        offeredVersion = result.latestVersion;
        return result;
      }
    } catch {
      // Manual checks can show failures. Startup stays usable offline.
    }
  });

  ipcMain.handle('updates:ignore', event => !!offeredVersion && updateOwner(event) &&
    settingsManager.saveUpdateNotice('_ignored_update', offeredVersion));
  ipcMain.handle('updates:seen', event => updateOwner(event) &&
    settingsManager.saveUpdateNotice('_seen_changelog', currentVersion));

  ipcMain.handle('updates:check', async (): Promise<UpdateCheckResult> => {
    if (updateAuthority !== 'desktop') {
      return { updateAvailable: false, currentVersion, latestVersion: currentVersion,
        error: createStructuredError('UPDATE_MANAGED_EXTERNALLY', 'Updates are not managed by this application channel') };
    }
    if (!trustedUpdates) {
      return { updateAvailable: false, currentVersion, latestVersion: currentVersion,
        error: createStructuredError('UPDATE_NOT_CONFIGURED', 'Trusted update configuration is unavailable') };
    }
    try {
      return await checkTrusted(trustedUpdates);
    } catch (error) {
      return {
        updateAvailable: false,
        currentVersion,
        latestVersion: currentVersion,
        error: createStructuredError(
          error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)
            ? 'UPDATE_CHECK_TIMEOUT'
            : 'UPDATE_CHECK_FAILED',
          'Update check failed'
        ),
      };
    }
  });

  async function recheckInstaller(config: TrustedUpdateConfig, offered: Pick<TrustedInstaller, 'path' | 'length' | 'sha256'>,
    signal: AbortSignal) {
    const { installer, result } = await checkTrustedUpdates(config, {
      currentVersion, timeoutMs: UPDATE_TIMEOUT_MS, region: dependencies.getUpdateRegion?.(), signal,
    });
    signal.throwIfAborted();
    if (installer && offered.path === installer.path && offered.length === installer.length && offered.sha256 === installer.sha256) {
      return { installer, version: result.latestVersion };
    }
  }

  ipcMain.handle('updates:download', async (event): Promise<UpdateDownloadResult> => {
    const owner = updateOwner(event);
    const offered = checkedInstaller;
    if (!owner || !trustedUpdates || !offered) return 'check-again';
    if (updateDownload || updateInstall) return 'busy';
    const controller = new AbortController();
    updateDownload = controller;
    downloadedInstaller = undefined;
    try {
      const checked = await recheckInstaller(trustedUpdates, offered, controller.signal);
      if (!checked) return 'check-again';
      const { installer, version } = checked;
      const file = await downloadTrustedInstaller(installer, trustedUpdates.stateDirectory, controller.signal, progress => {
        if (!owner.isDestroyed()) owner.send('updates:downloadProgress', progress);
      });
      downloadedInstaller = { file, version, path: installer.path, length: installer.length, sha256: installer.sha256 };
      return 'downloaded';
    } catch {
      return controller.signal.aborted ? 'cancelled' : 'failed';
    } finally {
      updateDownload = undefined;
    }
  });

  ipcMain.handle('updates:cancelDownload', (event): void => {
    if (updateOwner(event)) cancelUpdateDownload();
  });

  ipcMain.handle('updates:revealDownload', (event): void => {
    if (updateOwner(event) && downloadedInstaller) dependencies.revealFile?.(downloadedInstaller.file);
  });

  ipcMain.handle('updates:install', async (event, work: unknown): Promise<UpdateInstallResult> => {
    const { prepareUpdateInstall, quitForUpdate } = dependencies;
    const window = dependencies.mainWindowProvider();
    if (!window || !owningPage(event, window, dependencies.pageUrl) || !isRecord(work) || !downloadedInstaller ||
        !prepareUpdateInstall || !quitForUpdate || !trustedUpdates) return 'manual';
    if (updateDownload || updateInstall) return 'busy';
    const active = work.active === true;
    const unsaved = work.unsaved === true;
    const controller = new AbortController();
    updateInstall = controller;
    try {
      const { response } = await dependencies.dialog.showMessageBox(window, {
        type: 'question',
        title: '页隐',
        message: `退出页隐并安装 v${downloadedInstaller.version}？`,
        detail: active ? '正在处理的任务将结束，未导出的结果（包括等待安装期间新生成的结果）将丢失。页隐会等文件写入完成后再退出。'
          : unsaved ? '未导出的结果将丢失。' : '',
        buttons: [unsaved ? '返回保存' : active ? '继续处理' : '稍后',
          active || unsaved ? '放弃结果并安装' : '退出并安装'],
        cancelId: 0,
        defaultId: 0,
      });
      if (response !== 1) return 'cancelled';
      const checked = await recheckInstaller(trustedUpdates, downloadedInstaller, controller.signal);
      if (checked?.version !== downloadedInstaller.version) {
        downloadedInstaller = undefined;
        return 'check-again';
      }
      const commit = await prepareUpdateInstall(downloadedInstaller, controller.signal);
      updateInstall = undefined;
      quitForUpdate(commit);
      return 'closing';
    } catch (error) {
      return error instanceof WindowsUpdateError ? error.status : 'failed';
    } finally {
      updateInstall = undefined;
    }
  });

  ipcMain.handle('updates:openReleasePage', async (_event, download?: unknown): Promise<{
    success: boolean; error?: UpdateCheckResult['error'];
  }> => {
    if (updateAuthority !== 'desktop') {
      return { success: false, error: createStructuredError('UPDATE_MANAGED_EXTERNALLY', 'Updates are not managed by this application channel') };
    }
    try {
      if (download === undefined) {
        await shell.openExternal(RELEASES_PAGE_URL);
        return { success: true };
      }
      if (!isRecord(download) || (download.source !== 'github' && download.source !== 'tencent') ||
          (download.tag !== undefined && (typeof download.tag !== 'string' || !download.tag.startsWith('v') ||
            !isStableVersion(download.tag.slice(1))))) {
        throw new Error('Invalid release download');
      }
      await shell.openExternal(downloadPage({ source: download.source, tag: download.tag }));
      return { success: true };
    } catch {
      return {
        success: false,
        error: createStructuredError(
          'OPEN_RELEASE_PAGE_FAILED',
          'Unable to open release page'
        ),
      };
    }
  });
  return () => {
    cancelUpdateDownload();
    updateInstall?.abort();
  };
}
