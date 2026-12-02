// Webpack and Vite load the Markdown source as a string.
// eslint-disable-next-line import/no-unresolved
import markdown from '../../CHANGELOG.md?raw';
import { parseChangelog } from './changelog-format.cjs';

export const changelogEntries = parseChangelog(markdown);
