const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { verifyPackage } = require('../../backend-contract.cjs');
const { readPackageEvidence, sealWindowsPayload, verifyWindowsPayload, windowsPayloadPath } = require('../../application-payload.cjs');
const { branding, installIdentity, productName, version: packageVersion } = require('../../../package.json');
const { msiVersionForRelease } = require('./version.cjs');
const { vcRedist: lockedRedist } = require('./toolchain.json');
const { withToolchain } = require('./prepare.cjs');
const project = path.resolve(__dirname, '../../..');
const output = path.join(project, 'out', 'make', 'wix', 'x64');
const defaultApp = windowsPayloadPath(project);
const evidenceDirectory = path.join(project, '.project-state', 'windows-installer', 'evidence');
const hashFile = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function buildNativeInstallerResources(staging, source, icon) {
  const programFiles = process.env['ProgramFiles(x86)'];
  const vswhere = path.join(programFiles, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  const installation = execFileSync(vswhere, [
    '-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    '-property', 'installationPath',
  ], { encoding: 'utf8' }).trim();
  const tools = path.join(installation, 'VC', 'Tools', 'MSVC');
  const version = fs.readdirSync(tools).filter(name => /^14\.44\.\d+$/.test(name)).sort().at(-1);
  if (!version) throw new Error('The Windows location check requires the existing MSVC v143 14.44 tools.');
  const vc = path.join(tools, version);
  const sdk = path.join(programFiles, 'Windows Kits', '10');
  const sdkVersion = '10.0.26100.0';
  const binaries = path.join(vc, 'bin', 'Hostx64', 'x64');
  const include = [path.join(vc, 'include'), ...['shared', 'um', 'ucrt', 'winrt'].map(name => path.join(sdk, 'Include', sdkVersion, name))];
  const lib = [path.join(vc, 'lib', 'x64'), ...['um', 'ucrt'].map(name => path.join(sdk, 'Lib', sdkVersion, name, 'x64'))];
  execFileSync(path.join(binaries, 'cl.exe'), [
    '/nologo', '/std:c++17', '/O2', '/MT', '/EHsc', '/DUNICODE', '/D_UNICODE', '/LD',
    path.join(source, 'InstallLocation.cpp'), path.join(source, 'DesktopShortcut.cpp'),
    '/link', '/OUT:' + path.join(staging, 'Redactera.InstallLocation.dll'), 'msi.lib', 'advapi32.lib',
    'ole32.lib', 'propsys.lib', 'uuid.lib',
  ], { cwd: staging, stdio: 'inherit', env: { ...process.env, PATH: binaries + ';' + process.env.PATH,
    INCLUDE: include.join(';'), LIB: lib.join(';') } });
  // Advertised MSI shortcuts require their own small PE with the target extension.
  fs.copyFileSync(icon, path.join(staging, 'shortcut.ico'));
  fs.writeFileSync(path.join(staging, 'shortcut.rc'), '1 ICON "shortcut.ico"\r\n');
  execFileSync(path.join(sdk, 'bin', sdkVersion, 'x64', 'rc.exe'),
    ['/nologo', '/fo', 'shortcut.res', 'shortcut.rc'], { cwd: staging, stdio: 'inherit' });
  execFileSync(path.join(binaries, 'link.exe'),
    ['/NOLOGO', '/DLL', '/NOENTRY', '/MACHINE:X64', '/OUT:RedacteraShortcut.exe', 'shortcut.res'],
    { cwd: staging, stdio: 'inherit' });
}

async function buildManagedBootstrapper(apiPackage, staging, resources) {
  const { renderLegalDocument } = await import('./legal-document.mjs');
  const system = process.env.SystemRoot || 'C:\\Windows';
  const tar = path.join(system, 'System32', 'tar.exe');
  const framework = path.join(system, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const source = path.join(__dirname, 'wpf');
  buildNativeInstallerResources(staging, source, path.join(resources, 'icon.ico'));
  const api = path.join(staging, 'WixToolset.BootstrapperApplicationApi.dll');
  const notices = path.join(staging, 'third-party-licenses.zip');
  execFileSync(tar, ['-a', '-cf', notices, '-C', resources, 'third-party-licenses',
    '-C', path.join(resources, 'dist'), 'python-licenses.zip']);
  const legal = path.join(project, 'docs', 'legal');
  const legalResources = ['zh-CN', 'en'].flatMap(locale =>
    Object.entries({ Terms: 'TERMS_OF_USE', Privacy: 'PRIVACY' }).map(([resource, document]) => {
      const name = `${resource}.${locale}`;
      const xaml = path.join(staging, `${name}.xaml`);
      const markdown = fs.readFileSync(path.join(legal, `${document}.${locale}.md`), 'utf8');
      fs.writeFileSync(xaml, renderLegalDocument(markdown));
      return `/resource:${xaml},Redactera.${name}`;
    }));
  fs.writeFileSync(api, execFileSync(tar, ['-xOf', apiPackage, 'lib/net462/WixToolset.BootstrapperApplicationApi.dll']));
  fs.writeFileSync(path.join(staging, 'mbanative.dll'),
    execFileSync(tar, ['-xOf', apiPackage, 'runtimes/win-x64/native/mbanative.dll']));
  execFileSync(path.join(framework, 'csc.exe'), [
    '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001',
    '/out:' + path.join(staging, 'Redactera.Bootstrapper.exe'),
    '/win32manifest:' + path.join(source, 'Bootstrapper.manifest'),
    '/resource:' + path.join(source, 'legacy-releases.json') + ',Redactera.LegacyReleases',
    '/resource:' + path.join(source, 'Wizard.xaml') + ',Redactera.Wizard',
    '/resource:' + path.join(project, 'assets/redactera-windows.png') + ',Redactera.Brand',
    '/resource:' + path.join(project, 'LICENSE') + ',Redactera.License',
    '/resource:' + path.join(__dirname, 'notices/NOTICE.txt') + ',Redactera.Notices',
    '/resource:' + notices + ',Redactera.NoticeArchive',
    ...legalResources,
    '/reference:' + api,
    '/reference:' + path.join(framework, 'System.Xaml.dll'),
    '/reference:' + path.join(framework, 'System.Web.Extensions.dll'),
    '/reference:' + path.join(framework, 'System.Windows.Forms.dll'),
    ...['WindowsBase.dll', 'PresentationCore.dll', 'PresentationFramework.dll']
      .map(file => '/reference:' + path.join(framework, 'WPF', file)),
    path.join(source, 'Bootstrapper.cs'),
    path.join(source, 'LegacyMigration.cs'),
  ], { stdio: 'inherit' });
  fs.copyFileSync(path.join(source, 'Bootstrapper.exe.config'), path.join(staging, 'Redactera.Bootstrapper.exe.config'));
}

async function installerInputs(appDirectory, fromPackage) {
  // Forge already verified and recorded the just-built app. A separate make
  // checks the reusable app and its previously sealed payload independently.
  const evidence = fromPackage ? await verifyPackage(project, appDirectory, 'win32', 'x64', 'normal', false)
    : readPackageEvidence(appDirectory);
  const checkPayload = fromPackage ? verifyWindowsPayload : sealWindowsPayload;
  const resources = path.join(appDirectory, 'resources');
  const payload = checkPayload(project, appDirectory, evidence);
  const backend = JSON.parse(fs.readFileSync(path.join(resources, 'dist', 'backend-manifest.json'), 'utf8'));
  return { appBuild: evidence.appBuild, resources, appLocalVcRuntime: backend.appLocalVcRuntime === true,
    ...payload };
}

async function buildInstaller(toolchain, vcRedist, apiPackage, app) {
  const appDirectory = defaultApp;
  const { appBuild, resources, executableSha256, payloadSha256, appLocalVcRuntime } = app;
  const version = appBuild.contract.appVersion;
  const msiVersion = msiVersionForRelease(version);

  fs.mkdirSync(output, { recursive: true });
  const staging = fs.mkdtempSync(path.join(output, 'build-'));
  const setup = `Redactera-${version} Setup.exe`;
  const wix = path.join(toolchain, 'cli', 'wix.dll');
  const productCode = '{' + randomUUID().toUpperCase() + '}';
  const runWix = (command, args) => execFileSync(process.env.WIX_DOTNET || 'dotnet',
    [wix, ...command, '-acceptEula', 'wix7', ...args], { stdio: 'inherit' });
  const buildWix = args => runWix(['build'], [
    '-arch', 'x64', '-d', `AppVersion=${version}`,
    '-d', `MsiProductCode=${productCode}`, '-b', `App=${appDirectory}`, ...args,
  ]);

  try {
    await buildManagedBootstrapper(apiPackage, staging, resources);
    const bootstrapper = ['-b', `ManagedBA=${staging}`];
    const profile = [
      '-d', `AppProfile=${productName}`,
      '-d', `AppExeSha256=${executableSha256}`,
    ];
    const msi = path.join(staging, 'Redactera.msi');
    const bundle = path.join(staging, setup);
    buildWix(['-d', `MsiVersion=${msiVersion}`, '-d', `AppUserModelId=com.squirrel.${installIdentity.squirrelName}.${branding.name}`,
      ...bootstrapper, '-o', msi, path.join(__dirname, 'Package.wxs')]);
    buildWix(['-ext', path.join(toolchain, 'util', 'WixToolset.Util.wixext.dll'),
      '-b', staging, '-d', `AppLocalVcRuntime=${appLocalVcRuntime ? 1 : 0}`,
      ...(vcRedist ? ['-d', `VcRedist=${vcRedist}`] : []), '-d', `SquirrelName=${installIdentity.squirrelName}`,
      ...bootstrapper, ...profile, '-o', bundle, path.join(__dirname, 'Bundle.wxs')]);
    const attached = path.join(staging, 'attached');
    runWix(['burn', 'extract'], [bundle, '-o', attached]);
    const msiSha256 = hashFile(msi);
    const vcRedistSha256 = vcRedist ? lockedRedist.sha256 : null;
    const expected = vcRedist ? [msiSha256, vcRedistSha256].sort() : [msiSha256];
    const actual = fs.readdirSync(attached).map(name => hashFile(path.join(attached, name))).sort();
    if (actual.length !== expected.length || actual.some((digest, index) => digest !== expected[index])) {
      throw new Error('The Setup attachments do not match the verified installation chain.');
    }
    const installerSha256 = hashFile(bundle);
    fs.mkdirSync(evidenceDirectory, { recursive: true });
    fs.writeFileSync(path.join(evidenceDirectory, installerSha256 + '.json'),
      JSON.stringify({ installerSha256, version, msiVersion, productCode, msiSha256, vcRedistSha256,
        appBuildId: appBuild.buildId, applicationSourceSha256: appBuild.applicationSourceSha256,
        applicationPayloadSha256: payloadSha256 }, null, 2) + '\n');
    const destination = path.join(output, setup);
    fs.renameSync(bundle, destination);
    return destination;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

async function buildRelease(fromPackage) {
  const app = await installerInputs(defaultApp, fromPackage);
  return withToolchain(project, !app.appLocalVcRuntime, (tools, redist, api) => buildInstaller(tools, redist, api, app));
}

async function checkRelease(appDirectory, setup) {
  const { payloadSha256, appLocalVcRuntime } = await installerInputs(appDirectory, true);
  const installerSha256 = hashFile(setup);
  const receipt = JSON.parse(fs.readFileSync(path.join(evidenceDirectory, installerSha256 + '.json'), 'utf8'));
  if (receipt.installerSha256 !== installerSha256 || receipt.version !== packageVersion ||
      receipt.applicationPayloadSha256 !== payloadSha256 ||
      receipt.vcRedistSha256 !== (appLocalVcRuntime ? null : lockedRedist.sha256)) {
    throw new Error('The installer and application payload do not match their build receipt.');
  }
  console.log(installerSha256 + '  ' + setup);
}

async function main(args) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Use native Windows x64 to check this installer.');
  const [appDirectory = defaultApp, setup = path.join(output, `Redactera-${packageVersion} Setup.exe`)] = args;
  await checkRelease(appDirectory, setup);
}

module.exports = { buildRelease };
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
