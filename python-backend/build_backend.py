"""Native, fail-closed backend build. Never installs packages or OCR resources."""
import base64
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import platform
import re
import subprocess
import sys
import sysconfig
import tempfile
import time
from typing import Any
from zipfile import ZIP_DEFLATED, ZipFile

import pymupdf as fitz

from build_info import runtime_versions, source_contract

MODEL_DIGESTS = {
    "PP-OCRv6_det_small.onnx": "090f04abcd9d9a7498bc4ebf677e4cb9bdce1fe4197ddb7e529f1ef44e1ff94f",
    "ch_ppocr_mobile_v2.0_cls_mobile.onnx": "e47acedf663230f8863ff1ab0e64dd2d82b838fceb5957146dab185a89d6215c",
    "PP-OCRv6_rec_small.onnx": "6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884"
}


def sha256(file: Path) -> str:
    return hashlib.sha256(file.read_bytes()).hexdigest()


def windows_vc_runtime(lock: dict[str, Any]) -> dict[str, str]:
    vswhere = Path(os.environ["ProgramFiles(x86)"]) / "Microsoft Visual Studio" / "Installer" / "vswhere.exe"
    installations = subprocess.check_output([str(vswhere), "-products", "*", "-format", "json", "-utf8"],
                                            encoding="utf-8", timeout=20)
    for installed in json.loads(installations):
        if installed["isPrerelease"]:
            continue
        directory = Path(installed["installationPath"]) / lock["redistDirectory"]
        files = {name: directory / name for name in lock["dlls"]}
        if all(path.is_file() and sha256(path) == lock["dlls"][name] for name, path in files.items()):
            return {name: str(path) for name, path in files.items()}
    raise RuntimeError("The locked x64 Visual Studio redistributable DLLs are missing or differ from their SHA-256 values")


def write_python_notices(run: Path, project_license: Path, openssl_license: Path | None,
                         windows_runtime: dict[str, Any] | None) -> str:
    analysis = json.loads((run / "analyzed-inputs.json").read_text(encoding="utf-8"))
    origins = {Path(source).resolve() for rows in analysis.values()
               for _, source, kind in rows if kind != "SYMLINK"}
    stdlib = Path(sysconfig.get_path("stdlib"))
    cpython_license = next((file for file in (stdlib / "LICENSE.txt",
        Path(sys.base_prefix) / "LICENSE.txt", Path(sys.base_prefix) / "LICENSE") if file.is_file()), None)
    if cpython_license is None:
        raise RuntimeError("The native Python distribution must provide its license text")

    packages = {"CPython": platform.python_version()}
    destination = run / "dist/python-licenses.zip"
    notice_name = re.compile(r"^(LICEN[SC]E|MODEL_LICENSES|COPYING|NOTICE|COPYRIGHT|AUTHORS)(\b|_)", re.IGNORECASE)
    with ZipFile(destination, "x", compression=ZIP_DEFLATED) as archive:
        archive.writestr("CPython/LICENSE.txt", cpython_license.read_bytes())
        if openssl_license is not None:
            archive.writestr("OpenSSL/LICENSE.txt", openssl_license.read_bytes())
        if windows_runtime is not None:
            archive.writestr("Microsoft-Visual-Cpp-Runtime/NOTICE.txt",
                             f"Microsoft Visual C++ x64 runtime {windows_runtime['version']}.\n"
                             "Copyright Microsoft Corporation. The original DLLs are shipped with the application.\n"
                             + "\n".join(windows_runtime["dlls"]) + "\n\n"
                             + windows_runtime["redistributionUrl"] + "\n" + windows_runtime["runtimeTermsUrl"] + "\n")
        for distribution in importlib.metadata.distributions():
            files = distribution.files or ()
            name = distribution.metadata["Name"]
            if name.casefold() != "pyinstaller" and not any(
                Path(str(distribution.locate_file(file))).resolve() in origins for file in files
            ):
                continue
            if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", name) or name in packages:
                raise RuntimeError("Invalid or duplicate Python distribution name")
            notices = [file for file in files if file.parts[0].endswith(".dist-info")
                       and ".." not in file.parts and notice_name.match(file.name)]
            if name.casefold() == "onnxruntime":
                notices = [file for file in files if str(file) in ("onnxruntime/LICENSE", "onnxruntime/ThirdPartyNotices.txt")]
            if not notices:
                raise RuntimeError("Missing Python distribution license: " + name)
            for file in notices:
                contents = Path(str(distribution.locate_file(file))).read_bytes()
                digest = base64.urlsafe_b64encode(hashlib.sha256(contents).digest()).rstrip(b"=").decode("ascii")
                if not contents or (file.hash and file.hash.mode == "sha256" and file.hash.value != digest):
                    raise RuntimeError("Invalid Python distribution license: " + name)
                archive.writestr("/".join((name, *file.parts[1:])), contents)
            if name.casefold() == "pymupdf":
                archive.writestr(f"{name}/AGPL-3.0.txt", project_license.read_bytes())
            packages[name] = distribution.version
        archive.writestr("python-distributions.json", json.dumps(packages, indent=2, sort_keys=True) + "\n")
    return sha256(destination)


def verify_frozen_dependencies(check: dict[str, Any], upstream: dict[str, Any], tools: dict[str, str]) -> None:
    expected = {"pymupdf": upstream["pymupdfVersion"], "mupdf": upstream["mupdfVersion"],
                "requests": tools["requests"], "pillow": tools["Pillow"], "onnxruntime": tools["onnxruntime"]}
    if any(check.get(name) != version for name, version in expected.items()):
        raise RuntimeError("Frozen PDF engine, HTTP client or image decoder does not match the build environment")


def promote_dist(source: Path, destination: Path) -> None:
    delays = (0.25, 0.5, 1, 2, 4)
    for attempt in range(len(delays) + 1):
        try:
            source.rename(destination)
        except PermissionError as error:
            if sys.platform != "win32" or getattr(error, "winerror", None) != 5 or attempt == len(delays):
                raise
            delay = delays[attempt]
            print(f"Backend dist rename: WinError 5, retry {attempt + 1}/{len(delays)} in {delay}s", flush=True)
            time.sleep(delay)
        else:
            if attempt:
                print(f"Backend dist rename succeeded after {attempt} retries", flush=True)
            return


def build() -> None:
    root = Path(__file__).resolve().parent.parent
    if sys.platform not in ("darwin", "win32"):
        raise RuntimeError("Run Windows builds with native Windows Python; macOS builds require macOS Python")
    architecture = {"arm64": "arm64", "aarch64": "arm64", "x86_64": "x64", "amd64": "x64"}.get(platform.machine().lower())
    if not architecture or sys.version_info[:2] != (3, 11):
        raise RuntimeError("A supported native architecture and Python 3.11 are required")
    tools = {}
    for requirement in (root / "python-backend/requirements.txt").read_text().splitlines():
        if not requirement.strip() or requirement.startswith("#"):
            continue
        name, expected = requirement.split("==")
        actual = importlib.metadata.version(name)
        if actual != expected:
            raise RuntimeError("Installed dependency does not match requirements: " + name)
        tools[name] = actual
    upstream = json.loads((root / "scripts/release-upstream.json").read_text(encoding="utf-8"))
    runtime = runtime_versions()
    pinned_runtime = {name: upstream["pythonRuntime"][name] for name in runtime}
    if os.environ.get("PDF_REQUIRE_RELEASE_RUNTIME") == "1" and runtime != pinned_runtime:
        raise RuntimeError("Release builds require the pinned Python and OpenSSL versions")
    if fitz.VersionBind != upstream["pymupdfVersion"] or fitz.VersionFitz != upstream["mupdfVersion"]:
        raise RuntimeError("Installed PDF engine does not match the corresponding release source")
    identity = source_contract()

    runtime_lock = upstream["windowsVcRuntime"]
    vc_runtime = windows_vc_runtime(runtime_lock) if sys.platform == "win32" else {}
    base = root / ".project-state/backend-builds"
    base.mkdir(parents=True, exist_ok=True)
    run = Path(tempfile.mkdtemp(prefix="run-", dir=base))
    inputs = run / "backend-build.json"
    inputs.write_text(json.dumps({"contract": identity, "models": list(MODEL_DIGESTS),
                                  "windowsVcRuntime": vc_runtime},
                                 indent=2), encoding="utf-8")
    environment = dict(os.environ, PDF_BACKEND_BUILD_INPUT=str(inputs))
    if sys.platform == "win32":
        python_dlls = str(Path(sys.base_prefix) / "DLLs")
        environment["PATH"] = os.pathsep.join(filter(None, (python_dlls, environment.get("PATH"))))
    subprocess.run([sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--workpath", str(run / "work"),
                    "--distpath", str(run / "dist"), "python_backend.spec"], cwd=root / "python-backend", env=environment, check=True)
    executable = run / "dist" / ("python_backend.exe" if sys.platform == "win32" else "python_backend")
    # Verify the real archive before it can become an application resource.
    from PyInstaller.archive.readers import CArchiveReader
    archive = CArchiveReader(str(executable))
    runtime_metadata = json.loads(archive.extract('backend-build.json'))
    if runtime_metadata != {'contract': identity}:
        raise RuntimeError('Frozen runtime metadata contains build-only information')
    for model, digest in MODEL_DIGESTS.items():
        member = str(Path("rapidocr/models") / model)
        if hashlib.sha256(archive.extract(member)).hexdigest() != digest:
            raise RuntimeError("Unexpected OCR model: " + member)
    if sys.platform == "win32":
        for name in vc_runtime:
            if hashlib.sha256(archive.extract(name)).hexdigest() != runtime_lock["dlls"][name]:
                raise RuntimeError("Frozen VC++ runtime does not match the locked input: " + name)
    # No external PATH fallback is available during this actual bundle check.
    isolated = dict(os.environ, PATH=os.environ.get("SystemRoot", r"C:\Windows") + r"\System32" if sys.platform == "win32" else "/usr/bin:/bin")
    isolated.pop("PYTHONPATH", None)
    result = subprocess.run([str(executable), "--self-check"], env=isolated, capture_output=True, text=True, timeout=90, check=True)
    (run / "self-check-stdout.txt").write_text(result.stdout, encoding="utf-8")
    (run / "self-check-stderr.txt").write_text(result.stderr, encoding="utf-8")
    check = json.loads(result.stdout)
    if check.get("contract") != identity or check.get("frozen") is not True:
        raise RuntimeError("Frozen backend identity does not match the build inputs")
    verify_frozen_dependencies(check, upstream, tools)
    if any(check.get(name) != version for name, version in runtime.items()):
        raise RuntimeError("Frozen Python or OpenSSL does not match the build environment")
    openssl_license = root / "python-backend/openssl-license.txt" if runtime["openssl"] == pinned_runtime["openssl"] else None
    notices_sha256 = write_python_notices(run, root / "LICENSE", openssl_license, runtime_lock if vc_runtime else None)
    manifest: dict[str, object] = {"contract": identity, "platform": sys.platform, "arch": architecture,
                                   "executable": executable.name, "executableSha256": sha256(executable),
                                   "pythonLicensesSha256": notices_sha256}
    if vc_runtime:
        manifest["appLocalVcRuntime"] = True
    (run / "dist/backend-manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    destination = root / "python-backend/dist"
    previous = run / "previous-dist"
    if destination.exists():
        destination.rename(previous)
    try:
        promote_dist(run / "dist", destination)
    except BaseException:
        if previous.exists():
            previous.rename(destination)
        raise
    print(json.dumps({"built": str(destination), "run": str(run), "contract": identity}))


if __name__ == "__main__":
    build()
