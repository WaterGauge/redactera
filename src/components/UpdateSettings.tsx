import React from 'react';
import pkg from '../../package.json';
import type { UpdateDownload, VersionInfo } from '../types/updates';
import type { useDesktopUpdates } from '../utils/useDesktopUpdates';
import { MarkdownContent } from './MarkdownContent';

const versionNumber = (version: string) => version.replace(/^v/, '');

function Changelog({ info }: { info: VersionInfo }) {
  const entries = [...info.entries].reverse();
  return <div className="changelog-wrapper">
    <h3 className="form-label">更新日志</h3>
    {!entries.length && <p className="form-help-text">此版本暂无已发行更新日志。</p>}
    {['公开发行', '早期版本'].map(title => {
      const group = entries.filter(entry => versionNumber(entry.version).startsWith('1.') === (title === '早期版本'));
      return group.length > 0 && <section className="changelog-history" key={title}>
        <h4>{title}</h4>
        {group.map(entry => {
          const version = versionNumber(entry.version);
          return <details key={version} open={version === versionNumber(info.currentVersion)}>
            <summary>{version === '1.2.1-beta.3' ? 'v1.2.1（历史测试版 beta.3）' : 'v' + version}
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
  const { updateFeedback, checkingUpdates, downloadingUpdate, downloadProgress, installingUpdate, sourceNames,
    handleOpenReleases, handleCheckUpdates, handleDownloadUpdate } = updates;
  const { release, message, downloaded, manualDownload } = updateFeedback;
  const alternative: UpdateDownload = release?.alternativeDownload ?? {
    source: release?.download?.source === 'tencent' ? 'github' : 'tencent',
  };
  const install = versionInfo?.canInstallUpdate && onInstallUpdate;
  const displayCurrentVersion = versionInfo
    ? pkg.branding.nameZh + ' ' + versionNumber(versionInfo.currentVersion)
    : versionInfo === null ? '未知' : '加载中…';

  return <>
    <div className="update-version">
      <div><span>当前版本</span> <strong className="version-chip">{displayCurrentVersion}</strong></div>
      {children}
    </div>
    <div className="validate-row">
      {!release ?
        <button className="btn-validate" onClick={handleCheckUpdates} disabled={checkingUpdates}>
          {checkingUpdates ? '检查中…' : '检查更新'}
        </button>
        : downloadingUpdate ?
          <button className="btn-validate" onClick={() => void window.electronAPI.cancelUpdateDownload()}>取消下载</button>
          : !downloaded ?
            <button className="btn-drawer-save" onClick={() => void handleDownloadUpdate()}>下载更新</button>
            : install ?
              <button className="btn-drawer-save" disabled={installingUpdate || busy} onClick={install}>安装更新</button>
              : <button className="btn-drawer-save" onClick={() => void window.electronAPI.revealUpdateDownload()}>显示安装文件</button>}
      <div className="download-pages">
        <button type="button" className="btn-link-inline" onClick={() => void handleOpenReleases(release?.download)}>
          手动下载更新（{sourceNames[release?.download?.source ?? 'github']}）
        </button>
        <button type="button" className="btn-link-inline" onClick={() => void handleOpenReleases(alternative)}>
          手动下载更新（{sourceNames[alternative.source]}）
        </button>
      </div>
    </div>
    {downloadingUpdate && <div className="update-transfer">
      <span>{downloadProgress ? sourceNames[downloadProgress.source] + ' 下载中' : '正在准备下载…'}</span>
      <progress aria-label="更新下载进度" max={100} value={downloadProgress?.percent}/>
      {downloadProgress && <strong>{downloadProgress.percent}%</strong>}
    </div>}
    {message && <p role="status" className="form-help-text">{message}</p>}
    {downloaded && !install &&
      <p className="form-help-text">打开安装文件，手动完成安装。</p>}
    {manualDownload && <p className="form-help-text">下载页面：{manualDownload}</p>}
    <div className="update-reading" tabIndex={0} role="region" aria-label="版本说明" key={release?.latestVersion}>
      {release && <section className="update-result-notes">
        <div role="status" className="update-result-title">发现新版本：v{versionNumber(release.latestVersion)}</div>
        {release.releaseNotes && <MarkdownContent markdown={release.releaseNotes}/>}
      </section>}
      {versionInfo && <Changelog info={versionInfo}/>}
    </div>
  </>;
}
