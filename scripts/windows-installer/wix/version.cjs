const { assertReleaseVersion } = require('../../release-version.cjs');

// Candidate encoding for the WPF development bundles. Windows Installer
// compares only three numeric fields. Leave the public Burn version intact.
function candidateMsiVersion(version) {
  const [number, prerelease] = assertReleaseVersion(version).split('-');
  const [major, minor, patch] = number.split('.').map(Number);
  if (major > 255 || minor > 255 || patch > 255) {
    throw new Error('The version falls outside the candidate MSI encoding (0–255 per public numeric field).');
  }
  if (!prerelease) return `${major}.${minor}.${patch * 256 + 255}`;

  const [stage, sequence] = prerelease.split('.');
  const order = Number(sequence);
  if (order > 63) throw new Error('The candidate MSI encoding supports prerelease sequences 1–63.');
  const offset = { alpha: 0, beta: 64, rc: 128 };
  return `${major}.${minor}.${patch * 256 + offset[stage] + order}`;
}

module.exports = { candidateMsiVersion };
