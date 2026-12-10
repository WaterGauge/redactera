import { valid } from 'semver';

export function isStableVersion(value: unknown): value is string {
  return typeof value === 'string' && valid(value) === value && !value.includes('-');
}
