import { actionErrors } from '../data/errors.zh-CN';
import fs from 'fs';
import { gt, valid } from 'semver';
import https from 'https';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import type { App, SafeStorage } from 'electron';
import { BAIDU_OCR_ORIGIN, CREDENTIAL_STORAGE_MESSAGES, cloudOcrRecipient, credentialStorageBlocked, DEFAULT_SETTINGS,
  type AppSettings, type CredentialStorageStatus } from '../types/settings';
import { validateSettings } from '../utils/validation';
import { isLegalLanguage, LEGAL_DOCUMENT_REVISIONS,
  type LegalDocumentRevisions, type LegalLanguage, type LegalLanguagePreference, type LegalStatus } from '../types/legal';

type OcrRequest = Pick<AppSettings, 'ocr_mode' | 'paddle_api_url'>;
type ProcessingOcr = Pick<AppSettings, 'ocr_mode'> &
  Partial<Pick<AppSettings, 'paddle_api_url' | 'paddle_token' | 'baidu_api_key' | 'baidu_secret_key'>>;

interface SettingsManagerDependencies {
  app: Pick<App, 'getPath'>;
  profileDirectory?: string;
  safeStorage: Pick<SafeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString'> &
    Partial<Pick<SafeStorage, 'getSelectedStorageBackend'>>;
  fsImpl?: Pick<typeof fs, 'readFileSync' | 'writeFileSync' | 'openSync' | 'fsyncSync' | 'closeSync' | 'renameSync' | 'unlinkSync'>;
  httpsImpl?: Pick<typeof https, 'request'>;
  platform?: NodeJS.Platform;
}

export interface SettingsManager {
  readPreferences(): AppSettings;
  readSettings(): AppSettings;
  readProcessingOcr(requested: OcrRequest): ProcessingOcr;
  readLegalStatus(): LegalStatus;
  acknowledgeLegalDocuments(preference: LegalLanguagePreference, version: string): boolean;
  shouldShowChangelog(version: string): boolean;
  isUpdateIgnored(version: string): boolean;
  saveUpdateNotice(key: '_seen_changelog' | '_ignored_update', version: string): boolean;
  saveLegalLanguagePreference(preference: LegalLanguagePreference): boolean;
  writeSettings(settings: AppSettings, approvedRecipient?: string): void;
  writePreferences(settings: AppSettings, approvedRecipient?: string): void;
  validateBaiduKeys(apiKey: string, secretKey: string): Promise<boolean>;
}

function decryptCredential(
  safeStorage: Pick<SafeStorage, 'decryptString'>,
  value: string
): string {
  if (!value) return '';
  const buffer = Buffer.from(value, 'base64');
  if (buffer.toString('base64') !== value) throw new Error('Invalid credential encoding');
  return safeStorage.decryptString(buffer);
}

function encryptCredential(
  safeStorage: Pick<SafeStorage, 'encryptString'>,
  value: string
): string {
  if (!value) return '';
  const encrypted = safeStorage.encryptString(value);
  if (!Buffer.isBuffer(encrypted) || encrypted.length === 0) throw new Error('Invalid encrypted credential');
  return encrypted.toString('base64');
}

const CREDENTIAL_KEYS = ['paddle_token', 'baidu_api_key', 'baidu_secret_key'] as const;
type StoredSettings = Omit<AppSettings, 'credential_storage_status' | 'credential_read_id' | 'has_saved_credentials' |
  'cloud_ocr_authorized'> & { _encrypted?: boolean; _cloud_ocr_consent?: string; _legal_notice?: LegalDocumentRevisions; ui_language?: LegalLanguage;
    _seen_changelog?: string; _ignored_update?: string };

function persistentSettings(settings: AppSettings, disk?: DiskState): StoredSettings {
  // Explicit persistent fields exclude metadata, markers and unknown copies.
  return { ...(disk && { _legal_notice: disk.legalNotice, ui_language: disk.legalLanguage,
    _seen_changelog: disk.seenChangelog, _ignored_update: disk.ignoredUpdate }),
    ocr_mode: settings.ocr_mode, paddle_api_url: settings.paddle_api_url,
    paddle_token: settings.paddle_token, baidu_api_key: settings.baidu_api_key,
    baidu_secret_key: settings.baidu_secret_key, ocr_language: settings.ocr_language,
    export_dpi: settings.export_dpi, fuzzy_match_enabled: settings.fuzzy_match_enabled,
    fuzzy_match_threshold: settings.fuzzy_match_threshold, redaction_scope: settings.redaction_scope,
    automatic_update_checks: settings.automatic_update_checks,
    developer_mode: settings.developer_mode, log_folder_path: settings.log_folder_path };
}

function withoutCredentials(settings: AppSettings): AppSettings {
  const preferences = { ...settings };
  for (const key of CREDENTIAL_KEYS) preferences[key] = '';
  return preferences;
}

interface DiskState {
  settings: AppSettings;
  revision: string;
  encrypted: boolean;
  readError: boolean;
  cloudConsent?: string;
  legalNotice?: LegalDocumentRevisions;
  legalLanguage?: LegalLanguage;
  seenChangelog?: string;
  ignoredUpdate?: string;
  raw?: Record<string, unknown>;
}

interface ReadState {
  settings: AppSettings;
  status: CredentialStorageStatus;
  revision: string;
  hasCredentials: boolean;
}

function consentDigest(recipient: string): string {
  return createHash('sha256').update(recipient).digest('hex');
}

function hasCloudConsent(state: DiskState): boolean {
  const recipient = cloudOcrRecipient(state.settings);
  return recipient !== undefined && state.cloudConsent === consentDigest(recipient);
}

function preserveCloudConsent(toSave: StoredSettings, current: DiskState, approvedRecipient?: string): void {
  const recipient = cloudOcrRecipient(toSave);
  if (recipient && (approvedRecipient === recipient || (hasCloudConsent(current) && cloudOcrRecipient(current.settings) === recipient))) {
    toSave._cloud_ocr_consent = consentDigest(recipient);
  }
}

export function createSettingsManager({
  app,
  profileDirectory,
  safeStorage,
  fsImpl = fs,
  httpsImpl = https,
  platform = process.platform,
}: SettingsManagerDependencies): SettingsManager {
  if (profileDirectory !== undefined && !path.isAbsolute(profileDirectory)) throw Error('Invalid settings profile directory');
  const getSettingsPath = (): string => path.join(profileDirectory ?? app.getPath('userData'), 'settings.json');
  const reads = new Map<string, { status?: CredentialStorageStatus; revision: string; credentialsLoaded: boolean }>();

  const rememberRead = (revision: string, status: CredentialStorageStatus | undefined, credentialsLoaded: boolean): string => {
    const id = randomUUID();
    if (reads.size >= 64) reads.delete(reads.keys().next().value as string);
    reads.set(id, { status, revision, credentialsLoaded });
    return id;
  };

  const secureStorageAvailable = (): boolean => {
    try {
      if (!safeStorage.isEncryptionAvailable()) return false;
      return platform !== 'linux' || ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']
        .includes(safeStorage.getSelectedStorageBackend?.() ?? 'unknown');
    } catch { return false; }
  };

  const readDisk = (): DiskState => {
    let raw: string;
    try {
      raw = fsImpl.readFileSync(getSettingsPath(), 'utf-8');
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException)?.code === 'ENOENT';
      return { settings: { ...DEFAULT_SETTINGS }, revision: missing ? 'missing' : 'unreadable',
        encrypted: false, readError: !missing };
    }

    const revision = createHash('sha256').update(raw).digest('hex');
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid settings');
      const merged: StoredSettings = { ...DEFAULT_SETTINGS, ...parsed };
      // Validate the disk marker before interpreting or discarding it.
      if (!validateSettings(merged)) throw new Error('Invalid settings');
      return { settings: persistentSettings(merged), revision, encrypted: merged._encrypted === true, readError: false,
        seenChangelog: merged._seen_changelog, ignoredUpdate: merged._ignored_update,
        cloudConsent: merged._cloud_ocr_consent, legalNotice: merged._legal_notice,
        legalLanguage: isLegalLanguage(merged.ui_language) ? merged.ui_language : undefined, raw: parsed as Record<string, unknown> };
    } catch {
      return { settings: { ...DEFAULT_SETTINGS }, revision, encrypted: false, readError: true };
    }
  };

  const readPreferences = (): AppSettings => {
    const state = readDisk();
    const status = state.readError ? 'read-error' : undefined;
    return { ...withoutCredentials(state.settings), credential_storage_status: status,
      credential_read_id: rememberRead(state.revision, status, false),
      cloud_ocr_authorized: hasCloudConsent(state),
      has_saved_credentials: CREDENTIAL_KEYS.some(key => state.settings[key] !== '') };
  };

  const readStored = ({ settings, revision, encrypted, readError } = readDisk()): ReadState => {
    if (readError) return { settings, revision, status: 'read-error', hasCredentials: false };
    const hasCredentials = CREDENTIAL_KEYS.some(key => settings[key] !== '');
    const available = secureStorageAvailable();
    if (encrypted && hasCredentials) {
      if (!available) return { settings: withoutCredentials(settings), status: 'locked', revision, hasCredentials };
      try {
        const decrypted = CREDENTIAL_KEYS.map(key => decryptCredential(safeStorage, settings[key]));
        CREDENTIAL_KEYS.forEach((key, index) => { settings[key] = decrypted[index]; });
      } catch {
        return { settings: withoutCredentials(settings), status: 'decrypt-error', revision, hasCredentials };
      }
    }
    return { settings, status: hasCredentials && !encrypted ? 'legacy' : available ? 'available' : 'unavailable',
      revision, hasCredentials };
  };

  const readSettings = (): AppSettings => {
    const disk = readDisk();
    const state = readStored(disk);
    return { ...state.settings, credential_storage_status: state.status,
      credential_read_id: rememberRead(state.revision, state.status, true),
      cloud_ocr_authorized: hasCloudConsent(disk),
      has_saved_credentials: state.hasCredentials };
  };

  const readProcessingOcr = (requested: OcrRequest): ProcessingOcr => {
    const disk = readDisk();
    // The pending document may only go to the service shown in its settings snapshot.
    if (!hasCloudConsent(disk) || cloudOcrRecipient(disk.settings) !== cloudOcrRecipient(requested)) {
      return { ocr_mode: 'local' };
    }
    const { settings, status } = readStored(disk);
    if (credentialStorageBlocked(status)) throw new Error(CREDENTIAL_STORAGE_MESSAGES[status]);
    return settings.ocr_mode === 'paddle'
      ? { ocr_mode: 'paddle', paddle_api_url: settings.paddle_api_url, paddle_token: settings.paddle_token }
      : { ocr_mode: 'baidu', baidu_api_key: settings.baidu_api_key, baidu_secret_key: settings.baidu_secret_key };
  };

  const replaceSettings = (serialized: string): void => {
    const temporary = path.join(path.dirname(getSettingsPath()), `.settings-${randomUUID()}.tmp`);
    let descriptor: number | undefined;
    let created = false;
    let published = false;
    try {
      descriptor = fsImpl.openSync(temporary, 'wx', 0o600);
      created = true;
      fsImpl.writeFileSync(descriptor, serialized, 'utf-8');
      fsImpl.fsyncSync(descriptor);
      const closing = descriptor;
      descriptor = undefined;
      fsImpl.closeSync(closing);
      fsImpl.renameSync(temporary, getSettingsPath());
      published = true;
    } catch {
      throw new Error(actionErrors.settingsWrite);
    } finally {
      if (descriptor !== undefined) { try { fsImpl.closeSync(descriptor); } catch { /* Keep the original file. */ } }
      if (created && !published) { try { fsImpl.unlinkSync(temporary); } catch { /* Leave the original settings in place. */ } }
    }
  };

  const readLegalStatus = (): LegalStatus => {
    const { legalNotice, legalLanguage } = readDisk();
    return {
      acknowledged: legalNotice?.terms === LEGAL_DOCUMENT_REVISIONS.terms &&
        legalNotice.privacy === LEGAL_DOCUMENT_REVISIONS.privacy,
      languagePreference: legalLanguage ?? 'system',
    };
  };

  const writeMetadata = (edit: (next: Record<string, unknown>, disk: DiskState) => void): boolean => {
    const disk = readDisk();
    if (disk.readError) return false;
    const next = { ...disk.raw };
    edit(next, disk);
    const serialized = JSON.stringify(next, null, 2);
    try {
      replaceSettings(serialized);
    } catch {
      return false;
    }
    // A metadata-only write does not invalidate the credentials already read for the settings form.
    const revision = createHash('sha256').update(serialized).digest('hex');
    for (const read of reads.values()) {
      if (read.revision === disk.revision) read.revision = revision;
    }
    return true;
  };

  const writeLegalSettings = (preference: LegalLanguagePreference, version?: string) =>
    writeMetadata((next, disk) => {
      if (preference === 'system') delete next.ui_language;
      else next.ui_language = preference;
      if (version) {
        next._legal_notice = LEGAL_DOCUMENT_REVISIONS;
        // First launch creates the profile. Older installations already have settings.
        if (!disk.raw) next._seen_changelog = version;
      }
    });

  const writeSettings = (settings: AppSettings, approvedRecipient?: string): void => {
    if (!validateSettings(settings) || '_encrypted' in settings) {
      throw new Error('Invalid settings format');
    }

    const disk = readDisk();
    const current = readStored(disk);
    if (credentialStorageBlocked(current.status)) throw new Error(CREDENTIAL_STORAGE_MESSAGES[current.status]);
    const receipt = settings.credential_read_id ? reads.get(settings.credential_read_id) : undefined;
    if (credentialStorageBlocked(settings.credential_storage_status) ||
        (settings.credential_read_id !== undefined && (!receipt || credentialStorageBlocked(receipt.status) || receipt.revision !== current.revision)) ||
        (current.hasCredentials && !receipt?.credentialsLoaded) || (approvedRecipient && !receipt)) {
      throw new Error(actionErrors.staleCredentials);
    }

    const toSave = persistentSettings(settings, disk);
    preserveCloudConsent(toSave, disk, approvedRecipient);
    if (CREDENTIAL_KEYS.some(key => settings[key] !== '')) {
      if (!secureStorageAvailable()) throw new Error(CREDENTIAL_STORAGE_MESSAGES.unavailable);
      try {
        for (const key of CREDENTIAL_KEYS) toSave[key] = encryptCredential(safeStorage, settings[key]);
      } catch {
        throw new Error(actionErrors.encryptCredentials);
      }
      toSave._encrypted = true;
    }

    replaceSettings(JSON.stringify(toSave, null, 2));
  };

  const writePreferences = (settings: AppSettings, approvedRecipient?: string): void => {
    if (!validateSettings(settings) || '_encrypted' in settings) throw new Error('Invalid settings format');
    const current = readDisk();
    if (current.readError) throw new Error(CREDENTIAL_STORAGE_MESSAGES['read-error']);
    const receipt = settings.credential_read_id ? reads.get(settings.credential_read_id) : undefined;
    if (!receipt || receipt.status === 'read-error' || receipt.revision !== current.revision) {
      throw new Error(actionErrors.staleSettings);
    }
    const toSave = persistentSettings(settings, current);
    preserveCloudConsent(toSave, current, approvedRecipient);
    // Ordinary preferences preserve the stored credential bytes without decrypting.
    for (const key of CREDENTIAL_KEYS) toSave[key] = current.settings[key];
    if (current.encrypted) toSave._encrypted = true;
    replaceSettings(JSON.stringify(toSave, null, 2));
  };

  const validateBaiduKeys = (apiKey: string, secretKey: string): Promise<boolean> =>
    new Promise((resolve) => {
      const body = new URLSearchParams({
        grant_type: 'client_credentials', client_id: apiKey, client_secret: secretKey,
      }).toString();
      const request = httpsImpl.request(`${BAIDU_OCR_ORIGIN}/oauth/2.0/token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body),
        },
      }, (response) => {
        let data = '';
        response.on('data', (chunk: Buffer | string) => {
          data += chunk.toString();
        });
        response.on('end', () => {
          try {
            const parsed = JSON.parse(data) as { access_token?: string };
            resolve(Boolean(parsed.access_token));
          } catch {
            resolve(false);
          }
        });
      });

      request.on('error', () => resolve(false));
      request.setTimeout(10000, () => {
        request.destroy();
        resolve(false);
      });
      request.end(body);
    });

  return {
    readPreferences,
    readSettings,
    readProcessingOcr,
    readLegalStatus,
    acknowledgeLegalDocuments: writeLegalSettings,
    saveLegalLanguagePreference: preference => writeLegalSettings(preference),
    shouldShowChangelog(version) {
      const { raw, seenChangelog } = readDisk();
      const seen = valid(seenChangelog);
      return !!raw && (!seen || gt(version, seen));
    },
    isUpdateIgnored: version => readDisk().ignoredUpdate === version,
    saveUpdateNotice: (key, version) => writeMetadata(next => { next[key] = version; }),
    writeSettings,
    writePreferences,
    validateBaiduKeys,
  };
}
