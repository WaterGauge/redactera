import { compare } from 'semver';
import type { UpdateCheckResult, UpdateSource } from '../types/updates';
import { refreshTrustedMetadata, type TrustedMetadataConfig, type TrustedMetadataSource } from './trustedUpdateMetadata';
import { isStableVersion } from './updateVersion';

export interface TrustedUpdateConfig extends TrustedMetadataConfig {
  platform: NodeJS.Platform;
  arch: string;
  systemVersion: string;
}

export interface TrustedInstaller {
  path: string;
  length: number;
  sha256: string;
  sources: readonly TrustedMetadataSource[];
}

interface SignedTarget {
  length: number;
  hashes: { sha256?: string };
  custom?: {
    version?: unknown;
    platform?: unknown;
    arch?: unknown;
    channel?: unknown;
    minimumSystemVersion?: unknown;
  };
}

function stableVersion(value: unknown): string {
  if (!isStableVersion(value)) throw new Error('Invalid signed stable version');
  return value;
}

function systemVersionParts(value: unknown): readonly [number, number, number] {
  if (typeof value !== 'string' || !/^\d+\.\d+(?:\.\d+)?$/.test(value)) {
    throw new Error('Invalid update system version');
  }
  const [major, minor, patch = 0] = value.split('.').map(Number);
  return [major, minor, patch];
}

function readRelease(path: string, { length, hashes, custom }: SignedTarget) {
  const sha256 = hashes.sha256?.toLowerCase();
  if (custom?.channel !== 'stable' || !sha256 || !/^[a-f0-9]{64}$/.test(sha256) || !Number.isSafeInteger(length) || length <= 0) {
    throw new Error('Invalid signed installer descriptor');
  }
  const version = stableVersion(custom.version);
  const { platform, arch } = custom;
  let asset: string;
  if (platform === 'win32' && arch === 'x64') asset = `Redactera-${version}-Setup.exe`;
  else if (platform === 'darwin' && arch === 'arm64') asset = `Redactera-${version}-arm64.dmg`;
  else throw new Error('Unsupported signed installer platform');
  if (path !== `v${version}/${asset}`) throw new Error('Signed installer filename does not match its release');
  return {
    version, platform, arch, path, length, sha256,
    minimum: systemVersionParts(custom.minimumSystemVersion),
  };
}

export async function checkTrustedUpdates(config: TrustedUpdateConfig, options: {
  currentVersion: string;
  timeoutMs: number;
  region?: string;
  signal?: AbortSignal;
}): Promise<{ result: UpdateCheckResult; installer?: TrustedInstaller }> {
  const { currentVersion, region } = options;
  const timeout = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  const { targets, metadataSources } = await refreshTrustedMetadata(config, signal);
  const { signed } = JSON.parse(targets) as {
    signed: {
      targets: Record<string, SignedTarget>;
      redactera?: { latestVersion?: unknown; releaseNotes?: Record<string, unknown> };
    };
  };
  const globalLatestVersion = stableVersion(signed.redactera?.latestVersion);
  const system = systemVersionParts(config.systemVersion);
  const releases = Object.entries(signed.targets).map(([path, target]) => readRelease(path, target));
  if (releases.some(release => compare(release.version, globalLatestVersion) > 0)) {
    throw new Error('Signed installer is newer than its release catalog');
  }
  const applicable = releases.filter(release => release.platform === config.platform && release.arch === config.arch)
    .sort((left, right) => compare(right.version, left.version));

  function supportsSystem(release: typeof applicable[number]): boolean {
    const [major, minor, patch] = release.minimum;
    return (system[0] - major || system[1] - minor || system[2] - patch) >= 0;
  }

  const target = applicable.find(supportsSystem);
  const unavailableSources = config.sources.map(source => source.id).filter(id => !metadataSources.includes(id));
  const common = { currentVersion, globalLatestVersion, unavailableSources };
  if (target && compare(target.version, currentVersion) > 0) {
    const preferred: UpdateSource = region === 'CN' ? 'tencent' : 'github';
    const source = metadataSources.find(id => id === preferred) ?? metadataSources[0];
    const alternative = metadataSources.find(id => id !== source);
    const tag = `v${target.version}`;
    const notes = signed.redactera?.releaseNotes?.[target.version];
    const orderedSources = config.sources.filter(item => metadataSources.includes(item.id))
      .sort((left, right) => Number(right.id === source) - Number(left.id === source));
    return {
      installer: { path: target.path, length: target.length, sha256: target.sha256, sources: orderedSources },
      result: {
        ...common, updateAvailable: true, latestVersion: target.version,
        releaseNotes: typeof notes === 'string' ? notes : undefined,
        download: { source, tag },
        ...(alternative ? { alternativeDownload: { source: alternative, tag } } : {}),
      },
    };
  }

  const newerIncompatible = applicable.some(release =>
    compare(release.version, currentVersion) > 0 && !supportsSystem(release));
  const targetStatus = newerIncompatible ? 'incompatible' : target && compare(target.version, currentVersion) === 0
    ? 'up-to-date' : 'no-safe-target';
  return { result: { ...common, updateAvailable: false, latestVersion: currentVersion, targetStatus } };
}
