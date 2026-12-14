"""Unit tests verifying immediate outbox drain after registration and verification-resend commits."""

from __future__ import annotations

import logging
import re
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any

from fastapi.testclient import TestClient

from app.core.rate_limit import rate_limiter
from app.core.security import hash_opaque_token
from app.db.session import get_db_session
from app.main import create_app
from app.models.identity import EmailVerificationToken
from app.modules.identity import router as identity_router
from app.modules.payouts import worker as outbox_worker
from tests.test_security_crypto_and_exports import _make_test_settings


class _FakeScalarResult:
    def __init__(self, value: Any) -> None:
        self._value = value

    def scalar_one_or_none(self) -> Any:
        return self._value


class _FakeSession:
    def __init__(self, user_lookup: Any = None) -> None:
        self.user_lookup = user_lookup
        self.added: list[Any] = []
        self.events: list[str] = []

    def add(self, obj: Any) -> None:
        self.added.append(obj)

    async def flush(self) -> None:
        self.events.append("flush")

    async def commit(self) -> None:
        self.events.append("commit")

    async def rollback(self) -> None:
        self.events.append("rollback")

    async def execute(self, *_args: Any, **_kwargs: Any) -> _FakeScalarResult:
        return _FakeScalarResult(self.user_lookup)


def _setup_app(fake_db: _FakeSession, drain_factory_db: object) -> tuple[Any, list[str]]:
    rate_limiter.clear()
    cfg = _make_test_settings(email_provider="brevo", brevo_api_key="xkeysib-test-key")
    app = create_app(cfg)
    app.state.payment_provider = SimpleNamespace(name="pay-fake")
    app.state.email_provider = SimpleNamespace(name="email-fake")

    @asynccontextmanager
    async def _fake_factory():
        yield drain_factory_db

    app.state.session_factory = _fake_factory

    async def _override_db():
        yield fake_db

    app.dependency_overrides[get_db_session] = _override_db
    return app, fake_db.events


def test_register_and_resend_trigger_immediate_outbox_drain(monkeypatch: Any) -> None:
    fake_db = _FakeSession()
    drain_db_marker = object()
    app, db_events = _setup_app(fake_db, drain_db_marker)

    async def _noop_async(*_args: Any, **_kwargs: Any) -> None:
        return None

    drain_calls: list[dict[str, Any]] = []

    async def _fake_drain(drain_db: Any, **kwargs: Any) -> dict[str, int]:
        assert "commit" in db_events
        drain_calls.append({"drain_db": drain_db, **kwargs})
        return {"claimed": 1, "completed": 1, "retried": 0, "dead_lettered": 0, "fenced": 0}

    monkeypatch.setattr(identity_router, "provision_user_control_wallets", _noop_async)
    monkeypatch.setattr(identity_router, "enqueue_outbox_job", _noop_async)
    monkeypatch.setattr(identity_router, "record_audit_log", _noop_async)
    monkeypatch.setattr(identity_router, "drain_outbox_jobs", _fake_drain)

    client = TestClient(app)
    reg_resp = client.post(
        "/api/v1/auth/register",
        json={
            "first_name": "Ada",
            "last_name": "Okafor",
            "email": "ada.inbox@example.com",
            "password": "StrongPassword!123",
            "confirm_password": "StrongPassword!123",
        },
    )
    assert reg_resp.status_code == 201
    assert reg_resp.json()["email_verified"] is False
    assert len(drain_calls) == 1
    assert drain_calls[0]["drain_db"] is drain_db_marker
    assert drain_calls[0]["email_provider"] is app.state.email_provider

    # Now verify resend-verification drains immediately for unverified active users
    fake_db.user_lookup = SimpleNamespace(
        id=uuid.uuid4(),
        email="ada.inbox@example.com",
        email_verified=False,
        is_active=True,
        role="USER",
    )
    fake_db.events.clear()
    resend_resp = client.post(
        "/api/v1/auth/resend-verification",
        json={"email": "ada.inbox@example.com"},
    )
    assert resend_resp.status_code == 202
    assert resend_resp.json() == {"status": "accepted", "channel": "email"}
    assert "commit" in fake_db.events
    assert len(drain_calls) == 2


def test_register_and_resend_do_not_fail_when_outbox_drain_raises(monkeypatch: Any, caplog: Any) -> None:
    fake_db = _FakeSession()
    app, _ = _setup_app(fake_db, object())

    async def _noop_async(*_args: Any, **_kwargs: Any) -> None:
        return None

    async def _failing_drain(*_args: Any, **_kwargs: Any) -> dict[str, int]:
        raise RuntimeError("Brevo SMTP API connection timeout")

    monkeypatch.setattr(identity_router, "provision_user_control_wallets", _noop_async)
    monkeypatch.setattr(identity_router, "enqueue_outbox_job", _noop_async)
    monkeypatch.setattr(identity_router, "record_audit_log", _noop_async)
    monkeypatch.setattr(identity_router, "drain_outbox_jobs", _failing_drain)

    logged_msgs: list[str] = []
    monkeypatch.setattr(identity_router.logger, "exception", lambda msg, *a, **kw: logged_msgs.append(str(msg) % a if a else str(msg)))
    client = TestClient(app)
    if True:
        reg_resp = client.post(
            "/api/v1/auth/register",
            json={
                "first_name": "Ada",
                "last_name": "Okafor",
                "email": "ada.retry@example.com",
                "password": "StrongPassword!123",
                "confirm_password": "StrongPassword!123",
            },
        )
    assert reg_resp.status_code == 201
    assert "Immediate outbox drain failed after register" in " ".join(logged_msgs)

    logged_msgs.clear()
    fake_db.user_lookup = SimpleNamespace(
        id=uuid.uuid4(),
        email="ada.retry@example.com",
        email_verified=False,
        is_active=True,
        role="USER",
    )
    identity_router.logger.propagate = True
    if True:
        resend_resp = client.post(
            "/api/v1/auth/resend-verification",
            json={"email": "ada.retry@example.com"},
        )
    assert resend_resp.status_code == 202
    assert "Immediate outbox drain failed after resend_verification" in " ".join(logged_msgs)


async def test_six_digit_otp_generation_invalidation_and_verification(monkeypatch: Any) -> None:
    user_id = uuid.uuid4()
    user_obj = SimpleNamespace(
        id=user_id,
        email="ada.otp@example.com",
        email_verified=False,
        onboarding_step="EMAIL_VERIFICATION",
        updated_at=None,
    )
    stored_tokens: list[EmailVerificationToken] = [
        EmailVerificationToken(
            id=uuid.uuid4(),
            user_id=user_id,
            token_hash=hash_opaque_token(f"{user_id}:000001"),
            expires_at=datetime.now(timezone.utc) + timedelta(minutes=10),
        )
    ]
    enqueued_payloads: list[dict[str, Any]] = []

    class _OtpSession:
        def __init__(self) -> None:
            self.executed: list[Any] = []
            self.commits = 0

        def add(self, obj: Any) -> None:
            if isinstance(obj, EmailVerificationToken):
                stored_tokens.append(obj)

        async def commit(self) -> None:
            self.commits += 1

        async def execute(self, stmt: Any) -> _FakeScalarResult:
            self.executed.append(stmt)
            sql = str(stmt)
            if "UPDATE email_verification_tokens" in sql:
                now = datetime.now(timezone.utc)
                for row in stored_tokens:
                    if row.used_at is None:
                        row.used_at = now
                return _FakeScalarResult(None)
            if "FROM email_verification_tokens" in sql:
                return _FakeScalarResult(self._next_token)
            return _FakeScalarResult(self._next_user)

    otp_db = _OtpSession()
    otp_db._next_user = user_obj
    otp_db._next_token = None

    async def _capture_outbox(_db: Any, **kwargs: Any) -> None:
        enqueued_payloads.append(kwargs["payload"])

    async def _noop_audit(*_args: Any, **_kwargs: Any) -> None:
        return None

    monkeypatch.setattr(identity_router, "enqueue_outbox_job", _capture_outbox)
    monkeypatch.setattr(identity_router, "record_audit_log", _noop_audit)

    otp_code = await identity_router._issue_verification_otp(
        otp_db,
        user_id=user_id,
        channel="email",
        destination="ada.otp@example.com",
    )
    assert re.fullmatch(r"\d{6}", otp_code)
    assert stored_tokens[0].used_at is not None  # prior unused OTP invalidated
    latest = stored_tokens[-1]
    assert latest.token_hash == hash_opaque_token(f"{user_id}:{otp_code}")
    delta_secs = (latest.expires_at - datetime.now(timezone.utc)).total_seconds()
    assert 580 <= delta_secs <= 605  # 10-minute expiration

    payload = enqueued_payloads[-1]
    assert payload["subject"] == "Your PaySplit verification code"
    assert otp_code in payload["text_body"]
    assert "10 minutes" in payload["text_body"]
    assert otp_code in payload["html_body"]
    assert "letter-spacing: 6px; font-size: 28px; font-weight: 700;" in payload["html_body"]

    # Confirm worker passes html_body through to EmailProvider.send_email
    sent_calls: list[dict[str, Any]] = []

    class _EmailCapture:
        async def send_email(self, *, to_email: str, subject: str, text_body: str, html_body: str | None = None) -> dict[str, Any]:
            sent_calls.append({"to_email": to_email, "subject": subject, "text_body": text_body, "html_body": html_body})
            return {"accepted": True}

    async def _noop_sweep(*_args: Any, **_kwargs: Any) -> int:
        return 0

    async def _one_claim(*_args: Any, **_kwargs: Any) -> list[dict[str, Any]]:
        return [
            {
                "id": uuid.uuid4(),
                "job_type": "EMAIL_DISPATCH",
                "original_job_type": "EMAIL_DISPATCH",
                "claim_generation": 1,
                "claim_fencing_token": uuid.uuid4(),
                "worker_id": "test-worker",
                "attempt_count": 1,
                "max_attempts": 5,
                "payload": payload,
            }
        ]

    async def _ok_finalize(*_args: Any, **_kwargs: Any) -> bool:
        return True

    monkeypatch.setattr(outbox_worker, "_sweep_expired_dlq_leases", _noop_sweep)
    monkeypatch.setattr(outbox_worker, "_claim_next_jobs", _one_claim)
    monkeypatch.setattr(outbox_worker, "_conditional_finalize_job", _ok_finalize)

    drain_res = await outbox_worker.drain_outbox_jobs(
        otp_db,
        settings=_make_test_settings(),
        payment_provider=SimpleNamespace(),
        email_provider=_EmailCapture(),
    )
    assert drain_res["completed"] == 1
    assert sent_calls[0]["html_body"] == payload["html_body"]

    # Now exercise POST /api/v1/auth/verify-email with wrong vs valid 6-digit OTP
    rate_limiter.clear()
    app = create_app(_make_test_settings())

    async def _override_db():
        yield otp_db

    app.dependency_overrides[get_db_session] = _override_db
    client = TestClient(app)

    bad_resp = client.post(
        "/api/v1/auth/verify-email",
        json={"email": "ada.otp@example.com", "otp": "999999"},
    )
    assert bad_resp.status_code == 400
    assert bad_resp.json()["error"]["code"] == "VALIDATION_ERROR"

    otp_db._next_token = latest
    good_resp = client.post(
        "/api/v1/auth/verify-email",
        json={"email": "ADA.OTP@example.com", "otp": otp_code},
    )
    assert good_resp.status_code == 200
    assert good_resp.json() == {"email_verified": True}
    assert user_obj.email_verified is True
    assert user_obj.onboarding_step == "PROFILE_AND_KYC"
    assert latest.used_at is not None

    reused_resp = client.post(
        "/api/v1/auth/verify-email",
        json={"email": "ada.otp@example.com", "otp": otp_code},
    )
    assert reused_resp.status_code == 400
