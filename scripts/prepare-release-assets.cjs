// Local preparation only. Never invokes GitHub or starts an installer.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { verifyReleaseVersion } = require('./release-version.cjs');
const { parseChangelog } = require('../src/data/changelog-format.cjs');

async function hashFile(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function prepare(input, output, root, reference = 'HEAD') {
  input = path.resolve(input); output = path.resolve(output);
  const git = args => execFileSync('git', ['--no-optional-locks', ...args], { cwd: root, encoding: 'utf8' }).trim();
  const ref = reference.startsWith('refs/tags/') ? reference : undefined;
  const { version } = verifyReleaseVersion(root, ref);
  const prefix = 'Redactera-' + version;
  const commit = git(['rev-parse', '--verify', '--end-of-options', reference + '^{commit}']);
  if (git(['rev-parse', 'HEAD']) !== commit || git(['status', '--porcelain', '--untracked-files=no'])) {
    throw Error('Release assets require a clean tracked checkout of the selected commit');
  }
  git(['cat-file', '-e', commit + ':LICENSE']);
  const release = parseChangelog(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'))
    .find(entry => entry.version.replace(/^v/i, '') === version);
  if (!release?.publishedAt || !release.markdown) throw Error('A dated release entry is required in CHANGELOG.md for ' + version);
  const template = fs.readFileSync(path.join(root, 'docs/release-notes/release.md'), 'utf8').replaceAll('{{version}}', version);
  if (fs.existsSync(output)) throw Error('The release output directory must not already exist');
  const installers = [
    { platform: 'macOS', name: `${prefix}-arm64.dmg` },
    { platform: 'Windows', name: `${prefix}-Setup.exe`, buildName: `${prefix} Setup.exe` },
  ];
  const files = installers.map(({ platform, name, buildName = name }) => {
    const source = path.join(input, platform, buildName);
    const info = fs.lstatSync(source);
    if (!info.isFile() || !info.size) throw Error(`Expected a nonempty ${platform} installer at ${source}`);
    return { source, name };
  });
  const upstream = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'release-upstream.json'), 'utf8'));
  const requirements = fs.readFileSync(path.join(root, 'python-backend', 'requirements.txt'), 'utf8').split(/\r?\n/);
  if (!requirements.includes('PyMuPDF==' + upstream.pymupdfVersion)) {
    throw Error('Update the corresponding source records for the pinned PyMuPDF version');
  }
  const sourceDirectory = path.join(input, 'upstream');
  const sourceFiles = upstream.archives.map(({ name, sha256 }) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9.-]*\.tar\.(?:gz|xz)$/.test(name) || !/^[a-f0-9]{64}$/.test(sha256)) {
      throw Error('Invalid upstream source record');
    }
    const source = path.join(sourceDirectory, name);
    if (!fs.lstatSync(source, { throwIfNoEntry: false })?.isFile()) throw Error('Missing upstream source: ' + name);
    return { source, name, sha256 };
  });
  for (const file of sourceFiles) {
    if (await hashFile(file.source) !== file.sha256) {
      throw Error('Upstream source checksum mismatch: ' + file.name);
    }
  }
  fs.mkdirSync(output);
  try {
    const lines = [];
    for (const file of files) {
      const destination = path.join(output, file.name);
      fs.copyFileSync(file.source, destination, fs.constants.COPYFILE_EXCL);
      lines.push(`${await hashFile(destination)}  ${file.name}\n`);
    }
    const sourceArchive = path.join(output, prefix + '-source.tar.gz');
    const upstreamDir = prefix + '/upstream/';
    const sourceReadme = [
      '# Corresponding source / 对应源码', '',
      `Redactera v${version} · Git commit \`${commit}\``, '',
      'The project source and licenses are in the parent directory. See [build instructions](../docs/public/development.md) and [licenses](../docs/public/licensing.md).',
      'The upstream archives retain their original bytes. See [source locations, pinned versions and checksums](../scripts/release-upstream.json).',
      '',
    ].join('\n');
    git(['archive', '--format=tar.gz', '--prefix=' + upstreamDir,
      ...sourceFiles.map(file => '--add-file=' + file.source),
      '--add-virtual-file=' + upstreamDir + 'README.md:' + sourceReadme,
      '--prefix=' + prefix + '/', '--output=' + sourceArchive, commit]);
    const sourceDigest = await hashFile(sourceArchive);
    lines.push(`${sourceDigest}  ${path.basename(sourceArchive)}\n`);
    fs.writeFileSync(path.join(output, 'SHA256SUMS.txt'), lines.join(''), { flag: 'wx' });
    fs.writeFileSync(path.join(output, 'RELEASE_NOTES.md'),
      `## ${version} 更新日志 / What's New\n\n${release.markdown}\n\n${template.trim()}\n\nSource commit \`${commit}\`.\n`, { flag: 'wx' });
    return [...files.map(file => path.join(output, file.name)), sourceArchive, path.join(output, 'SHA256SUMS.txt')];
  } catch (error) {
    // This invocation created this exact directory; never clear an existing one.
    fs.rmSync(output, { recursive: true });
    throw error;
  }
}

module.exports = { prepare };
if (require.main === module) {
  const [, , input, output, commit] = process.argv;
  if (!input || !output || process.argv.length > 5) throw Error('Use prepare-release-assets.cjs INPUT_DIRECTORY NEW_OUTPUT_DIRECTORY [COMMIT]');
  prepare(input, output, path.resolve(__dirname, '..'), commit).then(prepared => {
    console.log(JSON.stringify({ prepared }));
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
