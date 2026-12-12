export const RELEASES_REPOSITORY = 'WaterGauge/redactera';
export const RELEASES_PAGE_URL = `https://github.com/${RELEASES_REPOSITORY}/releases`;
export const TENCENT_RELEASES_PAGE_URL = 'https://cnb.cool/redactera/mirror/-/releases';

export type UpdateSource = 'github' | 'tencent';

export interface UpdateDownload {
  source: UpdateSource;
  tag?: string;
}

export interface UpdateDownloadProgress {
  source: UpdateSource;
  percent: number;
}

export type UpdateDownloadResult = 'downloaded' | 'cancelled' | 'busy' | 'check-again' | 'failed';
export type UpdateInstallResult = 'check-again' | 'closing' | 'cancelled' | 'busy' | 'in-use' | 'manual' | 'failed';
export interface UpdateInstallWork {
  active: boolean;
  unsaved: boolean;
}

export interface ChangelogEntry {
  version: string;
  publishedAt: string;
  markdown: string;
}

export interface VersionInfo {
  currentVersion: string;
  entries: ChangelogEntry[];
  canInstallUpdate?: boolean;
}

interface UpdateInfo {
  updateAvailable: boolean;
  currentVersion: string;
  latestVersion: string;
  globalLatestVersion?: string;
  targetStatus?: 'up-to-date' | 'incompatible' | 'no-safe-target';
  releaseNotes?: string;
  download?: UpdateDownload;
  alternativeDownload?: UpdateDownload;
  unavailableSources?: UpdateSource[];
}

interface UpdateError {
  code: string;
  message: string;
}

export type UpdateCheckResult = UpdateInfo & ({ error?: undefined } | { updateAvailable: false; error: UpdateError });
