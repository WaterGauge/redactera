const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { assertReleaseVersion, readVersionFiles, verifyReleaseVersion } = require('./release-version.cjs');

try {
  const root = path.resolve(__dirname, '..');
  const npm = process.env.npm_execpath;
  if (process.argv.length !== 3 || !npm) throw Error('Use npm run set-version -- X.Y.Z');
  const version = assertReleaseVersion(process.argv[2]);
  readVersionFiles(root);
  execFileSync(process.execPath, [npm, 'version', '--no-git-tag-version', '--allow-same-version', version],
    { cwd: root, stdio: 'inherit' });
  verifyReleaseVersion(root, 'refs/tags/v' + version);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
