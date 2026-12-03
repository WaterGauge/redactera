export const RELEASES_REPOSITORY = 'WaterGauge/redactera';
export const RELEASES_PAGE_URL = `https://github.com/${RELEASES_REPOSITORY}/releases`;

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
}

interface UpdateError {
  code: string;
  message: string;
}

export type UpdateCheckResult = UpdateInfo & ({ error?: undefined } | { updateAvailable: false; error: UpdateError });
