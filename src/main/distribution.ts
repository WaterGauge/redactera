import path from 'node:path';

export type UpdateAuthority = 'github-manual' | 'system-managed';
export interface DistributionProfile {
  readonly userData: string;
  readonly sessionData: string;
  readonly fileSessions: string;
}

// Electron's read-only marker detects MSIX, not Store authenticity. This
// release supports desktop distribution only; never route MSIX to legacy data.
export function desktopDistribution(markers: { windowsStore: unknown; mas: unknown }):
  Readonly<{ channel: 'github'; updateAuthority: 'github-manual' }> | null {
  if ((markers.windowsStore !== undefined && markers.windowsStore !== false) ||
      (markers.mas !== undefined && markers.mas !== false)) return null;
  return Object.freeze({ channel: 'github', updateAuthority: 'github-manual' });
}

export function captureDesktopProfile(userData: string, sessionData: string): DistributionProfile {
  if (!path.isAbsolute(userData) || !path.isAbsolute(sessionData)) throw Error('Invalid desktop profile directory');
  // Preserve the existing Electron profile exactly, including E2E isolation.
  return Object.freeze({ userData, sessionData, fileSessions: path.join(userData, 'file-sessions') });
}
