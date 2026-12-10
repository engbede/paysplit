"""Cryptographic primitives: Argon2id, HS256 JWT, separated HMAC peppers, AES-256-GCM with AAD, and redaction."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID, uuid4

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.core.config import Settings

_password_hasher = PasswordHasher()

SENSITIVE_KEY_MARKERS = (
    "password",
    "secret",
    "token",
    "refresh",
    "authorization",
    "cookie",
    "x-paystack-signature",
    "monnify-signature",
    "x-monnify-signature",
    "bvn",
    "nin",
    "account_number_raw",
    "account_number_plain",
    "private_key",
    "api_key",
    "pepper",
)


def validate_strong_password(password: str) -> str:
    """Validate that a password meets PaySplit's complexity policy."""
    missing: list[str] = []
    if len(password) < 8:
        missing.append("at least 8 characters")
    if not re.search(r"[A-Z]", password):
        missing.append("an uppercase letter (A-Z)")
    if not re.search(r"[a-z]", password):
        missing.append("a lowercase letter (a-z)")
    if not re.search(r"\d", password):
        missing.append("a number (0-9)")
    if not re.search(r"[^A-Za-z0-9\s]", password):
        missing.append("a special character")
    if missing:
        if len(missing) == 1:
            requirements = missing[0]
        elif len(missing) == 2:
            requirements = f"{missing[0]} and {missing[1]}"
        else:
            requirements = ", ".join(missing[:-1]) + f", and {missing[-1]}"
        raise ValueError(f"Password must include {requirements}.")
    return password


def hash_password(password: str) -> str:
    return _password_hasher.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return bool(_password_hasher.verify(password_hash, password))
    except (VerifyMismatchError, InvalidHashError):
        return False


def generate_opaque_token() -> str:
    return secrets.token_urlsafe(48)


def hash_opaque_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def create_access_token(
    *,
    settings: Settings,
    user_id: UUID,
    role: str,
    audience: str,
    admin_tier: str | None = None,
) -> tuple[str, int]:
    now = datetime.now(timezone.utc)
    ttl_seconds = settings.access_token_expire_minutes * 60
    exp = now + timedelta(seconds=ttl_seconds)
    payload: dict[str, Any] = {
        "iss": "paysplit-api",
        "aud": audience,
        "sub": str(user_id),
        "role": role,
        "jti": str(uuid4()),
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
    }
    if admin_tier is not None:
        payload["admin_tier"] = admin_tier
    token = jwt.encode(payload, settings.jwt_secret_key, algorithm="HS256")
    return token, ttl_seconds


def decode_access_token(
    *,
    token: str,
    settings: Settings,
    expected_audience: str,
) -> dict[str, Any]:
    """Decode and strictly verify HS256-only JWT claims."""
    header = jwt.get_unverified_header(token)
    if header.get("alg") != "HS256":
        raise jwt.InvalidAlgorithmError("Only HS256 JWT tokens are accepted.")
    payload = jwt.decode(
        token,
        settings.jwt_secret_key,
        algorithms=["HS256"],
        audience=expected_audience,
        issuer="paysplit-api",
        options={
            "require": ["iss", "aud", "sub", "role", "jti", "iat", "exp"],
            "verify_signature": True,
            "verify_exp": True,
            "verify_iat": True,
            "verify_aud": True,
            "verify_iss": True,
        },
    )
    return dict(payload)


def hmac_kyc_identifier(
    *,
    settings: Settings,
    country_code: str,
    id_type: str,
    id_number: str,
) -> str:
    msg = f"{country_code.upper()}:{id_type.upper()}:{id_number.strip()}".encode("utf-8")
    return hmac.new(settings.kyc_hash_pepper.encode("utf-8"), msg, hashlib.sha256).hexdigest()


def hmac_beneficiary_account(
    *,
    settings: Settings,
    bank_code: str,
    account_number: str,
) -> str:
    msg = f"{bank_code.strip()}:{account_number.strip()}".encode("utf-8")
    return hmac.new(settings.beneficiary_hash_pepper.encode("utf-8"), msg, hashlib.sha256).hexdigest()


def _parse_aes256_key(raw_key: str) -> bytes:
    cleaned = (raw_key or "").strip()
    if not cleaned:
        raise ValueError("FIELD_ENCRYPTION_KEY is not configured.")
    # Accept exact 32-byte base64, 64-char hex, or deterministic SHA-256 of placeholder in dev/test only if >=16 chars
    for decoder in (
        lambda s: base64.b64decode(s, validate=True),
        lambda s: base64.urlsafe_b64decode(s + "=" * (-len(s) % 4)),
        lambda s: bytes.fromhex(s),
    ):
        try:
            key = decoder(cleaned)
            if len(key) == 32:
                return key
        except Exception:
            continue
    if len(cleaned.encode("utf-8")) == 32:
        return cleaned.encode("utf-8")
    raise ValueError("FIELD_ENCRYPTION_KEY must decode to exactly 32 bytes for AES-256-GCM.")


def _get_encryption_key_ring(settings: Settings) -> dict[int, bytes]:
    ring: dict[int, bytes] = {}
    if settings.field_encryption_key:
        ring[settings.field_encryption_key_version] = _parse_aes256_key(settings.field_encryption_key)
    try:
        prev_map = json.loads(settings.field_encryption_previous_keys or "{}")
    except json.JSONDecodeError as exc:
        raise ValueError("FIELD_ENCRYPTION_PREVIOUS_KEYS must be valid JSON.") from exc
    if isinstance(prev_map, dict):
        for ver_str, key_val in prev_map.items():
            ring[int(ver_str)] = _parse_aes256_key(str(key_val))
    return ring


def encrypt_beneficiary_account(
    *,
    settings: Settings,
    user_id: UUID,
    beneficiary_id: UUID,
    account_number: str,
) -> tuple[str, int]:
    """Encrypt beneficiary NUBAN using AES-256-GCM with AAD = f'{user_id}:{beneficiary_id}'."""
    version = settings.field_encryption_key_version
    key = _parse_aes256_key(settings.field_encryption_key)
    nonce = os.urandom(12)
    aad = f"{user_id}:{beneficiary_id}".encode("utf-8")
    combined = AESGCM(key).encrypt(nonce, account_number.strip().encode("utf-8"), aad)
    ciphertext, tag = combined[:-16], combined[-16:]
    encoded = (
        f"v{version}:"
        f"{base64.b64encode(nonce).decode('ascii')}:"
        f"{base64.b64encode(ciphertext).decode('ascii')}:"
        f"{base64.b64encode(tag).decode('ascii')}"
    )
    return encoded, version


def decrypt_beneficiary_account(
    *,
    settings: Settings,
    user_id: UUID,
    beneficiary_id: UUID,
    encrypted_value: str,
) -> str:
    """Verify 128-bit GCM tag + user_id:beneficiary_id AAD and decrypt beneficiary NUBAN."""
    parts = encrypted_value.split(":")
    if len(parts) != 4 or not parts[0].startswith("v"):
        raise ValueError("Malformed AES-256-GCM encrypted payload format.")
    version = int(parts[0][1:])
    ring = _get_encryption_key_ring(settings)
    if version not in ring:
        raise KeyError(f"Encryption key version {version} unavailable for decryption.")
    nonce = base64.b64decode(parts[1])
    ciphertext = base64.b64decode(parts[2])
    tag = base64.b64decode(parts[3])
    aad = f"{user_id}:{beneficiary_id}".encode("utf-8")
    plaintext = AESGCM(ring[version]).decrypt(nonce, ciphertext + tag, aad)
    return plaintext.decode("utf-8")


def mask_account_number(account_number: str, visible_digits: int = 4) -> str:
    cleaned = account_number.strip()
    if len(cleaned) <= visible_digits:
        return "*" * len(cleaned)
    return ("*" * (len(cleaned) - visible_digits)) + cleaned[-visible_digits:]


def mask_identity_number(id_number: str) -> str:
    return mask_account_number(id_number, visible_digits=4)


def mask_person_name(first_name: str | None, last_name: str | None) -> str:
    tokens: list[str] = []
    for part in (first_name or "", last_name or ""):
        for word in part.strip().split():
            clean = word.strip()
            if not clean:
                continue
            tokens.append(clean[0] + "*" * max(1, len(clean) - 1))
    return " ".join(tokens) or "Verified User"


def redact_sensitive_data(data: Any) -> Any:
    """Recursively redact secrets, plaintext KYC numbers, NUBANs, and credentials."""
    if isinstance(data, dict):
        out: dict[str, Any] = {}
        for k, v in data.items():
            kl = str(k).lower()
            if kl == "account_number" and isinstance(v, str):
                out[k] = mask_account_number(v)
            elif any(marker in kl for marker in SENSITIVE_KEY_MARKERS):
                out[k] = "[REDACTED]"
            else:
                out[k] = redact_sensitive_data(v)
        return out
    if isinstance(data, list):
        return [redact_sensitive_data(item) for item in data]
    if isinstance(data, str):
        for prefix in ("sk_test_", "sk_live_", "pk_live_", "mk_prod_", "uvk_live_"):
            if prefix in data.lower():
                return "[REDACTED_SECRET]"
    return data


def sanitize_csv_cell(value: Any) -> str:
    """Neutralize CSV/spreadsheet formula prefixes (=, +, -, @, tab, CR)."""
    text = "" if value is None else str(value)
    if text and text[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + text
    return text


def verify_paystack_signature(raw_body: bytes, signature: str | None, secret_key: str) -> bool:
    if not signature:
        return False
    digest = hmac.new(secret_key.encode("utf-8"), raw_body, hashlib.sha512).hexdigest()
    return hmac.compare_digest(digest.lower(), signature.strip().lower())


def verify_monnify_signature(raw_body: bytes, signature: str | None, secret_key: str) -> bool:
    if not signature or not secret_key:
        return False
    digest = hmac.new(secret_key.encode("utf-8"), raw_body, hashlib.sha512).hexdigest()
    return hmac.compare_digest(digest.lower(), signature.strip().lower())


def verify_worker_cron_secret(provided: str | None, expected: str) -> bool:
    if not provided or not expected:
        return False
    return hmac.compare_digest(provided.strip(), expected.strip())


def canonical_fingerprint(payload: Any) -> str:
    serialized = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()
