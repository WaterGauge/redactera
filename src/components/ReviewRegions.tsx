import { review } from '../data/document.zh-CN';
import React, { useMemo, useState } from 'react';
import { Icon } from './Icon';
import type { ReviewRegion, ReviewReport } from '../types/processing';

function kindForWord(region: ReviewRegion, word: string) {
  const kinds = region.matchKinds;
  return kinds && Object.prototype.hasOwnProperty.call(kinds, word) ? kinds[word] : undefined;
}

export function ReviewRegions({ report, keywords, selected, disabled, onLocate }: {
  report: ReviewReport;
  keywords: readonly string[];
  selected?: string;
  disabled: boolean;
  onLocate: (page: number, id: string) => void;
}) {
  const [activeWord, setActiveWord] = useState<string | null>(null);
  const { groups, existing } = useMemo(() => {
    const byWord = new Map<string, ReviewRegion[]>();
    const existing: ReviewRegion[] = [];
    for (const region of report.regions) {
      if (region.origin === 'existing') {
        existing.push(region);
        continue;
      }
      for (const word of new Set(region.keywords)) {
        const group = byWord.get(word) ?? [];
        group.push(region); byWord.set(word, group);
      }
    }
    return { groups: byWord, existing };
  }, [report]);
  const masks = report.regions.length - existing.length;
  const locations = activeWord === null ? existing : groups.get(activeWord) ?? [];
  const index = locations.findIndex(region => region.id === selected);
  const matchKind = activeWord && index >= 0 ? kindForWord(locations[index], activeWord) : undefined;
  const locate = (position: number) => {
    const region = locations[position];
    if (region) onLocate(region.page, region.id);
  };
  return <section className="result-summary" aria-label={review.title}>
    <div aria-live="polite"><h2>{!!masks && <Icon name="check"/>}{masks ? review.masked(masks) : review.noMatch}</h2>
      <p className="muted-text">{review.processed(report.pageCount)}</p></div>
    <ul className="result-words">
      {keywords.map(word => {
        const matches = groups.get(word) ?? [];
        const approximate = matches.filter(region => ['approximate', 'mixed'].includes(kindForWord(region, word) ?? '')).length;
        return <li key={word}><button type="button" disabled={disabled || !matches.length}
          aria-label={review.locate(word)} aria-pressed={activeWord === word && index >= 0}
          onClick={() => { setActiveWord(word); onLocate(matches[0].page, matches[0].id); }}>
          <span>{word}</span><span className="result-word-count">{review.count(matches.length, approximate)}</span>
          {!!matches.length && <span aria-hidden="true" className="location-arrow">›</span>}
        </button></li>;
      })}
      {!!existing.length && <li><button type="button" disabled={disabled}
        aria-label={review.locateExisting} aria-pressed={activeWord === null && index >= 0}
        onClick={() => { setActiveWord(null); onLocate(existing[0].page, existing[0].id); }}>
        <span>{review.existing(existing.length)}</span><span aria-hidden="true" className="location-arrow">›</span>
      </button></li>}
    </ul>
    {!!existing.length && <p className="muted-text">{review.existingHelp}</p>}
    {activeWord === null && index >= 0 && <p className="muted-text">{review.location("existing", locations[index].page)}</p>}
    {matchKind && <p className="muted-text">{review.location(matchKind, locations[index].page)}</p>}
    {locations.length > 1 && index >= 0 && <nav className="result-locations" aria-label={review.navigation}>
      <button type="button" aria-label={review.previous} disabled={disabled || index <= 0} onClick={() => locate(index - 1)}>‹</button>
      <label>{review.position} <input type="number" aria-label={review.index} min={1} max={locations.length} value={index + 1} disabled={disabled}
        onChange={event => { const next = Number(event.target.value); if (Number.isSafeInteger(next) && next >= 1 && next <= locations.length) locate(next - 1); }} /></label>
      <span>/ {locations.length}</span>
      <button type="button" aria-label={review.next} disabled={disabled || index >= locations.length - 1} onClick={() => locate(index + 1)}>›</button>
    </nav>}
  </section>;
}
