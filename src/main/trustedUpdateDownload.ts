import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { promisify } from 'node:util';
import { lte } from 'semver';
import type { UpdateDownloadProgress } from '../types/updates';
import { isStableVersion } from './updateVersion';
import type { TrustedInstaller } from './trustedUpdateQuery';

const STALL_TIMEOUT_MS = 12_000;
const runFile = promisify(execFile);
const macQuarantine = `
ObjC.import('Foundation');
ObjC.import('CoreServices');
function run(argv) {
  const file = $.NSURL.fileURLWithPath(argv[0]);
  const fields = $.NSMutableDictionary.alloc.init;
  fields.setObjectForKey($.kLSQuarantineTypeOtherDownload, $.kLSQuarantineTypeKey);
  fields.setObjectForKey('Redactera', $.kLSQuarantineAgentNameKey);
  fields.setObjectForKey($.NSURL.URLWithString(argv[1]), $.kLSQuarantineDataURLKey);
  const error = Ref();
  if (!file.setResourceValueForKeyError(fields, $.NSURLQuarantinePropertiesKey, error)) {
    throw Error(ObjC.unwrap(error[0].localizedDescription));
  }
}`;

export async function writeVerifiedInstaller(source: Readable, destination: string,
  installer: Pick<TrustedInstaller, 'length' | 'sha256'>, signal: AbortSignal,
  onBytes?: (bytes: number) => void): Promise<void> {
  const hash = createHash('sha256');
  let received = 0;
  const measure = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      if (received > installer.length) {
        callback(new Error('Update package exceeds its signed length'));
        return;
      }
      hash.update(chunk);
      onBytes?.(received);
      callback(null, chunk);
    },
  });
  await pipeline(source, measure, createWriteStream(destination, { flags: 'wx', mode: 0o600 }), { signal });
  if (received !== installer.length || hash.digest('hex') !== installer.sha256) {
    throw new Error('Update package does not match its signed length and hash');
  }
}

export async function markWindowsInternetDownload(file: string): Promise<void> {
  await fs.writeFile(file + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n');
}

export async function retireInstalledDownloads(stateDirectory: string, currentVersion: string): Promise<void> {
  const directory = path.join(stateDirectory, 'downloads');
  if (!(await fs.lstat(directory).catch(() => undefined))?.isDirectory()) return;
  const files = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const file of files) {
    const version = /^Redactera-(\d+\.\d+\.\d+)-(?:Setup\.exe|arm64\.dmg)$/.exec(file.name)?.[1];
    if (file.isFile() && isStableVersion(version) && lte(version, currentVersion)) {
      await fs.unlink(path.join(directory, file.name)).catch(() => undefined);
    }
  }
}

export async function downloadTrustedInstaller(installer: TrustedInstaller, stateDirectory: string, signal: AbortSignal,
  progress: (value: UpdateDownloadProgress) => void): Promise<string> {
  const directory = path.join(stateDirectory, 'downloads');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const ready = path.join(directory, path.posix.basename(installer.path));
  let failure: unknown;
  for (const source of installer.sources) {
    signal.throwIfAborted();
    const stage = await fs.mkdtemp(path.join(directory, '.download-'));
    const temporary = path.join(stage, 'installer.part');
    const idle = new AbortController();
    const timer = setTimeout(() => idle.abort(), STALL_TIMEOUT_MS);
    const transfer = AbortSignal.any([signal, idle.signal]);
    const emit = (percent: number) => progress({ source: source.id, percent });
    let verified = false;
    try {
      emit(0);
      const url = new URL(installer.path, source.assetsBaseUrl);
      const response = await fetch(url, { signal: transfer });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error(`Update package HTTP ${response.status}`);
      }
      let reported = 0;
      await writeVerifiedInstaller(Readable.fromWeb(response.body as ReadableStream), temporary, installer, transfer,
        received => {
          timer.refresh();
          const percent = Math.floor(received / installer.length * 100);
          if (percent > reported && percent < 100) {
            reported = percent;
            emit(percent);
          }
        });
      verified = true;
      signal.throwIfAborted();
      if (process.platform === 'darwin') {
        await runFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', macQuarantine, temporary, url.origin + url.pathname], { signal });
      }
      if (process.platform === 'win32') await markWindowsInternetDownload(temporary);
      signal.throwIfAborted();
      await fs.rename(temporary, ready);
      emit(100);
      return ready;
    } catch (error) {
      if (verified) throw error;
      failure = error;
    } finally {
      clearTimeout(timer);
      await fs.rm(stage, { recursive: true });
    }
  }
  signal.throwIfAborted();
  throw failure ?? new Error('No verified update package source is available');
}
