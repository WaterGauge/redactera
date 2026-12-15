import json
import pytest
import build_info
import build_backend


def test_runtime_reports_openssl_patch_from_runtime_version(monkeypatch):
    monkeypatch.setattr(build_info.ssl, "OPENSSL_VERSION", "OpenSSL 3.5.9 29 Sep 2026")
    monkeypatch.setattr(build_info.ssl, "OPENSSL_VERSION_INFO", (3, 5, 0, 9, 0))
    assert build_info.runtime_versions()["openssl"] == "3.5.9"


def test_source_identity_includes_backend_bytes_engine_source_lock_and_app_version(tmp_path, monkeypatch):
    directory = tmp_path / "python-backend"
    directory.mkdir()
    source = directory / "build_info.py"
    source.write_text("original")
    package = tmp_path / "package.json"
    package.write_text(json.dumps({"version": "1.0.0"}))
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    upstream = scripts / "release-upstream.json"
    upstream.write_text('{"mupdfVersion":"1.28.0"}')
    monkeypatch.setattr(build_info, "__file__", str(source))
    original = build_info.source_contract()
    (directory / "._build_info.py").write_bytes(b"archive metadata")
    assert build_info.source_contract() == original
    source.write_text("changed")
    updated = build_info.source_contract()
    assert updated["sourceSha256"] != original["sourceSha256"]
    upstream.write_text('{"mupdfVersion":"1.28.2"}')
    assert build_info.source_contract()["sourceSha256"] != updated["sourceSha256"]
    package.write_text(json.dumps({"version": "2.0.0"}))
    assert build_info.source_contract()["appVersion"] == "2.0.0"


def test_frozen_identity_requires_embedded_build_data(tmp_path, monkeypatch):
    monkeypatch.setattr(build_info.sys, "frozen", True, raising=False)
    monkeypatch.setattr(build_info.sys, "_MEIPASS", str(tmp_path), raising=False)
    with pytest.raises(FileNotFoundError):
        build_info.backend_contract()
    (tmp_path / "backend-build.json").write_text(json.dumps({"contract": {"protocol": 0}}))
    with pytest.raises(RuntimeError, match="identity"):
        build_info.backend_contract()


def test_frozen_dependency_identity_rejects_missing_or_old_pillow():
    upstream = {"pymupdfVersion": "1.28.2", "mupdfVersion": "1.28.2"}
    tools = {"requests": "2.34.2", "Pillow": "13.0.0", "onnxruntime": "1.32.0"}
    check = {"pymupdf": "1.28.2", "mupdf": "1.28.2", "requests": "2.34.2", "pillow": "13.0.0", "onnxruntime": "1.32.0"}
    build_backend.verify_frozen_dependencies(check, upstream, tools)
    for name in check:
        with pytest.raises(RuntimeError, match="does not match"):
            build_backend.verify_frozen_dependencies({key: value for key, value in check.items() if key != name}, upstream, tools)
        with pytest.raises(RuntimeError, match="does not match"):
            build_backend.verify_frozen_dependencies({**check, name: "0.0.0"}, upstream, tools)
