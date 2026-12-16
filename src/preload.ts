import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { AppSettings } from './types/settings';
import type { OperationProgress } from './types/processing';
import type { UpdateCheckResult, UpdateDownload, UpdateDownloadProgress, UpdateDownloadResult,
  UpdateInstallResult, UpdateInstallWork, VersionInfo } from './types/updates';
import type { LegalLanguagePreference, LegalStartupState } from './types/legal';
import { PDF_IMPORT_ERRORS, PDF_IMPORT_LIMITS } from './types/fileImport';

declare global {
  interface Window {
    electronAPI: {
      openFile(): Promise<string[]>;
      saveFile(options: {defaultPath?: string, filters?: Array<{name: string, extensions: string[]}>}): Promise<string | undefined>;
      processAction(action: string, payload: Record<string, unknown>, operationId: string): Promise<unknown>;
      cancelAction(operationId: string): Promise<{ confirmed: boolean }>;
      onProcessingProgress(callback: (data: OperationProgress) => void): () => void;
      readPdfPreview(filePath: string): Promise<Uint8Array>;
      importDroppedFile(file: File): Promise<string | null>;
      getLegalState(): Promise<LegalStartupState>;
      acknowledgeLegalDocuments(preference: LegalLanguagePreference): Promise<boolean>;
      saveLegalLanguagePreference(preference: LegalLanguagePreference): Promise<boolean>;
      openDocumentLink(href: string): Promise<boolean>;
      exitBeforeLegalAcknowledgement(): Promise<void>;
      getSettings(includeCredentials?: boolean): Promise<AppSettings>;
      saveSettings(settings: AppSettings, includeCredentials?: boolean, requestCloudConsent?: boolean): Promise<{ success: boolean; cancelled?: boolean }>;
      getVersionInfo(): Promise<VersionInfo>;
      checkForUpdates(): Promise<UpdateCheckResult>;
      checkForUpdatesOnStartup(): Promise<UpdateCheckResult | undefined>;
      ignoreStartupUpdate(): Promise<boolean>;
      acknowledgeUpgrade(): Promise<boolean>;
      downloadUpdate(): Promise<UpdateDownloadResult>;
      cancelUpdateDownload(): Promise<void>;
      revealUpdateDownload(): Promise<void>;
      installUpdate(work: UpdateInstallWork): Promise<UpdateInstallResult>;
      onUpdateDownloadProgress(callback: (data: UpdateDownloadProgress) => void): () => void;
      openReleasePage(download?: UpdateDownload): Promise<{ success: boolean }>;
      validateBaidu(keys: { apiKey: string; secretKey: string }): Promise<{ valid: boolean }>;
      onPythonCrashed(callback: (data: { code: number | null }) => void): () => void;
      copyFile(sourcePath: string, destPath: string): Promise<{ success: boolean }>;
      revealLastExport(): Promise<{ success: boolean }>;
      selectLogFolder(): Promise<{ success: boolean; path?: string }>;
    };
  }
}

let pendingDroppedImports = 0;

contextBridge.exposeInMainWorld('electronAPI', {
  openFile(): Promise<string[]> {
    return ipcRenderer.invoke('dialog:openFile');
  },

  saveFile(options: { defaultPath?: string; filters?: Array<{ name: string; extensions: string[] }> }): Promise<string | undefined> {
    return ipcRenderer.invoke('dialog:saveFile', options);
  },

  processAction(action: string, payload: Record<string, unknown>, operationId: string): Promise<unknown> {
    return ipcRenderer.invoke('pdf:process', { action, payload, operationId });
  },

  cancelAction(operationId: string): Promise<{ confirmed: boolean }> {
    return ipcRenderer.invoke('pdf:cancel', operationId);
  },

  onProcessingProgress(callback: (data: OperationProgress) => void): () => void {
    const listener = (_event: Electron.IpcRendererEvent, data: OperationProgress) => callback(data);
    ipcRenderer.on('pdf:progress', listener);
    return () => { ipcRenderer.removeListener('pdf:progress', listener); };
  },

  readPdfPreview(filePath: string): Promise<Uint8Array> {
    return ipcRenderer.invoke('pdf:readPreview', filePath);
  },

  async importDroppedFile(file: File): Promise<string | null> {
    let sourcePath: string, fileName: string, size: number;
    try {
      // Only Electron's genuine File provenance can supply a native path.
      sourcePath = webUtils.getPathForFile(file);
      const getName = Object.getOwnPropertyDescriptor(File.prototype, 'name')?.get;
      const getSize = Object.getOwnPropertyDescriptor(Blob.prototype, 'size')?.get;
      if (!getName || !getSize) return null;
      fileName = getName.call(file);
      size = getSize.call(file);
    } catch { return null; }
    if (fileName.length > PDF_IMPORT_LIMITS.nameLength || !/\.pdf$/i.test(fileName) ||
        !Number.isSafeInteger(size)) return null;
    if (size < 5) throw new Error(PDF_IMPORT_ERRORS.empty);
    if (size > PDF_IMPORT_LIMITS.fileBytes) throw new Error(PDF_IMPORT_ERRORS.fileSize);
    if (pendingDroppedImports >= PDF_IMPORT_LIMITS.concurrent) throw new Error(PDF_IMPORT_ERRORS.busy);
    pendingDroppedImports += 1;
    try {
      if (sourcePath) {
        return await ipcRenderer.invoke('file:saveDragged', { kind: 'path', fileName, sourcePath, size });
      }
      if (size > PDF_IMPORT_LIMITS.virtualBytes) throw new Error(PDF_IMPORT_ERRORS.virtualSize);
      const bytes = new Uint8Array(await Blob.prototype.arrayBuffer.call(file));
      if (bytes.byteLength !== size) return null;
      return await ipcRenderer.invoke('file:saveDragged', { kind: 'bytes', fileName, bytes });
    } finally { pendingDroppedImports -= 1; }
  },

  getLegalState(): Promise<LegalStartupState> {
    return ipcRenderer.invoke('legal:state');
  },

  acknowledgeLegalDocuments(preference: LegalLanguagePreference): Promise<boolean> {
    return ipcRenderer.invoke('legal:acknowledge', preference);
  },

  saveLegalLanguagePreference(preference: LegalLanguagePreference): Promise<boolean> {
    return ipcRenderer.invoke('legal:saveLanguage', preference);
  },

  openDocumentLink(href: string): Promise<boolean> {
    return ipcRenderer.invoke('documents:openLink', href);
  },

  exitBeforeLegalAcknowledgement(): Promise<void> {
    return ipcRenderer.invoke('legal:exit');
  },

  getSettings(includeCredentials = true): Promise<AppSettings> {
    return ipcRenderer.invoke('settings:get', includeCredentials);
  },

  saveSettings(settings: AppSettings, includeCredentials = true, requestCloudConsent = false): Promise<{ success: boolean; cancelled?: boolean }> {
    return ipcRenderer.invoke('settings:save', settings, includeCredentials, requestCloudConsent);
  },

  getVersionInfo(): Promise<VersionInfo> {
    return ipcRenderer.invoke('updates:getVersionInfo');
  },

  checkForUpdates(): Promise<UpdateCheckResult> {
    return ipcRenderer.invoke('updates:check');
  },

  checkForUpdatesOnStartup(): Promise<UpdateCheckResult | undefined> {
    return ipcRenderer.invoke('updates:checkOnStartup');
  },

  ignoreStartupUpdate: () => ipcRenderer.invoke('updates:ignore'),
  acknowledgeUpgrade: () => ipcRenderer.invoke('updates:seen'),

  downloadUpdate(): Promise<UpdateDownloadResult> {
    return ipcRenderer.invoke('updates:download');
  },

  cancelUpdateDownload(): Promise<void> {
    return ipcRenderer.invoke('updates:cancelDownload');
  },

  revealUpdateDownload(): Promise<void> {
    return ipcRenderer.invoke('updates:revealDownload');
  },

  installUpdate(work: UpdateInstallWork): Promise<UpdateInstallResult> {
    return ipcRenderer.invoke('updates:install', work);
  },

  onUpdateDownloadProgress(callback: (data: UpdateDownloadProgress) => void): () => void {
    const listener = (_event: Electron.IpcRendererEvent, data: UpdateDownloadProgress) => callback(data);
    ipcRenderer.on('updates:downloadProgress', listener);
    return () => { ipcRenderer.removeListener('updates:downloadProgress', listener); };
  },

  openReleasePage(download?: UpdateDownload): Promise<{ success: boolean }> {
    return ipcRenderer.invoke('updates:openReleasePage', download);
  },

  validateBaidu(keys: { apiKey: string; secretKey: string }): Promise<{ valid: boolean }> {
    return ipcRenderer.invoke('settings:validateBaidu', keys);
  },

  onPythonCrashed(callback: (data: { code: number | null }) => void): () => void {
    const listener = (_event: Electron.IpcRendererEvent, data: { code: number | null }) => callback(data);
    ipcRenderer.on('python:crashed', listener);
    return () => { ipcRenderer.removeListener('python:crashed', listener); };
  },

  copyFile(sourcePath: string, destPath: string): Promise<{ success: boolean }> {
    return ipcRenderer.invoke('file:copy', sourcePath, destPath);
  },

  revealLastExport(): Promise<{ success: boolean }> {
    return ipcRenderer.invoke('file:revealExport');
  },

  selectLogFolder(): Promise<{ success: boolean; path?: string }> {
    return ipcRenderer.invoke('select-log-folder');
  },
});
