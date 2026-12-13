import { expect, it, vi } from 'vitest';
import { registerIpcHandlers } from '../../main/ipcHandlers';

type Handler = (...args: unknown[]) => unknown;

function mount() {
  const handlers = new Map<string, Handler>();
  const openExternal = vi.fn().mockResolvedValue(undefined);
  registerIpcHandlers({
    updateAuthority: 'desktop',
    ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) },
    app: { getVersion: () => '2.0.1' },
    shell: { openExternal },
  } as unknown as Parameters<typeof registerIpcHandlers>[0]);
  return { handlers, openExternal };
}

it('keeps the local changelog available with the installed version', async () => {
  const { handlers } = mount();
  expect(handlers.has('pdf:process')).toBe(true);
  expect(await handlers.get('updates:getVersionInfo')?.({})).toMatchObject({
    entries: ['1.0.0', '1.1.0', '1.2.0', '1.2.1-beta.3', '2.0.0', '2.0.1'].map(version =>
      expect.objectContaining({ version, markdown: expect.stringContaining('### English') })),
    currentVersion: '2.0.1',
  });
});

it('limits manual downloads to the official release pages and canonical stable tags', async () => {
  const { handlers, openExternal } = mount();
  const open = handlers.get('updates:openReleasePage');
  expect(await open?.({})).toEqual({ success: true });
  expect(await open?.({}, { source: 'tencent', tag: 'v2.1.2' })).toEqual({ success: true });
  expect(await open?.({}, { source: 'github', tag: 'v2.2.0-rc.1' })).toMatchObject({ success: false });
  expect(await open?.({}, { source: 'github', tag: 'https://other.invalid' })).toMatchObject({ success: false });
  expect(openExternal.mock.calls).toEqual([
    ['https://github.com/WaterGauge/redactera/releases'],
    ['https://cnb.cool/redactera/mirror/-/releases/tag/v2.1.2'],
  ]);
});
