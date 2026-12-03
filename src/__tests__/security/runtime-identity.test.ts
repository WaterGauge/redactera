import { describe, expect, it } from 'vitest';
import pkg from '../../../package.json';
import lock from '../../../package-lock.json';
import { verifyElectronRuntime } from '../../../e2e/support/runtime-identity';

describe('bundled Electron runtime identity', () => {
  const expected = { electron: pkg.devDependencies.electron, node: '20.0.0', chrome: '100.0.0.0' };
  it('uses the npm-locked Electron release for the native runtime reference', () => {
    expect(lock.packages['node_modules/electron'].version).toBe(pkg.devDependencies.electron);
    expect(() => verifyElectronRuntime(expected, expected)).not.toThrow();
  });
  it.each(['electron', 'node', 'chrome'] as const)('rejects a missing or mismatched %s runtime independently', key => {
    expect(() => verifyElectronRuntime({ ...expected, [key]: undefined }, expected)).toThrow();
    expect(() => verifyElectronRuntime({ ...expected, [key]: '0.0.0' }, expected)).toThrow();
  });
});
