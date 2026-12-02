const { assertReleaseVersion } = require('../../release-version.cjs');

// Windows Installer compares three numeric fields. Burn keeps the public version.
function msiVersionForRelease(version) {
  const [number, prerelease] = assertReleaseVersion(version).split('-');
  const [major, minor, patch] = number.split('.').map(Number);
  if (major > 255 || minor > 255 || patch > 255) {
    throw new Error('The MSI encoding supports 0–255 per public numeric field.');
  }
  if (!prerelease) return `${major}.${minor}.${patch * 256 + 255}`;

  const [stage, sequence] = prerelease.split('.');
  const order = Number(sequence);
  if (order > 63) throw new Error('The MSI encoding supports prerelease sequences 1–63.');
  const offset = { alpha: 0, beta: 64, rc: 128 };
  return `${major}.${minor}.${patch * 256 + offset[stage] + order}`;
}

module.exports = { msiVersionForRelease };
