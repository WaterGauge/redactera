"""Local, unsigned build receipt for the common Windows application payload.

Only ordinary files/default data streams and directories are included. The
build and receipt directories must be controlled and quiescent; this is not a
signature, an ACL/ADS audit, or protection from a malicious concurrent writer.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys


MAX_JSON = 16 * 1024 * 1024
EVIDENCE_FILES = ('resources/app-build.json', 'build-evidence.json')


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode('ascii')


def digest(data):
    return hashlib.sha256(data).hexdigest()


def plain(info, directory):
    require(not (stat.S_ISLNK(info.st_mode) or
                 getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT),
            'Application payload contains a link or reparse point')
    require(stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode) and info.st_nlink <= 1,
            'Application payload requires ordinary files and directories')


def ordinary_directory(path):
    # Check ancestors before descending, including Windows junctions.
    for parent in (*reversed(path.parents), path):
        plain(parent.lstat(), True)


def file_value(path, info, capture=False):
    plain(info, False)
    if capture:
        require(info.st_size <= MAX_JSON, 'Application payload JSON is too large')
    with path.open('rb') as stream:
        data = stream.read() if capture else None
        sha = digest(data) if capture else hashlib.file_digest(stream, 'sha256').hexdigest()
    return {'size': info.st_size, 'sha256': sha}, data


def portable_name(name):
    name.encode('utf-8', 'strict')
    require(not re.search(r'[\x00-\x1f<>:"/\\|?*]', name) and not name.endswith((' ', '.'))
            and not re.fullmatch(r'(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])',
                                 name.split('.')[0].rstrip(' ').upper()), 'Invalid Windows application payload path')
    return name.casefold()


def snapshot(root):
    ordinary_directory(root)
    files = {}
    directories = []
    evidence = {}

    def walk(directory, relative):
        aliases = set()
        for name in sorted(os.listdir(directory)):
            alias = portable_name(name)
            require(alias not in aliases, 'Case-colliding Windows application payload paths')
            aliases.add(alias)
            entry = directory / name
            key = relative + name
            info = entry.lstat()
            if stat.S_ISDIR(info.st_mode):
                plain(info, True)
                directories.append(key)
                walk(entry, key + '/')
            else:
                files[key], data = file_value(entry, info, key in EVIDENCE_FILES)
                if data is not None:
                    evidence[key] = data

    walk(root, '')
    require(bool(files), 'Application payload is empty')
    return {'directories': sorted(directories), 'files': files}, evidence


def checked_identity(proof):
    require(isinstance(proof, dict) and set(proof) == {'appBuild', 'asarSha256', 'backendSha256', 'pythonLicensesSha256', 'sourceCommit'},
            'Invalid application payload evidence')
    build = proof['appBuild']
    require(isinstance(build, dict) and set(build) == {'schema', 'buildId', 'flavor', 'applicationSourceSha256', 'contract', 'backendSha256'}
            and build['schema'] == 2 and build['flavor'] == 'normal'
            and isinstance(build['buildId'], str) and re.fullmatch(r'[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}', build['buildId']),
            'Invalid normal application build identity')
    contract = build['contract']
    require(isinstance(contract, dict) and set(contract) == {'protocol', 'appVersion', 'sourceSha256'}
            and contract['protocol'] == 1 and isinstance(contract['appVersion'], str) and bool(contract['appVersion']),
            'Invalid backend contract')
    for value in (build['applicationSourceSha256'], build['backendSha256'], contract['sourceSha256'],
                  proof['asarSha256'], proof['backendSha256'], proof['pythonLicensesSha256']):
        require(isinstance(value, str) and re.fullmatch(r'[a-f0-9]{64}', value), 'Invalid application payload SHA256')
    require(build['backendSha256'] == proof['backendSha256'], 'Inconsistent application backend identity')
    commit = proof['sourceCommit']
    require(commit is None or isinstance(commit, str) and re.fullmatch(r'[a-f0-9]{40}', commit), 'Invalid release source commit')
    return build


def receipt(project, output, proof, mode):
    build = checked_identity(proof)
    require(mode in ('seal', 'verify'), 'Invalid application payload mode')
    ordinary_directory(project)
    # No receipt is allowed inside the payload, even when using a custom output directory.
    state = project / '.project-state' / 'application-payload'
    require(output != state and output not in state.parents and state not in output.parents,
            'Application payload and receipt directories must be separate')
    content, package_evidence = snapshot(output)
    files = content['files']
    for name, expected in (('resources/app.asar', proof['asarSha256']),
                           ('resources/dist/python_backend.exe', proof['backendSha256']),
                           ('resources/dist/python-licenses.zip', proof['pythonLicensesSha256'])):
        require(files.get(name, {}).get('sha256') == expected, 'Application payload differs from verified package: ' + name)
    for name in ('Redactera.exe', 'resources/dist/backend-manifest.json', 'resources/LICENSE', 'resources/icon.ico'):
        require(files.get(name, {}).get('size', 0) > 0, 'Required application payload file missing: ' + name)
    for name in EVIDENCE_FILES:
        require(name in package_evidence, 'Missing application build evidence: ' + name)
        value = json.loads(package_evidence[name])
        if name == 'resources/app-build.json':
            require(value == build, 'Application build identity changed')
        else:
            require(isinstance(value, dict) and all(value.get(key) == proof[key] for key in
                    ('appBuild', 'asarSha256', 'backendSha256', 'pythonLicensesSha256')) and
                    'binary' not in value and 'resources' not in value, 'Application package evidence changed')
    result = {'schema': 1, 'platform': 'win32', 'arch': 'x64', **proof,
              'payloadSha256': digest(canonical(content)), 'payload': content}
    raw = canonical(result)
    require(len(raw) < MAX_JSON, 'Application payload receipt is too large')
    saved_path = state / (build['buildId'] + '.json')
    if mode == 'seal':
        for directory in (state.parent, state):
            directory.mkdir(exist_ok=True)
            plain(directory.lstat(), True)
        with saved_path.open('xb') as stream:
            stream.write(raw)
            stream.write(b'\n')
    else:
        ordinary_directory(state)
        _, saved = file_value(saved_path, saved_path.lstat(), True)
        require(saved == raw + b'\n', 'Application payload receipt differs from the verified build; rebuild the application')
    return {'payloadSha256': result['payloadSha256'], 'executableSha256': files['Redactera.exe']['sha256'],
            'files': len(files), 'directories': len(content['directories'])}


if __name__ == '__main__':
    if len(sys.argv) != 4:
        raise SystemExit('Usage: application-payload.py seal|verify PROJECT OUTPUT (package evidence JSON on stdin)')
    # Resolve neither path through links; the scanner rejects reparse points.
    root, output = (Path(os.path.abspath(value)) for value in sys.argv[2:4])
    print(json.dumps(receipt(root, output, json.load(sys.stdin), sys.argv[1])))
