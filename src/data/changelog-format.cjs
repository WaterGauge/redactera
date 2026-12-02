const versionHeading = /^#{2,3}\s+\[?(v?\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?)\]?(?:\s+-\s+(\d{4}-\d{2}-\d{2}))?\s*$/i;

function parseChangelog(source) {
  const entries = [];
  let entry;
  let lines = [];
  const finishEntry = () => {
    if (entry) entries.push({ ...entry, markdown: lines.join('\n').trim() });
    lines = [];
  };
  for (const line of source.split(/\r?\n/)) {
    const heading = line.match(versionHeading);
    if (heading || /^##\s/.test(line)) {
      finishEntry();
      entry = heading ? { version: heading[1], publishedAt: heading[2] ?? '' } : undefined;
    } else if (entry) {
      lines.push(line);
    }
  }
  finishEntry();
  return entries;
}

module.exports = { parseChangelog };
