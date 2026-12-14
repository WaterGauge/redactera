import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TestSettings as SettingsModal } from './renderSettings';
import { registerIpcHandlers } from '../main/ipcHandlers';
import { refreshTrustedMetadata } from '../main/trustedUpdateMetadata';
import { DEFAULT_SETTINGS } from '../types/settings';

vi.mock('../main/trustedUpdateMetadata', () => ({ refreshTrustedMetadata: vi.fn() }));

const refresh = vi.mocked(refreshTrustedMetadata);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); refresh.mockReset(); });
type Handler = (...args: unknown[]) => unknown;

async function mount(configured = true, region = 'US') {
  const handlers = new Map<string, Handler>();
  const openExternal = vi.fn().mockResolvedValue(undefined);
  registerIpcHandlers({
    updateAuthority: 'desktop',
    getUpdateRegion: () => region,
    ipcMain: { handle: (name: string, fn: Handler) => handlers.set(name, fn) },
    app: { getVersion: () => '2.0.0' },
    shell: { openExternal },
    trustedUpdates: configured ? {
      platform: 'darwin', arch: 'arm64', systemVersion: '14.0',
      sources: [{ id: 'github' }, { id: 'tencent' }],
    } : undefined,
  } as unknown as Parameters<typeof registerIpcHandlers>[0]);
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      getSettings: vi.fn().mockResolvedValue(DEFAULT_SETTINGS),
      getVersionInfo: async () => handlers.get('updates:getVersionInfo')?.({}),
      getLegalState: async () => ({ acknowledged: true, languagePreference: 'system', systemLanguage: 'zh-Hans' }),
      checkForUpdates: async () => handlers.get('updates:check')?.({}),
      openReleasePage: async (download?: unknown) => handlers.get('updates:openReleasePage')?.({}, download),
    },
  });
  await act(async () => { render(<SettingsModal initialPage="update" onClose={vi.fn()} />); });
  return {
    openExternal,
    check: async () => { await act(async () => { fireEvent.click(screen.getByText('检查更新')); }); },
    click: async (button: HTMLElement) => { await act(async () => { fireEvent.click(button); }); },
  };
}

function signedTarget(version: string, minimumSystemVersion = '14.0'): [string, object] {
  return [`v${version}/Redactera-${version}-arm64.dmg`, {
    length: 10, hashes: { sha256: 'a'.repeat(64) },
    custom: { version, platform: 'darwin', arch: 'arm64', minimumSystemVersion, channel: 'stable' },
  }];
}

function verifiedCatalog(latestVersion: string, targets: [string, object][],
  metadataSources: ('github' | 'tencent')[] = ['github', 'tencent']) {
  return {
    targets: JSON.stringify({ signed: {
      targets: Object.fromEntries(targets),
      redactera: { latestVersion, releaseNotes: { '2.0.1': 'Compatible release', '2.1.0': 'Requires a newer system' } },
    } }),
    metadataSources,
  };
}

it('offers both official downloads when trusted configuration is unavailable', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const h = await mount(false);
  await h.check();
  expect(screen.getByText('暂无法确认更新。可以从官方页面下载。')).toBeInTheDocument();
  expect(screen.queryByText(/已是.*最新版本|发现新版本/)).not.toBeInTheDocument();
  expect(refresh).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  await h.click(screen.getByRole('button', { name: '手动下载更新（GitHub）' }));
  await h.click(screen.getByRole('button', { name: '手动下载更新（腾讯源）' }));
  expect(h.openExternal.mock.calls).toEqual([
    ['https://github.com/WaterGauge/redactera/releases'],
    ['https://cnb.cool/redactera/mirror/-/releases'],
  ]);
});

it('shows the selected compatible version and its shared signed release notes', async () => {
  refresh.mockResolvedValue(verifiedCatalog('2.1.0', [signedTarget('2.0.1'), signedTarget('2.1.0', '15.0')]));
  const h = await mount(true, 'CN');
  await h.check();
  expect(screen.getByText('发现新版本：v2.0.1')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '检查更新' })).toBeNull();
  expect(screen.getByText('Compatible release')).toBeInTheDocument();
  expect(screen.queryByText('Requires a newer system')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '下载更新' })).toBeInTheDocument();
  await h.click(screen.getByRole('button', { name: '手动下载更新（腾讯源）' }));
  expect(h.openExternal).toHaveBeenCalledExactlyOnceWith('https://cnb.cool/redactera/mirror/-/releases/tag/v2.0.1');
});

it('reports limited source availability without claiming it is fully up to date', async () => {
  refresh.mockResolvedValue(verifiedCatalog('2.0.0', [signedTarget('2.0.0')], ['tencent']));
  const h = await mount();
  await h.check();
  expect(screen.getByText(/GitHub.*暂不可用。可访问的来源暂未发现更新。/)).toBeInTheDocument();
  expect(screen.queryByText(/已是.*最新版本/)).not.toBeInTheDocument();
});

it('rejects a prerelease in the stable catalog and recovers on a valid retry', async () => {
  refresh.mockResolvedValueOnce(verifiedCatalog('2.1.0', [signedTarget('2.1.0-rc.1')]));
  const h = await mount();
  await h.check();
  expect(screen.getByText('暂无法确认更新。请重试或打开官方下载页面。')).toBeInTheDocument();
  expect(screen.queryByText(/已是.*最新版本|发现新版本/)).not.toBeInTheDocument();
  refresh.mockResolvedValueOnce(verifiedCatalog('2.0.0', [signedTarget('2.0.0')]));
  await h.check();
  expect(screen.getByText('已是当前系统可用的最新版本（v2.0.0）')).toBeInTheDocument();
});
