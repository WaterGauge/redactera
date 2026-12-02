import assert from 'node:assert/strict';
import pkg from '../../package.json';

type ElectronVersions = { electron?: string; node?: string; chrome?: string };

export function verifyElectronRuntime(actual: ElectronVersions, expected: ElectronVersions): void {
  assert.equal(expected.electron, pkg.devDependencies.electron, 'Installed Electron does not match package.json');
  for (const key of ['electron', 'node', 'chrome'] as const) {
    assert.ok(expected[key], `Missing installed Electron ${key} version`);
    assert.equal(actual[key], expected[key], `Unexpected bundled ${key} version`);
  }
}
