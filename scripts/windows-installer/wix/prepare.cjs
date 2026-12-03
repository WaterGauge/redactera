const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { version, packages, vcRedist } = require('./toolchain.json');

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function cachedInput(cache, file, url, digest) {
  const destination = path.join(cache, file);
  if (fs.existsSync(destination) && sha256(fs.readFileSync(destination)) === digest) return destination;
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`Failed to download ${file} (HTTP ${response.status}).`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== digest) throw new Error(`Checksum mismatch for ${file}.`);
  const temp = destination + '.' + randomUUID();
  try {
    fs.writeFileSync(temp, bytes, { flag: 'wx' });
    fs.renameSync(temp, destination);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return destination;
}

async function withToolchain(root, includeVcRedist, build) {
  const state = path.join(root, '.project-state', 'windows-installer');
  const cache = path.join(state, 'inputs', 'wix');
  fs.mkdirSync(cache, { recursive: true });
  const archives = Promise.all(Object.entries(packages).map(async ([name, spec]) => {
    const file = `${spec.id}.${version}.nupkg`;
    const url = `https://api.nuget.org/v3-flatcontainer/${spec.id}/${version}/${file}`;
    return [name, spec.directory, await cachedInput(cache, file, url, spec.sha256)];
  }));
  const [inputs, redist] = await Promise.all([archives,
    includeVcRedist ? cachedInput(cache, vcRedist.file, vcRedist.url, vcRedist.sha256) : null]);
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  const tools = fs.mkdtempSync(path.join(state, 'wix-'));
  try {
    let api;
    for (const [name, directory, archive] of inputs) {
      if (directory) {
        const unpacked = path.join(tools, 'unpacked');
        fs.mkdirSync(unpacked);
        execFileSync(tar, ['-xf', archive, '-C', unpacked, directory], { stdio: 'inherit' });
        fs.renameSync(path.join(unpacked, directory), path.join(tools, name));
        fs.rmSync(unpacked, { recursive: true });
      } else {
        api = archive;
      }
    }
    return await build(tools, redist, api);
  } finally {
    fs.rmSync(tools, { recursive: true, force: true });
  }
}

module.exports = { withToolchain };
