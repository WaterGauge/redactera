import { updatesText, sourceNames } from '../data/updates.zh-CN';
import React from 'react';
import pkg from '../../package.json';
import type { UpdateDownload, VersionInfo } from '../types/updates';
import type { useDesktopUpdates } from '../utils/useDesktopUpdates';
import { MarkdownContent } from './MarkdownContent';

const versionNumber = (version: string) => version.replace(/^v/, '');

function Changelog({ info }: { info: VersionInfo }) {
  const entries = [...info.entries].reverse();
  return <div className="changelog-wrapper">
    <h3 className="form-label">{updatesText.log}</h3>
    {!entries.length && <p className="form-help-text">{updatesText.empty}</p>}
    {[false, true].map(early => {
      const title = early ? updatesText.early : updatesText.publicReleases;
      const group = entries.filter(entry => versionNumber(entry.version).startsWith('1.') === early);
      return group.length > 0 && <section className="changelog-history" key={title}>
        <h4>{title}</h4>
        {group.map(entry => {
          const version = versionNumber(entry.version);
          return <details key={version} open={version === versionNumber(info.currentVersion)}>
            <summary>{version === '1.2.1-beta.3' ? updatesText.beta : 'v' + version}
              {entry.publishedAt && ' · ' + entry.publishedAt}</summary>
            <MarkdownContent markdown={entry.markdown} />
          </details>;
        })}
      </section>;
    })}
  </div>;
}

export function UpdateSettings({ updates, versionInfo, onInstallUpdate, busy, children }: {
  children: React.ReactNode;
  updates: ReturnType<typeof useDesktopUpdates>;
  versionInfo?: VersionInfo | null;
  onInstallUpdate?: () => void;
  busy: boolean;
}) {
  const { updateFeedback, checkingUpdates, downloadingUpdate, downloadProgress, installingUpdate,
    handleOpenReleases, handleCheckUpdates, handleDownloadUpdate } = updates;
  const { release, message, downloaded, manualDownload } = updateFeedback;
  const alternative: UpdateDownload = release?.alternativeDownload ?? {
    source: release?.download?.source === 'tencent' ? 'github' : 'tencent',
  };
  const install = versionInfo?.canInstallUpdate && onInstallUpdate;
  const displayCurrentVersion = versionInfo
    ? pkg.branding.nameZh + ' ' + versionNumber(versionInfo.currentVersion)
    : versionInfo === null ? updatesText.unknown : updatesText.loading;

  return <>
    <div className="update-version">
      <div><span>{updatesText.current}</span> <strong className="version-chip">{displayCurrentVersion}</strong></div>
      {children}
    </div>
    <div className="validate-row">
      {!release ?
        <button className="btn-validate" onClick={handleCheckUpdates} disabled={checkingUpdates}>
          {checkingUpdates ? updatesText.checking : updatesText.check}
        </button>
        : downloadingUpdate ?
          <button className="btn-validate" onClick={() => void window.electronAPI.cancelUpdateDownload()}>{updatesText.cancel}</button>
          : !downloaded ?
            <button className="btn-drawer-save" onClick={() => void handleDownloadUpdate()}>{updatesText.download}</button>
            : install ?
              <button className="btn-drawer-save" disabled={installingUpdate || busy} onClick={install}>{updatesText.install}</button>
              : <button className="btn-drawer-save" onClick={() => void window.electronAPI.revealUpdateDownload()}>{updatesText.reveal}</button>}
      <div className="download-pages">
        <button type="button" className="btn-link-inline" onClick={() => void handleOpenReleases(release?.download)}>
          {updatesText.manual(sourceNames[release?.download?.source ?? 'github'])}
        </button>
        <button type="button" className="btn-link-inline" onClick={() => void handleOpenReleases(alternative)}>
          {updatesText.manual(sourceNames[alternative.source])}
        </button>
      </div>
    </div>
    {downloadingUpdate && <div className="update-transfer">
      <span>{downloadProgress ? updatesText.downloading(sourceNames[downloadProgress.source]) : updatesText.preparing}</span>
      <progress aria-label={updatesText.progress} max={100} value={downloadProgress?.percent}/>
      {downloadProgress && <strong>{downloadProgress.percent}%</strong>}
    </div>}
    {message && <p role="status" className="form-help-text">{message}</p>}
    {downloaded && !install &&
      <p className="form-help-text">{updatesText.instructions}</p>}
    {manualDownload && <p className="form-help-text">{updatesText.address(manualDownload)}</p>}
    <div className="update-reading" tabIndex={0} role="region" aria-label={updatesText.notes} key={release?.latestVersion}>
      {release && <section className="update-result-notes">
        <div role="status" className="update-result-title">{updatesText.available(versionNumber(release.latestVersion))}</div>
        {release.releaseNotes && <MarkdownContent markdown={release.releaseNotes}/>}
      </section>}
      {versionInfo && <Changelog info={versionInfo}/>}
    </div>
  </>;
}
