import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import pkg from '../../../package.json';
import { createRequire } from 'node:module';

const localRequire = createRequire(path.join(process.cwd(), 'package.json'));
const build = localRequire('./scripts/backend-contract.cjs') as {
  contract(root: string): Record<string, unknown>;
  preparePackageBackend(root: string, platform: string, arch: string): void;
  verifyPackage(root: string, output: string, platform: string, arch: string, flavor: string): Promise<unknown>;
};
const notices = localRequire('./scripts/package-notices.cjs') as {
  stagePackageNotices(root: string, staging: string, platform: string): void;
  verifyPackageNotices(root: string, resources: string, platform: string): void;
};
const asar = localRequire('@electron/asar') as {
  createPackage(source: string, destination: string): Promise<void>;
};
const owned: string[] = [];
afterEach(() => { for (const directory of owned.splice(0)) fs.rmSync(directory, { recursive: true, force: true }); });

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'packaged-resources-'));
  owned.push(root);
  const dist = path.join(root, 'python-backend', 'dist');
  fs.mkdirSync(dist, { recursive: true });
  const packageJson = { name: pkg.name, productName: pkg.productName, branding: pkg.branding,
    installIdentity: pkg.installIdentity, license: pkg.license, version: '1.0.0' };
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(packageJson));
  fs.writeFileSync(path.join(root, 'python-backend', 'main.py'), 'synthetic backend source');
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.writeFileSync(path.join(root, 'scripts', 'release-upstream.json'), '{"mupdfVersion":"1.28.0"}');
  const binary = Buffer.from('synthetic backend executable');
  const pythonLicenses = Buffer.from('synthetic Python license archive');
  fs.writeFileSync(path.join(dist, 'python_backend.exe'), binary);
  fs.writeFileSync(path.join(dist, 'python-licenses.zip'), pythonLicenses);
  const manifest = { contract: build.contract(root), platform: 'win32', arch: 'x64',
    executable: 'python_backend.exe', executableSha256: crypto.createHash('sha256').update(binary).digest('hex'),
    pythonLicensesSha256: crypto.createHash('sha256').update(pythonLicenses).digest('hex'),
    ocrSha256: { [path.join(root, 'private-build-input', 'recognition.onnx')]: 'synthetic hash' },
    internalNote: 'SYNTHETIC_PRIVATE_BUILD_NOTE' };
  const raw = JSON.stringify(manifest);
  fs.writeFileSync(path.join(dist, 'backend-manifest.json'), raw);
  return { root, dist, manifest, raw, binary, pythonLicenses, packageJson };
}

describe('shipped dependency notices', () => {
  it.each(['darwin', 'win32'])('copies the actual runtime notices before packaging on %s', platform => {
    const { root } = fixture();
    const staging = path.join(root, 'extracted-runtime');
    const resources = platform === 'darwin' ? path.join(staging, 'Electron.app', 'Contents', 'Resources')
      : path.join(staging, 'resources');
    fs.mkdirSync(resources, { recursive: true });
    fs.writeFileSync(path.join(root, 'LICENSE'), 'synthetic project license');
    const files = [
      ['electron', 'LICENSE'], ['electron', 'LICENSES.chromium.html'], ['pdfjs-dist', 'LICENSE'],
      ['@fontsource/dm-sans', 'LICENSE'], ['@fontsource/ibm-plex-sans', 'LICENSE'],
      ['react', 'LICENSE'], ['react-dom', 'LICENSE'],
      ['scheduler', 'LICENSE'], ['css-loader', 'LICENSE'], ['style-loader', 'LICENSE'],
    ];
    for (const [component, file, modulePath = component] of files) {
      const source = component === 'electron' ? path.join(staging, file)
        : path.join(root, 'node_modules', modulePath, file);
      fs.mkdirSync(path.dirname(source), { recursive: true });
      fs.writeFileSync(source, modulePath + '/' + file);
    }
    fs.writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({
      packages: { 'node_modules/remark-gfm': { version: '4.0.1' },
        'node_modules/@napi-rs/canvas-android-arm64': { version: '1.0.0', optional: true } },
    }));
    fs.mkdirSync(path.join(root, 'node_modules/remark-gfm'));
    fs.writeFileSync(path.join(root, 'node_modules/remark-gfm/license'), 'synthetic Markdown notice');

    const noticeSource = 'scripts/windows-installer/wix/notices';
    const installerNotices = path.join(root, noticeSource);
    fs.cpSync(noticeSource, installerNotices, { recursive: true });
    notices.stagePackageNotices(root, staging, platform);
    expect(fs.readFileSync(path.join(resources, 'third-party-licenses/NPM-LICENSES.txt'), 'utf8'))
      .toContain('synthetic Markdown notice');
    for (const [component, file, modulePath = component] of files) {
      const published = path.join(resources, 'third-party-licenses', component, file);
      expect(fs.readFileSync(published, 'utf8')).toBe(modulePath + '/' + file);
    }
    const originalNotice = path.join(installerNotices, 'NOTICE.txt');
    const publishedNotice = path.join(resources, 'third-party-licenses/windows-installer/NOTICE.txt');
    if (platform === 'win32') {
      expect(fs.readFileSync(publishedNotice)).toEqual(fs.readFileSync(originalNotice));
      fs.writeFileSync(publishedNotice, 'changed installer notice');
      expect(() => notices.verifyPackageNotices(root, resources, platform)).toThrow(/Changed Windows installer notice/);
      fs.copyFileSync(originalNotice, publishedNotice);
    } else {
      expect(fs.existsSync(publishedNotice)).toBe(false);
    }
    const license = path.join(resources, 'LICENSE');
    expect(fs.readFileSync(license, 'utf8')).toBe('synthetic project license');
    fs.writeFileSync(license, 'different license');
    expect(() => notices.verifyPackageNotices(root, resources, platform)).toThrow(/packaged project license/);
    fs.copyFileSync(path.join(root, 'LICENSE'), license);
    fs.unlinkSync(path.join(resources, 'third-party-licenses/electron/LICENSES.chromium.html'));
    expect(() => notices.verifyPackageNotices(root, resources, platform)).toThrow(/Missing or empty packaged license/);
    fs.copyFileSync(path.join(staging, 'LICENSES.chromium.html'), path.join(resources, 'third-party-licenses/electron/LICENSES.chromium.html'));
    fs.writeFileSync(path.join(resources, 'third-party-licenses/react/LICENSE'), 'different React license');
    expect(() => notices.verifyPackageNotices(root, resources, platform)).toThrow(/Changed packaged license: react/);
  });
});

async function packagedFixture(f: ReturnType<typeof fixture>, overrides = {}) {
  const input = path.join(f.root, 'asar-input');
  const output = path.join(f.root, 'package');
  const resources = path.join(output, 'resources');
  fs.mkdirSync(input);
  fs.mkdirSync(resources, { recursive: true });
  fs.writeFileSync(path.join(input, 'package.json'), JSON.stringify({ ...f.packageJson, ...overrides }));
  await asar.createPackage(input, path.join(resources, 'app.asar'));
  build.preparePackageBackend(f.root, 'win32', 'x64');
  const dist = path.join(resources, 'dist');
  fs.cpSync(path.join(f.root, '.project-state', 'app-build-input', 'dist'), dist, { recursive: true });
  return { output, dist };
}

describe('shipped backend resource boundary', () => {
  it.each([false, true])('ships the verified executable and selected runtime mode (local VC++: %s)', localRuntime => {
    const f = fixture();
    const input = localRuntime ? JSON.stringify({ ...f.manifest, appLocalVcRuntime: true }) : f.raw;
    const manifestFile = path.join(f.dist, 'backend-manifest.json');
    fs.writeFileSync(manifestFile, input);
    build.preparePackageBackend(f.root, 'win32', 'x64');
    const staged = path.join(f.root, '.project-state', 'app-build-input', 'dist');
    const raw = fs.readFileSync(path.join(staged, 'backend-manifest.json'), 'utf8');
    expect(raw).not.toContain(f.root);
    expect(raw).not.toContain('SYNTHETIC_PRIVATE_BUILD_NOTE');
    expect(raw).not.toContain('ocrSha256');
    expect(JSON.parse(raw).appLocalVcRuntime).toBe(localRuntime ? true : undefined);
    expect(fs.readFileSync(path.join(staged, 'python_backend.exe'))).toEqual(f.binary);
    expect(fs.readFileSync(path.join(staged, 'python-licenses.zip'))).toEqual(f.pythonLicenses);
    expect(fs.readFileSync(manifestFile, 'utf8')).toBe(input);
  });

  it.each([
    ['python_backend.exe', /identities do not match/],
    ['python-licenses.zip', /Python licenses do not match/],
  ] as const)('rejects a changed %s in the final package', async (file, expected) => {
    const f = fixture();
    const { output, dist } = await packagedFixture(f);
    fs.writeFileSync(path.join(dist, file), 'changed file');
    await expect(build.verifyPackage(f.root, output, 'win32', 'x64', 'normal')).rejects.toThrow(expected);
  });

  it('refuses the previous backend after the corresponding engine source changes', () => {
    const f = fixture();
    fs.writeFileSync(path.join(f.root, 'scripts', 'release-upstream.json'), '{"mupdfVersion":"1.28.2"}');
    expect(() => build.preparePackageBackend(f.root, 'win32', 'x64')).toThrow(/stale/);
  });

  it('ignores hidden archive metadata next to backend sources', () => {
    const f = fixture();
    fs.writeFileSync(path.join(f.root, 'python-backend', '._main.py'), 'archive metadata');
    expect(build.contract(f.root)).toEqual(f.manifest.contract);
  });

  it.each([
    ['runtime name', { productName: 'Redactera' }],
    ['brand metadata', { branding: undefined }],
    ['installer ID', { installIdentity: { ...pkg.installIdentity, squirrelName: 'redactera' } }],
    ['project license', { license: 'MIT' }],
  ])('rejects a real ASAR with mismatched %s', async (_label, overrides) => {
    const f = fixture();
    const { output } = await packagedFixture(f, overrides);
    await expect(build.verifyPackage(f.root, output, 'win32', 'x64', 'normal'))
      .rejects.toThrow(/name or installation identity|project license metadata/);
  });

  it('rejects private build metadata in the final package', async () => {
    const f = fixture();
    const { output, dist } = await packagedFixture(f);
    fs.writeFileSync(path.join(dist, 'backend-manifest.json'), f.raw);
    await expect(build.verifyPackage(f.root, output, 'win32', 'x64', 'normal'))
      .rejects.toThrow(/build-only information/);
  });
});
