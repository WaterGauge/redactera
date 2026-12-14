import { warningLabels, warningText } from '../data/document.zh-CN';
import React from 'react';
import type { DesensitizationWarning } from '../types/settings';

export function ProcessingWarnings({ warnings, onPreviewPage, disabled }: {
  warnings: readonly DesensitizationWarning[];
  onPreviewPage: (page: number) => void;
  disabled: boolean;
}) {
  if (!warnings.length) return null;
  return <section data-testid="processing-warnings" aria-label={warningText.title} className="warning-box">
    <h3>{warningText.count(warnings.length)}</h3>
    {warnings.map((warning, index) => {
      const kind = warning.type ?? '', page = warning.page;
      const knownPage = typeof page === 'number' && Number.isSafeInteger(page) && page > 0;
      const regions = Array.isArray(warning.affectedRegions) ? warning.affectedRegions : [];
      const regionText = regions.map(region => region?.text).filter((text): text is string => typeof text === 'string' && !!text);
      const lines = regionText.length ? regionText : warningLabels.has(kind) && Array.isArray(warning.lines)
        ? warning.lines.filter(text => typeof text === 'string' && !!text) : [];
      const title = kind === 'no_match' && warning.keyword ? warningText.missing(warning.keyword) : warningLabels.get(kind) ?? warningText.title;
      return <article key={index} className="warning-item">
        <strong>{title}</strong>
        {knownPage && <button type="button" className="warning-page" disabled={disabled}
          aria-label={warningText.viewPage(page)} onClick={() => onPreviewPage(page)}>{warningText.page(page)}</button>}
        {!warningLabels.has(kind) && warning.message && <p>{warning.message}</p>}
        <details className="warning-details"><summary>{warningText.details}</summary>
          {warningLabels.has(kind) && warning.message && <p>{warning.message}</p>}
          {kind !== 'no_match' && warning.keyword && <p>{warningText.keyword(warning.keyword)}</p>}
          {warning.reason && <p>{warning.reason}</p>}
          {!!lines.length && <ul aria-label={warningText.related}>{lines.map((line, i) => <li key={i}>{line}</li>)}</ul>}
          {warning.suggestedAction && <p>{warning.suggestedAction}</p>}
        </details>
      </article>;
    })}
  </section>;
}
