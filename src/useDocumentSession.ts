import { useCallback, useEffect, useRef, useState } from 'react';
import type { SettingsPage } from './components/SettingsModal';
import type { ExportOptions } from './components/ExportDialog';
import type { ReviewReport, ProcessingProgress } from './types/processing';
import type { AppSettings, DesensitizationWarning, SanitizationSummary } from './types/settings';
import { DEFAULT_SETTINGS, effectiveOcrMode, supportsScope } from './types/settings';
import { workbench as copy } from './data/workbench.zh-CN';
import { actionErrors, type ErrorCode } from './data/errors.zh-CN';
import { errorCode, pdfIntegrityError } from './utils/userError';
import { backendStartupCode } from './utils/backendStartupFailure';
import { readKeywords, keywordMaskCount, needsExportDecision, exportName } from './workflow';

interface InputSnapshot {
  readonly fileVersion: number;
  readonly filePath: string | null;
  readonly fileName: string | null;
  readonly keywords: readonly string[];
  readonly settings: Readonly<AppSettings>;
}
interface ProcessedResult {
  readonly input: InputSnapshot;
  readonly path: string;
  readonly warnings: DesensitizationWarning[];
  readonly sanitization?: SanitizationSummary;
  readonly review: ReviewReport;
}
interface ExportDraft {
  readonly input: InputSnapshot;
  readonly result: ProcessedResult | null;
}
interface PendingExport { readonly result: ProcessedResult; readonly options: ExportOptions; }
interface ExportDecision { readonly result: ProcessedResult; readonly options: ExportOptions | null; }
interface Operation {
  readonly id: number;
  readonly input: InputSnapshot;
  readonly writing: boolean;
  readonly backendId: string;
  readonly cancelling?: boolean;
  readonly options: ExportOptions | null;
}
interface Session {
  input: InputSnapshot;
  result: ProcessedResult | null;
  operation: Operation | null;
  status: string | { error: ErrorCode; detail?: string };
  progress: ProcessingProgress | null;
  fileLoading: boolean;
  settingsReady: boolean;
  settingsOpen: SettingsPage | null;
  backend: { operation: Operation; cancelling: boolean } | null;
  backendUnavailable: boolean;
  exportDialog: ExportDraft | null;
  pendingExport: ExportDecision | null;
  retryExport: PendingExport | null;
  showingOriginal: boolean;
  location: { page: number; sequence: number; regionId?: string } | null;
  previewError: boolean;
  saved: { path: string; result: ProcessedResult } | null;
}
function resultReady(current: Session): boolean {
  return !!current.result && current.result.input === current.input;
}


// A result and its export decisions, preview and saved path have one lifetime.
function discardResult(current: Session): Session {
  return { ...current, result: null, operation: null, progress: null, exportDialog: null,
    pendingExport: null, retryExport: null, saved: null, showingOriginal: false, location: null, previewError: false };
}

function canRun(current: Session) {
  return !current.operation && !current.backend && !current.backendUnavailable && !current.fileLoading &&
    current.settingsReady && !current.settingsOpen &&
    supportsScope(effectiveOcrMode(current.input.settings), current.input.settings.redaction_scope) &&
    !!current.input.filePath && current.input.keywords.length > 0;
}

export function useDocumentSession(initialStatus: string) {
  const [session, setSession] = useState<Session>(() => ({
    input: { fileVersion: 0, filePath: null, fileName: null, keywords: [], settings: { ...DEFAULT_SETTINGS } },
    result: null, operation: null, status: initialStatus, fileLoading: false, settingsReady: false, settingsOpen: null,
    backend: null, backendUnavailable: false, exportDialog: null, pendingExport: null, retryExport: null,
    previewError: false, showingOriginal: false, location: null, progress: null, saved: null,
  }));
  // Event handlers and async continuations must see changes before React's
  // next render, including two clicks delivered in the same event batch.
  const sessionRef = useRef(session);
  const mounted = useRef(false);
  const operationSequence = useRef(0);
  const fileSequence = useRef(0);
  const settingsSequence = useRef(0);
  const [keywordText, setKeywordText] = useState('');
  const requestSequence = useRef(0);
  const exportMenuRef = useRef<HTMLDetailsElement>(null);
  const exportButtonRef = useRef<HTMLButtonElement>(null);
  const pendingExportFocus = useRef<Operation | null>(null);

  const commit = useCallback((next: Session) => {
    sessionRef.current = next;
    setSession(next);
  }, []);

  const changeInput = (patch: Partial<Omit<InputSnapshot, 'fileVersion'>>, status: string, fileLoaded = false) => {
    const current = sessionRef.current;
    if (current.operation?.writing) return;
    const fileVersion = fileLoaded ? current.input.fileVersion + 1 : current.input.fileVersion;
    commit({ ...discardResult(current), input: { ...current.input, ...patch, fileVersion },
      status, fileLoading: fileLoaded ? false : current.fileLoading });
  };

  const refreshSettings = useCallback(async (credentialsEdited = false) => {
    if (!mounted.current) return;
    const request = ++settingsSequence.current;
    commit({ ...sessionRef.current, settingsReady: false, settingsOpen: null, exportDialog: null });
    try {
      const settings = { ...DEFAULT_SETTINGS, ...await window.electronAPI.getSettings(false) };
      if (!mounted.current || request !== settingsSequence.current) return;
      const current = sessionRef.current;
      const changed = credentialsEdited || current.input.settings.cloud_ocr_authorized !== settings.cloud_ocr_authorized || (Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[])
        .some(key => current.input.settings[key] !== settings[key]);
      commit(changed ? {
        ...discardResult(current), input: { ...current.input, settings }, settingsReady: true,
        status: request === 1 ? current.status : '',
      } : { ...current, settingsReady: true });
    } catch (error) {
      if (!mounted.current || request !== settingsSequence.current) return;
      commit({ ...discardResult(sessionRef.current),
        status: { error: errorCode(error, 'settings-read') } });
    }
  }, [commit]);

  useEffect(() => {
    mounted.current = true;
    void refreshSettings();
    const unsubscribeCrash = window.electronAPI.onPythonCrashed(({ code }) => {
      if (!mounted.current) return;
      const current = sessionRef.current;
      commit({ ...discardResult(current), input: { ...current.input },
        operation: current.operation?.writing ? current.operation : null,
        status: { error: backendStartupCode(code) ?? 'crash' } });
    });
    const unsubscribeProgress = window.electronAPI.onProcessingProgress(progress => {
      if (!mounted.current) return;
      const current = sessionRef.current, backend = current.backend;
      if (!backend || backend.cancelling || progress.operationId !== backend.operation.backendId ||
          current.operation?.id !== backend.operation.id || current.input !== backend.operation.input) return;
      commit({ ...current, status: progress.message, progress });
    });
    return () => {
      mounted.current = false; fileSequence.current++; settingsSequence.current++;
      unsubscribeCrash?.(); unsubscribeProgress();
    };
  }, [commit, refreshSettings]);

  useEffect(() => {
    const operation = pendingExportFocus.current;
    if (!operation || sessionRef.current !== session) return;
    pendingExportFocus.current = null;
    // A browser frame can precede React's commit. Restore focus only after
    // this render has actually removed the button's disabled attribute.
    if (mounted.current && !session.operation && !session.backend && !session.backendUnavailable &&
        session.input === operation.input && session.result?.input === operation.input && resultReady(session) &&
        session.settingsReady && !session.settingsOpen && !session.fileLoading && !session.exportDialog &&
        document.activeElement === document.body) exportButtonRef.current?.focus();
  }, [session]);

  const beginFileLoad = () => {
    const current = sessionRef.current;
    if (current.operation?.writing) return null;
    const request = ++fileSequence.current;
    const pendingExport = current.pendingExport && { ...current.pendingExport, options: null };
    commit({ ...current, fileLoading: true, exportDialog: null, pendingExport, retryExport: null, operation: null, progress: null });
    return request;
  };
  const isCurrentFileLoad = (request: number) => mounted.current && request === fileSequence.current;
  const finishFileLoad = (request: number, error?: ErrorCode) => {
    if (!isCurrentFileLoad(request)) return;
    const current = sessionRef.current;
    commit({ ...current, fileLoading: false,
      status: error ? { error } : current.status });
  };
  const handleSelectFile = async () => {
    const request = beginFileLoad();
    if (request === null) return;
    try {
      const paths = await window.electronAPI.openFile();
      if (!isCurrentFileLoad(request)) return;
      if (paths?.length > 1) return finishFileLoad(request, 'onePdf');
      if (paths?.length) changeInput({ filePath: paths[0], fileName: paths[0].split(/[\\/]/).pop() ?? paths[0] }, '', true);
      else finishFileLoad(request);
    } catch (error) { finishFileLoad(request, errorCode(error, 'open')); }
  };
  const importFiles = async (files: FileList) => {
    if (sessionRef.current.operation?.writing) return;
    if (files.length > 1) {
      commit({ ...sessionRef.current, status: { error: 'onePdf' } }); return;
    }
    const file = files[0];
    if (!file || !file.name.toLowerCase().endsWith('.pdf')) {
      commit({ ...sessionRef.current, status: { error: 'wrongFileType' } }); return;
    }
    const request = beginFileLoad();
    if (request === null) return;
    try {
      const path = await window.electronAPI.importDroppedFile(file);
      if (!isCurrentFileLoad(request)) return;
      if (!path) return finishFileLoad(request, 'dropFailed');
      changeInput({ filePath: path, fileName: file.name }, '', true);
    } catch (error) { finishFileLoad(request, errorCode(error, 'dropFailed')); }
  };

  const editKeywords = (text: string) => {
    const current = sessionRef.current;
    if (current.operation?.writing) return;
    setKeywordText(text);
    const keywords = readKeywords(text);
    if (keywords.length !== current.input.keywords.length || keywords.some((word, i) => word !== current.input.keywords[i])) {
      changeInput({ keywords }, '');
    }
  };
  const openSettings = (page: SettingsPage) => {
    const current = sessionRef.current;
    if (current.operation?.writing) return;
    const pendingExport = current.pendingExport && { ...current.pendingExport, options: null };
    const operation = current.backend && current.operation && !resultReady(current)
      ? { ...current.operation, options: null } : null;
    commit({ ...current, settingsOpen: page,
      exportDialog: null, pendingExport, retryExport: null, operation, progress: operation ? current.progress : null });
  };
  const beginOperation = (status: string, options: ExportOptions | null, confirmed: ExportDecision | null) => {
    const current = sessionRef.current;
    if (!canRun(current) || current.exportDialog) return null;
    const pending = current.pendingExport;
    if (options && pending && pending.result === current.result && pending !== confirmed) {
      commit({ ...current, status: '', pendingExport: { result: pending.result, options } });
      return null;
    }
    const operation: Operation = { id: ++operationSequence.current, input: current.input, writing: false,
      backendId: `ui_${crypto.randomUUID()}`, options };
    commit({ ...current, operation, status, progress: null, pendingExport: null, retryExport: null, saved: null });
    return operation;
  };
  const isCurrentOperation = (operation: Operation) => mounted.current
    && sessionRef.current.operation?.id === operation.id && !sessionRef.current.operation.cancelling
    && sessionRef.current.input === operation.input;
  const isCurrentResult = (operation: Operation, result: ProcessedResult) => isCurrentOperation(operation)
    && sessionRef.current.result === result && !sessionRef.current.fileLoading
    && sessionRef.current.settingsReady && !sessionRef.current.settingsOpen
    && resultReady(sessionRef.current);
  const checkExport = (operation: Operation, result: ProcessedResult) => {
    if (isCurrentResult(operation, result)) return true;
    if (isCurrentOperation(operation)) {
      commit({ ...sessionRef.current, status: copy.exportCancelled });
    }
    return false;
  };
  const beginWrite = (operation: Operation, result: ProcessedResult) => {
    if (!checkExport(operation, result)) return false;
    commit({ ...sessionRef.current, operation: { ...operation, writing: true } });
    return true;
  };
  const finishOperation = (operation: Operation) => {
    const current = sessionRef.current;
    if (mounted.current && current.operation?.id === operation.id && !current.operation.cancelling) {
      if (current.operation.options) pendingExportFocus.current = operation;
      commit({ ...current, operation: null, progress: null });
    }
  };
  const operationError = (operation: Operation, error: unknown) => {
    if (!isCurrentOperation(operation)) return;
    const current = sessionRef.current;
    const options = current.operation?.options;
    const retryExport = options && current.result && resultReady(current) ? { result: current.result, options } : null;
    commit({ ...current, status: { error: errorCode(error, retryExport ? 'export' : 'process'),
      detail: pdfIntegrityError(error) }, retryExport });
  };

  const runBackend = async (operation: Operation, action: string, payload: Record<string, unknown>) => {
    const request = { ...operation, backendId: `${operation.backendId}_${++requestSequence.current}` };
    commit({ ...sessionRef.current, backend: { operation: request, cancelling: false }, progress: null });
    try { return await window.electronAPI.processAction(action, payload, request.backendId); }
    catch (error) {
      if (mounted.current && String(error).includes('Cannot confirm backend termination')) {
        commit({ ...sessionRef.current, backendUnavailable: true });
      }
      throw error;
    }
    finally {
      const current = sessionRef.current;
      if (mounted.current && current.backend?.operation.id === operation.id && !current.backend.cancelling) {
        commit({ ...current, backend: null });
      }
    }
  };
  const cancelBackend = async () => {
    const current = sessionRef.current, backend = current.backend;
    if (!backend || backend.cancelling || current.operation?.writing) return;
    const operation = backend.operation;
    const ownsStatus = current.operation?.id === operation.id && current.input === operation.input;
    commit({ ...current, backend: { ...backend, cancelling: true },
      operation: current.operation?.id === operation.id ? { ...current.operation, cancelling: true } : current.operation,
      status: ownsStatus ? copy.stopping : current.status });
    let confirmed = false;
    try { confirmed = (await window.electronAPI.cancelAction(operation.backendId)).confirmed === true; }
    catch { /* Keep the backend unavailable when cancellation cannot be confirmed. */ }
    if (!mounted.current || sessionRef.current.backend?.operation.id !== operation.id) return;
    const latest = sessionRef.current;
    const stillOwnsStatus = latest.operation?.id === operation.id && latest.input === operation.input;
    commit({ ...latest, backend: null, backendUnavailable: !confirmed, progress: null,
      operation: latest.operation?.id === operation.id ? null : latest.operation,
      status: !confirmed ? { error: 'termination' }
        : stillOwnsStatus ? copy.cancelled : latest.status });
  };

  const exportResult = async (operation: Operation, result: ProcessedResult, options: ExportOptions) => {
    let source = result.path;
    if (options.format === 'png_zip') {
      const generated = await runBackend(operation, 'export', {
        file_path: result.path, format: 'png_zip', dpi: options.dpi,
      }) as { zip_path?: string };
      if (!checkExport(operation, result)) return;
      if (!generated.zip_path) throw new Error(actionErrors.missingExport);
      source = generated.zip_path;
    }
    if (!checkExport(operation, result)) return;
    const defaultName = exportName(result.input.fileName, options.format, keywordMaskCount(result.review) > 0);
    const savePath = await window.electronAPI.saveFile({ defaultPath: defaultName,
      filters: [{ name: options.format === 'pdf' ? copy.pdf : copy.zip, extensions: [options.format === 'pdf' ? 'pdf' : 'zip'] }] });
    if (!checkExport(operation, result)) return;
    if (!savePath) { commit({ ...sessionRef.current, status: '' }); return; }
    // Only the final copy locks input; the native chooser and ZIP generation
    // are revocable. Main retains the exact target and real I/O barrier.
    if (!beginWrite(operation, result)) return;
    const copied = await window.electronAPI.copyFile(source, savePath);
    if (!copied.success) throw new Error('无法保存文件，请检查保存位置的权限和可用空间后重试');
    if (isCurrentResult(operation, result)) commit({ ...sessionRef.current,
      status: options.format === 'pdf' ? copy.pdfSuccess : copy.zipSuccess, saved: { path: savePath, result } });
  };
  const runTask = async (options: ExportOptions | null, confirmed: ExportDecision | null = null) => {
    const current = sessionRef.current;
    if (!options && resultReady(current)) { selectPreview(false); return; }
    const operation = beginOperation(options ? copy.preparing : copy.processing, options, confirmed);
    if (!operation) return;
    try {
      let result = current.result;
      let exportOptions = operation.options;
      if (!resultReady(current) || !result) {
        const { paddle_api_url, export_dpi, fuzzy_match_enabled,
          fuzzy_match_threshold, redaction_scope } = operation.input.settings;
        const settings = { ocr_mode: effectiveOcrMode(operation.input.settings), paddle_api_url,
          export_dpi, fuzzy_match_enabled, fuzzy_match_threshold, redaction_scope };
        const response = await runBackend(operation, 'desensitize', {
          file_path: operation.input.filePath, keywords: [...operation.input.keywords], settings,
        }) as { output_path: string; warnings?: DesensitizationWarning[]; sanitization?: SanitizationSummary; review: ReviewReport };
        if (!isCurrentOperation(operation)) return;
        if (!response.output_path) throw new Error(actionErrors.missingOutput);
        const { review } = response;
        if (response.warnings !== undefined && (!Array.isArray(response.warnings) || response.warnings.some(warning => !warning || typeof warning !== 'object'))) {
          throw new Error('没有生成有效处理结果，请重试');
        }
        result = { input: operation.input, path: response.output_path, warnings: [...(response.warnings ?? [])],
          sanitization: response.sanitization, review };
        commit({ ...sessionRef.current, result, status: '' });
        exportOptions = sessionRef.current.operation?.options ?? null;
        if (exportOptions && needsExportDecision(review, result.warnings)) {
          commit({ ...sessionRef.current, pendingExport: { result, options: exportOptions } });
          return;
        }
      }
      if (!isCurrentResult(operation, result)) return;
      if (exportOptions) await exportResult(operation, result, exportOptions);
      else commit({ ...sessionRef.current, status: '' });
    } catch (error) { operationError(operation, error); }
    finally { finishOperation(operation); }
  };
  const openExportDialog = () => {
    const current = sessionRef.current;
    if (!canRun(current) || current.exportDialog) return;
    if (exportMenuRef.current) exportMenuRef.current.open = false;
    exportButtonRef.current?.focus();
    commit({ ...current, retryExport: null, exportDialog: { input: current.input, result: current.result } });
  };
  const closeExportDialog = (target: ExportDraft) => {
    if (sessionRef.current.exportDialog === target) commit({ ...sessionRef.current, exportDialog: null });
  };
  const confirmExport = (target: ExportDraft, options: ExportOptions) => {
    const current = sessionRef.current;
    if (current.exportDialog !== target) return;
    closeExportDialog(target);
    if (current.input !== target.input || current.result !== target.result) return;
    void runTask(options);
  };
  const continueExport = (target: ExportDecision) => {
    const current = sessionRef.current;
    if (!target.options || current.pendingExport !== target || current.result !== target.result || !resultReady(current)) return;
    void runTask(target.options, target);
  };

  const previewPage = (page: number, regionId?: string) => {
    const current = sessionRef.current;
    const result = current.result;
    if (!result || result.input !== current.input || current.operation?.writing || current.fileLoading ||
        !current.settingsReady || current.settingsOpen || !Number.isSafeInteger(page) || page <= 0) return;
    commit({ ...current, showingOriginal: false, location: { page, regionId, sequence: (current.location?.sequence ?? 0) + 1 } });
  };
  const selectPreview = (original: boolean) => {
    const current = sessionRef.current;
    if (current.result && current.result.input === current.input && !current.operation?.writing) {
      commit({ ...current, showingOriginal: original, location: original ? null : current.location });
    }
  };
  const pageRendered = (result: ProcessedResult, _page: number, pageCount: number) => {
    const current = sessionRef.current;
    if (current.result !== result || result.input !== current.input || current.operation?.writing ||
        current.fileLoading || !current.settingsReady || current.settingsOpen ||
        current.showingOriginal) return;
    if (!Number.isSafeInteger(pageCount) || result.review.pageCount !== pageCount) {
      commit({ ...discardResult(current), status: { error: 'pageCount' } });
    } else if (current.previewError) commit({ ...current, previewError: false });
  };
  const previewFailed = (result: ProcessedResult) => {
    const current = sessionRef.current;
    if (current.result !== result || result.input !== current.input || current.operation?.writing ||
        current.showingOriginal || current.previewError) return;
    commit({ ...current, previewError: true });
  };
  const revealSaved = async () => {
    const saved = sessionRef.current.saved;
    if (!saved || sessionRef.current.result !== saved.result) return;
    try {
      if (!(await window.electronAPI.revealLastExport()).success) throw new Error('Cannot reveal export');
    } catch {
      if (sessionRef.current.saved === saved) commit({ ...sessionRef.current, status: copy.revealFailed });
    }
  };
  const retrySave = () => {
    const { retryExport, result } = sessionRef.current;
    if (retryExport && retryExport.result === result) void runTask(retryExport.options);
  };
  const installWork = () => {
    const current = sessionRef.current;
    return { active: !!current.operation || !!current.backend,
      unsaved: resultReady(current) && current.saved?.result !== current.result };
  };

  return {
    session, canRun: canRun(session), keywordText, editKeywords, handleSelectFile, importFiles,
    openSettings, refreshSettings, installWork, runTask, cancelBackend, retrySave, revealSaved,
    exportMenuRef, exportButtonRef, openExportDialog, closeExportDialog, confirmExport, continueExport,
    previewPage, selectPreview, pageRendered, previewFailed,
  };
}
