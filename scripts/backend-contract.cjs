const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const { verifyPackageNotices } = require('./package-notices.cjs');
const pythonLicensesFile = 'python-licenses.zip';
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function backendFiles(root) {
  const python = process.env.PDF_BUILD_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  return JSON.parse(cp.execFileSync(python, [path.join(__dirname, '../python-backend/source_inventory.py'),
    '--inventory', path.resolve(root)], { encoding: 'utf8', timeout: 30000 }));
}

function contract(root) {
  const files = Object.fromEntries(backendFiles(root)
    .map(name => [name, sha256(fs.readFileSync(path.join(root, name)))]));
  files['scripts/release-upstream.json'] = sha256(fs.readFileSync(path.join(root, 'scripts/release-upstream.json')));
  return { protocol: 1, appVersion: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version,
    sourceSha256: sha256(JSON.stringify(files)) };
}

function verifyPythonLicenses(directory, manifest) {
  const file = path.join(directory, pythonLicensesFile);
  const notice = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!notice?.isFile() || !notice.size || sha256(fs.readFileSync(file)) !== manifest.pythonLicensesSha256) {
    throw Error('Packaged Python licenses do not match this build.');
  }
}

function preparePackageBackend(root, platform, arch, expected = contract(root)) {
  const directory = path.join(root, 'python-backend', 'dist');
  if (!fs.existsSync(path.join(directory, 'backend-manifest.json'))) throw Error('Backend build manifest is missing. Run npm run build:backend or the controlled package/make entry.');
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'backend-manifest.json'), 'utf8'));
  const executable = platform === 'win32' ? 'python_backend.exe' : 'python_backend';
  if (JSON.stringify(manifest.contract) !== JSON.stringify(expected) || manifest.platform !== platform ||
      manifest.arch !== arch || manifest.executable !== executable) {
    throw Error('Backend build is stale or targets a different platform. Run the controlled build entry.');
  }
  const destination = path.join(root, '.project-state', 'app-build-input', 'dist');
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });
  for (const file of [executable, pythonLicensesFile]) {
    fs.copyFileSync(path.join(directory, file), path.join(destination, file));
  }
  fs.writeFileSync(path.join(destination, 'backend-manifest.json'), JSON.stringify(runtimeManifest(manifest), null, 2));
}
// Build inputs can contain machine paths; shipped resources use this fixed schema.
function runtimeManifest(manifest) {
  return { contract: manifest.contract, platform: manifest.platform, arch: manifest.arch,
    executable: manifest.executable, executableSha256: manifest.executableSha256, pythonLicensesSha256: manifest.pythonLicensesSha256,
    ...(manifest.appLocalVcRuntime === true ? { appLocalVcRuntime: true } : {}) };
}
function packagedAppName(pkg, platform, flavor) {
  if (flavor !== 'e2e') return pkg.branding.name;
  return pkg.branding.name + ' E2E';
}

function macBundleNames(branding, localization, flavor) {
  const language = path.basename(localization, '.lproj');
  const menuName = flavor === 'e2e' ? `${branding.nameZh}（测试版）` : branding.nameZh;
  const englishName = flavor === 'e2e' ? `${branding.name} (Test)` : branding.name;
  const displayName = /^zh(?:[-_]|$)/i.test(language) ? menuName : englishName;
  return `"CFBundleName" = ${JSON.stringify(menuName)};\n"CFBundleDisplayName" = ${JSON.stringify(displayName)};\n`;
}

async function verifyPackage(root, output, platform, arch, flavor, expectedBackend = contract(root)) {
  const expected = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const appName = packagedAppName(expected, platform, flavor);
  const base = platform === 'darwin' ? path.join(output, `${appName}.app`) : output;
  const resources = platform === 'darwin' ? path.join(base, 'Contents', 'Resources') : path.join(base, 'resources');
  const asar = require('@electron/asar');
  const archive = path.join(resources, 'app.asar');
  const pkg = JSON.parse(asar.extractFile(archive, 'package.json').toString());
  if (pkg.name !== expected.name || pkg.productName !== expected.productName ||
      pkg.branding?.name !== expected.branding.name || pkg.branding?.nameZh !== expected.branding.nameZh ||
      pkg.installIdentity?.macBundleId !== expected.installIdentity.macBundleId ||
      pkg.installIdentity?.squirrelName !== expected.installIdentity.squirrelName) {
    throw Error('Packaged application name or installation identity does not match the source.');
  }
  if (pkg.license !== expected.license) throw Error('Packaged project license metadata does not match the source.');
  const manifest = JSON.parse(fs.readFileSync(path.join(resources, 'dist', 'backend-manifest.json'), 'utf8'));
  if (JSON.stringify(manifest) !== JSON.stringify(runtimeManifest(manifest))) {
    throw Error('Packaged backend manifest contains build-only information.');
  }
  if (JSON.stringify(manifest.contract) !== JSON.stringify(expectedBackend) || manifest.platform !== platform ||
      manifest.arch !== arch || manifest.executable !== (platform === 'win32' ? 'python_backend.exe' : 'python_backend')) {
    throw Error('Packaged backend is stale or targets another platform.');
  }
  if (pkg.version !== manifest.contract.appVersion ||
      sha256(fs.readFileSync(path.join(resources, 'dist', manifest.executable))) !== manifest.executableSha256) {
    throw Error('Packaged application and backend identities do not match.');
  }
  if (process.env.PDF_BACKEND_SHA256 && manifest.executableSha256 !== process.env.PDF_BACKEND_SHA256) {
    throw Error('Packaged backend differs from the executable frozen for this build.');
  }
  console.log(`${flavor} backend SHA-256: ${manifest.executableSha256}`);
  verifyPythonLicenses(path.join(resources, 'dist'), manifest);
  const files = asar.listPackage(archive).map(file => file.split(path.sep).join('/'));
  if (pkg.main !== '.webpack/main/index.cjs') throw Error('Packaged Main entry does not match the locked Forge format.');
  // ASAR lookup uses native separators; package.json keeps a portable Main path.
  const main = asar.extractFile(archive, path.normalize(pkg.main));
  if (main.includes(Buffer.from('__pdfE2E')) !== (flavor === 'e2e') ||
      main.includes(Buffer.from('use-mock-keychain')) !== (flavor === 'e2e') ||
      !main.includes(Buffer.from(manifest.contract.sourceSha256))) {
    throw Error('Packaged Main does not match the declared production/test build identity.');
  }
  for (const suffix of ['/.webpack/main/index.cjs', '/.webpack/renderer/main_window/index.html',
    '/.webpack/renderer/main_window/preload.cjs', '/.webpack/renderer/main_window/pdf-assets/pdf.worker.mjs',
    '/.webpack/renderer/main_window/pdf-assets/wasm/openjpeg.wasm']) {
    if (!files.includes(suffix)) throw Error(`Required packaged resource is missing: ${suffix}`);
  }
  for (const directory of ['/pdf-assets/cmaps/', '/pdf-assets/standard_fonts/', '/pdf-assets/iccs/']) {
    if (!files.some(file => file.includes(directory))) throw Error(`Required PDF resource directory is missing: ${directory}`);
  }
  verifyPackageNotices(root, resources, platform);
  if (platform === 'win32' && !manifest.appLocalVcRuntime) throw Error('The Windows package is missing its app-local VC++ runtime.');
  let macSigning;
  if (platform === 'darwin') {
    const plist = path.join(base, 'Contents', 'Info.plist');
    const bundleId = flavor === 'e2e' ? `${expected.installIdentity.macBundleId}-e2e` : expected.installIdentity.macBundleId;
    const readBundleString = key => {
      const result = cp.spawnSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist],
        { encoding: 'utf8', timeout: 10000 });
      if (result.error || result.status !== 0) throw Error(`Cannot read packaged Mac ${key}.`);
      return result.stdout.trim();
    };
    for (const [key, value] of [['CFBundleIdentifier', bundleId], ['CFBundleExecutable', appName],
      ['CFBundleName', appName], ['CFBundleDisplayName', appName], ['LSMinimumSystemVersion', '14.0']]) {
      if (readBundleString(key) !== value) throw Error(`Packaged Mac ${key} does not match the expected identity.`);
    }
    const localizations = fs.readdirSync(resources).filter(name => name.endsWith('.lproj'));
    const required = ['Base.lproj', 'en.lproj', 'zh-Hans.lproj', 'zh-Hant.lproj'];
    if (required.some(name => !localizations.includes(name)) || localizations.some(name =>
      fs.readFileSync(path.join(resources, name, 'InfoPlist.strings'), 'utf8') !== macBundleNames(expected.branding, name, flavor))) {
      throw Error('Packaged Mac display names do not match the source.');
    }
    if (readBundleString('LSApplicationCategoryType') !== 'public.app-category.productivity') {
      throw Error('Packaged Mac application category does not match the product.');
    }
    const plistRead = cp.spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8', timeout: 10000 });
    if (plistRead.error || plistRead.status !== 0) throw Error('Cannot inspect Mac device usage declarations.');
    const properties = JSON.parse(plistRead.stdout);
    if (['NSAudioCaptureUsageDescription', 'NSBluetoothAlwaysUsageDescription', 'NSBluetoothPeripheralUsageDescription',
      'NSCameraUsageDescription', 'NSMicrophoneUsageDescription'].some(key => key in properties)) {
      throw Error('Packaged Mac application carries unused device usage declarations.');
    }
    const iconFile = readBundleString('CFBundleIconFile');
    if (!iconFile || path.basename(iconFile) !== iconFile || !fs.existsSync(path.join(resources, iconFile))) {
      throw Error('The packaged Mac icon is missing.');
    }
    const verifySignature = (target, deep, label) => {
      const result = cp.spawnSync('/usr/bin/codesign', ['--verify', ...(deep ? ['--deep'] : []), '--strict', target],
        { encoding: 'utf8', timeout: 30000 });
      if (result.error || result.status !== 0) throw Error(`Mac ${label} signature verification failed; rebuild the final application before testing or making installers.`);
    };
    verifySignature(base, true, 'application');
    verifySignature(path.join(resources, 'dist', manifest.executable), false, 'backend');
    const details = cp.spawnSync('/usr/bin/codesign', ['--display', '--verbose=4', base], { encoding: 'utf8', timeout: 10000 });
    if (details.error || details.status !== 0) throw Error('Cannot inspect the verified Mac signature.');
    macSigning = { appVerified: true, backendVerified: true, adHoc: /^Signature=adhoc$/m.test(details.stderr) };
  }
  const { getCurrentFuseWire, FuseV1Options, FuseState } = await import('@electron/fuses');
  const binary = platform === 'darwin' ? path.join(base, 'Contents', 'MacOS', appName)
    : path.join(base, appName + '.exe');
  const fuses = await getCurrentFuseWire(binary);
  if (fuses[FuseV1Options.EnableNodeCliInspectArguments] !== (flavor === 'e2e' ? FuseState.ENABLE : FuseState.DISABLE) ||
      fuses[FuseV1Options.RunAsNode] !== FuseState.DISABLE || fuses[FuseV1Options.EnableNodeOptionsEnvironmentVariable] !== FuseState.DISABLE ||
      fuses[FuseV1Options.EnableEmbeddedAsarIntegrityValidation] !== FuseState.ENABLE || fuses[FuseV1Options.OnlyLoadAppFromAsar] !== FuseState.ENABLE) throw Error('Packaged Electron fuses do not match the declared build flavor.');
  return { binary, version: pkg.version, ...(macSigning ? { macSigning } : {}) };
}
module.exports = { contract, preparePackageBackend, verifyPackage, packagedAppName, macBundleNames };
