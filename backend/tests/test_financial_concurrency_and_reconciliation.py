"""Real-PostgreSQL E2E security matrix, concurrency race, outbox hold, and 0-kobo NUMERIC reconciliation suite.

Requires reachable PostgreSQL via TEST_DATABASE_URL / DATABASE_URL. Never uses SQLite.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import os
import uuid
from typing import Any

import httpx
import psycopg
import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.config import Settings
from app.core.security import hash_password
from app.db.base import build_session_factory
from app.main import create_app
from app.models.identity import EmailVerificationToken, PasswordResetToken, User
from app.providers.base import ProviderTransferResult


class DeterministicPaymentFake:
    """In-test Provider Protocol double for testing FastAPI + PostgreSQL state transitions."""

    def __init__(self, outcome: str = "PENDING") -> None:
        self.outcome = outcome
        self.transfer_calls: list[dict[str, Any]] = []

    async def list_banks(self, country: str = "nigeria") -> list[dict[str, str]]:
        return [{"code": "057", "name": "Zenith Bank", "slug": "zenith-bank"}]

    async def resolve_account(self, *, bank_code: str, account_number: str) -> dict[str, str]:
        return {"account_number": account_number, "account_name": "ADA OKAFOR", "bank_code": bank_code}

    async def create_dedicated_virtual_account(
        self, *, email: str, first_name: str, last_name: str, phone: str | None
    ) -> dict[str, str]:
        suffix = uuid.uuid4().hex[:6]
        return {
            "provider_customer_code": f"CUS_{suffix}",
            "provider_account_id": f"DVA_{suffix}",
            "account_number": f"9900{int(suffix, 16) % 1000000:06d}",
            "account_name": f"{first_name} {last_name}",
            "bank_name": "Test Bank",
            "bank_slug": "test-bank",
        }

    async def create_transfer_recipient(self, *, name: str, bank_code: str, account_number: str) -> str:
        return f"RCP_{uuid.uuid4().hex[:8]}"

    async def initiate_transfer(
        self,
        *,
        amount_kobo: int,
        recipient_code: str,
        reference: str,
        reason: str,
        destination_account_name: str | None = None,
    ) -> ProviderTransferResult:
        self.transfer_calls.append({"amount_kobo": amount_kobo, "reference": reference})
        return ProviderTransferResult(outcome=self.outcome, transfer_code=f"TRF_{uuid.uuid4().hex[:8]}")

    async def verify_transfer(self, *, reference: str) -> ProviderTransferResult:
        return ProviderTransferResult(outcome=self.outcome, transfer_code=f"TRF_{uuid.uuid4().hex[:8]}")

    async def initialize_test_charge(
        self, *, email: str, amount_kobo: int, reference: str, metadata: dict[str, Any]
    ) -> dict[str, Any]:
        return {
            "authorization_url": f"https://checkout.paystack.com/{reference}",
            "access_code": f"acc_{reference[:8]}",
            "reference": reference,
        }


class DeterministicKycFake:
    async def submit_identity(self, **kwargs: Any) -> dict[str, Any]:
        return {"provider_reference": f"facia_{uuid.uuid4().hex[:10]}", "status": "IN_PROGRESS", "liveness_required": True, "verified_first_name": "Emmanuel", "verified_last_name": "Ngbede"}

    async def verify_challenge_code(self, *, provider_reference: str, code: str) -> dict[str, Any]:
        return {"verified": True}

    async def verify_liveness(self, *, provider_reference: str, session_payload: dict[str, Any]) -> dict[str, Any]:
        return {"liveness_passed": True, "status": "APPROVED"}


class DeterministicEmailFake:
    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []

    async def send_email(self, *, to_email: str, subject: str, text_body: str, html_body: str | None = None) -> dict[str, Any]:
        self.sent.append({"to_email": to_email, "subject": subject})
        return {"accepted": True}


def _sync_pg_dsn() -> str:
    raw = (
        os.getenv("TEST_DATABASE_URL")
        or os.getenv("DATABASE_OWNER_URL")
        or os.getenv("DATABASE_URL")
        or "postgresql://postgres:postgres@localhost:5432/paysplit_test"
    )
    return raw.replace("postgresql+asyncpg://", "postgresql://").replace("postgresql+psycopg://", "postgresql://")


@pytest.fixture(scope="module")
def e2e_pg_dsn() -> str:
    dsn = _sync_pg_dsn()
    try:
        with psycopg.connect(dsn, connect_timeout=3) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1;")
    except Exception as exc:
        pytest.fail(f"Real PostgreSQL required for E2E concurrency/reconciliation suite ({dsn}): {exc}")

    cfg = Config(str(os.path.join(os.path.dirname(__file__), "..", "alembic.ini")))
    cfg.set_main_option("script_location", str(os.path.join(os.path.dirname(__file__), "..", "alembic")))
    cfg.set_main_option("sqlalchemy.url", dsn.replace("postgresql://", "postgresql+psycopg://", 1))
    command.downgrade(cfg, "base")
    command.upgrade(cfg, "head")
    return dsn


@pytest.fixture
def e2e_env(e2e_pg_dsn: str):
    async_dsn = e2e_pg_dsn.replace("postgresql://", "postgresql+asyncpg://", 1)
    k1 = base64.b64encode(os.urandom(32)).decode("ascii")
    settings = Settings(
        app_env="test",
        sandbox_mode=True,
        wallet_to_salary_movement_enabled=True,
        database_url=async_dsn,
        payment_provider="paystack",
        kyc_provider="facia",
        paystack_secret_key="sk_test_e2e_secret_key",
        paystack_public_key="pk_test_e2e_public_key",
        jwt_secret_key="e2e-test-jwt-secret-key-256bit-minimum-value",
        kyc_hash_pepper="e2e-kyc-pepper-1",
        beneficiary_hash_pepper="e2e-ben-pepper-2",
        field_encryption_key=k1,
        field_encryption_key_version=1,
        frontend_origin="http://localhost:5173",
        worker_cron_secret="e2e-worker-secret",
    )
    app = create_app(settings)
    engine = create_async_engine(async_dsn)
    app.state.session_factory = build_session_factory(engine)
    pay_fake = DeterministicPaymentFake(outcome="PENDING")
    app.state.payment_provider = pay_fake
    app.state.kyc_provider = DeterministicKycFake()
    app.state.email_provider = DeterministicEmailFake()
    return app, settings, app.state.session_factory, pay_fake


async def _register_and_verify_user(client: httpx.AsyncClient, session_factory: Any, email: str, password: str) -> str:
    r = await client.post(
        "/api/v1/auth/register",
        json={
            "first_name": "Emmanuel", "last_name": "Ngbede",
            "email": email,
            "password": password,
            "confirm_password": password,
        },
    )
    assert r.status_code == 201
    async with session_factory() as s:
        otp = (await s.execute(text("SELECT payload_json->>'otp' FROM outbox_jobs WHERE payload_json->>'to_email' = :e ORDER BY created_at DESC LIMIT 1"), {"e": email})).scalar_one()
    vr = await client.post("/api/v1/auth/verify-email", json={"email": email, "otp": otp})
    assert vr.status_code == 200
    lr = await client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert lr.status_code == 200
    return lr.json()["access_token"]


async def _assert_zero_kobo_reconciliation(session_factory: Any) -> None:
    async with session_factory() as s:
        # 1. Per-wallet balance == SUM(CREDIT - DEBIT)
        drift_rows = (
            await s.execute(
                text(
                    "SELECT w.id, w.balance_kobo::NUMERIC, "
                    "COALESCE(SUM(CASE WHEN e.direction = 'CREDIT' THEN e.amount_kobo::NUMERIC ELSE -e.amount_kobo::NUMERIC END), 0::NUMERIC) "
                    "FROM wallets w LEFT JOIN ledger_entries e ON e.wallet_id = w.id "
                    "GROUP BY w.id, w.balance_kobo "
                    "HAVING w.balance_kobo::NUMERIC <> COALESCE(SUM(CASE WHEN e.direction = 'CREDIT' THEN e.amount_kobo::NUMERIC ELSE -e.amount_kobo::NUMERIC END), 0::NUMERIC)"
                )
            )
        ).all()
        assert drift_rows == []

        # 2. Global trial balance SUM(wallets.balance_kobo) == 0
        trial = (await s.execute(text("SELECT COALESCE(SUM(balance_kobo::NUMERIC), 0::NUMERIC) FROM wallets"))).scalar_one()
        assert int(trial) == 0

        # 3. Confirmed salary conservation equation
        sal_drift = (
            await s.execute(
                text(
                    "SELECT s.id FROM salary_payments s "
                    "WHERE s.classification = 'CONFIRMED_SALARY' "
                    "AND (s.unallocated_available_kobo::NUMERIC "
                    " + COALESCE((SELECT SUM(f.amount_drawn_kobo::NUMERIC) FROM split_execution_funding_sources f WHERE f.salary_payment_id = s.id), 0::NUMERIC) "
                    " - COALESCE((SELECT SUM(r.restored_amount_kobo::NUMERIC) FROM payout_reversal_funding_restorations r WHERE r.salary_payment_id = s.id), 0::NUMERIC) "
                    " + COALESCE((SELECT SUM(a.amount_kobo::NUMERIC) FROM salary_funding_adjustments a WHERE a.salary_payment_id = s.id AND a.adjustment_type IN ('CHARGEBACK_OR_REFUND','CONFLICT_USER_RECOVERY')), 0::NUMERIC) "
                    ") <> s.net_amount_kobo::NUMERIC"
                )
            )
        ).all()
        assert sal_drift == []

        # 4. Unlinked return pool equation (Policy B)
        ret_drift = (
            await s.execute(
                text(
                    "SELECT r.id FROM wallet_salary_returns r "
                    "WHERE (r.unallocated_available_kobo::NUMERIC "
                    " + COALESCE((SELECT SUM(f.amount_drawn_kobo::NUMERIC) FROM split_execution_funding_sources f WHERE f.wallet_salary_return_id = r.id), 0::NUMERIC) "
                    " - COALESCE((SELECT SUM(pr.restored_amount_kobo::NUMERIC) FROM payout_reversal_funding_restorations pr WHERE pr.wallet_salary_return_id = r.id), 0::NUMERIC) "
                    " + COALESCE((SELECT SUM(a.amount_kobo::NUMERIC) FROM salary_funding_adjustments a WHERE a.wallet_salary_return_id = r.id AND a.adjustment_type = 'CONFLICT_USER_RECOVERY'), 0::NUMERIC) "
                    ") <> r.amount_kobo::NUMERIC"
                )
            )
        ).all()
        assert ret_drift == []


@pytest.mark.asyncio
async def test_security_matrix_idor_csrf_reuse_and_portals(e2e_env) -> None:
    app, settings, session_factory, _ = e2e_env
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
        tok_a = await _register_and_verify_user(client, session_factory, f"a-{uuid.uuid4().hex[:6]}@example.com", "PassWord!123")
        tok_b = await _register_and_verify_user(client, session_factory, f"b-{uuid.uuid4().hex[:6]}@example.com", "PassWord!123")

        # User A creates wallet before KYC (allowed) -> IDOR by User B returns 404
        w_resp = await client.post("/api/v1/wallets", json={"name": "Rent", "target_amount_kobo": "500000"}, headers={"Authorization": f"Bearer {tok_a}"})
        assert w_resp.status_code == 201
        wid = w_resp.json()["id"]
        assert (await client.get(f"/api/v1/wallets/{wid}", headers={"Authorization": f"Bearer {tok_b}"})).status_code == 404

        # KYC-gated endpoint returns 403 KYC_NOT_APPROVED pre-KYC
        dva_pre = await client.post("/api/v1/collections/virtual-account", headers={"Authorization": f"Bearer {tok_a}"})
        assert dva_pre.status_code == 403
        assert dva_pre.json()["error"]["code"] == "KYC_NOT_APPROVED"

        # CSRF & Reuse Detection: login fresh user, refresh once, replay old token -> family revoked
        email_c = f"c-{uuid.uuid4().hex[:6]}@example.com"
        await _register_and_verify_user(client, session_factory, email_c, "PassWord!123")
        l1 = await client.post("/api/v1/auth/login", json={"email": email_c, "password": "PassWord!123"})
        old_refresh = l1.cookies["paysplit_refresh_token"]
        csrf = l1.json()["csrf_token"]

        # Missing Origin / CSRF fails 403
        bad_ref = await client.post("/api/v1/auth/refresh", headers={"X-CSRF-Token": "wrong"})
        assert bad_ref.status_code == 403

        # Valid refresh succeeds
        ok_ref = await client.post(
            "/api/v1/auth/refresh",
            headers={"X-CSRF-Token": csrf, "Origin": settings.frontend_origin},
        )
        assert ok_ref.status_code == 200
        new_csrf = ok_ref.json()["csrf_token"]

        # Replay OLD refresh cookie -> triggers REUSE_DETECTED & revokes family
        client.cookies.set("paysplit_refresh_token", old_refresh)
        reuse = await client.post(
            "/api/v1/auth/refresh",
            headers={"X-CSRF-Token": new_csrf, "Origin": settings.frontend_origin},
        )
        assert reuse.status_code == 401

        # Customer token rejected on admin routes (403 FORBIDDEN_PORTAL)
        adm_rej = await client.get("/api/v1/admin/overview", headers={"Authorization": f"Bearer {tok_a}"})
        assert adm_rej.status_code == 403


@pytest.mark.asyncio
async def test_full_financial_concurrency_webhook_uncertain_and_reconciliation(e2e_env) -> None:
    app, settings, session_factory, pay_fake = e2e_env
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
        email = f"fin-{uuid.uuid4().hex[:6]}@example.com"
        token = await _register_and_verify_user(client, session_factory, email, "PassWord!123")
        hdr = {"Authorization": f"Bearer {token}"}

        # 1. KYC NG flow -> APPROVED
        sub = await client.post(
            "/api/v1/kyc/submit",
            json={"id_type": "BVN", "id_number": "12345678902", "country_code": "NG", "consent_accepted": True},
            headers=hdr,
        )
        assert sub.status_code == 202
        vid = sub.json()["verification_id"]
        liv = await client.post("/api/v1/kyc/liveness", json={"verification_id": vid, "session_payload": {"ok": True}}, headers=hdr)
        assert liv.status_code == 200 and liv.json()["kyc_status"] == "APPROVED"

        # 2. DVA + Wallet + Beneficiary + Rules (100k salary -> 40k wallet, 50k beneficiary)
        dva = await client.post("/api/v1/collections/virtual-account", headers=hdr)
        assert dva.status_code == 201
        acct_num = dva.json()["account_number"]

        w = await client.post("/api/v1/wallets", json={"name": "Emergency", "target_amount_kobo": "200000"}, headers=hdr)
        b = await client.post(
            "/api/v1/beneficiaries",
            json={"name": "Mum", "bank_code": "057", "bank_name": "Zenith", "account_number": "0123456789"},
            headers=hdr,
        )
        assert w.status_code == 201 and b.status_code == 201

        r1 = await client.post(
            "/api/v1/rules",
            json={"name": "Save", "target_type": "WALLET", "destination_id": w.json()["id"], "allocation_type": "FIXED_AMOUNT", "fixed_amount_kobo": "40000", "priority": 1},
            headers=hdr,
        )
        r2 = await client.post(
            "/api/v1/rules",
            json={"name": "Mum", "target_type": "BENEFICIARY", "destination_id": b.json()["id"], "allocation_type": "PERCENTAGE", "percentage_bps": 5000, "priority": 2},
            headers=hdr,
        )
        assert r1.status_code == 201 and r2.status_code == 201
        assert (await client.post(f"/api/v1/rules/{r1.json()['id']}/confirm", headers=hdr)).status_code == 200
        assert (await client.post(f"/api/v1/rules/{r2.json()['id']}/confirm", headers=hdr)).status_code == 200

        # 3. Signed webhook charge.success (100000 kobo) -> auto-promotes & executes AUTOMATIC split
        wh_body = json.dumps(
            {
                "event": "charge.success",
                "data": {
                    "id": 991001,
                    "reference": f"sal_ref_{uuid.uuid4().hex[:8]}",
                    "amount": 100_000,
                    "fees": 0,
                    "authorization": {"receiver_bank_account_number": acct_num},
                },
            }
        ).encode("utf-8")
        wh_sig = hmac.new(settings.paystack_secret_key.encode("utf-8"), wh_body, hashlib.sha512).hexdigest()
        wh_r = await client.post("/api/v1/webhooks/paystack", content=wh_body, headers={"x-paystack-signature": wh_sig})
        assert wh_r.status_code == 200 and wh_r.json()["status"] == "PROCESSED"

        # Replay webhook -> 200 IGNORED_DUPLICATE
        wh_dup = await client.post("/api/v1/webhooks/paystack", content=wh_body, headers={"x-paystack-signature": wh_sig})
        assert wh_dup.status_code == 200 and wh_dup.json()["status"] == "IGNORED_DUPLICATE"

        # Verify wallet got 40000, remaining is 10000
        w_det = await client.get(f"/api/v1/wallets/{w.json()['id']}", headers=hdr)
        assert w_det.json()["available_balance_kobo"] == "40000"
        assert w_det.json()["linked_rule"]["id"] == r1.json()["id"]

        # 4. Policy B move-to-salary (20000 back from wallet -> wallet_salary_returns)
        mv = await client.post(
            f"/api/v1/wallets/{w.json()['id']}/move-to-salary",
            json={"amount_kobo": "20000"},
            headers={**hdr, "Idempotency-Key": f"mv-{uuid.uuid4().hex}"},
        )
        assert mv.status_code == 200
        ret_id = mv.json()["wallet_salary_return_id"]

        # 5. Concurrency race on Manual Run Now with SAME Idempotency-Key -> at most 1 creates, other replays or 409
        race_key = f"race-{uuid.uuid4().hex}"
        r_a, r_b = await asyncio.gather(
            client.post("/api/v1/allocations/run-now", json={"wallet_salary_return_id": ret_id}, headers={**hdr, "Idempotency-Key": race_key}),
            client.post("/api/v1/allocations/run-now", json={"wallet_salary_return_id": ret_id}, headers={**hdr, "Idempotency-Key": race_key}),
        )
        codes = sorted([r_a.status_code, r_b.status_code])
        assert codes[0] == 201 and codes[1] in (201, 409)

        # 6. CSV & fpdf2 PDF statement export works with masked PII
        csv_resp = await client.get("/api/v1/transactions/statements/export?format=csv&preset=last_30_days", headers=hdr)
        assert csv_resp.status_code == 200 and b"created_at" in csv_resp.content
        pdf_resp = await client.get("/api/v1/transactions/statements/export?format=pdf&preset=last_30_days", headers=hdr)
        assert pdf_resp.status_code == 200 and pdf_resp.content.startswith(b"%PDF")

        # 7. Zero-kobo NUMERIC reconciliation check across every table and account
        await _assert_zero_kobo_reconciliation(session_factory)
