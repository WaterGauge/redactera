import React, { useState } from 'react';
import type { ChangelogEntry, UpdateCheckResult } from '../types/updates';
import { MarkdownContent } from './MarkdownContent';
import { ModalDialog } from './ModalDialog';

export function UpgradeLog({ entry, onClose }: { entry: ChangelogEntry; onClose: () => void }) {
  return <ModalDialog className="drawer upgrade-log" labelledBy="upgrade-title" onDismiss={onClose}>
    <div className="drawer-header">
      <h2 className="drawer-title" id="upgrade-title">欢迎使用页隐 v{entry.version}</h2>
    </div>
    <div className="drawer-body">
      <h3>更新日志</h3>
      <MarkdownContent markdown={entry.markdown}/>
    </div>
    <div className="drawer-footer">
      <button type="button" className="btn-drawer-save" onClick={onClose}>知道了</button>
    </div>
  </ModalDialog>;
}

export function UpdateNotice({ release, busy, onView, onDismiss }: {
  release: UpdateCheckResult;
  busy: boolean;
  onView: () => void;
  onDismiss: (ignore: boolean) => void;
}) {
  const [ignore, setIgnore] = useState(false);
  const summary = release.releaseNotes?.split(/\r?\n/).find(line => /^\s*[-*] /.test(line))
    ?.replace(/^\s*[-*] /, '') || release.releaseNotes?.trim();
  return <section className="update-result-card startup-notice" aria-label="新版本提醒">
    <div role="status">
      <strong>发现新版本 v{release.latestVersion}</strong>
      <p>{summary || '可在设置中查看更新详情并下载。'}</p>
    </div>
    <label><input type="checkbox" checked={ignore} onChange={event => setIgnore(event.target.checked)}/>不再提示此版本</label>
    <button type="button" className="btn-drawer-cancel" onClick={() => onDismiss(ignore)}>稍后处理</button>
    <button type="button" className="btn-drawer-save" onClick={onView} disabled={busy}>查看更新</button>
    <button type="button" className="drawer-close" aria-label="关闭新版本提醒" onClick={() => onDismiss(ignore)}>×</button>
  </section>;
}
