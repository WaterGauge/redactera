import './index.css';
import React, { useState, useRef, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { UpgradeLog, UpdateNotice } from './components/UpdateNotice';
import type { ChangelogEntry } from './types/updates';
import { LegalStartup } from './components/LegalStartup';
import pkg from '../package.json';
import { SettingsModal } from './components/SettingsModal';
import { ProcessingWarnings } from './components/ProcessingWarnings';
import { ReviewRegions } from './components/ReviewRegions';
import { Icon } from './components/Icon';
import { PdfPreview } from './components/PdfPreview';
import { ExportDialog } from './components/ExportDialog';
import { workbench as copy } from './data/workbench.zh-CN';
import { errorMessages } from './data/errors.zh-CN';
import { effectiveOcrMode, supportsScope } from './types/settings';
import { keywordMaskCount } from './workflow';
import { useDocumentSession } from './useDocumentSession';
import { applyTheme, readThemePreference, readMotionPreference, writeMotionPreference, type MotionPreference } from './utils/uiPreferences';
import { useDesktopUpdates } from './utils/useDesktopUpdates';

const mac = navigator.platform.startsWith('Mac');

function App({ initialStatus = '', upgrade }: { initialStatus?: string; upgrade?: ChangelogEntry }) {
  const [showLog, setShowLog] = useState(!!upgrade);
  const [noticeError, setNoticeError] = useState('');
  const updates = useDesktopUpdates();
  const { offerStartupUpdate } = updates;
  useEffect(() => {
    void window.electronAPI.checkForUpdatesOnStartup().then(update => {
      if (!update) return;
      offerStartupUpdate(update);
    }, () => undefined);
  }, [offerStartupUpdate]);
  const {
    session, canRun, keywordText, editKeywords, handleSelectFile, importFiles,
    openSettings, refreshSettings, installWork, runTask, cancelBackend, retrySave, revealSaved,
    exportMenuRef, exportButtonRef, openExportDialog, closeExportDialog, confirmExport, continueExport,
    previewPage, selectPreview, pageRendered, previewFailed,
  } = useDocumentSession(initialStatus);
  const [motion, setMotion] = useState<MotionPreference>(readMotionPreference);
  const [isDragOver, setIsDragOver] = useState(false);
  const previewButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.isComposing || document.querySelector('dialog[open]')) return;
      const menu = exportMenuRef.current;
      if (event.key === 'Escape' && menu?.open) {
        menu.open = false;
        menu.querySelector('summary')?.focus();
        return;
      }
      if (!event.shiftKey || event.altKey || !(mac ? event.metaKey : event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      const button = key === 'p' ? previewButton.current : key === 'e' ? exportButtonRef.current : null;
      if (button && !button.disabled) { event.preventDefault(); button.click(); }
    };
    document.addEventListener('keydown', shortcut);
    return () => document.removeEventListener('keydown', shortcut);
  }, [exportButtonRef, exportMenuRef]);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const clearKeywords = () => { editKeywords(''); inputRef.current?.focus(); };
  const handleDrop = (event: React.DragEvent<HTMLElement>) => {
    event.preventDefault();
    setIsDragOver(false);
    void importFiles(event.dataTransfer.files);
  };

  const { filePath, fileName, keywords, settings: currentSettings } = session.input;
  const ocrMode = effectiveOcrMode(currentSettings);
  const { status, settingsOpen: showSettings } = session;
  const isProcessing = !!session.operation || !!session.backend;
  const inputsLocked = !!session.operation?.writing;
  const desensitizedPath = session.result?.path;
  const warnings = session.result?.warnings ?? [];
  const { showingOriginal } = session;
  const visiblePath = showingOriginal ? filePath : desensitizedPath ?? filePath;
  const activeLocation = showingOriginal ? null : session.location;
  const selectedRegion = session.result?.review.regions.find(region => region.id === activeLocation?.regionId) ?? null;
  const inputsLoaded = session.settingsReady && !session.fileLoading && !showSettings;
  const inputsReady = inputsLoaded && !session.exportDialog;
  const isError = typeof status !== 'string';
  const statusClass = isError ? 'status-error' : session.saved ? 'status-success' : 'status-info';
  const exportTarget = session.exportDialog;
  const currentResult = session.result;
  const noMatches = !!currentResult && keywordMaskCount(currentResult.review) === 0;
  const pending = session.pendingExport?.result === currentResult ? session.pendingExport : null;
  const progress = session.progress;
  const measured = progress && Number.isSafeInteger(progress.completed) && Number.isSafeInteger(progress.total) &&
    (progress.total ?? 0) > 0 && (progress.completed ?? -1) >= 0 && (progress.completed ?? 0) <= (progress.total ?? 0);
  const setMotionPreference = (value: MotionPreference) => { writeMotionPreference(value); setMotion(value); };
  return (
    <div className="app" data-motion={motion} data-platform={mac ? 'mac' : 'win'}>
      <a className="skip-link" href="#document-panel">{copy.skip}</a>
      <header className="topbar">
        <div className="brand">
          <svg aria-hidden="true" viewBox="0 0 28 28" width="28" height="28">
            <rect width="28" height="28" rx="8" fill="#14243b"/>
            <path fill="#fff" d="M8 5h9l5 5v13H8z"/><path fill="#bccbe0" d="M17 5v5h5z"/>
            <path stroke="#df535b" strokeWidth="5" strokeLinecap="round" d="M5 19 23 13"/>
          </svg>
          <h1 className="app-title">{pkg.branding.nameZh}</h1>
        </div>
        <div className="file-title">{fileName && <><Icon name="file"/><strong title={fileName}>{fileName}</strong></>}</div>
        <div className="topbar-actions">
          <span className="ocr-badge">{ocrMode === 'local' && <Icon name="shield"/>}{copy.ocr[ocrMode]}</span>
          <button className="settings-btn" onClick={() => openSettings('ocr')} disabled={inputsLocked}><Icon name="settings"/>{copy.settings}</button>
          <div className="export-actions">
            <button ref={exportButtonRef} data-testid="open-export-button" className="btn-primary" disabled={!canRun}
              onClick={() => { void runTask({ format: 'pdf' }); }}>
              <Icon name="export"/>{noMatches ? copy.saveCopy : copy.exportPdf}
            </button>
            <details className="export-menu" ref={exportMenuRef}>
              <summary aria-label={copy.formats} aria-disabled={!canRun} onClick={event => { if (!canRun) event.preventDefault(); }}><Icon name="down"/></summary>
              <div className="export-menu-content"><button data-testid="open-image-export-button" disabled={!canRun} onClick={openExportDialog}>{copy.images}</button></div>
            </details>
          </div>
        </div>
      </header>
      {showLog && upgrade && <UpgradeLog entry={upgrade} onClose={() => {
        setShowLog(false);
        void window.electronAPI.acknowledgeUpgrade().catch(() => false).then(saved => {
          if (!saved) setNoticeError(copy.logNotSaved);
        });
      }}/>}
      {!showLog && updates.updateFeedback.notice && updates.updateFeedback.release &&
        <UpdateNotice release={updates.updateFeedback.release} busy={inputsLocked}
          onView={() => { updates.dismissNotice(); openSettings('update'); }}
          onDismiss={ignore => {
            updates.dismissNotice();
            if (ignore) void window.electronAPI.ignoreStartupUpdate().catch(() => false).then(saved => {
              if (!saved) setNoticeError(copy.ignoreNotSaved);
            });
          }}/>}
      <div className="main">
        <aside className="sidebar" aria-label={copy.sidebar}>
          <div className="sidebar-scroll">
            <section className="sidebar-section file-section">
              <h2 className="section-label">{copy.current}</h2>
              <button type="button" data-testid="upload-zone" disabled={inputsLocked}
                aria-label={fileName ? copy.replaceFile : copy.selectFile}
                className={`upload-zone${isDragOver ? ' drag-over' : ''}${fileName ? ' has-file' : ''}`}
                onClick={handleSelectFile} onDrop={handleDrop}
                onDragOver={event => { event.preventDefault(); if (!inputsLocked) setIsDragOver(true); }}
                onDragLeave={() => setIsDragOver(false)}>
                <span className="file-icon"><Icon name="file"/></span>
                <span className="upload-file">
                  {fileName ? <strong data-testid="file-name" title={fileName}>{fileName}</strong> : copy.selectPdf}
                  <span className="upload-hint">{fileName ? copy.replacePdf : copy.dropHere}</span>
                </span>
                <Icon name="right"/>
              </button>
            </section>
            <section className="sidebar-section">
              <div className="section-heading"><label htmlFor="keyword-input" className="section-label">{copy.keywords}</label><span className="item-count">{copy.count(keywords.length)}</span></div>
              <textarea id="keyword-input" ref={inputRef} data-testid="keyword-input" className="keyword-input" rows={6}
                spellCheck={false} value={keywordText} disabled={inputsLocked} onChange={event => editKeywords(event.target.value)}
                aria-describedby="keyword-help" placeholder={copy.example} />
              <div className="keyword-actions">
                <span id="keyword-help">{copy.onePerLine}</span>
                {!!keywords.length && <button className="clear-all-btn" onClick={clearKeywords} disabled={inputsLocked}>{copy.clear}</button>}
              </div>
              {!currentResult && <button ref={previewButton} data-testid="desensitize-button" className="btn-secondary preview-action"
                onClick={() => { void runTask(null); }} disabled={!canRun}>
                <Icon name="eye"/>{copy.previewMasks}
              </button>}
              <div className="rule-row">
                <span>{supportsScope(ocrMode, currentSettings.redaction_scope)
                  ? copy.rules(currentSettings.fuzzy_match_enabled, currentSettings.redaction_scope) : copy.chooseScope}</span>
                <button className="btn-link-inline" onClick={() => openSettings('rules')} disabled={inputsLocked}>{copy.adjust}<Icon name="right"/></button>
              </div>
              {ocrMode !== 'local' && <p className="muted-text">{ocrMode === 'paddle' ? copy.paddleUpload : copy.baiduUpload}</p>}
              {ocrMode !== currentSettings.ocr_mode && <p className="muted-text">{copy.cloudDisabled}</p>}
            </section>
            {currentResult && <ReviewRegions key={currentResult.path} report={currentResult.review} keywords={keywords}
              selected={activeLocation?.regionId} disabled={inputsLocked || !inputsReady} onLocate={previewPage} />}
            <details className="sidebar-section output-details" data-testid={currentResult?.sanitization?.policy === 'visible-page-content' ? 'sanitization-summary' : undefined}>
              <summary>{copy.output}</summary>
              <p className="muted-text">{copy.removed}</p>
              {currentResult?.sanitization?.policy === 'visible-page-content' &&
                (currentResult.sanitization.form_fields > 0 || currentResult.sanitization.annotations > 0) && <p className="muted-text">
                {copy.processed(currentResult.sanitization.form_fields, currentResult.sanitization.annotations)}</p>}
            </details>
          </div>
        </aside>
        <main id="document-panel" className="preview" tabIndex={-1} aria-label={copy.previewLabel}>
          {visiblePath && <div className="preview-toolbar">
            <h2 className="sr-only">{desensitizedPath && !showingOriginal ? copy.result : copy.original}</h2>
            <div className="preview-switch" aria-label={copy.previewFile}>
              <button type="button" aria-pressed={!currentResult || showingOriginal} disabled={!filePath || inputsLocked} onClick={() => selectPreview(true)}>{copy.original}</button>
              <button type="button" aria-pressed={!!currentResult && !showingOriginal} disabled={!currentResult || inputsLocked} onClick={() => selectPreview(false)}>{copy.result}</button>
            </div>
          </div>}
          <div className="preview-messages">
            {currentResult && <ProcessingWarnings warnings={warnings} onPreviewPage={previewPage} disabled={inputsLocked || !inputsReady} />}
            {pending?.options && <div className="pending-export" role="alert">
              {noMatches && <p>{copy.noMatch}</p>}
              <button className="btn-secondary" disabled={!canRun} onClick={() => continueExport(pending)}>
                {noMatches ? copy.saveCopy : pending.options.format === 'pdf' ? copy.anywayPdf : copy.anywayImages}
              </button>
            </div>}
            {session.previewError && !showingOriginal && <p className="preview-notice">{copy.previewFailed}</p>}
          </div>
          {visiblePath ? <PdfPreview key={`${filePath}:${session.input.fileVersion}`} filePath={visiblePath} location={activeLocation}
            disabled={inputsLocked} region={showingOriginal ? null : selectedRegion}
            onPageRendered={!showingOriginal && currentResult ? (page, count) => pageRendered(currentResult, page, count) : undefined}
            onPreviewError={!showingOriginal && currentResult ? () => previewFailed(currentResult) : undefined} />
            : <div className={`preview-empty${isDragOver ? ' drag-over' : ''}`} onDrop={handleDrop}
                onDragOver={event => { event.preventDefault(); setIsDragOver(true); }} onDragLeave={() => setIsDragOver(false)}>
                <Icon name="file"/><h2>{copy.dropPdf}</h2>
                <button type="button" className="btn-primary" onClick={handleSelectFile}>{copy.choose}</button>
              </div>}
        </main>
      </div>
      <footer className="bottom">
        {noticeError && <span role="alert">{noticeError}<button className="btn-inline" onClick={() => setNoticeError('')}>{copy.close}</button></span>}
        <div data-testid="status-bar" className={`status-bar ${statusClass}`} role="status" aria-live="polite" aria-atomic="true">
          <span>{isError ? copy.error(status.detail ?? errorMessages[status.error]) : status || (currentResult ? copy.generated : fileName ? copy.imported : copy.ready)}</span>
          {isProcessing && <div className="progress-track" role="progressbar" aria-label={copy.progress} aria-valuemin={0}
            aria-valuemax={measured ? progress?.total : undefined} aria-valuenow={measured ? progress?.completed : undefined}>
            <span className={measured ? 'progress-measured' : 'progress-indeterminate'}
              style={measured ? { transform: `scaleX(${(progress?.completed ?? 0) / (progress?.total ?? 1)})` } : undefined} />
          </div>}
          {session.backend && !inputsLocked && <button data-testid="cancel-processing-button" className="btn-inline"
            onClick={() => { void cancelBackend(); }} disabled={session.backend.cancelling}>{session.backend.cancelling ? copy.cancelling : copy.cancel}</button>}
          {session.retryExport && session.retryExport.result === currentResult && <button className="btn-inline" disabled={!canRun}
            onClick={retrySave}>{copy.retry}</button>}
          {session.saved && session.saved.result === currentResult && <span className="saved-file">{session.saved.path.split(/[\\/]/).pop()}</span>}
          {session.saved && session.saved.result === currentResult && <button className="btn-inline" disabled={isProcessing || inputsLocked}
            onClick={() => { void revealSaved(); }}>{copy.reveal}</button>}
        </div>
        {canRun && !showSettings && <span className="shortcuts">
          {!currentResult && <kbd>{mac ? '⌘ ⇧ P' : 'Ctrl Shift P'} {copy.preview}</kbd>}
          <kbd>{mac ? '⌘ ⇧ E' : 'Ctrl Shift E'} {copy.export}</kbd>
        </span>}
      </footer>
      {showSettings && <SettingsModal initialPage={showSettings} updates={updates} motionPreference={motion} onMotionPreferenceChange={setMotionPreference}
        onInstallUpdate={() => { void updates.handleInstallUpdate(installWork()); }}
        onClose={credentialsEdited => { void refreshSettings(credentialsEdited); }} />}
      {exportTarget && exportTarget.input === session.input && exportTarget.result === session.result &&
        <ExportDialog fileName={exportTarget.input.fileName ?? copy.filename} defaultDpi={exportTarget.input.settings.export_dpi}
          onClose={() => closeExportDialog(exportTarget)} onConfirm={options => confirmExport(exportTarget, options)} />}
    </div>
  );
}

applyTheme(readThemePreference());
const root = createRoot(document.getElementById('root')!);
root.render(<LegalStartup>{(initialStatus, upgrade) => <App initialStatus={initialStatus} upgrade={upgrade} />}</LegalStartup>);
