import './index.css';
import React, { useState, useRef, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { LegalStartup } from './components/LegalStartup';
import pkg from '../package.json';
import { SettingsModal } from './components/SettingsModal';
import { ProcessingWarnings } from './components/ProcessingWarnings';
import { ReviewRegions } from './components/ReviewRegions';
import { PdfPreview } from './components/PdfPreview';
import { ExportDialog } from './components/ExportDialog';
import { effectiveOcrMode } from './types/settings';
import { keywordMaskCount } from './workflow';
import { useDocumentSession } from './useDocumentSession';
import { readMotionPreference, writeMotionPreference, type MotionPreference } from './utils/uiPreferences';
import { useDesktopUpdates } from './utils/useDesktopUpdates';

const OCR_MODE_LABELS: Record<string, string> = {
  local: '本地识别',
  baidu: '百度 OCR',
  paddle: 'PaddleOCR 服务',
};

function SettingsIcon() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3"/>
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
    </svg>
  );
}

function FileIcon() {
  return (
    <svg aria-hidden="true" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
      <polyline points="14 2 14 8 20 8"/>
    </svg>
  );
}

function App({ initialStatus = '' }: { initialStatus?: string }) {
  const [showUpdateNotice, setShowUpdateNotice] = useState(false);
  const updates = useDesktopUpdates();
  const { offerStartupUpdate } = updates;
  useEffect(() => {
    void window.electronAPI.checkForUpdatesOnStartup().then(update => {
      if (!update) return;
      setShowUpdateNotice(true);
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
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const clearKeywords = () => { editKeywords(''); inputRef.current?.focus(); };
  const handleDrop = (event: React.DragEvent<HTMLButtonElement>) => {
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
  const isError = status.startsWith('错误');
  const statusClass = isError ? 'status-error' : session.saved ? 'status-success' : 'status-info';
  const scopeLabels = { strict: '严格', normal: '常规', loose: '常规', line: '整行', paragraph: '整段 / 文本块' };
  const exportTarget = session.exportDialog;
  const currentResult = session.result;
  const noMatches = !!currentResult && keywordMaskCount(currentResult.review) === 0;
  const pending = session.pendingExport?.result === currentResult ? session.pendingExport : null;
  const progress = session.progress;
  const measured = progress && Number.isSafeInteger(progress.completed) && Number.isSafeInteger(progress.total) &&
    (progress.total ?? 0) > 0 && (progress.completed ?? -1) >= 0 && (progress.completed ?? 0) <= (progress.total ?? 0);
  const setMotionPreference = (value: MotionPreference) => { writeMotionPreference(value); setMotion(value); };
  return (
    <div className="app" data-motion={motion}>
      <a className="skip-link" href="#document-panel">跳到文档预览</a>
      <header className="topbar">
        <div className="topbar-left"><h1 className="app-title">{pkg.branding.nameZh}</h1>
          <span className="ocr-badge">{OCR_MODE_LABELS[ocrMode]}</span>
        </div>
        <div className="topbar-actions">
          {showUpdateNotice && updates.updateFeedback.release && <div className="validate-row" role="status">
            <button type="button" className="btn-link-inline" onClick={openSettings} disabled={inputsLocked}>
              查看更新 {updates.updateFeedback.release.latestVersion}
            </button>
            <button type="button" className="btn-link-inline" onClick={() => setShowUpdateNotice(false)}>稍后</button>
          </div>}
          <button className="settings-btn" onClick={openSettings} disabled={inputsLocked}><SettingsIcon />设置</button>
          <div className="export-actions">
            <button ref={exportButtonRef} data-testid="open-export-button" className="btn-primary" disabled={!canRun}
              onClick={() => { void runTask({ format: 'pdf' }); }}>
              {isProcessing ? '正在处理…' : noMatches ? '另存为副本' : '导出 PDF'}
            </button>
            <details className="export-menu" ref={exportMenuRef}>
              <summary aria-label="其他导出格式" aria-disabled={!canRun} onClick={event => { if (!canRun) event.preventDefault(); }}>⌄</summary>
              <div className="export-menu-content"><button data-testid="open-image-export-button" disabled={!canRun} onClick={openExportDialog}>导出为图片…</button></div>
            </details>
          </div>
        </div>
      </header>
      <div className="main">
        <aside className="sidebar" aria-label="文件与打码内容">
          <div className="sidebar-scroll">
            <section className="sidebar-section file-section">
              <button type="button" data-testid="upload-zone" disabled={inputsLocked}
                aria-label={fileName ? '更换 PDF 文件' : '选择 PDF 文件'}
                className={`upload-zone${isDragOver ? ' drag-over' : ''}${fileName ? ' has-file' : ''}`}
                onClick={handleSelectFile} onDrop={handleDrop}
                onDragOver={event => { event.preventDefault(); if (!inputsLocked) setIsDragOver(true); }}
                onDragLeave={() => setIsDragOver(false)}>
                <FileIcon />
                {fileName ? <span className="upload-file"><span data-testid="file-name">{fileName}</span><span className="upload-hint">更换 PDF</span></span>
                  : <span>选择 PDF<span className="upload-hint">或拖到这里</span></span>}
              </button>
            </section>
            <section className="sidebar-section">
              <div className="section-heading"><label htmlFor="keyword-input" className="section-label">要打码的文字</label><span className="item-count">{keywords.length} 项</span></div>
              <textarea id="keyword-input" ref={inputRef} data-testid="keyword-input" className="keyword-input" rows={6}
                value={keywordText} disabled={inputsLocked} onChange={event => editKeywords(event.target.value)}
                aria-describedby="keyword-help" placeholder={'张三\n13900000000'} />
              <p id="keyword-help" className="muted-text">每行一项</p>
              <div className="keyword-actions">{!!keywords.length && <button className="clear-all-btn" onClick={clearKeywords} disabled={inputsLocked}>清空全部</button>}</div>
              <button data-testid="desensitize-button" className="btn-secondary" onClick={() => { void runTask(null); }} disabled={!canRun}>
                {currentResult ? '查看打码效果' : '预览打码效果'}
              </button>
            </section>
            <details className="sidebar-section rule-details">
              <summary>识别与打码设置</summary>
              <dl className="rule-summary">
                <div><dt>识别方式</dt><dd>{OCR_MODE_LABELS[ocrMode]}</dd></div>
                <div><dt>匹配方式</dt><dd>{currentSettings.fuzzy_match_enabled ? '精确及近似匹配' : '精确匹配'}</dd></div>
                <div><dt>打码范围</dt><dd>{scopeLabels[currentSettings.redaction_scope]}</dd></div>
              </dl>
              <p className="muted-text">{ocrMode === 'local' ? '文档在本机处理。' : ocrMode === 'paddle' ? '需要识别时，含打码前原文的 PDF 副本将发送至配置的服务。' : '打码前需要识别的页面图像将发送至百度 OCR。'}</p>
              {ocrMode !== currentSettings.ocr_mode && <p className="muted-text">云识别尚未授权。可在设置中启用。</p>}
              <button className="btn-link-inline" onClick={openSettings} disabled={inputsLocked}>修改设置</button>
            </details>
            {currentResult && <ReviewRegions key={currentResult.path} report={currentResult.review} keywords={keywords}
              selected={activeLocation?.regionId} disabled={inputsLocked || !inputsReady} onLocate={previewPage} />}
            <details className="sidebar-section output-details" data-testid={currentResult?.sanitization?.policy === 'visible-page-content' ? 'sanitization-summary' : undefined}>
              <summary>导出内容</summary>
              <p className="muted-text">文件属性、附件和书签将移除。表单和批注不能再编辑，链接不能点击。</p>
              {currentResult?.sanitization?.policy === 'visible-page-content' && <p className="muted-text">
                已处理 {currentResult.sanitization.form_fields} 个表单项、{currentResult.sanitization.annotations} 条批注。</p>}
            </details>
          </div>
        </aside>
        <main id="document-panel" className="preview" tabIndex={-1} aria-label="文档预览">
          <div className="preview-toolbar">
            <h2 className="sr-only">{desensitizedPath && !showingOriginal ? '打码结果' : '原件'}</h2>
            <div className="preview-switch" aria-label="预览文件">
              <button type="button" aria-pressed={!currentResult || showingOriginal} disabled={!filePath || inputsLocked} onClick={() => selectPreview(true)}>原件</button>
              <button type="button" aria-pressed={!!currentResult && !showingOriginal} disabled={!currentResult || inputsLocked} onClick={() => selectPreview(false)}>打码结果</button>
            </div>
          </div>
          <div data-testid="status-bar" className={`status-bar ${statusClass}${status ? '' : ' empty-status'}`} role="status" aria-live="polite" aria-atomic="true">
            {status && <span>{status}</span>}
            {isProcessing && <div className="progress-track" role="progressbar" aria-label="处理进度" aria-valuemin={0}
              aria-valuemax={measured ? progress?.total : undefined} aria-valuenow={measured ? progress?.completed : undefined}>
              <span className={measured ? 'progress-measured' : 'progress-indeterminate'}
                style={measured ? { transform: `scaleX(${(progress?.completed ?? 0) / (progress?.total ?? 1)})` } : undefined} />
            </div>}
            {session.backend && !inputsLocked && <button data-testid="cancel-processing-button" className="btn-inline"
              onClick={() => { void cancelBackend(); }} disabled={session.backend.cancelling}>{session.backend.cancelling ? '正在取消…' : '取消处理'}</button>}
            {session.retryExport && session.retryExport.result === currentResult && <button className="btn-inline" disabled={!canRun}
              onClick={retrySave}>重新保存</button>}
            {session.saved && session.saved.result === currentResult && <span className="saved-file">{session.saved.path.split(/[\\/]/).pop()}</span>}
            {session.saved && session.saved.result === currentResult && <button className="btn-inline" disabled={isProcessing || inputsLocked}
              onClick={() => { void revealSaved(); }}>打开文件位置</button>}
          </div>
          {currentResult && <ProcessingWarnings warnings={warnings} onPreviewPage={previewPage} disabled={inputsLocked || !inputsReady} />}
          {pending?.options && <div className="pending-export" role="alert">
            {noMatches && <p>没有找到这些文字，原文仍会保留。</p>}
            <button className="btn-secondary" disabled={!canRun} onClick={() => continueExport(pending)}>
              {noMatches ? '另存为副本' : pending.options.format === 'pdf' ? '仍然导出 PDF' : '仍然导出图片'}
            </button>
          </div>}
          {session.previewError && !showingOriginal && <p className="preview-notice">文件已生成，可先导出查看。</p>}
          {visiblePath ? <PdfPreview key={`${visiblePath}:${session.input.version}`} filePath={visiblePath} location={activeLocation}
            disabled={inputsLocked} region={showingOriginal ? null : selectedRegion}
            onPageRendered={!showingOriginal && currentResult ? (page, count) => pageRendered(currentResult, page, count) : undefined}
            onPreviewError={!showingOriginal && currentResult ? () => previewFailed(currentResult) : undefined} />
            : <div className="preview-empty"><FileIcon /><h2>选择要打码的 PDF</h2></div>}
        </main>
      </div>
      {showSettings && <SettingsModal updates={updates} motionPreference={motion} onMotionPreferenceChange={setMotionPreference}
        onInstallUpdate={() => { void updates.handleInstallUpdate(installWork()); }}
        onClose={credentialsEdited => { void refreshSettings(credentialsEdited); }} />}
      {exportTarget && exportTarget.input === session.input && exportTarget.result === session.result &&
        <ExportDialog fileName={exportTarget.input.fileName ?? '文档.pdf'} defaultDpi={exportTarget.input.settings.export_dpi}
          onClose={() => closeExportDialog(exportTarget)} onConfirm={options => confirmExport(exportTarget, options)} />}
    </div>
  );
}

const root = createRoot(document.getElementById('root')!);
root.render(<LegalStartup>{initialStatus => <App initialStatus={initialStatus} />}</LegalStartup>);
