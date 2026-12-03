export const RELEASES_REPOSITORY = 'WaterGauge/redactera';
export const RELEASES_PAGE_URL = `https://github.com/${RELEASES_REPOSITORY}/releases`;
export const TENCENT_RELEASES_PAGE_URL = 'https://cnb.cool/redactera/mirror/-/releases';
export const TENCENT_LATEST_RELEASE_URL = `${TENCENT_RELEASES_PAGE_URL}/latest`;

export type UpdateSource = 'github' | 'tencent';

export interface UpdateDownload {
  source: UpdateSource;
  tag: string;
}

export interface ChangelogEntry {
  version: string;
  publishedAt: string;
  markdown: string;
}

export interface VersionInfo {
  currentVersion: string;
  entries: ChangelogEntry[];
}

interface UpdateInfo {
  updateAvailable: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseNotes?: string;
  publishedAt?: string;
  url?: string;
  prerelease?: boolean;
  download?: UpdateDownload;
  alternativeDownload?: UpdateDownload;
  unavailableSources?: UpdateSource[];
}

interface UpdateError {
  code: string;
  message: string;
}

export type UpdateCheckResult = UpdateInfo & ({ error?: undefined } | { updateAvailable: false; error: UpdateError });
