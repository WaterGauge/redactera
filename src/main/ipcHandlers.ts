import fs from 'fs';
import path from 'path';
import type { App, BrowserWindow, Dialog, IpcMain, IpcMainInvokeEvent, Shell, WebContents } from 'electron';
import { changelogEntries } from '../data/changelog';
import type { PathValidator, WriteTarget } from './pathValidator';
import { type FileExportResult, captureWriteTarget, writeExportFile } from './fileExport';
import type { FileSession } from './sessionFiles';
import type { SettingsManager } from './settingsManager';
import type { UpdateAuthority } from './distribution';
import type { PythonProcessManager } from './pythonProcessManager';
import { diagnosticErrorKind } from './diagnostics';
import { createDroppedPdfImporter, PdfImportLimitError } from './fileImport';
import { BAIDU_OCR_ORIGIN, cloudOcrRecipient } from '../types/settings';
import { RELEASES_PAGE_URL, RELEASES_REPOSITORY, TENCENT_LATEST_RELEASE_URL, TENCENT_RELEASES_PAGE_URL,
  type ChangelogEntry, type UpdateCheckResult, type UpdateDownload, type UpdateDownloadResult, type UpdateSource, type VersionInfo } from '../types/updates';
import { validateSettings } from '../utils/validation';
import { compareVersions, normalizeVersion, parseVersion } from './updateVersion';
import { checkTrustedUpdates, type TrustedInstaller, type TrustedUpdateConfig } from './trustedUpdateQuery';
import { downloadTrustedInstaller } from './trustedUpdateDownload';

const GITHUB_RELEASES_API_URL = `https://api.github.com/repos/${RELEASES_REPOSITORY}/releases`;
const UPDATE_TIMEOUT_MS = 10000;
const UPDATE_PAGE_SIZE = 100;
const UPDATE_MAX_PAGES = 20;
const UPDATE_RATE_LIMIT_FALLBACK_MS = 60000;

class UpdateQueryError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

function releasePageUrl(page: number): string {
  return `${GITHUB_RELEASES_API_URL}?per_page=${UPDATE_PAGE_SIZE}&page=${page}`;
}

// The API may use a numeric repository path in Link. Never fetch a supplied URL.
function hasNextReleasePage(link: string | null, page: number): boolean {
  if (!link) return false;
  let next = false;
  for (const part of link.split(/,\s*(?=<)/)) {
    const match = part.trim().match(/^<([^<>]+)>;\s*rel="(next|prev|first|last)"$/);
    if (!match) throw new Error('GitHub Releases API returned invalid pagination');
    if (match[2] !== 'next') continue;
    const url = new URL(match[1]);
    const path = url.pathname.toLowerCase();
    if (next || url.origin !== 'https://api.github.com' || url.username || url.password || url.hash ||
        (path !== `/repos/${RELEASES_REPOSITORY.toLowerCase()}/releases` && !/^\/repositories\/\d+\/releases$/.test(path)) ||
        url.searchParams.get('page') !== String(page + 1) ||
        (url.searchParams.has('per_page') && url.searchParams.get('per_page') !== String(UPDATE_PAGE_SIZE))) {
      throw new Error('GitHub Releases API returned invalid pagination');
    }
    next = true;
  }
  return next;
}

function rateLimitUntil(response: Response, now: number): number {
  const retry = response.headers?.get('retry-after');
  const reset = response.headers?.get('x-ratelimit-remaining') === '0'
    ? response.headers?.get('x-ratelimit-reset') : null;
  const retryMs = retry && /^\d+$/.test(retry) ? now + Number(retry) * 1000 : 0;
  const resetMs = reset && /^\d+$/.test(reset) ? Number(reset) * 1000 : 0;
  const until = Math.max(Number.isSafeInteger(retryMs) ? retryMs : 0, Number.isSafeInteger(resetMs) ? resetMs : 0);
  return until > now ? until : now + UPDATE_RATE_LIMIT_FALLBACK_MS;
}

interface LoggerLike {
  log(message: string, level?: 'INFO' | 'ERROR' | 'WARN' | 'DEBUG'): void;
  initialize(logFolderPath: string, enabled: boolean): void;
}

interface ReleaseRecord {
  tag_name?: string;
  name?: string;
  body?: unknown;
  published_at?: unknown;
  prerelease?: boolean;
  draft?: boolean;
  assets?: unknown;
}

interface UpdateService {
  getChangelog(currentVersion: string): ChangelogEntry[];
  checkForUpdates(options: {
    currentVersion: string;
    timeoutMs: number;
  }): Promise<UpdateCheckResult>;
  openReleasePage(download?: UpdateDownload): Promise<{ success: boolean }>;
}

interface CoreIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>;
  app: Pick<App, 'getPath'>;
  dialog: Pick<Dialog, 'showOpenDialog' | 'showSaveDialog' | 'showMessageBox'>;
  mainWindowProvider: () => BrowserWindow | null;
  pathValidator: PathValidator;
  settingsManager: SettingsManager;
  pythonProcessManager: PythonProcessManager;
  logger: LoggerLike;
  session?: FileSession;
  temporaryRoot?: () => string;
  pageUrl?: string;
  trackWrite?: <T>(write: () => Promise<T>) => Promise<T>;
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
  updateService?: UpdateService;
  trustedUpdates?: TrustedUpdateConfig;
}

export type RegisterIpcHandlersDependencies = CoreIpcDependencies & UpdateIpcDependencies;

function createStructuredError(code: string, message: string) {
  return { code, message };
}

function getChangelogForVersion(currentVersion: string): ChangelogEntry[] {
  return changelogEntries.filter((entry) => compareVersions(entry.version, currentVersion) <= 0)
    .sort((left, right) => compareVersions(left.version, right.version));
}

interface UpdateCandidate {
  download: UpdateDownload;
  release: ReleaseRecord;
}

function downloadPage({ source, tag }: UpdateDownload): string {
  const releases = source === 'tencent' ? TENCENT_RELEASES_PAGE_URL : RELEASES_PAGE_URL;
  return `${releases}/tag/${encodeURIComponent(tag)}`;
}

function createDefaultUpdateService(dependencies: {
  shell: Pick<Shell, 'openExternal'>;
  fetchImpl?: typeof fetch;
  getRegion?: () => string;
}): UpdateService {
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  let limitedUntil = 0;
  let checking = false;
  const rateLimited = () => new UpdateQueryError('UPDATE_CHECK_RATE_LIMITED', 'GitHub Releases API rate limited');

  const checkGitHub = async (currentVersion: string, signal: AbortSignal) => {
    if (Date.now() < limitedUntil) throw rateLimited();
    const current = parseVersion(currentVersion);
    let newest: UpdateCandidate | undefined;
    for (let page = 1; page <= UPDATE_MAX_PAGES; page++) {
      signal.throwIfAborted();
      const response = await fetchImpl(releasePageUrl(page), {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'PDF-Desensitization',
        },
        signal,
        redirect: 'error',
      });
      signal.throwIfAborted();
      const exhausted = response.headers?.get('x-ratelimit-remaining') === '0';
      if (!response.ok) {
        let limited = response.status === 429 || (response.status === 403 &&
          (exhausted || Boolean(response.headers?.get('retry-after'))));
        if (response.status === 403 && !limited) {
          try {
            const errorData: unknown = await response.json();
            limited = isRecord(errorData) && typeof errorData.message === 'string' && /rate limit/i.test(errorData.message);
          } catch { /* An unreadable error body remains an HTTP failure. */ }
          signal.throwIfAborted();
        }
        if (limited) {
          limitedUntil = rateLimitUntil(response, Date.now());
          throw rateLimited();
        }
        throw new Error(`GitHub Releases API returned ${response.status}`);
      }
      if (exhausted) limitedUntil = rateLimitUntil(response, Date.now());
      const data: unknown = await response.json();
      signal.throwIfAborted();
      if (!Array.isArray(data) || data.length > UPDATE_PAGE_SIZE || data.some(release => {
        if (!isRecord(release)) return true;
        const version = release.tag_name ?? release.name;
        return typeof version !== 'string' || !version.trim() ||
          (release.draft !== undefined && typeof release.draft !== 'boolean') ||
          (release.prerelease !== undefined && typeof release.prerelease !== 'boolean');
      })) {
        throw new Error('GitHub Releases API returned invalid release data');
      }
      for (const release of data as ReleaseRecord[]) {
        if (release.draft || release.prerelease) continue;
        const version = release.tag_name ?? release.name ?? '';
        const parsed = parseVersion(version);
        if (!parsed || parsed.prerelease.length || (current && compareVersions(version, current.raw) <= 0)) continue;
        const installer = `Redactera-${parsed.raw}-${process.platform === 'win32' ? 'Setup.exe' : 'arm64.dmg'}`;
        if (!Array.isArray(release.assets) || !release.assets.some(asset => isRecord(asset) &&
          asset.name === installer && asset.state === 'uploaded' && typeof asset.size === 'number' && asset.size > 0)) continue;
        if (!newest || compareVersions(version, newest.download.tag) > 0) {
          newest = { download: { source: 'github', tag: version.trim() }, release };
        }
      }
      if (!hasNextReleasePage(response.headers?.get('link') ?? null, page)) break;
      if (exhausted) throw rateLimited();
      if (page === UPDATE_MAX_PAGES) throw new Error('GitHub Releases API pagination limit reached');
    }
    return newest;
  };

  const checkTencent = async (currentVersion: string, signal: AbortSignal): Promise<UpdateCandidate | undefined> => {
    const response = await fetchImpl(TENCENT_LATEST_RELEASE_URL, {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal,
    });
    signal.throwIfAborted();
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error(`Tencent Mirror returned ${response.status}`);
    const data: unknown = await response.json();
    signal.throwIfAborted();
    if (!isRecord(data) || typeof data.tag_name !== 'string' || data.draft !== false ||
        data.prerelease !== false || data.is_latest !== true || !Array.isArray(data.assets)) {
      throw new Error('Tencent Mirror returned invalid release data');
    }
    const tag = data.tag_name;
    const version = parseVersion(tag);
    if (!version || tag !== `v${version.major}.${version.minor}.${version.patch}`) {
      throw new Error('Tencent Mirror returned an invalid stable tag');
    }
    const fileVersion = version.raw;
    const expected = new Set([
      `Redactera-${fileVersion}-Setup.exe`, `Redactera-${fileVersion}-arm64.dmg`,
      `Redactera-${fileVersion}-source.tar.gz`, 'SHA256SUMS.txt',
    ]);
    if (data.assets.length !== expected.size || data.assets.some(asset => !isRecord(asset) ||
        typeof asset.name !== 'string' || typeof asset.size !== 'number' || asset.size <= 0 ||
        !expected.delete(asset.name))) {
      throw new Error('Tencent Mirror has incomplete release files');
    }
    if (compareVersions(tag, currentVersion) <= 0) return undefined;
    return { download: { source: 'tencent', tag }, release: data };
  };

  return {
    getChangelog: getChangelogForVersion,
    async checkForUpdates({ currentVersion, timeoutMs }): Promise<UpdateCheckResult> {
      if (checking) throw new UpdateQueryError('UPDATE_CHECK_BUSY', 'Update check already running');
      checking = true;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const [github, tencent] = await Promise.allSettled([
          checkGitHub(currentVersion, controller.signal),
          checkTencent(currentVersion, controller.signal),
        ]);
        if (github.status === 'rejected' && tencent.status === 'rejected') throw github.reason;
        const unavailableSources: UpdateSource[] = [];
        if (github.status === 'rejected') unavailableSources.push('github');
        if (tencent.status === 'rejected') unavailableSources.push('tencent');
        const official = github.status === 'fulfilled' ? github.value : undefined;
        const mirror = tencent.status === 'fulfilled' ? tencent.value : undefined;
        const versionOrder = official && mirror ? compareVersions(mirror.download.tag, official.download.tag) : 0;
        // A successful GitHub scan also confirms when a mirrored update is no longer on offer.
        const mirrorOutOfSync = github.status === 'fulfilled' && mirror && (!official || versionOrder > 0);
        const sameVersion = official && mirror && versionOrder === 0;
        const preferMirror = sameVersion && dependencies.getRegion?.() === 'CN';
        const newest = preferMirror ? mirror : official ?? (mirrorOutOfSync ? undefined : mirror);
        const alternative = sameVersion ? (preferMirror ? official : mirror) : undefined;
        const availability = {
          ...(unavailableSources.length ? { unavailableSources } : {}),
          ...(mirrorOutOfSync ? { mirrorOutOfSync: true as const } : {}),
        };
        if (!newest) return { updateAvailable: false, currentVersion, latestVersion: currentVersion, ...availability };

        const notes = official?.release ?? newest.release;
        return {
          updateAvailable: true,
          currentVersion,
          latestVersion: normalizeVersion(newest.download.tag),
          releaseNotes: typeof notes.body === 'string' ? notes.body : '',
          publishedAt: typeof notes.published_at === 'string' ? notes.published_at : undefined,
          download: newest.download,
          ...(alternative ? { alternativeDownload: alternative.download } : {}),
          ...availability,
        };
      } finally {
        clearTimeout(timeoutId);
        checking = false;
      }
    },
    async openReleasePage(download) {
      await dependencies.shell.openExternal(download ? downloadPage(download) : RELEASES_PAGE_URL);
      return { success: true };
    },
  };
}

type PdfAction = 'upload' | 'desensitize' | 'export';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateProcessingRequest(request: unknown, validator: PathValidator): {
  action: PdfAction; payload: Record<string, unknown> & { file_path: string }; operationId?: string;
} {
  if (!isRecord(request) || !isRecord(request.payload) ||
      Object.keys(request).some(key => !['action', 'payload', 'operationId'].includes(key))) {
    throw new Error('Invalid PDF request');
  }
  const { action, payload } = request;
  if ('operationId' in request && (typeof request.operationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(request.operationId))) {
    throw new Error('Invalid operation identity');
  }
  if (action !== 'upload' && action !== 'desensitize' && action !== 'export') {
    throw new Error('Unsupported PDF action');
  }
  const fields = action === 'upload' ? ['file_path']
    : action === 'desensitize' ? ['file_path', 'keywords', 'settings'] : ['file_path', 'format', 'dpi'];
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
  } else if (action === 'export') {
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
  return { action, payload: forwarded, operationId: request.operationId as string | undefined };
}

export function registerCoreHandlers({
  ipcMain,
  app,
  dialog,
  mainWindowProvider,
  pathValidator,
  settingsManager,
  pythonProcessManager,
  logger,
  fsImpl = fs,
  session,
  temporaryRoot = () => session?.directory ?? app.getPath('temp'),
  trackWrite = write => write(),
  exportFileImpl = (source, target) => writeExportFile(source, target, fsImpl, session),
  revealFile,
  pageUrl,
}: CoreIpcDependencies): void {
  let saveSequence = 0;
  let copying = false;
  let lastExport: { sender: WebContents; filePath: string } | null = null;
  const requirePersistentLogFolder = (folder: unknown): void => {
    if (session && typeof folder === 'string' && folder.trim() &&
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

    if (!result.canceled && result.filePaths.length > 1) throw new Error('请一次选择一个 PDF 文件。');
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
    if (session?.isManagedPath(selectedPath)) throw new Error('Please save outside application temporary storage');
    if (sequence !== saveSequence) return null;
    pathValidator.setWriteTarget(target);
    return selectedPath;
  });

  type OwnedOperation = { id?: string; sender: WebContents; cloudRecipient?: string; cancelled: boolean; done: Promise<void>; settled: () => void };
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
      const { ocr_mode, paddle_api_url, ocr_language, export_dpi, fuzzy_match_enabled,
        fuzzy_match_threshold, redaction_scope } = payload.settings as Record<string, unknown>;
      const ocr = ocr_mode === 'paddle' || ocr_mode === 'baidu'
        ? settingsManager.readProcessingOcr({ ocr_mode, paddle_api_url: typeof paddle_api_url === 'string' ? paddle_api_url : '' })
        : { ocr_mode: 'local' as const };
      cloudRecipient = cloudOcrRecipient({ ocr_mode: ocr.ocr_mode, paddle_api_url: ocr.paddle_api_url ?? '' });
      payload.settings = { ocr_language, export_dpi, fuzzy_match_enabled, fuzzy_match_threshold, redaction_scope, ...ocr };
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
      const result = await (operationId === undefined ? pythonProcessManager.send(action, payload)
        : pythonProcessManager.send(action, payload, { onProgress: progress => {
          if (processing === work && !work.cancelled && !work.sender.isDestroyed()) {
            work.sender.send('pdf:progress', { ...progress, operationId });
          }
        } }));
      if (work.cancelled) throw new Error('Request cancelled');
      if (!isRecord(result)) throw new Error('Invalid PDF response');

      if (action === 'upload') return result;
      const field = action === 'desensitize' ? 'output_path' : 'zip_path';
      const output = result[field];
      if (typeof output !== 'string' || !path.isAbsolute(output) || output.includes('\0')) {
        throw new Error('Invalid generated path');
      }
      const tempRoot = await fsImpl.promises.realpath(temporaryRoot());
      const verified = await fsImpl.promises.realpath(output);
      const info = await fsImpl.promises.lstat(output);
      if (!info.isFile() || !pathValidator.isPathInsideDirectory(verified, tempRoot)) {
        throw new Error('Access denied: invalid generated file');
      }
      if (work.cancelled) throw new Error('Request cancelled');
      let retained = verified;
      if (session) {
        // Python cleans its generation on EOF. Completed results must outlive
        // cancellation of a later task that uses them as input.
        retained = await trackWrite(async () => {
          const directory = await fsImpl.promises.mkdtemp(path.join(tempRoot, 'result-'));
          retainedDirectory = directory;
          const target = path.join(directory, field === 'output_path' ? '0.pdf' : '0.zip');
          await fsImpl.promises.copyFile(verified, target, fs.constants.COPYFILE_EXCL);
          return target;
        });
      }
      if (work.cancelled) throw new Error('Request cancelled');
      pathValidator.addAllowedPath(retained);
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
    if (confirmingCloud) throw new Error('设置已变更，请重新读取后再保存。');
    const recipient = cloudOcrRecipient(settings);
    let approvedRecipient: string | undefined;
    if (requestCloudConsent === true && recipient) {
      const current = settingsManager.readPreferences();
      if (!current.cloud_ocr_authorized || cloudOcrRecipient(current) !== recipient) {
        const isPaddle = settings.ocr_mode === 'paddle';
        const address = isPaddle ? settings.paddle_api_url.trim() : BAIDU_OCR_ORIGIN;
        const parsed = URL.parse(address);
        if (!address.startsWith('https://') || /[\s\\?#]/u.test(address) || !parsed || parsed.username || parsed.password) {
          throw new Error('文字识别服务地址不可用，请在设置中填写有效的 HTTPS 地址。');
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
      throw new Error('请先取消正在进行的云识别，再更改识别服务。');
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

  const importDropped = createDroppedPdfImporter({ temporaryRoot, pathValidator, fsImpl });
  ipcMain.handle('file:saveDragged', async (event, payload: unknown) => {
    const isOwner = () => {
      try {
        const window = mainWindowProvider();
        const owner = window && !window.isDestroyed() ? window.webContents : null;
        const frame = event.senderFrame;
        return Boolean(pageUrl && owner && !owner.isDestroyed() && event.sender === owner &&
          frame && frame === owner.mainFrame && new URL(frame.url).href === new URL(pageUrl).href);
      } catch { return false; }
    };
    if (!isOwner()) return null;
    try { return await importDropped(payload, isOwner); }
    catch (error) {
      if (error instanceof PdfImportLimitError) throw new Error(error.message);
      return null;
    }
  });
}

export function registerIpcHandlers(dependencies: RegisterIpcHandlersDependencies): () => void {
  const {
    ipcMain,
    app,
    shell,
    updateAuthority,
    updateService = createDefaultUpdateService({ shell, getRegion: dependencies.getUpdateRegion }),
  } = dependencies;

  const currentVersion = app.getVersion();
  const trustedUpdates = updateAuthority === 'github-manual' ? dependencies.trustedUpdates : undefined;
  let checkedOnStartup = false;
  let trustedCheck: Promise<UpdateCheckResult> | undefined;
  let checkedInstaller: TrustedInstaller | undefined;
  let updateDownload: AbortController | undefined;
  let downloadedInstaller: string | undefined;
  const cancelUpdateDownload = () => updateDownload?.abort();

  registerCoreHandlers(dependencies);

  function owningPage(event: IpcMainInvokeEvent): WebContents | undefined {
    const owner = dependencies.mainWindowProvider()?.webContents;
    const frame = event.senderFrame;
    return owner && event.sender === owner && frame && frame === owner.mainFrame && frame.url === dependencies.pageUrl
      ? owner : undefined;
  }

  ipcMain.handle('documents:openLink', async (event, href: unknown): Promise<boolean> => {
    if (!owningPage(event) || typeof href !== 'string') return false;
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
    entries: updateService.getChangelog(currentVersion),
    currentVersion,
  }));

  function checkTrusted(config: TrustedUpdateConfig): Promise<UpdateCheckResult> {
    if (!trustedCheck) {
      checkedInstaller = undefined;
      trustedCheck = checkTrustedUpdates(config, {
        currentVersion, timeoutMs: UPDATE_TIMEOUT_MS, region: dependencies.getUpdateRegion?.(),
      }).then(checked => {
        checkedInstaller = checked.installer;
        return checked.result;
      }).finally(() => { trustedCheck = undefined; });
    }
    return trustedCheck;
  }

  ipcMain.handle('updates:checkOnStartup', async (event): Promise<UpdateCheckResult | undefined> => {
    if (!trustedUpdates || checkedOnStartup || !owningPage(event) || !dependencies.settingsManager.readLegalStatus().acknowledged) {
      return;
    }
    const preferences = dependencies.settingsManager.readPreferences();
    if (!preferences.automatic_update_checks || preferences.credential_storage_status === 'read-error') return;
    checkedOnStartup = true;
    try {
      const result = await checkTrusted(trustedUpdates);
      if (result.updateAvailable) return result;
    } catch {
      // Manual checks can show failures. Startup stays usable offline.
    }
  });

  ipcMain.handle('updates:check', async (): Promise<UpdateCheckResult> => {
    if (updateAuthority !== 'github-manual') {
      return { updateAvailable: false, currentVersion, latestVersion: currentVersion,
        error: createStructuredError('UPDATE_MANAGED_EXTERNALLY', 'Updates are not managed by this application channel') };
    }
    try {
      if (trustedUpdates) return await checkTrusted(trustedUpdates);
      return await updateService.checkForUpdates({ currentVersion, timeoutMs: UPDATE_TIMEOUT_MS });
    } catch (error) {
      return {
        updateAvailable: false,
        currentVersion,
        latestVersion: currentVersion,
        error: createStructuredError(
          error instanceof UpdateQueryError ? error.code : error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)
            ? 'UPDATE_CHECK_TIMEOUT'
            : 'UPDATE_CHECK_FAILED',
          'Update check failed'
        ),
      };
    }
  });

  ipcMain.handle('updates:download', async (event): Promise<UpdateDownloadResult> => {
    const owner = owningPage(event);
    const offered = checkedInstaller;
    if (!owner || !trustedUpdates || !offered) return 'check-again';
    if (updateDownload) return 'busy';
    const controller = new AbortController();
    updateDownload = controller;
    downloadedInstaller = undefined;
    try {
      const { installer } = await checkTrustedUpdates(trustedUpdates, {
        currentVersion, timeoutMs: UPDATE_TIMEOUT_MS, region: dependencies.getUpdateRegion?.(), signal: controller.signal,
      });
      controller.signal.throwIfAborted();
      if (!installer || offered.path !== installer.path || offered.length !== installer.length || offered.sha256 !== installer.sha256) {
        return 'check-again';
      }
      downloadedInstaller = await downloadTrustedInstaller(installer, trustedUpdates.stateDirectory, controller.signal, progress => {
        if (!owner.isDestroyed()) owner.send('updates:downloadProgress', progress);
      });
      return 'downloaded';
    } catch {
      return controller.signal.aborted ? 'cancelled' : 'failed';
    } finally {
      updateDownload = undefined;
    }
  });

  ipcMain.handle('updates:cancelDownload', (event): void => {
    if (owningPage(event)) cancelUpdateDownload();
  });

  ipcMain.handle('updates:revealDownload', (event): void => {
    if (owningPage(event) && downloadedInstaller) dependencies.revealFile?.(downloadedInstaller);
  });

  ipcMain.handle('updates:openReleasePage', async (_event, download?: unknown): Promise<{
    success: boolean; error?: UpdateCheckResult['error'];
  }> => {
    if (updateAuthority !== 'github-manual') {
      return { success: false, error: createStructuredError('UPDATE_MANAGED_EXTERNALLY', 'Updates are not managed by this application channel') };
    }
    try {
      if (download === undefined) return await updateService.openReleasePage();
      if (!isRecord(download) || (download.source !== 'github' && download.source !== 'tencent') ||
          typeof download.tag !== 'string' || download.tag !== download.tag.trim() ||
          parseVersion(download.tag)?.prerelease.length !== 0) {
        throw new Error('Invalid release download');
      }
      return await updateService.openReleasePage({ source: download.source, tag: download.tag });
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
  return cancelUpdateDownload;
}

export const updateConstants = {
  GITHUB_RELEASES_URL: RELEASES_PAGE_URL,
  GITHUB_RELEASES_API_URL,
  UPDATE_TIMEOUT_MS,
};
