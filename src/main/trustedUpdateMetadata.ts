import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BaseFetcher, Updater } from 'tuf-js';
import { DownloadHTTPError } from 'tuf-js/dist/error';
import type { UpdateSource } from '../types/updates';

export interface TrustedMetadataSource {
  id: UpdateSource;
  metadataBaseUrl: string;
  assetsBaseUrl: string;
}

export interface TrustedMetadataConfig {
  stateDirectory: string;
  bootstrapRoot: string;
  sources: readonly TrustedMetadataSource[];
}

const roles = ['root', 'timestamp', 'snapshot', 'targets'] as const;
type Metadata = Partial<Record<typeof roles[number], string>>;

class MetadataFetcher extends BaseFetcher {
  constructor(private readonly deadline: AbortSignal) { super(); }

  async fetch(url: string) {
    const signal = AbortSignal.any([this.deadline, AbortSignal.timeout(2_000)]);
    const response = await fetch(url, { redirect: 'error', signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw new DownloadHTTPError(`Update metadata HTTP ${response.status}`, response.status);
    }
    if (!response.body) throw new Error('Update metadata response was empty');
    return response.body;
  }
}

function stageMetadata(dir: string, metadata: Metadata): void {
  for (const role of roles) {
    const bytes = metadata[role];
    if (bytes !== undefined) fs.writeFileSync(path.join(dir, `${role}.json`), bytes);
  }
}

function readStagedMetadata(dir: string): Metadata {
  const metadata: Metadata = {};
  for (const role of roles) {
    try {
      const bytes = fs.readFileSync(path.join(dir, `${role}.json`), 'utf8');
      // A failed write in the staging directory must leave the SQLite checkpoint intact.
      JSON.parse(bytes);
      metadata[role] = bytes;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return metadata;
}

export async function refreshTrustedMetadata({ stateDirectory, bootstrapRoot, sources }: TrustedMetadataConfig,
  requestSignal: AbortSignal):
Promise<{ targets: string; metadataSources: readonly UpdateSource[] }> {
  requestSignal.throwIfAborted();
  fs.mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
  const database = new DatabaseSync(path.join(stateDirectory, 'metadata.sqlite'), { timeout: 0 });
  let stage: string | undefined;
  try {
    database.exec('BEGIN IMMEDIATE');
    database.exec(`CREATE TABLE IF NOT EXISTS trusted_metadata (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      state TEXT NOT NULL
    ) STRICT`);
    const stored = database.prepare('SELECT state FROM trusted_metadata WHERE singleton = 1').get();
    let metadata: Metadata = stored ? JSON.parse(stored.state as string) : { root: bootstrapRoot };
    stage = fs.mkdtempSync(path.join(stateDirectory, 'metadata-'));
    stageMetadata(stage, metadata);

    let verified: { metadata: Metadata; sources: UpdateSource[] } | undefined;
    let refreshFailure: unknown;
    for (const source of sources) {
      if (requestSignal.aborted) break;
      const updater = new Updater({
        metadataDir: stage,
        metadataBaseUrl: source.metadataBaseUrl,
        fetcher: new MetadataFetcher(requestSignal),
      });
      let complete = true;
      try {
        await updater.refresh();
      } catch (error) {
        refreshFailure ??= error;
        complete = false;
      }

      metadata = readStagedMetadata(stage);
      if (verified && (verified.metadata.root !== metadata.root || verified.metadata.timestamp !== metadata.timestamp)) {
        verified = undefined;
      }
      if (complete) {
        verified ??= { metadata, sources: [] };
        verified.sources.push(source.id);
      }
    }

    // Keep a verified root or timestamp even if a later file is still syncing.
    database.prepare(`INSERT INTO trusted_metadata (singleton, state) VALUES (1, ?)
      ON CONFLICT (singleton) DO UPDATE SET state = excluded.state`).run(JSON.stringify(metadata));
    database.exec('COMMIT');
    if (!verified?.metadata.targets) {
      requestSignal.throwIfAborted();
      throw refreshFailure ?? new Error('No complete trusted update metadata');
    }
    return { targets: verified.metadata.targets, metadataSources: verified.sources };
  } finally {
    database.close();
    if (stage) fs.rmSync(stage, { recursive: true });
  }
}
