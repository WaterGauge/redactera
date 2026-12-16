// Webpack and Vite load the Markdown source as a string.
// eslint-disable-next-line import/no-unresolved
import markdown from '../../CHANGELOG.md?raw';
import { parseChangelog } from './changelog-format.cjs';

// Signed notes also include a bilingual title before the language headings.
export function chineseReleaseNotes(source: string): string {
  const [intro, chinese] = source.split(/^### 简体中文\r?$/m, 2);
  return (chinese ?? intro).split(/^### English\r?$/m, 1)[0].trim();
}

export const changelogEntries = parseChangelog(markdown).map(entry => ({
  ...entry,
  markdown: chineseReleaseNotes(entry.markdown),
}));
