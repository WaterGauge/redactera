const cp = require('node:child_process');
const path = require('node:path');
const buildBackend = require('./build-backend.cjs');
const [command, ...args] = process.argv.slice(2);
const inspect = args.length === 1 && args[0] === '--test-inspect';
const windowsInstaller = command === 'make' && process.platform === 'win32';
const macInstaller = command === 'make' && process.platform === 'darwin';
if (!['package', 'make'].includes(command) || (args.length && !inspect)) throw Error('Use package [--test-inspect] or make with native tools.');
if (inspect && command !== 'package') throw Error('The E2E flavor is only a test package; it cannot produce installers.');
if (windowsInstaller && process.arch !== 'x64') throw Error('The Windows Setup requires native x64 tools.');

async function main() {
  const root = path.resolve(__dirname, '..');
  buildBackend();
  const forgeCommand = windowsInstaller ? 'package' : command;
  const cli = path.join(root, 'node_modules/@electron-forge/cli/dist/electron-forge.js');
  const result = cp.spawnSync(process.execPath, [cli, forgeCommand], { cwd: root, stdio: 'inherit',
    env: { ...process.env, PDF_E2E_BUILD: String(inspect),
      ELECTRON_ENABLE_NODE_CLI_INSPECT_ARGUMENTS: String(inspect), PDF_FINAL_DMG: String(macInstaller) } });
  if (result.error || result.status !== 0) throw result.error || Error(`Forge ${forgeCommand} failed (${result.status})`);
  if (windowsInstaller) {
    const { buildRelease } = require('./windows-installer/wix/build.cjs');
    console.log(await buildRelease());
  } else if (macInstaller) {
    const { verifyMacRelease } = require('./verify-mac-release.cjs');
    console.log(await verifyMacRelease());
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
