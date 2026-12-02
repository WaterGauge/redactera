const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { assertReleaseVersion } = require('../../release-version.cjs');
const { verifyPackage } = require('../../backend-contract.cjs');
const { verifyWindowsPayload } = require('../../application-payload.cjs');
const { branding, installIdentity, productName, version: packageVersion } = require('../../../package.json');
const { msiVersionForRelease } = require('./version.cjs');
const { packages, vcRedist: lockedRedist } = require('./toolchain.json');
const { withToolchain } = require('./prepare.cjs');
const project = path.resolve(__dirname, '../../..');
const output = path.join(project, 'out', 'make', 'wix', 'x64');
const defaultApp = path.join(project, 'out', 'Redactera-win32-x64');
const evidenceDirectory = path.join(project, '.project-state', 'windows-installer', 'evidence');
const hashFile = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function buildLocationCheck(staging, source) {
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
  const include = [path.join(vc, 'include'), ...['shared', 'um', 'ucrt'].map(name => path.join(sdk, 'Include', sdkVersion, name))];
  const lib = [path.join(vc, 'lib', 'x64'), ...['um', 'ucrt'].map(name => path.join(sdk, 'Lib', sdkVersion, name, 'x64'))];
  execFileSync(path.join(binaries, 'cl.exe'), [
    '/nologo', '/std:c++17', '/O2', '/MT', '/EHsc', '/DUNICODE', '/D_UNICODE', '/LD', path.join(source, 'InstallLocation.cpp'),
    '/link', '/OUT:' + path.join(staging, 'Redactera.InstallLocation.dll'), 'msi.lib', 'advapi32.lib',
  ], { cwd: staging, stdio: 'inherit', env: { ...process.env, PATH: binaries + ';' + process.env.PATH,
    INCLUDE: include.join(';'), LIB: lib.join(';') } });
}

function buildManagedBootstrapper(apiPackage, staging, resources) {
  if (hashFile(apiPackage) !== packages.api.sha256) {
    throw new Error('Expected the official WixToolset.BootstrapperApplicationApi 7.0.1 package.');
  }
  const system = process.env.SystemRoot || 'C:\\Windows';
  const tar = path.join(system, 'System32', 'tar.exe');
  const framework = path.join(system, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const source = path.join(__dirname, 'wpf');
  buildLocationCheck(staging, source);
  const api = path.join(staging, 'WixToolset.BootstrapperApplicationApi.dll');
  const notices = path.join(staging, 'third-party-licenses.zip');
  execFileSync(tar, ['-a', '-cf', notices, '-C', resources, 'third-party-licenses',
    '-C', path.join(resources, 'dist'), 'python-licenses.zip']);
  const legal = path.join(project, 'docs', 'legal');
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
    ...['zh-CN', 'en'].flatMap(locale => [
      '/resource:' + path.join(legal, `TERMS_OF_USE.${locale}.md`) + ',Redactera.Terms.' + locale,
      '/resource:' + path.join(legal, `PRIVACY.${locale}.md`) + ',Redactera.Privacy.' + locale,
    ]),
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

async function verifyApp(appDirectory) {
  const evidence = await verifyPackage(project, appDirectory, 'win32', 'x64', 'normal', false);
  return verifyWindowsPayload(project, appDirectory, evidence);
}

async function buildInstaller(toolchain, vcRedist, appDirectory, apiPackage, sealed = false) {
  let sealedApp;
  if (sealed) {
    if (!apiPackage) throw new Error('The sealed installer requires the managed WiX bootstrapper API.');
    if (hashFile(vcRedist) !== lockedRedist.sha256) throw new Error('The VC++ redistributable does not match the locked input.');
    sealedApp = await verifyApp(appDirectory);
  }
  const resources = path.join(appDirectory, 'resources');
  const appBuild = JSON.parse(fs.readFileSync(path.join(resources, 'app-build.json'), 'utf8'));
  const backend = JSON.parse(fs.readFileSync(path.join(resources, 'dist', 'backend-manifest.json'), 'utf8'));
  if (appBuild.schema !== 2 || appBuild.flavor !== 'normal' || backend.platform !== 'win32' || backend.arch !== 'x64') {
    throw new Error('Package a normal Windows x64 app before building the installer.');
  }
  const version = assertReleaseVersion(appBuild.contract.appVersion);
  let msiVersion = version;
  if (apiPackage) msiVersion = msiVersionForRelease(version);
  else {
    const [major, minor, patch] = version.split('.').map(Number);
    if (version.includes('-') || major > 255 || minor > 255 || patch > 65535) {
      throw new Error('The WixStdBA compatibility build requires a three-part MSI version.');
    }
  }

  fs.mkdirSync(output, { recursive: true });
  const staging = fs.mkdtempSync(path.join(output, 'build-'));
  const setup = sealed ? `Redactera-${version} Setup.exe` :
    `Redactera-${version}-WiX-${apiPackage ? 'wpf-' : ''}dev-Setup.exe`;
  const wix = path.join(toolchain, 'cli', 'wix.dll');
  const productCode = '{' + randomUUID().toUpperCase() + '}';
  const runWix = (command, args) => execFileSync(process.env.WIX_DOTNET || 'dotnet',
    [wix, ...command, '-acceptEula', 'wix7', ...args], { stdio: 'inherit' });
  const buildWix = args => runWix(['build'], [
    '-arch', 'x64', '-d', `AppVersion=${version}`,
    '-d', `MsiProductCode=${productCode}`, '-b', `App=${appDirectory}`, ...args,
  ]);

  try {
    if (apiPackage) buildManagedBootstrapper(apiPackage, staging, resources);
    const bootstrapper = apiPackage ? ['-d', 'ManagedBootstrapper=1', '-b', `ManagedBA=${staging}`] : [];
    const profile = apiPackage ? [
      '-d', `AppProfile=${productName}`,
      '-d', `AppExeSha256=${hashFile(path.join(appDirectory, 'Redactera.exe'))}`,
    ] : [];
    const msi = path.join(staging, 'Redactera.msi');
    const bundle = path.join(staging, setup);
    buildWix(['-d', `MsiVersion=${msiVersion}`, '-d', `AppUserModelId=com.squirrel.${installIdentity.squirrelName}.${branding.name}`,
      ...bootstrapper, '-o', msi, path.join(__dirname, 'Package.wxs')]);
    buildWix(['-b', __dirname, '-ext', path.join(toolchain, 'ba', 'WixToolset.BootstrapperApplications.wixext.dll'),
      '-ext', path.join(toolchain, 'util', 'WixToolset.Util.wixext.dll'),
      '-b', staging, '-d', `VcRedist=${vcRedist}`, '-d', `SquirrelName=${installIdentity.squirrelName}`,
      ...bootstrapper, ...profile, '-o', bundle, path.join(__dirname, 'Bundle.wxs')]);
    if (sealedApp) {
      const attached = path.join(staging, 'attached');
      runWix(['burn', 'extract'], [bundle, '-o', attached]);
      const msiSha256 = hashFile(msi);
      const expected = [msiSha256, lockedRedist.sha256].sort();
      const actual = fs.readdirSync(attached).map(name => hashFile(path.join(attached, name))).sort();
      if (actual.length !== expected.length || actual.some((digest, index) => digest !== expected[index])) {
        throw new Error('The Setup does not contain the verified MSI and offline VC++ redistributable.');
      }
      const installerSha256 = hashFile(bundle);
      fs.mkdirSync(evidenceDirectory, { recursive: true });
      fs.writeFileSync(path.join(evidenceDirectory, installerSha256 + '.json'),
        JSON.stringify({ installerSha256, version, msiVersion, productCode, msiSha256, vcRedistSha256: lockedRedist.sha256,
          appBuildId: appBuild.buildId, applicationSourceSha256: appBuild.applicationSourceSha256,
          applicationPayloadSha256: sealedApp.payloadSha256 }, null, 2) + '\n');
    }
    const destination = path.join(output, setup);
    fs.renameSync(bundle, destination);
    return destination;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

async function buildRelease() {
  return withToolchain(project, (toolchain, redist, api) => buildInstaller(toolchain, redist, defaultApp, api, true));
}

async function checkRelease(appDirectory, setup) {
  const { payloadSha256 } = await verifyApp(appDirectory);
  const installerSha256 = hashFile(setup);
  const receipt = JSON.parse(fs.readFileSync(path.join(evidenceDirectory, installerSha256 + '.json'), 'utf8'));
  if (receipt.installerSha256 !== installerSha256 || receipt.version !== packageVersion ||
      receipt.applicationPayloadSha256 !== payloadSha256 || receipt.vcRedistSha256 !== lockedRedist.sha256) {
    throw new Error('The installer and application payload do not match their build receipt.');
  }
  console.log(installerSha256 + '  ' + setup);
}

async function main(args) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Use native Windows x64 to build or check this installer.');
  if (args[0] === '--check' && args.length <= 3) {
    await checkRelease(args[1] || defaultApp, args[2] || path.join(output, `Redactera-${packageVersion} Setup.exe`));
    return;
  }
  const sealed = args[0] === '--sealed';
  const [toolchain, vcRedist, appDirectory = defaultApp, apiPackage, ...extra] = args.slice(sealed ? 1 : 0);
  if (!toolchain || !vcRedist || extra.length) {
    throw new Error('On Windows x64, run npm run make:windows:wix -- [--sealed] <wix-toolchain> <vc_redist.x64.exe> [app-directory] [wix-ba-api.nupkg].');
  }
  const installer = await buildInstaller(path.resolve(toolchain), path.resolve(vcRedist), path.resolve(appDirectory),
    apiPackage && path.resolve(apiPackage), sealed);
  console.log(installer);
}

module.exports = { buildRelease };
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
