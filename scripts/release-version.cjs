const fs = require('node:fs');
const path = require('node:path');

function assertReleaseVersion(version) {
  const pattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:alpha|beta|rc)\.[1-9]\d*)?$/;
  if (typeof version !== 'string' || version !== version.trim() || !pattern.test(version)) {
    throw Error('Use X.Y.Z or X.Y.Z-{alpha,beta,rc}.N, with a positive prerelease number.');
  }
  return version;
}

function readVersionFiles(root) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  if (!pkg.name || lock.name !== pkg.name || lock.packages?.['']?.name !== pkg.name) {
    throw Error('package-lock.json does not identify the root package.');
  }
  return { pkg, lock };
}

function verifyReleaseVersion(root, ref) {
  const { pkg, lock } = readVersionFiles(root);
  const version = assertReleaseVersion(pkg.version);
  if (lock.version !== version || lock.packages[''].version !== version ||
      (ref !== undefined && ref !== `refs/tags/v${version}`)) {
    throw Error('package.json, package-lock.json and any release tag must have the same version.');
  }
  return { version, prerelease: version.includes('-') };
}

module.exports = { assertReleaseVersion, readVersionFiles, verifyReleaseVersion };

if (require.main === module) {
  try {
    const root = path.resolve(__dirname, '..');
    const candidate = verifyReleaseVersion(root, process.argv[2]);
    if (!candidate.prerelease) {
      const { parseChangelog } = require('../src/data/changelog-format.cjs');
      const release = parseChangelog(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'))
        .find(entry => entry.version.replace(/^v/i, '') === candidate.version);
      if (!release?.publishedAt || !release.markdown) throw Error('A dated entry for the candidate is required in CHANGELOG.md.');
    }
    console.log(JSON.stringify(candidate));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
