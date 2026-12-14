import { labels, pages, OCR_OPTIONS, REDACTION_SCOPE_OPTIONS } from '../data/settings.zh-CN';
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

export type SettingsPage = keyof typeof pages;

interface Props { initialPage?: SettingsPage; onClose: (credentialsEdited?: boolean) => void; onInstallUpdate?: () => void; motionPreference?: MotionPreference; onMotionPreferenceChange?: (value: MotionPreference) => void; updates: ReturnType<typeof useDesktopUpdates>; }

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
      setSettingsReadError(labels.readFailed);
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
    window.electronAPI.getLegalState().then(setLegalState, () => setLanguageError(labels.languageReadFailed));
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
      setLanguageError(labels.languageSaveFailed);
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
      if (result?.success !== true) throw new Error(labels.saveFailed);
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
      setValidateMsg(valid ? labels.valid : labels.invalid);
    } catch { setValidateMsg(labels.validationFailed); }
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
          <h2 id="settings-title" tabIndex={-1} className="drawer-title">{workbench.settings}</h2>
          <button type="button" className="drawer-close" aria-label={labels.close} onClick={handleClose} disabled={saving || pickingFolder}><Icon name="close"/></button>
        </div>

        <div className="settings-layout" inert={saving || pickingFolder}>
          <nav className="settings-nav" aria-label={labels.categories}>
            {(Object.keys(pages) as SettingsPage[]).map(key =>
              <button key={key} type="button" aria-current={page === key ? 'page' : undefined}
                onClick={() => setPage(key)}>{pages[key]}</button>)}
          </nav>
          <div className={page === 'update' ? 'drawer-body update-page' : 'drawer-body'} key={page} aria-label={pages[page]} role="region">
            {page === 'ocr' && <>
              <div className="form-section">
              <div className="form-field">
                <label className="form-label" htmlFor="ocr-mode">{labels.ocrMode}</label>
                <select id="ocr-mode" className="form-select" value={settings.ocr_mode}
                  aria-describedby={settings.ocr_mode === 'local' ? 'provider-description' : 'provider-description cloud-ocr-data'}
                  onChange={e => set('ocr_mode', e.target.value as OcrMode)}>
                  {OCR_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                </select>
                <p className="form-help-text" id="provider-description">{OCR_OPTIONS.find(opt => opt.value === settings.ocr_mode)?.desc}</p>
              </div>
              {settings.ocr_mode !== 'local' && (
                <div>
                  <p className="form-help-text"><span id="cloud-ocr-data">{labels.cloudInfo}</span>{' '}
                    <button type="button" className="btn-link-inline" onClick={() => setLegal('privacy')}>{labels.privacyLink}</button>
                  </p>
                  {cloudNeedsConsent && !changingCloudRecipient && <div className="form-inline">
                    <span className="form-help-text">{labels.localFallback}</span>
                    <button type="button" className="btn-validate" disabled={saveDisabled} onClick={() => void handleSave(true)}>{labels.authorize}</button>
                  </div>}
                </div>
              )}
              </div>

              {settings.ocr_mode === 'paddle' && (
              <div className="form-section">
                <h3 className="form-section-title">{labels.paddle}</h3>
                {settings.has_saved_credentials && !credentialsLoaded && (
                  <button type="button" className="btn-validate" disabled={loadingSettings}
                    onClick={() => void loadSettings(true, true)}>{labels.editCredentials}</button>
                )}
                <div className="form-field">
                  <label className="form-label" htmlFor="paddle-url">{labels.address}</label>
                  <input id="paddle-url" className="form-input" value={settings.paddle_api_url} onChange={e => set('paddle_api_url', e.target.value)} placeholder={labels.addressHint} />
                </div>
                <div className="form-field">
                  <label className="form-label" htmlFor="paddle-token">{labels.token}</label>
                  <input id="paddle-token" className="form-input" type="password" value={settings.paddle_token} onChange={e => set('paddle_token', e.target.value)} disabled={credentialFieldsDisabled} placeholder={settings.has_saved_credentials && !credentialsLoaded ? labels.saved : undefined} />
                </div>
              </div>
              )}

              {settings.ocr_mode === 'baidu' && (
              <div className="form-section">
                <h3 className="form-section-title">{labels.baidu}</h3>
                {settings.has_saved_credentials && !credentialsLoaded && (
                  <button type="button" className="btn-validate" disabled={loadingSettings}
                    onClick={() => void loadSettings(true, true)}>{labels.editCredentials}</button>
                )}
                <div className="form-field">
                  <label className="form-label" htmlFor="baidu-key">API Key</label>
                  <input id="baidu-key" className="form-input" value={settings.baidu_api_key} onChange={e => set('baidu_api_key', e.target.value)} disabled={credentialFieldsDisabled} placeholder={settings.has_saved_credentials && !credentialsLoaded ? labels.saved : undefined} />
                </div>
                <div className="form-field">
                  <label className="form-label" htmlFor="baidu-secret">Secret Key</label>
                  <input id="baidu-secret" className="form-input" type="password" value={settings.baidu_secret_key} onChange={e => set('baidu_secret_key', e.target.value)} disabled={credentialFieldsDisabled} placeholder={settings.has_saved_credentials && !credentialsLoaded ? labels.saved : undefined} />
                </div>
                <div className="validate-row">
                  <button className="btn-validate" onClick={handleValidateBaidu} disabled={validating || credentialFieldsDisabled}>
                    {validating ? labels.validating : labels.validate}
                  </button>
                  {validateMsg && <span role="status" className="validate-msg">{validateMsg}</span>}
                </div>
                <p className="form-help-text">{labels.validationHelp}</p>
              </div>
              )}

              {(settings.ocr_mode === 'local' || cloudNeedsConsent) && (
              <div className="form-field">
                <label className="form-label" htmlFor="ocr-language">{labels.ocrLanguage}</label>
                <select id="ocr-language" className="form-select" value={settings.ocr_language} onChange={e => set('ocr_language', e.target.value as AppSettings['ocr_language'])}>
                  <option value="chi_sim+eng">{labels.simplified}</option>
                  <option value="chi_tra+eng">{labels.traditional}</option>
                  <option value="eng">{labels.english}</option>
                </select>
              </div>
              )}
              {(settings.ocr_mode !== 'paddle' || cloudNeedsConsent) && (
              <div className="form-field">
                <label className="form-label" htmlFor="export-dpi">{labels.dpi}</label>
                <select id="export-dpi" className="form-select" value={settings.export_dpi} onChange={e => set('export_dpi', Number(e.target.value) as AppSettings['export_dpi'])}>
                  <option value={150}>150 DPI</option>
                  <option value={200}>200 DPI</option>
                  <option value={300}>300 DPI</option>
                </select>
                <p className="form-help-text">{labels.dpiHelp}</p>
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
                  {labels.fuzzy}
                </label>
                <p className="form-help-text">
                  {labels.fuzzyHelp}
                </p>
              </div>
              {settings.fuzzy_match_enabled && (
                <div className="form-field">
                  <label className="form-label" htmlFor="fuzzy-threshold">{labels.threshold}</label>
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
                  {historicalThreshold && <p className="form-help">{labels.historicalThreshold}</p>}
                </div>
              )}
              <div className="form-field">
                <label className="form-label" htmlFor="redaction-scope-slider">{labels.scope}</label>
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
                <label className="form-label" htmlFor="ui-theme">{labels.theme}</label>
                <select id="ui-theme" className="form-select" value={theme} onChange={event => setTheme(event.target.value as ThemePreference)}>
                  <option value="system">{labels.system}</option><option value="light">{labels.light}</option><option value="dark">{labels.dark}</option>
                </select>
              </div>
              <div className="form-field">
                <label className="form-label" htmlFor="ui-motion">{labels.motion}</label>
                <select id="ui-motion" className="form-select" value={draftMotion} onChange={event => setDraftMotion(event.target.value as MotionPreference)}>
                  <option value="system">{labels.system}</option><option value="off">{labels.off}</option>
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
                  onChange={event => set('automatic_update_checks', event.target.checked)} /> {labels.automaticUpdates}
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
                  {labels.developer}
                </label>
                <p className="form-help-text">{labels.loggingHelp}</p>
              </div>
              {settings.developer_mode && (
                <div className="form-field">
                  <label className="form-label" htmlFor="log-folder">{labels.folder}</label>
                  <div className="form-inline">
                    <input id="log-folder"
                      type="text"
                      className="form-input"
                      value={settings.log_folder_path}
                      readOnly
                      placeholder={labels.noFolder}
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
                            if (!result.path) throw new Error(labels.folderFailed);
                            set('log_folder_path', result.path);
                          }
                        } catch (error) { setSaveError(userError(error, 'log-folder')); }
                        finally { pickingFolderRef.current = false; setPickingFolder(false); }
                      }}
                    >
                      {labels.chooseFolder}
                    </button>
                  </div>
                </div>
              )}
            </>}
            {page === 'about' && <>
              <h3>{displayCurrentVersion}</h3>
              <p>Redactera · {pkg.license}</p>
              <details className="license-text"><summary>{labels.license}</summary><pre lang="en">{license}</pre></details>
              <div className="form-inline">
                <button type="button" className="btn-link-inline" onClick={() => setLegal('terms')}>{labels.terms}</button>
                <button type="button" className="btn-link-inline" onClick={() => setLegal('privacy')}>{labels.privacy}</button>
              </div>
            </>}
          </div>
        </div>

        <div className="drawer-footer">
          {loadingSettings && <div role="status">{labels.reading}</div>}
          {settingsReadError && <div role="alert">{settingsReadError}</div>}
          {settings.credential_storage_status && settings.credential_storage_status !== 'available' &&
            saveError !== CREDENTIAL_STORAGE_MESSAGES[settings.credential_storage_status] && (
            <div role="status">{CREDENTIAL_STORAGE_MESSAGES[settings.credential_storage_status]}</div>
          )}
          {(settingsReadError || saveError || (settings.credential_storage_status && settings.credential_storage_status !== 'available')) && (
            <button type="button" className="btn-drawer-cancel" onClick={() => void loadSettings(settingsLoaded, Boolean(settings.credential_storage_status && settings.credential_storage_status !== 'read-error'))}
              disabled={loadingSettings || saving || pickingFolder}>{labels.retry}</button>
          )}
          {saveError && <div role="alert">{saveError}</div>}
          <button className="btn-drawer-cancel" onClick={handleClose} disabled={installingUpdate || saving || pickingFolder}>
            {page === 'update' && !changed ? workbench.close : labels.cancel}
          </button>
          {(page !== 'update' || changed) && <button className="btn-drawer-save" onClick={() => void handleSave(changingCloudRecipient)}
            disabled={!changed || installingUpdate || saveDisabled}>{saving ? labels.saving : labels.save}</button>}
        </div>
    </ModalDialog>
    {legal && <LegalDocumentDialog kind={legal} defaultLanguage={legalLanguage} onClose={() => setLegal(null)} />}
  </>;
}
