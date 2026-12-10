"""Unit & API validation tests for strong password complexity enforcement."""

from __future__ import annotations

import uuid
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.core.rate_limit import rate_limiter
from app.core.security import hash_password, validate_strong_password
from app.db.session import get_db_session
from app.main import create_app
from app.modules.administration import auth_router as admin_auth_router
from app.modules.identity import router as identity_router
from app.modules.identity.deps import get_current_user
from tests.test_security_crypto_and_exports import _make_test_settings

WEAK_PASSWORDS = [
    "password",
    "Password1",
    "Pass1!",
    "password1!",
    "PASSWORD1!",
]
STRONG_PASSWORD = "PaySplit@2026"


class _FakeScalarResult:
    def __init__(self, value: Any = None) -> None:
        self._value = value

    def scalar_one_or_none(self) -> Any:
        return self._value


class _FakeSession:
    def __init__(self, user_lookup: Any = None) -> None:
        self.user_lookup = user_lookup
        self.added: list[Any] = []
        self.committed = 0

    def add(self, obj: Any) -> None:
        self.added.append(obj)

    async def flush(self) -> None:
        return None

    async def commit(self) -> None:
        self.committed += 1

    async def rollback(self) -> None:
        return None

    async def execute(self, *_args: Any, **_kwargs: Any) -> _FakeScalarResult:
        return _FakeScalarResult(self.user_lookup)


def _build_test_client(
    monkeypatch: Any,
    *,
    fake_db: _FakeSession | None = None,
    current_user: Any = None,
) -> TestClient:
    rate_limiter.clear()
    cfg = _make_test_settings(email_provider="brevo", brevo_api_key="xkeysib-test-key")
    app = create_app(cfg)
    app.state.payment_provider = SimpleNamespace(name="pay-fake")
    app.state.email_provider = SimpleNamespace(name="email-fake")

    db_session = fake_db or _FakeSession()

    @asynccontextmanager
    async def _fake_factory():
        yield db_session

    app.state.session_factory = _fake_factory

    async def _override_db():
        yield db_session

    app.dependency_overrides[get_db_session] = _override_db
    if current_user is not None:
        app.dependency_overrides[get_current_user] = lambda: current_user

    async def _noop_async(*_args: Any, **_kwargs: Any) -> Any:
        return None

    async def _noop_drain(*_args: Any, **_kwargs: Any) -> dict[str, int]:
        return {"claimed": 0, "completed": 0, "retried": 0, "dead_lettered": 0, "fenced": 0}

    monkeypatch.setattr(identity_router, "provision_user_control_wallets", _noop_async)
    monkeypatch.setattr(identity_router, "enqueue_outbox_job", _noop_async)
    monkeypatch.setattr(identity_router, "record_audit_log", _noop_async)
    monkeypatch.setattr(identity_router, "drain_outbox_jobs", _noop_drain)
    monkeypatch.setattr(identity_router, "complete_password_reset", _noop_async)
    monkeypatch.setattr(identity_router, "revoke_all_refresh_sessions", _noop_async)
    monkeypatch.setattr(admin_auth_router, "complete_password_reset", _noop_async)
    monkeypatch.setattr(admin_auth_router, "record_audit_log", _noop_async)
    monkeypatch.setattr(admin_auth_router, "revoke_all_refresh_sessions", _noop_async)

    return TestClient(app)


@pytest.mark.parametrize("weak_password", WEAK_PASSWORDS)
def test_validate_strong_password_rejects_weak_passwords(weak_password: str) -> None:
    with pytest.raises(ValueError, match="Password must include"):
        validate_strong_password(weak_password)


def test_validate_strong_password_accepts_strong_password() -> None:
    assert validate_strong_password(STRONG_PASSWORD) == STRONG_PASSWORD


@pytest.mark.parametrize("weak_password", WEAK_PASSWORDS)
def test_register_rejects_weak_passwords_with_422(monkeypatch: Any, weak_password: str) -> None:
    client = _build_test_client(monkeypatch)
    resp = client.post(
        "/api/v1/auth/register",
        json={
            "first_name": "Ada",
            "last_name": "Okafor",
            "email": "ada.weak@example.com",
            "password": weak_password,
            "confirm_password": weak_password,
        },
    )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "VALIDATION_ERROR"


def test_register_accepts_strong_password(monkeypatch: Any) -> None:
    client = _build_test_client(monkeypatch)
    resp = client.post(
        "/api/v1/auth/register",
        json={
            "first_name": "Ada",
            "last_name": "Okafor",
            "email": "ada.strong@example.com",
            "password": STRONG_PASSWORD,
            "confirm_password": STRONG_PASSWORD,
        },
    )
    assert resp.status_code == 201
    assert resp.json()["email_verified"] is False


@pytest.mark.parametrize("weak_password", WEAK_PASSWORDS)
def test_reset_password_rejects_weak_passwords_with_422(monkeypatch: Any, weak_password: str) -> None:
    client = _build_test_client(monkeypatch)
    resp = client.post(
        "/api/v1/auth/reset-password",
        json={
            "token": "reset-token-valid-length",
            "new_password": weak_password,
            "confirm_password": weak_password,
        },
    )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "VALIDATION_ERROR"


def test_reset_password_accepts_strong_password(monkeypatch: Any) -> None:
    client = _build_test_client(monkeypatch)
    resp = client.post(
        "/api/v1/auth/reset-password",
        json={
            "token": "reset-token-valid-length",
            "new_password": STRONG_PASSWORD,
            "confirm_password": STRONG_PASSWORD,
        },
    )
    assert resp.status_code == 200
    assert resp.json() == {"status": "password_reset"}


@pytest.mark.parametrize("weak_password", WEAK_PASSWORDS)
def test_change_password_rejects_weak_passwords_with_422(monkeypatch: Any, weak_password: str) -> None:
    user = SimpleNamespace(
        id=uuid.uuid4(),
        password_hash=hash_password("OldLegacyPass"),
        updated_at=None,
    )
    client = _build_test_client(monkeypatch, current_user=user)
    resp = client.post(
        "/api/v1/auth/change-password",
        json={
            "current_password": "OldLegacyPass",
            "new_password": weak_password,
            "confirm_password": weak_password,
        },
    )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "VALIDATION_ERROR"


def test_change_password_accepts_strong_password(monkeypatch: Any) -> None:
    user = SimpleNamespace(
        id=uuid.uuid4(),
        password_hash=hash_password("OldLegacyPass"),
        updated_at=None,
    )
    client = _build_test_client(monkeypatch, current_user=user)
    resp = client.post(
        "/api/v1/auth/change-password",
        json={
            "current_password": "OldLegacyPass",
            "new_password": STRONG_PASSWORD,
            "confirm_password": STRONG_PASSWORD,
        },
    )
    assert resp.status_code == 200
    assert resp.json() == {"status": "password_changed"}


@pytest.mark.parametrize("weak_password", WEAK_PASSWORDS)
def test_admin_reset_password_rejects_weak_passwords_with_422(monkeypatch: Any, weak_password: str) -> None:
    client = _build_test_client(monkeypatch)
    resp = client.post(
        "/api/v1/admin/auth/reset-password",
        json={
            "token": "admin-reset-token-valid",
            "new_password": weak_password,
            "confirm_password": weak_password,
        },
    )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "VALIDATION_ERROR"


def test_login_still_allows_existing_legacy_password(monkeypatch: Any) -> None:
    legacy_user = SimpleNamespace(
        id=uuid.uuid4(),
        email="legacy@example.com",
        password_hash=hash_password("password"),
        is_active=True,
        role="USER",
    )
    fake_db = _FakeSession(user_lookup=legacy_user)
    client = _build_test_client(monkeypatch, fake_db=fake_db)

    async def _fake_login_session(*_args: Any, **_kwargs: Any) -> tuple[str, int, str, str]:
        return ("access-tok", 900, "refresh-tok", "csrf-tok")

    monkeypatch.setattr(identity_router, "create_login_session", _fake_login_session)

    resp = client.post(
        "/api/v1/auth/login",
        json={"email": "legacy@example.com", "password": "password"},
    )
    assert resp.status_code == 200
    assert resp.json()["access_token"] == "access-tok"
