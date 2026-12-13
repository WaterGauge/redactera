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

export function UpdateSettings({ updates, versionInfo, onInstallUpdate, busy }: {
  updates: ReturnType<typeof useDesktopUpdates>;
  versionInfo?: VersionInfo | null;
  onInstallUpdate?: () => void;
  busy: boolean;
}) {
  const { updateFeedback, checkingUpdates, downloadingUpdate, installingUpdate, sourceNames,
    handleOpenReleases, handleCheckUpdates, handleDownloadUpdate } = updates;
  const { release, message, downloaded, manualDownload } = updateFeedback;
  const alternative: UpdateDownload = release?.alternativeDownload ?? {
    source: release?.download?.source === 'tencent' ? 'github' : 'tencent',
  };
  const displayCurrentVersion = versionInfo
    ? pkg.branding.nameZh + ' ' + versionNumber(versionInfo.currentVersion)
    : versionInfo === null ? '未知' : '加载中…';

  return <>
    <div className="form-field">
      <span className="form-label">当前版本</span>
      <div className="version-chip">{displayCurrentVersion}</div>
    </div>
    <div className="validate-row">
      <button className="btn-validate" onClick={handleCheckUpdates} disabled={checkingUpdates || downloadingUpdate || installingUpdate}>
        {checkingUpdates ? '检查中…' : '检查更新'}
      </button>
      <div className="download-pages">
        <button type="button" className="btn-link-inline" onClick={() => void handleOpenReleases(release?.download)}>
          下载页面（{sourceNames[release?.download?.source ?? 'github']}）
        </button>
        <button type="button" className="btn-link-inline" onClick={() => void handleOpenReleases(alternative)}>
          下载页面（{sourceNames[alternative.source]}）
        </button>
      </div>
    </div>
    {message && <p role="status" className="form-help-text">{message}</p>}
    {manualDownload && <p className="form-help-text">下载页面：{manualDownload}</p>}
    {release && <div className="update-result-card">
      <div role="status" className="update-result-title">发现新版本：v{versionNumber(release.latestVersion)}</div>
      {release.releaseNotes && <div className="update-result-notes"><MarkdownContent markdown={release.releaseNotes} /></div>}
      <div className="validate-row">
        {downloadingUpdate ?
          <button className="btn-validate" onClick={() => void window.electronAPI.cancelUpdateDownload()}>取消下载</button>
          : !downloaded ?
            <button className="btn-validate" onClick={() => void handleDownloadUpdate()}>下载更新</button>
            : versionInfo?.canInstallUpdate && onInstallUpdate ?
              <button className="btn-validate" disabled={installingUpdate || busy} onClick={onInstallUpdate}>安装更新</button>
              : <>
                <button className="btn-validate" onClick={() => void window.electronAPI.revealUpdateDownload()}>显示安装文件</button>
                <p className="form-help-text">打开安装文件，手动完成安装。</p>
              </>}
      </div>
    </div>}
    {versionInfo && <Changelog info={versionInfo}/>}
  </>;
}
