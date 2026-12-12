import { read } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { markWindowsInternetDownload, writeVerifiedInstaller } from './trustedUpdateDownload';
import { checkTrustedUpdates, type TrustedUpdateConfig } from './trustedUpdateQuery';

const readChunk = promisify(read);
const WINDOWS_STAGED_INSTALLER = 'Redactera-Update-Setup.exe';

async function* readExactly(length: number) {
  // Read exactly the signed payload. The launcher uses the same pipe for
  // the later shutdown acknowledgement, so the verifier must not read ahead.
  let remaining = length;
  while (remaining > 0) {
    const buffer = Buffer.allocUnsafe(Math.min(remaining, 64 * 1024));
    const { bytesRead } = await readChunk(0, buffer, 0, buffer.length, null);
    if (!bytesRead) throw new Error('Incomplete update transfer');
    remaining -= bytesRead;
    yield buffer.subarray(0, bytesRead);
  }
}

export async function verifyWindowsUpdate(config: TrustedUpdateConfig, currentVersion: string, requestedVersion: string,
  stagingDirectory: string): Promise<void> {
  const { installer, result } = await checkTrustedUpdates(config, { currentVersion, timeoutMs: 10_000 });
  if (!installer || result.latestVersion !== requestedVersion) {
    throw new Error('The requested Windows update is no longer authorized');
  }
  // The ordinary client and the independent verifier must authorize the same bytes.
  let requestedHash = '';
  for await (const chunk of readExactly(32)) requestedHash += chunk.toString('hex');
  if (requestedHash !== installer.sha256) throw new Error('Update authorization changed');
  const installerFile = path.join(stagingDirectory, WINDOWS_STAGED_INSTALLER);
  await writeVerifiedInstaller(Readable.from(readExactly(installer.length)), installerFile, installer, AbortSignal.timeout(60_000));
  await markWindowsInternetDownload(installerFile);
}
