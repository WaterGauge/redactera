const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { verifyPackage } = require('./backend-contract.cjs');
const pkg = require('../package.json');

const root = path.resolve(__dirname, '..');
const arch = process.arch;
const defaultDmg = path.join(root, 'out/make/dmg', arch, `${pkg.branding.name}-${pkg.version}-${arch}.dmg`);
const hdiutil = args => execFileSync('/usr/bin/hdiutil', args, { stdio: 'inherit', timeout: 60000 });

async function verifyMacRelease(dmg = defaultDmg) {
  if (process.platform !== 'darwin') throw Error('Use native macOS to verify the final DMG.');
  const mount = fs.mkdtempSync(path.join(os.tmpdir(), 'redactera-dmg-'));
  let mounted = false;
  try {
    hdiutil(['attach', '-readonly', '-nobrowse', '-mountpoint', mount, path.resolve(dmg)]);
    mounted = true;
    const { binary, version, macSigning } = await verifyPackage(root, mount, 'darwin', arch, 'normal');
    const contents = path.resolve(path.dirname(binary), '..');
    const plist = path.join(contents, 'Frameworks/Electron Framework.framework/Resources/Info.plist');
    const runtimeVersion = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleVersion', 'raw', '-o', '-', plist],
      { encoding: 'utf8', timeout: 10000 }).trim();
    if (runtimeVersion !== pkg.devDependencies.electron) throw Error('Packaged Electron does not match the pinned version.');
    const legal = path.join(root, 'docs', 'legal');
    for (const name of fs.readdirSync(legal)) {
      if (!fs.readFileSync(path.join(mount, 'Legal Notices', name)).equals(fs.readFileSync(path.join(legal, name)))) {
        throw Error('A legal document in the DMG differs from the source: ' + name);
      }
    }
    return { dmg, version, electron: runtimeVersion, ...macSigning };
  } finally {
    if (mounted) hdiutil(['detach', mount]);
    fs.rmdirSync(mount);
  }
}

module.exports = { verifyMacRelease };
if (require.main === module) {
  verifyMacRelease(process.argv[2]).then(result => console.log(result)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
