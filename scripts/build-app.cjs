const cp = require('node:child_process');
const path = require('node:path');
const buildBackend = require('./build-backend.cjs');
const { applicationSource } = require('./backend-contract.cjs');
const [command, ...args] = process.argv.slice(2);
const inspect = args.length === 1 && args[0] === '--test-inspect';
const fromPackage = args.length === 1 && args[0] === '--from-package';
const windowsInstaller = command === 'make' && process.platform === 'win32';
if (!['package', 'make'].includes(command) || (args.length && !inspect && !fromPackage)) throw Error('Use package [--test-inspect] or make [--from-package]; cross-platform/architecture builds require native tools.');
if (inspect && command !== 'package') throw Error('The E2E flavor is only a test package; it cannot produce installers.');
if (fromPackage && !windowsInstaller) {
  throw Error('Reusing a sealed application payload requires native Windows x64 make.');
}
if (windowsInstaller && process.arch !== 'x64') throw Error('The Windows Setup requires native x64 tools.');

async function main() {
  const root = path.resolve(__dirname, '..');
  const formal = process.env.PDF_REQUIRE_RELEASE_RUNTIME === '1';
  if (formal) {
    process.env.PDF_RELEASE_SOURCE_COMMIT = cp.execFileSync('git', ['rev-parse', '--verify',
      (process.env.PDF_RELEASE_SOURCE_COMMIT || 'HEAD') + '^{commit}'], { cwd: root, encoding: 'utf8' }).trim();
    applicationSource(root, process.env.PDF_RELEASE_SOURCE_COMMIT);
  }
  if (!fromPackage) {
    buildBackend(formal);
    const forgeCommand = windowsInstaller ? 'package' : command;
    const cli = path.join(root, 'node_modules/@electron-forge/cli/dist/electron-forge.js');
    const result = cp.spawnSync(process.execPath, [cli, forgeCommand], { cwd: root, stdio: 'inherit',
      env: { ...process.env, PDF_E2E_BUILD: inspect ? 'true' : 'false', ELECTRON_ENABLE_NODE_CLI_INSPECT_ARGUMENTS: inspect ? 'true' : 'false' } });
    if (result.error || result.status !== 0) throw result.error || Error(`Forge ${forgeCommand} failed (${result.status})`);
  }
  if (windowsInstaller) {
    const { buildRelease } = require('./windows-installer/wix/build.cjs');
    console.log(await buildRelease(fromPackage));
  } else if (command === 'package' && process.platform === 'win32' && process.arch === 'x64' && !inspect) {
    const { sealWindowsPayload, windowsPayloadPath } = require('./application-payload.cjs');
    sealWindowsPayload(root, windowsPayloadPath(root));
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
