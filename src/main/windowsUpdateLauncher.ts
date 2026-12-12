import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { open } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { TrustedInstaller } from './trustedUpdateQuery';

export interface DownloadedInstaller extends Pick<TrustedInstaller, 'path' | 'length' | 'sha256'> {
  file: string;
  version: string;
}

export class WindowsUpdateError extends Error {
  constructor(readonly status: 'cancelled' | 'in-use' | 'manual' | 'failed') {
    super(status);
  }
}

export async function prepareWindowsUpdate(update: DownloadedInstaller, signal: AbortSignal): Promise<() => Promise<void>> {
  const nonce = randomUUID().replaceAll('-', '');
  const pipe = '\\\\.\\pipe\\Redactera.Update.' + nonce;
  const server = createServer();
  let channel: Socket | undefined;
  let ready = false;
  try {
    server.listen(pipe);
    await once(server, 'listening', { signal });
    const connection = once(server, 'connection', { signal }).then(([socket]) => {
      channel = socket as Socket;
      server.close();
      return channel;
    });
    const launcher = path.join(path.dirname(process.execPath), 'Redactera.UpdateLauncher.exe');
    // The launcher waits for this process to exit before starting Setup.
    const child = spawn(launcher, [nonce, String(process.pid), update.version], {
      detached: true, windowsHide: true, stdio: 'ignore',
    });
    child.unref();
    const refused = new Promise<never>((_resolve, reject) => {
      child.once('error', (error: NodeJS.ErrnoException) => reject(new WindowsUpdateError(error.code === 'ENOENT' ? 'manual' : 'failed')));
      child.once('exit', code => reject(new WindowsUpdateError(
        code === 1223 ? 'cancelled' : code === 32 ? 'in-use' : code === 50 ? 'manual' : 'failed')));
    });
    const socket = await Promise.race([connection, refused]);
    const opened = await open(update.file, 'r');
    if ((await opened.stat()).size !== update.length) {
      await opened.close();
      throw new WindowsUpdateError('failed');
    }
    const verification = once(socket, 'data', { signal });
    // A native rejection can close the pipe while the file is being read.
    const connectionLost = once(socket, 'close').then(() => { throw new WindowsUpdateError('failed'); });
    const file = opened.createReadStream({ end: update.length - 1 });
    let transferred = 0;
    file.on('data', chunk => { transferred += chunk.length; });
    socket.write(Buffer.from(update.sha256, 'hex'));
    const transfer = pipeline(file, socket, { end: false, signal }).then(() => {
      if (transferred !== update.length) throw new WindowsUpdateError('failed');
    });
    await Promise.race([
      (async () => {
        const [, [status]] = await Promise.all([transfer, verification]);
        if (!Buffer.isBuffer(status) || status.length !== 1 || status[0] !== 0x56) throw new WindowsUpdateError('failed');
      })(),
      refused,
      connectionLost,
    ]);
    ready = true;
    return () => new Promise<void>((resolve, reject) => {
      socket.write('I', error => error ? reject(error) : resolve());
    });
  } finally {
    if (server.listening) server.close();
    if (!ready) channel?.destroy();
  }
}
