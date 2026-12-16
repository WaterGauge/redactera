// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canonicalize } from '@tufjs/canonical-json';
import { registerIpcHandlers } from '../../main/ipcHandlers';
import { retireInstalledDownloads } from '../../main/trustedUpdateDownload';

const hash = (data: string) => createHash('sha256').update(data).digest('hex');
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const key = { keytype: 'ed25519', scheme: 'ed25519', keyval: {
  public: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex'),
} };
const keyid = hash(canonicalize(key));
const roles = Object.fromEntries(['root', 'snapshot', 'targets', 'timestamp'].map(role => [role, { keyids: [keyid], threshold: 1 }]));
function signed(_type: string, version: number, fields: object) {
  const signed = { _type, version, spec_version: '1.0.31', expires: new Date(Date.now() + 3600000).toISOString(), ...fields };
  const sig = sign(null, Buffer.from(canonicalize(signed)), privateKey).toString('hex');
  return JSON.stringify({ signed, signatures: [{ keyid, sig }] });
}

const name = 'v2.3.0/Redactera-2.3.0-Setup.exe';
const bytes = 'fixture';
function publication(version: number, payload?: string) {
  const describe = (data: string) => ({ length: Buffer.byteLength(data), hashes: { sha256: hash(data) } });
  const targets = signed('targets', version, {
    redactera: { latestVersion: '2.3.0', releaseNotes: {
      '2.3.0': "## 2.3.0 更新日志 / What's New\n\n### 简体中文\n\n新版工作台。\n\n#### 变更\n\n- 布局调整\n\n### English\n\nNew workspace.\n\n#### Changed\n\n- Updated layout",
    } },
    targets: payload ? { [name]: { ...describe(payload), custom: {
      version: '2.3.0', channel: 'stable', platform: 'win32', arch: 'x64', minimumSystemVersion: '10.0.22000',
    } } } : {},
  });
  const snapshot = signed('snapshot', version, { meta: { 'targets.json': { version, ...describe(targets) } } });
  return new Map([
    ['/timestamp.json', signed('timestamp', version, { meta: { 'snapshot.json': { version, ...describe(snapshot) } } })],
    [`/${version}.snapshot.json`, snapshot], [`/${version}.targets.json`, targets], ['/' + name, bytes],
  ]);
}

const stateDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'redactera-update-'));
afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(stateDirectory, { recursive: true, force: true });
});

function updateHost(ignoredVersion?: string) {
  const old = publication(1, bytes);
  let available = old;
  vi.stubGlobal('fetch', async (url: URL | string) => {
    const data = available.get(new URL(url).pathname);
    return data ? new Response(data) : new Response(null, { status: 404 });
  });
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const pageUrl = 'file:///app/index.html';
  const owner = { mainFrame: { url: pageUrl }, isDestroyed: () => false, send: vi.fn() };
  const page = { sender: owner, senderFrame: owner.mainFrame };
  const prepareUpdateInstall = vi.fn().mockResolvedValue(vi.fn());
  const showMessageBox = vi.fn().mockResolvedValue({ response: 1 });
  const saveUpdateNotice = vi.fn().mockReturnValue(true);
  registerIpcHandlers({
    settingsManager: {
      readLegalStatus: () => ({ acknowledged: true }),
      readPreferences: () => ({ automatic_update_checks: true }),
      isUpdateIgnored: (version: string) => version === ignoredVersion,
      saveUpdateNotice,
    },
    ipcMain: { handle: (name: string, handler: () => void) => handlers.set(name, handler) },
    app: { getVersion: () => '2.2.0' }, pageUrl, updateAuthority: 'desktop',
    mainWindowProvider: () => ({ webContents: owner, isDestroyed: () => false }),
    trustedUpdates: { stateDirectory, bootstrapRoot: signed('root', 1, { consistent_snapshot: true, keys: { [keyid]: key }, roles }),
      platform: 'win32', arch: 'x64', systemVersion: '10.0.26100',
      sources: [{ id: 'github', metadataBaseUrl: 'https://example.invalid/', assetsBaseUrl: 'https://example.invalid/' }] },
    dialog: { showMessageBox }, prepareUpdateInstall, quitForUpdate: vi.fn(),
  } as unknown as Parameters<typeof registerIpcHandlers>[0]);
  const invoke = (name: string) => handlers.get('updates:' + name)?.(page, { active: true });
  return { invoke, prepareUpdateInstall, showMessageBox, publish: (files: typeof old) => { available = files; }, old, saveUpdateNotice };
}

async function downloadedUpdate() {
  const host = updateHost();
  await host.invoke('check');
  expect(await host.invoke('download')).toBe('downloaded');
  return host;
}

it('only ignores the offered signed version and leaves manual checks and downloads available', async () => {
  const first = updateHost('2.2.1');
  expect(await first.invoke('checkOnStartup')).toMatchObject({ latestVersion: '2.3.0', releaseNotes: '新版工作台。\n\n#### 变更\n\n- 布局调整' });
  expect(await first.invoke('ignore')).toBe(true);
  expect(first.saveUpdateNotice).toHaveBeenCalledWith('_ignored_update', '2.3.0');
  const next = updateHost('2.3.0');
  expect(await next.invoke('checkOnStartup')).toBeUndefined();
  expect(await next.invoke('check')).toMatchObject({ latestVersion: '2.3.0', releaseNotes: '新版工作台。\n\n#### 变更\n\n- 布局调整' });
  expect(await next.invoke('download')).toBe('downloaded');
});

it('confirms active work and binds the signed installer before shutdown', async () => {
  const { invoke, prepareUpdateInstall, showMessageBox } = await downloadedUpdate();
  expect(await invoke('install')).toBe('closing');
  expect(showMessageBox.mock.calls[0][1].detail).toContain('新生成的结果');
  expect(prepareUpdateInstall.mock.calls[0][0].sha256).toBe(hash(bytes));
});

it('rejects an old signed mirror after observing withdrawal, then rejects replacement bytes', async () => {
  const { invoke, prepareUpdateInstall, publish, old } = await downloadedUpdate();
  publish(publication(2));
  expect(await invoke('check')).toMatchObject({ targetStatus: 'no-safe-target' });
  publish(old);
  expect(await invoke('install')).toBe('failed');
  publish(publication(3, 'changed'));
  expect(await invoke('install')).toBe('check-again');
  expect(prepareUpdateInstall).not.toHaveBeenCalled();
});

it('retires only installed packages, preserving newer downloads, partial transfers and unrelated files', async () => {
  const dir = path.join(stateDirectory, 'downloads');
  fs.mkdirSync(dir, { recursive: true });
  const keep = ['Redactera-2.4.0-Setup.exe', 'notes.txt', '.download-active'];
  for (const file of [...keep, 'Redactera-2.2.0-Setup.exe', 'Redactera-2.3.0-arm64.dmg']) {
    fs.writeFileSync(path.join(dir, file), '');
  }
  await retireInstalledDownloads(stateDirectory, '2.3.0');
  expect(fs.readdirSync(dir).sort()).toEqual(keep.sort());
});
