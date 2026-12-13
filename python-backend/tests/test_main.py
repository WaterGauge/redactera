import json
from unittest.mock import Mock

import main


def test_handle_message_uses_fixed_messages_for_processor_errors(monkeypatch, capsys):
    fake_processor = Mock()
    fake_processor.desensitize.side_effect = RuntimeError(
        "boom opening /Users/example/Desktop/private/report.pdf with SYNTHETIC_CONTENT and SYNTHETIC_TOKEN"
    )
    monkeypatch.setattr(main, "processor", fake_processor)

    main.handle_message(
        {
            "action": "desensitize",
            "payload": {"keywords": ["SECRET"], "file_path": "/Users/example/Desktop/private/report.pdf"},
            "generation": "worker", "requestId": "req-1",
        }
    )

    response = json.loads(capsys.readouterr().out.strip())
    assert response["success"] is False
    assert response["error"] == "Backend processing failed"


def test_handle_message_rejects_missing_required_fields(capsys):
    main.handle_message({"payload": {}, "generation": "worker", "requestId": "req-2"})

    response = json.loads(capsys.readouterr().out.strip())
    assert response["success"] is False
    assert response["error"] == "Missing required fields: action, requestId or generation"
    assert response["requestId"] == "req-2"
    assert response["type"] == "result" and response["generation"] == "worker"


def test_handle_message_returns_success_for_export(monkeypatch, capsys):
    fake_processor = Mock()
    fake_processor.export.return_value = {"zip_path": "/tmp/output.zip"}
    monkeypatch.setattr(main, "processor", fake_processor)

    main.handle_message(
        {
            "action": "export",
            "payload": {
                "file_path": "/tmp/input.pdf",
                "format": "png_zip",
            },
            "generation": "worker", "requestId": "req-3",
        }
    )

    response = json.loads(capsys.readouterr().out.strip())
    assert response["success"] is True
    assert response["data"] == {"zip_path": "/tmp/output.zip"}
    fake_processor.export.assert_called_once_with("/tmp/input.pdf", "png_zip", dpi=150)


def test_handle_message_returns_success_for_desensitize(monkeypatch, capsys):
    fake_processor = Mock()
    fake_processor.desensitize.return_value = {"output_path": "/tmp/desensitized.pdf"}
    monkeypatch.setattr(main, "processor", fake_processor)

    main.handle_message(
        {
            "action": "desensitize",
            "payload": {
                "file_path": "/tmp/input.pdf",
                "keywords": ["SECRET"],
                "settings": {"redaction_scope": "normal"},
            },
            "generation": "worker", "requestId": "req-5",
        }
    )

    response = json.loads(capsys.readouterr().out.strip())
    assert response["success"] is True
    assert response["data"] == {"output_path": "/tmp/desensitized.pdf"}
    kwargs = fake_processor.desensitize.call_args.kwargs
    assert kwargs["settings"] == {"redaction_scope": "normal"}
    assert callable(kwargs["progress_callback"])


def test_handle_message_rejects_unknown_action(capsys):
    main.handle_message(
        {
            "action": "noop",
            "payload": {},
            "generation": "worker", "requestId": "req-4",
        }
    )

    response = json.loads(capsys.readouterr().out.strip())
    assert response["success"] is False
    assert response["error"] == "Unknown action"


def test_handle_message_requires_file_path_for_desensitize(capsys):
    main.handle_message(
        {
            "action": "desensitize",
            "payload": {"keywords": ["SECRET"]},
            "generation": "worker", "requestId": "req-6",
        }
    )

    response = json.loads(capsys.readouterr().out.strip())
    assert response["success"] is False
    assert response["error"] == "Missing required fields: file_path or keywords"
