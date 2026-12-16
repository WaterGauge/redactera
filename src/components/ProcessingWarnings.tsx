import { warningText } from '../data/document.zh-CN';
import React from 'react';
import type { DesensitizationWarning } from '../types/settings';

export function ProcessingWarnings({ warnings, onPreviewPage, disabled }: {
  warnings: readonly DesensitizationWarning[];
  onPreviewPage: (page: number) => void;
  disabled: boolean;
}) {
  if (!warnings.length) return null;
  const items = warnings.filter(warning => warning.type !== 'no_match');
  const missing = items.length < warnings.length;
  return <section data-testid="processing-warnings" aria-label={warningText.title} className="warning-box">
    <h3>{warningText.count(items.length + Number(missing))}</h3>
    {missing && <article className="warning-item">{warningText.missing}</article>}
    {items.map((warning, index) => {
      const { type, keyword, page, affectedRegions = [] } = warning;
      const knownPage = typeof page === 'number' && Number.isSafeInteger(page) && page > 0;
      const uncertain = type === 'low_confidence';
      const regions = affectedRegions.map(region => region.text).filter((text): text is string => !!text);
      const lines = regions.length ? regions : uncertain || type === 'cross_line' || type === 'coarse_location' ? warning.lines : [];
      const label = uncertain ? warningText.recognized : warningText.related;
      const known = uncertain || type === 'outline_text' || type === 'cross_line' || type === 'coarse_location';
      const title = uncertain ? warningText.uncertain
        : type === 'cross_line' ? warningText.crossLine(keyword)
        : type === 'coarse_location' ? warningText.coarse(keyword, affectedRegions[0]?.kind === 'block')
        : type === 'outline_text' ? warning.message : warningText.title;
      return <article key={index} className="warning-item">
        {knownPage && <button type="button" className="warning-page" disabled={disabled}
          aria-label={warningText.viewPage(page)} onClick={() => onPreviewPage(page)}>{warningText.page(page)}</button>}
        <strong>{title}</strong>
        {(uncertain || type === 'outline_text') && <p>{warningText.risk}</p>}
        {!known && <>
          {keyword && <strong>{keyword}</strong>}
          <p>{warning.message}</p>
          {warning.reason && <p>{warning.reason}</p>}
          {warning.suggestedAction && <p>{warning.suggestedAction}</p>}
        </>}
        {!!lines.length && <details className="warning-details"><summary>{label}</summary>
          <ul aria-label={label}>{lines.map((line, i) => <li key={i}>{line}</li>)}</ul>
        </details>}
      </article>;
    })}
  </section>;
}
