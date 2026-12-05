const path = require('node:path');
const cp = require('node:child_process');
const { packagedAppName } = require('./backend-contract.cjs');
const pkg = require('../package.json');
try {
  const root = path.resolve(__dirname, '..');
  const name = packagedAppName(pkg, process.platform, 'e2e');
  const directory = path.join(root, '.project-state/e2e/packages', `${name}-${process.platform}-${process.arch}`);
  const binary = process.platform === 'darwin' ? path.join(directory, `${name}.app`, 'Contents/MacOS', name)
    : path.join(directory, `${name}.exe`);
  const result = cp.spawnSync(process.execPath, [path.join(root, 'scripts/run-e2e.cjs'), '--packaged', binary, ...process.argv.slice(2)], { cwd: root, stdio: 'inherit' });
  if (result.error || result.status !== 0) throw result.error || Error('Packaged E2E failed');
} catch (error) { console.error(error.message); process.exitCode = 1; }
