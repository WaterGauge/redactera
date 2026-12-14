import { Icon } from './Icon';
import React, { useState, useEffect, useRef } from 'react';
import pkg from '../../package.json';
import { workbench } from '../data/workbench.zh-CN';
import type { AppSettings, OcrMode, RedactionScope } from '../types/settings';
import { CREDENTIAL_STORAGE_MESSAGES, cloudOcrRecipient, credentialStorageBlocked, DEFAULT_SETTINGS } from '../types/settings';
import type { VersionInfo } from '../types/updates';
import type { useDesktopUpdates } from '../utils/useDesktopUpdates';
import { validateSettings } from '../utils/validation';
import { userError } from '../utils/userError';
// eslint-disable-next-line import/no-unresolved
import license from '../../LICENSE?raw';
import { ModalDialog } from './ModalDialog';
import { UpdateSettings } from './UpdateSettings';
import { LegalDocumentDialog, LegalLanguagePreferenceSelect, type LegalDocument } from './LegalDocuments';
import { systemLegalLanguage, type LegalLanguagePreference, type LegalStartupState } from '../types/legal';
import { readThemePreference, saveThemePreference, type ThemePreference, type MotionPreference } from '../utils/uiPreferences';

const pages = { ocr: '文字识别', rules: '匹配与打码', appearance: '通用与外观', update: '更新', about: '关于与法律', advanced: '高级' };
export type SettingsPage = keyof typeof pages;

interface Props { initialPage?: SettingsPage; onClose: (credentialsEdited?: boolean) => void; onInstallUpdate?: () => void; motionPreference?: MotionPreference; onMotionPreferenceChange?: (value: MotionPreference) => void; updates: ReturnType<typeof useDesktopUpdates>; }

const OCR_OPTIONS: { value: OcrMode; label: string; desc: string }[] = [
  { value: 'local', label: workbench.ocr.local, desc: '在本机识别，不上传文档' },
  { value: 'paddle', label: workbench.ocr.paddle, desc: '将含打码前原文的 PDF 副本上传至配置的服务' },
  { value: 'baidu', label: workbench.ocr.baidu, desc: '将打码前的页面图像上传至百度 OCR' },
];

const REDACTION_SCOPE_OPTIONS: { value: RedactionScope; label: string; desc: string }[] = [
  { value: 'strict', label: '严格', desc: '遮盖范围较小。扫描页只在单个识别词内匹配。' },
  { value: 'normal', label: '常规', desc: '按匹配到的文字遮盖，支持部分跨行文字。' },
  { value: 'line', label: '整行', desc: '找到要遮盖的文字后，遮盖所在整行。' },
  { value: 'paragraph', label: '整段', desc: '找到要遮盖的文字后，遮盖所在段落；以识别到的文本块为准。' },
];

function findScopeIndex(scope: RedactionScope): number {
  const idx = REDACTION_SCOPE_OPTIONS.findIndex((option) => option.value === scope);
  return idx === -1 ? 1 : idx;
}

export function SettingsModal({ initialPage = 'ocr', onClose, onInstallUpdate, motionPreference = 'system', onMotionPreferenceChange, updates }: Props) {
  const { installingUpdate } = updates;
  const [page, setPage] = useState<SettingsPage>(initialPage);
  const [initialTheme] = useState(readThemePreference);
  const [theme, setTheme] = useState(initialTheme);
  const [draftMotion, setDraftMotion] = useState(motionPreference);
  const mountedRef = useRef(false);
  const settingsReadSequence = useRef(0);
  const editedCredentials = useRef(new Set<keyof AppSettings>());
  const loadingSettingsRef = useRef(true);
  const [loadingSettings, setLoadingSettings] = useState(true);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [credentialsLoaded, setCredentialsLoaded] = useState(false);
  const [settingsReadError, setSettingsReadError] = useState('');
  const savingRef = useRef(false);
  const pickingFolderRef = useRef(false);
  const [pickingFolder, setPickingFolder] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const savedSettings = useRef(DEFAULT_SETTINGS);
  const [legal, setLegal] = useState<LegalDocument | null>(null);
  const [legalState, setLegalState] = useState<LegalStartupState>();
  const [savingLanguage, setSavingLanguage] = useState(false);
  const [languageError, setLanguageError] = useState('');
  const legalPreference = legalState?.languagePreference ?? 'system';
  const legalLanguage = legalPreference === 'system' ? (legalState?.systemLanguage ?? 'zh-Hans') : legalPreference;
  const [validating, setValidating] = useState(false);
  const [validateMsg, setValidateMsg] = useState('');
  const [versionInfo, setVersionInfo] = useState<VersionInfo | null>();
  const loadSettings = async (preserveDraft: boolean, includeCredentials = false) => {
    const sequence = ++settingsReadSequence.current;
    loadingSettingsRef.current = true;
    setLoadingSettings(true); setSettingsReadError(''); setSaveError('');
    try {
      const loaded = await window.electronAPI.getSettings(includeCredentials);
      if (!mountedRef.current || sequence !== settingsReadSequence.current) return;
      if (!validateSettings(loaded)) throw new Error('Invalid settings response');
      savedSettings.current = loaded;
      const preserveCredentials = preserveDraft && !credentialStorageBlocked(loaded.credential_storage_status);
      setCredentialsLoaded(includeCredentials && !credentialStorageBlocked(loaded.credential_storage_status));
      if (!preserveCredentials) editedCredentials.current.clear();
      setSettings(current => preserveDraft ? {
        ...current,
        paddle_token: preserveCredentials && editedCredentials.current.has('paddle_token') ? current.paddle_token : loaded.paddle_token,
        baidu_api_key: preserveCredentials && editedCredentials.current.has('baidu_api_key') ? current.baidu_api_key : loaded.baidu_api_key,
        baidu_secret_key: preserveCredentials && editedCredentials.current.has('baidu_secret_key') ? current.baidu_secret_key : loaded.baidu_secret_key,
        credential_storage_status: loaded.credential_storage_status,
        credential_read_id: loaded.credential_read_id,
        has_saved_credentials: loaded.has_saved_credentials,
      } : { ...DEFAULT_SETTINGS, ...loaded });
      setSettingsLoaded(true);
    } catch {
      if (!mountedRef.current || sequence !== settingsReadSequence.current) return;
      setSettingsLoaded(false);
      setSettingsReadError('无法读取设置，请重试。当前不会保存或覆盖原设置。');
    } finally {
      if (mountedRef.current && sequence === settingsReadSequence.current) {
        loadingSettingsRef.current = false;
        setLoadingSettings(false);
      }
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    void loadSettings(false);
    window.electronAPI.getVersionInfo().then(setVersionInfo).catch(() => setVersionInfo(null));
    window.electronAPI.getLegalState().then(setLegalState, () => setLanguageError('无法读取法律文件的语言偏好。'));
    return () => { mountedRef.current = false; };
  }, []);

  const saveLegalLanguage = async (languagePreference: LegalLanguagePreference) => {
    if (!legalState) return;
    setSavingLanguage(true);
    setLanguageError('');
    try {
      if (!await window.electronAPI.saveLegalLanguagePreference(languagePreference)) throw new Error();
      setLegalState({ ...legalState, languagePreference });
    } catch {
      setLanguageError('无法保存语言偏好，请重试。');
    } finally {
      setSavingLanguage(false);
    }
  };

  const handleClose = () => { if (!installingUpdate && !savingRef.current && !pickingFolderRef.current) onClose(); };
  const handleSave = async (requestCloudConsent = false) => {
    const includeCredentials = editedCredentials.current.size > 0 ||
      (credentialsLoaded && settings.credential_storage_status === 'legacy');
    if (installingUpdate || savingRef.current || pickingFolderRef.current || loadingSettingsRef.current || !settingsLoaded ||
        settings.credential_storage_status === 'read-error' ||
        (includeCredentials && credentialStorageBlocked(settings.credential_storage_status))) return;
    savingRef.current = true; setSaving(true); setSaveError('');
    try {
      const result = requestCloudConsent
        ? await window.electronAPI.saveSettings(settings, includeCredentials, true)
        : await window.electronAPI.saveSettings(settings, includeCredentials);
      if (result?.cancelled) return;
      if (result?.success !== true) throw new Error('设置保存失败');
      saveThemePreference(theme);
      onMotionPreferenceChange?.(draftMotion);
      onClose(editedCredentials.current.size > 0);
    } catch (error) {
      setSaveError(userError(error, 'settings-save'));
    } finally { savingRef.current = false; setSaving(false); }
  };

  const handleValidateBaidu = async () => {
    setValidating(true); setValidateMsg('');
    try {
      const { valid } = await window.electronAPI.validateBaidu({ apiKey: settings.baidu_api_key, secretKey: settings.baidu_secret_key });
      setValidateMsg(valid ? '验证成功' : '验证失败，请检查 API Key 和 Secret Key');
    } catch { setValidateMsg('无法验证，请检查网络后重试'); }
    finally { setValidating(false); }
  };

  const set = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    if (['paddle_token', 'baidu_api_key', 'baidu_secret_key'].includes(key)) editedCredentials.current.add(key);
    setSettings(prev => ({ ...prev, [key]: value }));
  };

  // Old settings accepted the whole [0, 1] range and arbitrary finite
  // fractions. Show the actual stored value until the user moves the slider.
  const historicalThreshold = settings.fuzzy_match_threshold < 0.5 ||
    Math.abs(settings.fuzzy_match_threshold * 20 - Math.round(settings.fuzzy_match_threshold * 20)) > 1e-8;
  const recipient = cloudOcrRecipient(settings);
  const changingCloudRecipient = !!recipient && recipient !== cloudOcrRecipient(savedSettings.current);
  const cloudNeedsConsent = !!recipient && (changingCloudRecipient || !savedSettings.current.cloud_ocr_authorized);
  const changed = draftMotion !== motionPreference || theme !== initialTheme ||
    (credentialsLoaded && settings.credential_storage_status === 'legacy') ||
    (Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[]).some(key => settings[key] !== savedSettings.current[key]);
  const saveDisabled = saving || pickingFolder || loadingSettings || !settingsLoaded || settings.credential_storage_status === 'read-error' ||
    (editedCredentials.current.size > 0 && credentialStorageBlocked(settings.credential_storage_status));
  const selectedScopeIndex = findScopeIndex(settings.redaction_scope);
  const selectedScope = REDACTION_SCOPE_OPTIONS[selectedScopeIndex] ?? REDACTION_SCOPE_OPTIONS[1];
  const credentialFieldsDisabled = loadingSettings || credentialStorageBlocked(settings.credential_storage_status) ||
    (!!settings.has_saved_credentials && !credentialsLoaded);
  const displayCurrentVersion = versionInfo ? `${pkg.branding.nameZh} ${versionInfo.currentVersion}` : pkg.branding.nameZh;

  return <>
    <ModalDialog className="drawer settings-dialog" labelledBy="settings-title" onDismiss={handleClose}>
        <div className="drawer-header">
          <h2 id="settings-title" tabIndex={-1} className="drawer-title">设置</h2>
          <button type="button" className="drawer-close" aria-label="关闭设置" onClick={handleClose} disabled={saving || pickingFolder}><Icon name="close"/></button>
        </div>

        <div className="settings-layout" inert={saving || pickingFolder}>
          <nav className="settings-nav" aria-label="设置分类">
            {(Object.keys(pages) as SettingsPage[]).map(key =>
              <button key={key} type="button" aria-current={page === key ? 'page' : undefined}
                onClick={() => setPage(key)}>{pages[key]}</button>)}
          </nav>
          <div className={page === 'update' ? 'drawer-body update-page' : 'drawer-body'} key={page} aria-label={pages[page]} role="region">
            {page === 'ocr' && <>
              <div className="form-section">
              <div className="form-field">
                <label className="form-label" htmlFor="ocr-mode">识别方式</label>
                <select id="ocr-mode" className="form-select" value={settings.ocr_mode}
                  aria-describedby={settings.ocr_mode === 'local' ? 'provider-description' : 'provider-description cloud-ocr-data'}
                  onChange={e => set('ocr_mode', e.target.value as OcrMode)}>
                  {OCR_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                </select>
                <p className="form-help-text" id="provider-description">{OCR_OPTIONS.find(opt => opt.value === settings.ocr_mode)?.desc}</p>
              </div>
              {settings.ocr_mode !== 'local' && (
                <div>
                  <p className="form-help-text"><span id="cloud-ocr-data">云端识别发生在打码前。数据如何使用、保存和删除，由服务方决定。</span>{' '}
                    <button type="button" className="btn-link-inline" onClick={() => setLegal('privacy')}>阅读隐私说明</button>
                  </p>
                  {cloudNeedsConsent && !changingCloudRecipient && <div className="form-inline">
                    <span className="form-help-text">云识别尚未授权，当前使用本地识别。</span>
                    <button type="button" className="btn-validate" disabled={saveDisabled} onClick={() => void handleSave(true)}>授权云识别…</button>
                  </div>}
                </div>
              )}
              </div>

              {settings.ocr_mode === 'paddle' && (
              <div className="form-section">
                <h3 className="form-section-title">PaddleOCR 配置</h3>
                {settings.has_saved_credentials && !credentialsLoaded && (
                  <button type="button" className="btn-validate" disabled={loadingSettings}
                    onClick={() => void loadSettings(true, true)}>编辑已保存的凭据</button>
                )}
                <div className="form-field">
                  <label className="form-label" htmlFor="paddle-url">服务地址（HTTPS）</label>
                  <input id="paddle-url" className="form-input" value={settings.paddle_api_url} onChange={e => set('paddle_api_url', e.target.value)} placeholder="填写服务提供方给出的 HTTPS 地址" />
                </div>
                <div className="form-field">
                  <label className="form-label" htmlFor="paddle-token">访问令牌（Token）</label>
                  <input id="paddle-token" className="form-input" type="password" value={settings.paddle_token} onChange={e => set('paddle_token', e.target.value)} disabled={credentialFieldsDisabled} placeholder={settings.has_saved_credentials && !credentialsLoaded ? '已保存' : undefined} />
                </div>
              </div>
              )}

              {settings.ocr_mode === 'baidu' && (
              <div className="form-section">
                <h3 className="form-section-title">百度 OCR 配置</h3>
                {settings.has_saved_credentials && !credentialsLoaded && (
                  <button type="button" className="btn-validate" disabled={loadingSettings}
                    onClick={() => void loadSettings(true, true)}>编辑已保存的凭据</button>
                )}
                <div className="form-field">
                  <label className="form-label" htmlFor="baidu-key">API Key</label>
                  <input id="baidu-key" className="form-input" value={settings.baidu_api_key} onChange={e => set('baidu_api_key', e.target.value)} disabled={credentialFieldsDisabled} placeholder={settings.has_saved_credentials && !credentialsLoaded ? '已保存' : undefined} />
                </div>
                <div className="form-field">
                  <label className="form-label" htmlFor="baidu-secret">Secret Key</label>
                  <input id="baidu-secret" className="form-input" type="password" value={settings.baidu_secret_key} onChange={e => set('baidu_secret_key', e.target.value)} disabled={credentialFieldsDisabled} placeholder={settings.has_saved_credentials && !credentialsLoaded ? '已保存' : undefined} />
                </div>
                <div className="validate-row">
                  <button className="btn-validate" onClick={handleValidateBaidu} disabled={validating || credentialFieldsDisabled}>
                    {validating ? '验证中...' : '验证配置'}
                  </button>
                  {validateMsg && <span role="status" className="validate-msg">{validateMsg}</span>}
                </div>
                <p className="form-help-text">验证仅将密钥发送给百度，用于获取访问令牌。</p>
              </div>
              )}

              {(settings.ocr_mode === 'local' || cloudNeedsConsent) && (
              <div className="form-field">
                <label className="form-label" htmlFor="ocr-language">识别语言（仅本地）</label>
                <select id="ocr-language" className="form-select" value={settings.ocr_language} onChange={e => set('ocr_language', e.target.value as AppSettings['ocr_language'])}>
                  <option value="chi_sim+eng">简体中文 + 英文</option>
                  <option value="chi_tra+eng">繁体中文 + 英文</option>
                  <option value="eng">仅英文</option>
                </select>
              </div>
              )}
              {(settings.ocr_mode !== 'paddle' || cloudNeedsConsent) && (
              <div className="form-field">
                <label className="form-label" htmlFor="export-dpi">识别图像分辨率（DPI）</label>
                <select id="export-dpi" className="form-select" value={settings.export_dpi} onChange={e => set('export_dpi', Number(e.target.value) as AppSettings['export_dpi'])}>
                  <option value={150}>150 DPI</option>
                  <option value={200}>200 DPI</option>
                  <option value={300}>300 DPI</option>
                </select>
                <p className="form-help-text">本地和百度文字识别时使用，也作为 PNG 导出的默认值。</p>
              </div>
              )}
            </>}
            {page === 'rules' && <>
              <div className="form-field">
                <label className="form-label">
                  <input
                    type="checkbox"
                    checked={settings.fuzzy_match_enabled}
                    onChange={(e) => set('fuzzy_match_enabled', e.target.checked)}
                    style={{ marginRight: '8px' }}
                  />
                  匹配相似文字
                </label>
                <p className="form-help-text">
                  对至少4个字符的关键词匹配相似文字，可能扩大遮盖范围。
                </p>
              </div>
              {settings.fuzzy_match_enabled && (
                <div className="form-field">
                  <label className="form-label" htmlFor="fuzzy-threshold">最低相似度</label>
                  <div className="form-inline">
                    <input id="fuzzy-threshold"
                      type="range"
                      min={historicalThreshold ? Math.min(0.5, settings.fuzzy_match_threshold) : 0.5}
                      max="1.0"
                      step={historicalThreshold ? "any" : "0.05"}
                      aria-valuetext={`${Math.round(settings.fuzzy_match_threshold * 100)}%`}
                      value={settings.fuzzy_match_threshold}
                      onChange={(e) => set('fuzzy_match_threshold', Math.max(0.5, Math.min(1, Math.round(Number(e.target.value) * 20) / 20)))}
                      style={{ flex: 1 }}
                    />
                    <span className="threshold-value">{(settings.fuzzy_match_threshold * 100).toFixed(0)}%</span>
                  </div>
                  {historicalThreshold && <p className="form-help">已保留历史相似度；主动调整滑块时采用 50%–100% 的常用范围。</p>}
                </div>
              )}
              <div className="form-field">
                <label className="form-label" htmlFor="redaction-scope-slider">遮盖范围</label>
                <input
                  id="redaction-scope-slider"
                  type="range"
                  min="0"
                  max={String(REDACTION_SCOPE_OPTIONS.length - 1)}
                  step="1"
                  aria-valuetext={selectedScope.label}
                  value={selectedScopeIndex}
                  onChange={(e) => {
                    const index = Number(e.target.value);
                    const option = REDACTION_SCOPE_OPTIONS[index];
                    if (option) {
                      set('redaction_scope', option.value);
                    }
                  }}
                />
                <div className="scope-label-row">
                  {REDACTION_SCOPE_OPTIONS.map((option, index) => (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={index === selectedScopeIndex}
                      className={`scope-label-btn${index === selectedScopeIndex ? ' active' : ''}`}
                      onClick={() => set('redaction_scope', option.value)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
                <p className="form-help-text">
                  <strong>{selectedScope.label}：</strong>{selectedScope.desc}
                </p>
              </div>
            </>}
            {page === 'appearance' && <>
              <div className="form-field">
                <label className="form-label" htmlFor="ui-theme">主题</label>
                <select id="ui-theme" className="form-select" value={theme} onChange={event => setTheme(event.target.value as ThemePreference)}>
                  <option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option>
                </select>
              </div>
              <div className="form-field">
                <label className="form-label" htmlFor="ui-motion">动态效果</label>
                <select id="ui-motion" className="form-select" value={draftMotion} onChange={event => setDraftMotion(event.target.value as MotionPreference)}>
                  <option value="system">跟随系统</option><option value="off">关闭</option>
                </select>
              </div>
              <div className="form-field">
                <LegalLanguagePreferenceSelect preference={legalPreference} disabled={!legalState || savingLanguage}
                  onChange={preference => void saveLegalLanguage(preference)} />
                {languageError && <p role="alert">{languageError}</p>}
              </div>
            </>}
            {page === 'update' && <UpdateSettings updates={updates} versionInfo={versionInfo}
              onInstallUpdate={onInstallUpdate} busy={saving || pickingFolder}>
              <label className="form-label">
                <input type="checkbox" checked={settings.automatic_update_checks}
                  onChange={event => set('automatic_update_checks', event.target.checked)} /> 自动检查更新
              </label>
            </UpdateSettings>}
            {page === 'advanced' && <>
              <div className="form-field">
                <label className="form-label">
                  <input
                    type="checkbox"
                    checked={settings.developer_mode}
                    onChange={(e) => set('developer_mode', e.target.checked)}
                    style={{ marginRight: '8px' }}
                  />
                  开发者模式
                </label>
                <p className="form-help-text">开启后，页隐会记录运行日志，方便排查问题。更改日志设置后，请保存并重启页隐，让新设置完全生效。</p>
              </div>
              {settings.developer_mode && (
                <div className="form-field">
                  <label className="form-label" htmlFor="log-folder">日志文件夹</label>
                  <div className="form-inline">
                    <input id="log-folder"
                      type="text"
                      className="form-input"
                      value={settings.log_folder_path}
                      readOnly
                      placeholder="未选择文件夹"
                      style={{ flex: 1 }}
                    />
                    <button
                      className="btn-validate"
                      onClick={async () => {
                        if (savingRef.current || pickingFolderRef.current) return;
                        pickingFolderRef.current = true; setPickingFolder(true); setSaveError('');
                        try {
                          const result = await window.electronAPI.selectLogFolder();
                          if (result.success) {
                            if (!result.path) throw new Error('未获取到日志目录');
                            set('log_folder_path', result.path);
                          }
                        } catch (error) { setSaveError(userError(error, 'log-folder')); }
                        finally { pickingFolderRef.current = false; setPickingFolder(false); }
                      }}
                    >
                      选择文件夹
                    </button>
                  </div>
                </div>
              )}
            </>}
            {page === 'about' && <>
              <h3>{displayCurrentVersion}</h3>
              <p>Redactera · {pkg.license}</p>
              <details className="license-text"><summary>开源许可</summary><pre lang="en">{license}</pre></details>
              <div className="form-inline">
                <button type="button" className="btn-link-inline" onClick={() => setLegal('terms')}>使用条款</button>
                <button type="button" className="btn-link-inline" onClick={() => setLegal('privacy')}>隐私说明</button>
              </div>
            </>}
          </div>
        </div>

        <div className="drawer-footer">
          {loadingSettings && <div role="status">正在读取设置...</div>}
          {settingsReadError && <div role="alert">{settingsReadError}</div>}
          {settings.credential_storage_status && settings.credential_storage_status !== 'available' &&
            saveError !== CREDENTIAL_STORAGE_MESSAGES[settings.credential_storage_status] && (
            <div role="status">{CREDENTIAL_STORAGE_MESSAGES[settings.credential_storage_status]}</div>
          )}
          {(settingsReadError || saveError || (settings.credential_storage_status && settings.credential_storage_status !== 'available')) && (
            <button type="button" className="btn-drawer-cancel" onClick={() => void loadSettings(settingsLoaded, Boolean(settings.credential_storage_status && settings.credential_storage_status !== 'read-error'))}
              disabled={loadingSettings || saving || pickingFolder}>重试读取</button>
          )}
          {saveError && <div role="alert">{saveError}</div>}
          <button className="btn-drawer-cancel" onClick={handleClose} disabled={installingUpdate || saving || pickingFolder}>
            {page === 'update' && !changed ? '关闭' : '取消'}
          </button>
          {(page !== 'update' || changed) && <button className="btn-drawer-save" onClick={() => void handleSave(changingCloudRecipient)}
            disabled={!changed || installingUpdate || saveDisabled}>{saving ? '正在保存...' : '保存'}</button>}
        </div>
    </ModalDialog>
    {legal && <LegalDocumentDialog kind={legal} defaultLanguage={legalLanguage} onClose={() => setLegal(null)} />}
  </>;
}
