"""Password hashing (argon2id — decided architecture) and Fernet encryption
at rest (key = KULOKO_TOTP_ENC_KEY). Used for TOTP secrets and structured-DB
connection passwords (WP-S0)."""

import argon2
import pyotp
from cryptography.fernet import Fernet, InvalidToken

from .config import get_settings

# argon2-cffi defaults (argon2id, 64 MiB, t=3, p=4) — appropriate for a
# 1-10 user appliance; tune only with evidence.
_hasher = argon2.PasswordHasher()

# A real hash of an unguessable throwaway value, verified for unknown
# usernames so response timing does not reveal whether an account exists.
_DUMMY_HASH = _hasher.hash("kuloko-dummy-" + pyotp.random_base32())

MIN_PASSWORD_LENGTH = 12


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password_hash: str | None, password: str) -> bool:
    try:
        _hasher.verify(password_hash or _DUMMY_HASH, password)
        return password_hash is not None
    except argon2.exceptions.VerificationError:
        return False


def needs_rehash(password_hash: str) -> bool:
    return _hasher.check_needs_rehash(password_hash)


def validate_new_password(password: str, username: str) -> str | None:
    """Return an error message, or None if acceptable."""
    if len(password) < MIN_PASSWORD_LENGTH:
        return f"password must be at least {MIN_PASSWORD_LENGTH} characters"
    if password.lower() == username.lower():
        return "password must not equal the username"
    return None


def _fernet() -> Fernet:
    key = get_settings().totp_enc_key
    if not key:
        raise RuntimeError("KULOKO_TOTP_ENC_KEY is not set")
    return Fernet(key)


def encrypt_secret(secret: str) -> str:
    """Encrypt a short secret (TOTP seed, DB password) for Postgres storage."""
    return _fernet().encrypt(secret.encode()).decode()


def decrypt_secret(encrypted: str) -> str | None:
    try:
        return _fernet().decrypt(encrypted.encode()).decode()
    except (InvalidToken, ValueError):
        return None


# Back-compat aliases (auth router and older call sites).
encrypt_totp_secret = encrypt_secret
decrypt_totp_secret = decrypt_secret


def new_totp_secret() -> str:
    return pyotp.random_base32()


def totp_provisioning_uri(secret: str, username: str) -> str:
    return pyotp.totp.TOTP(secret).provisioning_uri(name=username, issuer_name="Kuloko")


def verify_totp(secret: str, code: str) -> bool:
    # valid_window=1 tolerates one 30s step of clock skew either way.
    return pyotp.TOTP(secret).verify(code.strip().replace(" ", ""), valid_window=1)
