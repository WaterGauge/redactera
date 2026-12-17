const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { branding, installIdentity, version: packageVersion } = require('../../../package.json');
const { msiVersionForRelease } = require('./version.cjs');
const { withToolchain } = require('./prepare.cjs');
const project = path.resolve(__dirname, '../../..');
const output = path.join(project, 'out', 'make', 'wix', 'x64');
const appDirectory = path.join(project, 'out', `${branding.name}-win32-x64`);

function buildNativeInstallerResources(staging, source, icon) {
  const programFiles = process.env['ProgramFiles(x86)'];
  const vswhere = path.join(programFiles, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  const compiler = execFileSync(vswhere, [
    '-all', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    '-find', 'VC\\Tools\\MSVC\\14.44.*\\bin\\Hostx64\\x64\\cl.exe',
  ], { encoding: 'utf8' }).trim().split(/\r?\n/)[0];
  if (!compiler) throw new Error('The Windows location check requires the existing MSVC v143 14.44 tools.');
  const binaries = path.dirname(compiler);
  const vc = path.resolve(binaries, '../../..');
  const sdk = path.join(programFiles, 'Windows Kits', '10');
  const sdkVersion = '10.0.26100.0';
  const include = [path.join(vc, 'include'), ...['shared', 'um', 'ucrt', 'winrt'].map(name => path.join(sdk, 'Include', sdkVersion, name))];
  const lib = [path.join(vc, 'lib', 'x64'), ...['um', 'ucrt'].map(name => path.join(sdk, 'Lib', sdkVersion, name, 'x64'))];
  const env = { ...process.env, PATH: binaries + ';' + process.env.PATH, INCLUDE: include.join(';'), LIB: lib.join(';') };
  const compile = ['/nologo', '/std:c++17', '/O2', '/MT', '/EHsc', '/DUNICODE', '/D_UNICODE'];
  execFileSync(compiler, [
    ...compile, '/LD',
    path.join(source, 'InstallLocation.cpp'), path.join(source, 'DesktopShortcut.cpp'),
    '/link', '/OUT:' + path.join(staging, 'Redactera.InstallLocation.dll'), 'msi.lib', 'advapi32.lib',
    'ole32.lib', 'propsys.lib', 'uuid.lib',
  ], { cwd: staging, stdio: 'inherit', env });
  execFileSync(compiler, [
    ...compile, '/utf-8', path.join(__dirname, 'UpdateLauncher.cpp'), path.join(source, 'InstallLocation.cpp'),
    '/link', '/SUBSYSTEM:WINDOWS', '/OUT:' + path.join(staging, 'Redactera.UpdateLauncher.exe'),
    'msi.lib', 'advapi32.lib', 'ole32.lib', 'shell32.lib', 'user32.lib', 'uuid.lib',
  ], { cwd: staging, stdio: 'inherit', env });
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
    '/resource:' + path.join(source, 'Wizard.xaml') + ',Redactera.Wizard',
    '/resource:' + path.join(project, 'assets/redactera-windows.png') + ',Redactera.Brand',
    '/resource:' + path.join(project, 'LICENSE') + ',Redactera.License',
    '/resource:' + path.join(__dirname, 'notices/NOTICE.txt') + ',Redactera.Notices',
    '/resource:' + notices + ',Redactera.NoticeArchive',
    ...legalResources,
    '/reference:' + api,
    '/reference:' + path.join(framework, 'System.Xaml.dll'),
    '/reference:' + path.join(framework, 'System.Windows.Forms.dll'),
    ...['WindowsBase.dll', 'PresentationCore.dll', 'PresentationFramework.dll']
      .map(file => '/reference:' + path.join(framework, 'WPF', file)),
    path.join(source, 'Bootstrapper.cs'),
  ], { stdio: 'inherit' });
  fs.copyFileSync(path.join(source, 'Bootstrapper.exe.config'), path.join(staging, 'Redactera.Bootstrapper.exe.config'));
}

async function buildInstaller(toolchain, apiPackage) {
  const resources = path.join(appDirectory, 'resources');
  const version = packageVersion;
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
    '-d', `AppUserModelId=com.squirrel.${installIdentity.squirrelName}.${branding.name}`,
    '-d', `MsiProductCode=${productCode}`, '-b', `App=${appDirectory}`, ...args,
  ]);

  try {
    await buildManagedBootstrapper(apiPackage, staging, resources);
    const bootstrapper = ['-b', `ManagedBA=${staging}`];
    const msi = path.join(staging, 'Redactera.msi');
    const bundle = path.join(staging, setup);
    buildWix(['-d', `MsiVersion=${msiVersion}`,
      ...bootstrapper, '-o', msi, path.join(__dirname, 'Package.wxs')]);
    buildWix(['-ext', path.join(toolchain, 'util', 'WixToolset.Util.wixext.dll'),
      '-b', staging, '-d', `SquirrelName=${installIdentity.squirrelName}`,
      ...bootstrapper, '-o', bundle, path.join(__dirname, 'Bundle.wxs')]);
    const attached = path.join(staging, 'attached');
    runWix(['burn', 'extract'], [bundle, '-o', attached]);
    const attachedFiles = fs.readdirSync(attached, { withFileTypes: true });
    if (attachedFiles.length !== 1 || !attachedFiles[0].isFile() ||
        fs.statSync(path.join(attached, attachedFiles[0].name)).size !== fs.statSync(msi).size) {
      throw new Error('The Setup must contain only the application MSI.');
    }
    const destination = path.join(output, setup);
    fs.renameSync(bundle, destination);
    return destination;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function buildRelease() {
  return withToolchain(project, buildInstaller);
}

module.exports = { buildRelease };
