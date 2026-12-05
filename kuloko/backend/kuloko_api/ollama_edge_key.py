"""Bearer check for the published Ollama host. No framework imports."""

import hmac


def _presented_token(value: str | None) -> str | None:
    """Return the key from an Authorization value or a raw token header.

    HTTP auth schemes are case-insensitive. Clients also send the key with
    surrounding whitespace, a repeated ``Bearer`` prefix, or with no scheme
    at all (``x-api-key`` / ``api-key``).
    """
    if value is None:
        return None
    text = value.strip()
    while text:
        parts = text.split(None, 1)
        if len(parts) == 2 and parts[0].lower() == "bearer":
            text = parts[1].strip()
            continue
        break
    return text or None


def edge_authorized(authorization: str | None, expected: str, *more: str | None) -> bool:
    key = expected.strip()
    if not key:
        return False
    key_bytes = key.encode()
    for candidate in (authorization, *more):
        presented = _presented_token(candidate)
        if presented is None or len(presented) != len(key):
            continue
        if hmac.compare_digest(presented.encode(), key_bytes):
            return True
    return False
