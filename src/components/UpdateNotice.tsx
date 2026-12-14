import { updatesText } from '../data/updates.zh-CN';
import React, { useState } from 'react';
import type { ChangelogEntry, UpdateCheckResult } from '../types/updates';
import { MarkdownContent } from './MarkdownContent';
import { ModalDialog } from './ModalDialog';

export function UpgradeLog({ entry, onClose }: { entry: ChangelogEntry; onClose: () => void }) {
  return <ModalDialog className="drawer upgrade-log" labelledBy="upgrade-title" onDismiss={onClose}>
    <div className="drawer-header">
      <h2 className="drawer-title" id="upgrade-title">{updatesText.welcome(entry.version)}</h2>
    </div>
    <div className="drawer-body">
      <h3>{updatesText.log}</h3>
      <MarkdownContent markdown={entry.markdown}/>
    </div>
    <div className="drawer-footer">
      <button type="button" className="btn-drawer-save" onClick={onClose}>{updatesText.ok}</button>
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
  const summary = release.releaseNotes?.split(/\r?\n/, 1)[0];
  return <section className="update-result-card startup-notice" aria-label={updatesText.reminder}>
    <div role="status">
      <strong>{updatesText.notice(release.latestVersion)}</strong>
      <p>{summary || updatesText.details}</p>
    </div>
    <label><input type="checkbox" checked={ignore} onChange={event => setIgnore(event.target.checked)}/>{updatesText.ignore}</label>
    <button type="button" className="btn-drawer-cancel" onClick={() => onDismiss(ignore)}>{updatesText.later}</button>
    <button type="button" className="btn-drawer-save" onClick={onView} disabled={busy}>{updatesText.view}</button>
  </section>;
}
