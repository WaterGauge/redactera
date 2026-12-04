import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SettingsModal } from '../components/SettingsModal';
import { registerIpcHandlers } from '../main/ipcHandlers';
import { DEFAULT_SETTINGS } from '../types/settings';
import { TENCENT_LATEST_RELEASE_URL } from '../types/updates';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });
type Handler = (...args: unknown[]) => unknown;
async function mount(response?: unknown, mirrorResponse?: unknown, region = 'US') {
  const handlers = new Map<string, Handler>();
  const fetcher = vi.fn<typeof fetch>();
  const mirror = vi.fn<typeof fetch>().mockRejectedValue(new Error('mirror offline'));
  if (response instanceof Error) fetcher.mockRejectedValue(response);
  else fetcher.mockResolvedValue(response as Response);
  if (mirrorResponse) mirror.mockResolvedValue(mirrorResponse as Response);
  vi.stubGlobal('fetch', (url: string, options?: RequestInit) =>
    (url === TENCENT_LATEST_RELEASE_URL ? mirror : fetcher)(url, options));
  const openExternal = vi.fn().mockResolvedValue(undefined);
  registerIpcHandlers({
    updateAuthority: 'github-manual',
    getUpdateRegion: () => region,
    ipcMain: { handle: (name: string, fn: Handler) => { handlers.set(name, fn); } },
    app: { getVersion: () => '2.0.0' }, shell: { openExternal },
  } as unknown as Parameters<typeof registerIpcHandlers>[0]);
  const api = {
    getSettings: vi.fn().mockResolvedValue(DEFAULT_SETTINGS),
    getVersionInfo: vi.fn(async () => handlers.get('updates:getVersionInfo')?.({})),
    getLegalState: async () => ({ acknowledged: true, languagePreference: 'system', systemLanguage: 'zh-Hans' }),
    checkForUpdates: vi.fn(async () => handlers.get('updates:check')?.({})),
    openReleasePage: vi.fn(async (download?: unknown) => handlers.get('updates:openReleasePage')?.({}, download)),
  };
  Object.defineProperty(window, 'electronAPI', { configurable: true, writable: true, value: api });
  await act(async () => { render(<SettingsModal onClose={vi.fn()} />); });
  const check = async () => { await act(async () => { fireEvent.click(screen.getByText('检查更新')); }); };
  return { api, fetcher, mirror, openExternal, check };
}
const http = (body: unknown, status = 200) => ({ ok: status === 200, status, json: async () => body });
const githubRelease = (version: string) => ({
  tag_name: `v${version}`, draft: false, prerelease: false,
  assets: ['Setup.exe', 'arm64.dmg'].map(suffix => ({ name: `Redactera-${version}-${suffix}`, state: 'uploaded', size: 123 })),
});
const mirrorRelease = (version: string) => http({
  tag_name: `v${version}`, draft: false, prerelease: false, is_latest: true,
  assets: [`Redactera-${version}-arm64.dmg`, `Redactera-${version}-Setup.exe`,
    `Redactera-${version}-source.tar.gz`, 'SHA256SUMS.txt'].map(name => ({ name, size: 123 })),
});
const assertFailure = () => {
  expect(screen.getByText('检查更新失败，请检查网络后重试')).toBeInTheDocument();
  expect(screen.queryByText(/已是最新版本/)).not.toBeInTheDocument();
  expect(screen.queryByText(/发现新版本/)).not.toBeInTheDocument();
  expect(screen.getByText('检查更新')).toBeEnabled();
};

it.each([404, 503])('shows HTTP %s as failure through real Main handlers', async status => {
  const h = await mount(http(null, status)); await h.check(); assertFailure();
});
it.each([new Error('offline'), Object.assign(new Error('aborted'), { name: 'AbortError' })])(
  'shows network/abort as failure', async error => { const h = await mount(error); await h.check(); assertFailure(); });
it.each([null, {}, [null], [{}]].map(value => [value]))('rejects malformed API JSON %j', async value => {
  const h = await mount(http(value)); await h.check(); assertFailure();
});
it('omits malformed optional fields in a GitHub release', async () => {
  const h = await mount(http([{ ...githubRelease('2.0.1'), body: { unexpected: true }, published_at: [] }]));
  await h.check();
  expect(screen.getByText('发现新版本：v2.0.1')).toBeInTheDocument();
  expect(screen.queryByText(/发布时间/)).not.toBeInTheDocument();
});
it('checks the Redactera repository and opens the same Releases page', async () => {
  const h = await mount(http([githubRelease('2.0.0')]), mirrorRelease('2.0.0'));
  await h.check();
  expect(h.fetcher).toHaveBeenCalledWith('https://api.github.com/repos/WaterGauge/redactera/releases?per_page=100&page=1', expect.anything());
  expect(screen.getByText('已是最新版本（v2.0.0）')).toBeInTheDocument();

  const releasesUrl = 'https://github.com/WaterGauge/redactera/releases';
  expect(screen.getByText(`下载页面：${releasesUrl}`)).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByText('打开下载页面')); });
  expect(h.openExternal).toHaveBeenCalledWith(releasesUrl);
});
it('keeps a valid available release and notes working', async () => {
  const h = await mount(http([{ ...githubRelease('2.0.1'), body: 'PUBLIC NOTES' }]));
  await h.check(); expect(screen.getAllByText('发现新版本：v2.0.1').length).toBeGreaterThan(0);
  expect(screen.getByText('PUBLIC NOTES')).toBeInTheDocument();
});
it('clears failure on a successful retry', async () => {
  const h = await mount(http(null, 404)); await h.check(); assertFailure();
  h.fetcher.mockResolvedValue(http([]) as Response);
  h.mirror.mockResolvedValue(mirrorRelease('2.0.0') as Response);
  await h.check();
  expect(screen.queryByText(/检查更新失败/)).not.toBeInTheDocument();
  expect(screen.getByText('已是最新版本（v2.0.0）')).toBeInTheDocument();
});
it('honors the actual timeout abort signal and re-enables checking', async () => {
  const h = await mount(http([]));
  h.fetcher.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
    void _url; void _resolve;
    init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('timeout'), { name: 'AbortError' })));
  }));
  vi.useFakeTimers();
  await act(async () => { fireEvent.click(screen.getByText('检查更新')); await vi.advanceTimersByTimeAsync(10000); });
  assertFailure();
});
it('shows a failed manual-open result from Main', async () => {
  const h = await mount(http([])); h.openExternal.mockRejectedValueOnce(new Error('blocked'));
  await act(async () => { fireEvent.click(screen.getByText('打开下载页面')); });
  expect(screen.getByText('无法打开下载页面，请手动访问下方链接')).toBeInTheDocument();
});

it('shows rate limiting as failure, not an up-to-date result', async () => {
  const h = await mount(http(null, 429)); await h.check();
  expect(screen.getByText('检查更新失败：GitHub 请求已达限制，请稍后重试或打开下载页面。')).toBeInTheDocument();
  expect(screen.queryByText(/已是最新版本/)).not.toBeInTheDocument();
  await h.check(); expect(h.fetcher).toHaveBeenCalledOnce();
});

it('shows a limited result when only the mirror can be checked', async () => {
  const h = await mount(new Error('GitHub offline'), mirrorRelease('2.0.0'));
  await h.check();
  expect(screen.getByText(/GitHub.*暂不可用。可访问的来源暂未发现更新。/)).toBeInTheDocument();
  expect(screen.queryByText(/已是最新版本/)).not.toBeInTheDocument();
});

it.each(['2.0.1', '2.0.0'])('reports an ahead mirror when GitHub offers %s', async official => {
  const h = await mount(http([githubRelease(official)]), mirrorRelease('2.0.2'), 'CN');
  await h.check();
  expect(screen.getByText(/版本暂不一致/)).toBeInTheDocument();
  expect(screen.queryByText(/已是最新版本|发现新版本：v2\.0\.2/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /从 (腾讯源|Tencent Mirror) 下载/ })).not.toBeInTheDocument();
  if (official === '2.0.0') {
    expect(screen.getByText(/GitHub.*暂未提供可用更新/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '前往下载' })).not.toBeInTheDocument();
  } else {
    expect(screen.getByText('发现新版本：v2.0.1')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '前往下载' })); });
    expect(h.openExternal).toHaveBeenCalledExactlyOnceWith('https://github.com/WaterGauge/redactera/releases/tag/v2.0.1');
  }
});

it('opens the recommended and matching alternative release pages through Main', async () => {
  const h = await mount(http([{ ...githubRelease('2.0.1'), body: 'Official notes',
    html_url: 'https://example.invalid/' }]), mirrorRelease('2.0.1'), 'CN');
  await h.check();
  expect(screen.getByText(/推荐从 (腾讯源|Tencent Mirror) 下载/)).toBeInTheDocument();
  expect(screen.getByText('Official notes')).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '前往下载' })); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /从 GitHub.*下载/ })); });
  expect(h.openExternal.mock.calls).toEqual([
    ['https://cnb.cool/redactera/mirror/-/releases/tag/v2.0.1'],
    ['https://github.com/WaterGauge/redactera/releases/tag/v2.0.1'],
  ]);
  h.openExternal.mockRejectedValueOnce(new Error('blocked'));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '前往下载' })); });
  expect(screen.getByText('下载页面：https://cnb.cool/redactera/mirror/-/releases')).toBeInTheDocument();
});
