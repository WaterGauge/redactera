import React from 'react';
import { createFileSession } from '../main/sessionFiles';
import { createFileLifecycle } from '../main/fileLifecycle';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TestSettings as SettingsModal } from './renderSettings';
import { createSettingsManager } from '../main/settingsManager';
import { registerCoreHandlers } from '../main/ipcHandlers';
import { createPathValidator } from '../main/pathValidator';
import { DEFAULT_SETTINGS, type AppSettings } from '../types/settings';

const SECRET = 'SYNTHETIC_RECOVERY_CREDENTIAL';
const roots: string[] = [];
afterEach(() => { cleanup(); roots.splice(0).forEach(root => fs.rmSync(root, { recursive: true, force: true })); });

function harness(initial?: unknown, available = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cr023-settings-'));
  roots.push(root);
  const session = createFileSession({ baseDirectory: path.join(root, 'private') });
  const file = path.join(root, 'settings.json');
  if (initial !== undefined) fs.writeFileSync(file, JSON.stringify(initial));
  const state = { available, decryptError: false };
  const manager = createSettingsManager({ app: { getPath: () => root }, platform: 'darwin', safeStorage: {
    isEncryptionAvailable: () => state.available,
    encryptString: plain => Buffer.from(`enc:${plain}`),
    decryptString: encrypted => { if (state.decryptError) throw new Error(SECRET); return encrypted.toString().slice(4); },
  } });
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const logger = { log: vi.fn(), initialize: vi.fn() };
  const sender = { mainFrame: {} };
  const showMessageBox = vi.fn().mockResolvedValue({ response: 1 });
  const pathValidator = createPathValidator();
  const send = vi.fn();
  registerCoreHandlers({ ipcMain: { handle: (key: string, handler: (...args: unknown[]) => unknown) => { handlers.set(key, handler); } },
    session, trackWrite: createFileLifecycle().trackWrite, dialog: { showMessageBox },
    mainWindowProvider: () => ({ isDestroyed: () => false, webContents: sender }),
    pathValidator, settingsManager: manager, logger, pythonProcessManager: { send },
  } as unknown as Parameters<typeof registerCoreHandlers>[0]);
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)?.({ sender, senderFrame: sender.mainFrame }, ...args);
  const api = { getSettings: vi.fn(async (includeCredentials?: boolean) => call('settings:get', includeCredentials) as AppSettings),
    saveSettings: vi.fn(async (value: AppSettings, includeCredentials?: boolean, consent?: boolean) => call('settings:save', value, includeCredentials, consent)),
    getVersionInfo: async () => ({ currentVersion: '1.2.1-beta.3', entries: [] }),
    getLegalState: async () => ({ acknowledged: true, languagePreference: 'system', systemLanguage: 'zh-Hans' }) };
  Object.defineProperty(window, 'electronAPI', { configurable: true, writable: true, value: api });
  const onClose = vi.fn();
  const mount = async () => { await act(async () => { render(<SettingsModal onClose={onClose} />); }); };
  const click = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };
  const stored = () => fs.readFileSync(file, 'utf8');
  return { root, session, file, state, manager, api, logger, call, onClose, mount, click, stored, pathValidator, send, showMessageBox };
}

function diskCredentials() {
  return { ...DEFAULT_SETTINGS, ocr_mode: 'paddle', redaction_scope: 'paragraph', export_dpi: 300,
    paddle_token: Buffer.from(`enc:${SECRET}`).toString('base64'), _encrypted: true };
}

function credentialInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('input[type="password"]');
  if (!input) throw new Error('Expected a credential input');
  return input;
}

it('blocks the default draft while the initial read is pending', async () => {
  const h = harness();
  let resolve!: (settings: AppSettings) => void;
  h.api.getSettings.mockReturnValueOnce(new Promise(yes => { resolve = yes; }));
  await h.mount();
  expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
  await h.click('保存'); expect(h.api.saveSettings).not.toHaveBeenCalled();
  await act(async () => { resolve(h.manager.readSettings()); });
  expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
});

it('does not overwrite settings when the initial IPC read rejects, and can retry', async () => {
  const h = harness(); h.api.getSettings.mockRejectedValueOnce(new Error(SECRET));
  await h.mount();
  expect(screen.getByRole('alert')).toHaveTextContent('无法读取设置');
  expect(screen.queryByText(SECRET)).not.toBeInTheDocument();
  await h.click('保存'); expect(h.api.saveSettings).not.toHaveBeenCalled();
  await h.click('重试读取');
  fireEvent.change(screen.getByLabelText('识别图像分辨率（DPI）'), { target: { value: '300' } });
  await h.click('保存');
  expect(h.onClose).toHaveBeenCalledOnce();
});

it('keeps the dialog and logger unchanged after unavailable encryption, then retries safely', async () => {
  const h = harness(undefined, false); await h.mount();
  fireEvent.change(screen.getByLabelText('识别方式'), { target: { value: 'paddle' } });
  fireEvent.change(screen.getByLabelText('服务地址（HTTPS）'), { target: { value: 'https://ocr.example.test' } });
  const token = credentialInput();
  await act(async () => { fireEvent.change(token, { target: { value: SECRET } });
  });
  await h.click('匹配与打码');
  await h.click('整段');
  await h.click('文字识别');
  await h.click('保存');
  expect(screen.getByRole('alert')).toHaveTextContent('系统安全存储不可用');
  expect(fs.existsSync(h.file)).toBe(false);
  expect(h.logger.initialize).not.toHaveBeenCalled(); expect(h.onClose).not.toHaveBeenCalled();
  h.state.available = true; await h.click('重试读取');
  expect(document.querySelector('input[type="password"]')).toHaveValue(SECRET);
  await act(async () => { fireEvent.change(credentialInput(), { target: { value: SECRET } }); });
  await h.click('保存');
  expect(h.stored()).not.toContain(SECRET);
  expect(JSON.parse(h.stored()).redaction_scope).toBe('paragraph');
  expect(h.logger.initialize).toHaveBeenCalledOnce(); expect(h.onClose).toHaveBeenCalledOnce();
  expect(fs.readdirSync(h.root)).toEqual(['private', 'settings.json']);
});

it('saves ordinary settings with locked credentials and retains the stored ciphertext', async () => {
  const h = harness(diskCredentials(), false); await h.mount();
  expect(h.api.getSettings).toHaveBeenCalledWith(false);
  expect(credentialInput()).toBeDisabled();
  expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
  const before = JSON.parse(h.stored()).paddle_token;
  await h.click('编辑已保存的凭据');
  expect(screen.getByText(/已保存的凭证未载入/)).toBeInTheDocument();
  await h.click('匹配与打码');
  fireEvent.click(screen.getByLabelText('匹配相似文字'));
  await h.click('保存');
  expect(h.api.saveSettings).toHaveBeenCalledWith(expect.anything(), false);
  expect(JSON.parse(h.stored())).toMatchObject({ paddle_token: before, _encrypted: true, redaction_scope: 'paragraph', fuzzy_match_enabled: !DEFAULT_SETTINGS.fuzzy_match_enabled });
});

it('loads saved credentials only on an explicit edit and supports retry after unlocking', async () => {
  const h = harness(diskCredentials(), false); await h.mount();
  await h.click('编辑已保存的凭据');
  expect(credentialInput()).toBeDisabled();
  h.state.available = true;
  expect(h.call('settings:get', false)).toMatchObject({ paddle_token: '' });
  expect(credentialInput()).toHaveValue('');
  await h.click('重试读取');
  expect(credentialInput()).toHaveValue(SECRET);
  await act(async () => { fireEvent.change(credentialInput(), { target: { value: SECRET + '_EDITED' } }); });
  await h.click('保存');
  expect(h.api.saveSettings).toHaveBeenCalledWith(expect.anything(), true);
  expect(h.manager.readSettings().paddle_token).toBe(SECRET + '_EDITED');
  expect(h.stored()).not.toContain(SECRET);
});

it('keeps a decryption failure recoverable without resetting preferences or the file', async () => {
  const h = harness(diskCredentials()); h.state.decryptError = true; const before = h.stored(); await h.mount();
  await h.click('编辑已保存的凭据');
  expect(screen.getByText(/无法解密已保存的凭证/)).toBeInTheDocument();
  expect(screen.getByLabelText('识别图像分辨率（DPI）')).toHaveValue('300');
  expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
  expect(h.stored()).toBe(before);
  h.state.decryptError = false; await h.click('重试读取'); expect(credentialInput()).toHaveValue(SECRET);
  expect(h.manager.readSettings().paddle_token).toBe(SECRET);
});

it('explicitly migrates a legacy plaintext record on successful user save', async () => {
  const h = harness({ ...DEFAULT_SETTINGS, redaction_scope: 'paragraph', paddle_token: SECRET, export_dpi: 300 }); const before = h.stored();
  await h.mount();
  fireEvent.change(screen.getByLabelText('识别方式'), { target: { value: 'paddle' } });
  fireEvent.change(screen.getByLabelText('服务地址（HTTPS）'), { target: { value: 'https://ocr.example.test' } });
  await h.click('编辑已保存的凭据');
  expect(screen.getByText(/旧版明文凭证/)).toBeInTheDocument(); expect(h.stored()).toBe(before);
  await h.click('保存'); expect(h.stored()).not.toContain(SECRET);
  expect(h.manager.readSettings()).toMatchObject({ paddle_token: SECRET, export_dpi: 300, credential_storage_status: 'available' });
});

it('binds document processing to the native approval for the saved recipient', async () => {
  const first = 'https://ocr.example.test/team-one';
  const second = 'https://ocr.example.test/team-two';
  const h = harness({ ...diskCredentials(), paddle_api_url: first });
  const original = h.stored();
  const input = path.join(h.root, 'document.pdf');
  const output = path.join(h.session.directory, 'result.pdf');
  fs.writeFileSync(output, 'synthetic result');
  h.pathValidator.addAllowedPath(input);
  h.send.mockResolvedValue({ review: { version: 1, pageCount: 1, regions: [] }, output_path: output });
  const processDocument = async (address: string, redaction_scope = 'paragraph') => {
    await h.call('pdf:process', { operationId: 'ui-1', action: 'desensitize', payload: { file_path: input, keywords: ['target'],
      settings: { ocr_mode: 'paddle', redaction_scope, paddle_api_url: address, paddle_token: 'renderer-token', cloud_ocr_authorized: true } } });
    return h.send.mock.lastCall?.[1].settings;
  };

  expect(await processDocument(first)).toMatchObject({ ocr_mode: 'local' });
  await h.mount();
  h.showMessageBox.mockResolvedValueOnce({ response: 0 });
  await h.click('授权云识别…');
  expect(h.showMessageBox).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
    defaultId: 0, cancelId: 0, buttons: ['取消', '同意并启用'], detail: expect.stringContaining(first),
  }));
  expect(h.stored()).toBe(original);
  expect(h.onClose).not.toHaveBeenCalled();
  await h.click('授权云识别…');
  await expect(processDocument(first, 'normal')).rejects.toThrow('Unsupported OCR redaction scope');
  expect(await processDocument(first)).toMatchObject({ ocr_mode: 'paddle', paddle_api_url: first, paddle_token: SECRET });
  expect(await processDocument(second)).not.toHaveProperty('paddle_token');
  expect(h.showMessageBox).toHaveBeenCalledTimes(2);

  cleanup(); await h.mount();
  fireEvent.change(screen.getByLabelText('服务地址（HTTPS）'), { target: { value: second } });
  await h.click('保存');
  expect(h.showMessageBox).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ detail: expect.stringContaining(second) }));
  expect(await processDocument(first)).toMatchObject({ ocr_mode: 'local' });
  expect(await processDocument(second)).toMatchObject({ ocr_mode: 'paddle', paddle_api_url: second, paddle_token: SECRET });

  cleanup(); await h.mount();
  fireEvent.change(screen.getByLabelText('识别方式'), { target: { value: 'local' } });
  await h.click('保存');
  expect(await processDocument(second)).toMatchObject({ ocr_mode: 'local' });
  expect(JSON.parse(h.stored())).not.toHaveProperty('_cloud_ocr_consent');
  expect(h.manager.readSettings()).toMatchObject({ paddle_token: SECRET, paddle_api_url: second, cloud_ocr_authorized: false });
});

it.each([undefined, true, { success: false }])('does not close for an unconfirmed save result (%j)', async result => {
  const h = harness(); await h.mount(); h.api.saveSettings.mockResolvedValueOnce(result);
  fireEvent.change(screen.getByLabelText('识别图像分辨率（DPI）'), { target: { value: '300' } });
  await h.click('保存'); expect(h.onClose).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent('设置保存失败');
});

it('shows the actionable error without Electron transport details', async () => {
  const h = harness(); await h.mount();
  h.api.saveSettings.mockRejectedValueOnce(new Error("Error invoking remote method 'settings:save': Error: 系统安全存储不可用"));
  fireEvent.change(screen.getByLabelText('识别图像分辨率（DPI）'), { target: { value: '300' } });
  await h.click('保存');
  expect(screen.getByRole('alert')).toHaveTextContent('系统安全存储不可用');
  expect(screen.getByRole('alert')).not.toHaveTextContent('settings:save');
});
