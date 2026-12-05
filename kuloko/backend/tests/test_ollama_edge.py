"""Bearer check for the published Ollama host. No stack."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from kuloko_api.ollama_edge_key import edge_authorized  # noqa: E402


def test_edge_key_accepts_client_header_forms():
    assert edge_authorized(None, "secret") is False
    assert edge_authorized("", "secret") is False
    assert edge_authorized("Bearer wrong", "secret") is False
    assert edge_authorized("Bearer short", "much-longer-secret") is False
    assert edge_authorized("Bearer secret", "") is False
    assert edge_authorized("Bearer secret", "   ") is False
    assert edge_authorized("Bearer secret", "secret") is True
    assert edge_authorized("bearer secret", "secret") is True
    assert edge_authorized("Bearer secret ", "secret") is True
    assert edge_authorized("Bearer Bearer secret", "secret") is True
    assert edge_authorized("secret", "secret") is True
    assert edge_authorized("Bearer secret", "  secret  ") is True
    assert edge_authorized(None, "secret", "secret") is True
    assert edge_authorized(None, "secret", "nope") is False
