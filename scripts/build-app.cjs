const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const buildBackend = require('./build-backend.cjs');
const [command, ...args] = process.argv.slice(2);
const inspect = args.length === 1 && args[0] === '--test-inspect';
const candidate = command === 'candidate';
const installer = command === 'make' || candidate;
if (!['package', 'make', 'candidate'].includes(command) || (args.length && !inspect)) throw Error('Use package [--test-inspect], make or candidate with native tools.');
if (inspect && installer) throw Error('The E2E flavor is only a test package; it cannot produce installers.');
if (installer && process.platform === 'win32' && process.arch !== 'x64') throw Error('The Windows Setup requires native x64 tools.');

const root = path.resolve(__dirname, '..');
function forge(testBuild, makeDmg) {
  const cli = path.join(root, 'node_modules/@electron-forge/cli/dist/electron-forge.js');
  cp.execFileSync(process.execPath, [cli, makeDmg ? 'make' : 'package'], { cwd: root, stdio: 'inherit',
    env: { ...process.env, PDF_E2E_BUILD: String(testBuild),
      ELECTRON_ENABLE_NODE_CLI_INSPECT_ARGUMENTS: String(testBuild), PDF_FINAL_DMG: String(makeDmg) } });
}

async function main() {
  buildBackend();
  const manifest = path.join(root, 'python-backend/dist/backend-manifest.json');
  const { executableSha256 } = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  // Both Forge and the final DMG verifier must check this same frozen executable.
  process.env.PDF_BACKEND_SHA256 = executableSha256;
  if (candidate) {
    forge(true, false);
    cp.execFileSync(process.execPath, [path.join(__dirname, 'run-packaged-e2e.cjs')], { cwd: root, stdio: 'inherit' });
  }
  forge(inspect, installer && process.platform === 'darwin');
  if (!installer) return;
  if (process.platform === 'win32') {
    const { buildRelease } = require('./windows-installer/wix/build.cjs');
    console.log(await buildRelease());
  } else {
    const { verifyMacRelease } = require('./verify-mac-release.cjs');
    console.log(await verifyMacRelease());
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
