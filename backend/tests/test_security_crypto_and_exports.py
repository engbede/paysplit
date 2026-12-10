"""Unit & ASGI contract tests for Stage 2-4 security, crypto, exports, clamping, and greedy planner."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import uuid
from datetime import date, datetime, timezone

import jwt
import pytest
from cryptography.exceptions import InvalidTag
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.security import (
    create_access_token,
    decode_access_token,
    decrypt_beneficiary_account,
    encrypt_beneficiary_account,
    hash_password,
    hmac_beneficiary_account,
    hmac_kyc_identifier,
    mask_account_number,
    redact_sensitive_data,
    sanitize_csv_cell,
    verify_password,
    verify_monnify_signature,
    verify_paystack_signature,
)
from app.core.types import calculate_bps_kobo
from app.main import create_app
from app.models.destinations import AllocationRule, Beneficiary, Wallet
from app.modules.allocation.service import (
    compute_split_execution_status,
    evaluate_rules_plan,
)
from app.modules.collections.service import compute_clamped_salary_dates


def _make_test_settings(**overrides: object) -> Settings:
    k1 = base64.b64encode(os.urandom(32)).decode("ascii")
    k0 = base64.b64encode(os.urandom(32)).decode("ascii")
    params: dict[str, object] = {
        "app_env": "test",
        "sandbox_mode": True,
        "paystack_secret_key": "sk_test_unit_secret_123",
        "paystack_public_key": "pk_test_unit_public_123",
        "jwt_secret_key": "unit-test-jwt-secret-key-256bit-minimum-length",
        "kyc_hash_pepper": "unit-kyc-pepper-secret-1",
        "beneficiary_hash_pepper": "unit-beneficiary-pepper-secret-2",
        "field_encryption_key": k1,
        "field_encryption_key_version": 2,
        "field_encryption_previous_keys": json.dumps({"1": k0}),
        "worker_cron_secret": "unit-worker-cron-secret",
        "dojah_app_id": "",
        "dojah_private_key": "",
        "bytid_api_key": "",
        "facia_client_id": "",
        "facia_client_secret": "",
    }
    params.update(overrides)
    return Settings(**params)  # type: ignore[arg-type]


def test_argon2id_and_hs256_portal_jwt_isolation() -> None:
    cfg = _make_test_settings()
    pw_hash = hash_password("StrongPass!123")
    assert pw_hash.startswith("$argon2id$")
    assert verify_password("StrongPass!123", pw_hash) is True
    assert verify_password("WrongPass!123", pw_hash) is False

    uid = uuid.uuid4()
    tok, ttl = create_access_token(settings=cfg, user_id=uid, role="USER", audience="paysplit-web")
    assert ttl == 900
    claims = decode_access_token(token=tok, settings=cfg, expected_audience="paysplit-web")
    assert claims["sub"] == str(uid)
    assert claims["aud"] == "paysplit-web"
    assert claims["iss"] == "paysplit-api"

    with pytest.raises(jwt.InvalidAudienceError):
        decode_access_token(token=tok, settings=cfg, expected_audience="paysplit-admin")

    # Reject alg=none forgery
    header = base64.urlsafe_b64encode(b'{"alg":"none","typ":"JWT"}').rstrip(b"=").decode()
    body = base64.urlsafe_b64encode(b'{"sub":"abc","aud":"paysplit-web","iss":"paysplit-api"}').rstrip(b"=").decode()
    with pytest.raises(jwt.InvalidAlgorithmError):
        decode_access_token(token=f"{header}.{body}.", settings=cfg, expected_audience="paysplit-web")


def test_aes256_gcm_aad_binding_key_rotation_and_pepper_separation() -> None:
    cfg = _make_test_settings()
    uid = uuid.uuid4()
    other_uid = uuid.uuid4()
    ben_id = uuid.uuid4()
    other_ben_id = uuid.uuid4()

    enc, ver = encrypt_beneficiary_account(
        settings=cfg,
        user_id=uid,
        beneficiary_id=ben_id,
        account_number="0123456789",
    )
    assert ver == 2
    assert enc.startswith("v2:") and len(enc.split(":")) == 4
    assert "0123456789" not in enc

    assert (
        decrypt_beneficiary_account(
            settings=cfg,
            user_id=uid,
            beneficiary_id=ben_id,
            encrypted_value=enc,
        )
        == "0123456789"
    )

    # Transplanting ciphertext to another user or beneficiary MUST fail GCM tag/AAD check
    with pytest.raises(InvalidTag):
        decrypt_beneficiary_account(settings=cfg, user_id=other_uid, beneficiary_id=ben_id, encrypted_value=enc)
    with pytest.raises(InvalidTag):
        decrypt_beneficiary_account(settings=cfg, user_id=uid, beneficiary_id=other_ben_id, encrypted_value=enc)

    # Separated HMAC peppers never collide
    h_kyc = hmac_kyc_identifier(settings=cfg, country_code="NG", id_type="NIN", id_number="0123456789")
    h_ben = hmac_beneficiary_account(settings=cfg, bank_code="057", account_number="0123456789")
    assert h_kyc != h_ben


def test_redaction_csv_sanitization_and_month_end_clamping() -> None:
    raw = {
        "bvn": "22222222222",
        "password": "secret",
        "account_number": "0123456789",
        "nested": {"secret_key": "sk_test_leak"},
        "safe": "ok",
    }
    redacted = redact_sensitive_data(raw)
    assert redacted["bvn"] == "[REDACTED]"
    assert redacted["password"] == "[REDACTED]"
    assert redacted["account_number"] == "******6789"
    assert redacted["nested"]["secret_key"] == "[REDACTED]"
    assert redacted["safe"] == "ok"
    assert mask_account_number("0123456789") == "******6789"

    for dangerous in ("=CMD()", "+SUM(A1)", "-1+1", "@eval", "\tbad", "\rbad"):
        assert sanitize_csv_cell(dangerous).startswith("'")
    assert sanitize_csv_cell("SALARY_CLEARING") == "SALARY_CLEARING"

    assert compute_clamped_salary_dates(31, today=date(2026, 2, 10)) == ("2026-02-28", "2026-02-28")
    assert compute_clamped_salary_dates(31, today=date(2024, 2, 10)) == ("2024-02-29", "2024-02-29")
    assert compute_clamped_salary_dates(31, today=date(2026, 4, 5)) == ("2026-04-30", "2026-04-30")


def test_greedy_allocation_floor_math_skip_and_status_aggregation() -> None:
    uid = uuid.uuid4()
    w1_id, w2_id, b1_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    now = datetime.now(timezone.utc)

    r1 = AllocationRule(
        id=uuid.uuid4(), user_id=uid, name="Fixed Huge", target_type="BENEFICIARY", target_beneficiary_id=b1_id,
        allocation_type="FIXED_AMOUNT", fixed_amount_kobo=150_000, priority=1, status="ACTIVE", created_at=now,
    )
    r2 = AllocationRule(
        id=uuid.uuid4(), user_id=uid, name="Percent 25%", target_type="WALLET", target_wallet_id=w1_id,
        allocation_type="PERCENTAGE", percentage_bps=2500, priority=2, status="ACTIVE", created_at=now,
    )
    r3 = AllocationRule(
        id=uuid.uuid4(), user_id=uid, name="Small Wallet", target_type="WALLET", target_wallet_id=w2_id,
        allocation_type="FIXED_AMOUNT", fixed_amount_kobo=10_000, priority=3, status="ACTIVE", created_at=now,
    )

    wallet_map = {
        w1_id: Wallet(id=w1_id, account_scope="USER", user_id=uid, wallet_type="USER_SAVINGS", name="Save1", balance_kobo=0),
        w2_id: Wallet(id=w2_id, account_scope="USER", user_id=uid, wallet_type="USER_SAVINGS", name="Save2", balance_kobo=0),
    }
    ben_map = {
        b1_id: Beneficiary(
            id=b1_id, user_id=uid, name="Landlord", bank_code="057", bank_name="Zenith",
            account_number_encrypted="v2:x:y:z", account_number_hash="h", account_number_masked="******7890",
            account_name="Landlord",
        )
    }

    assert calculate_bps_kobo(100_000, 2500) == 25_000
    planned, total_alloc, remainder = evaluate_rules_plan(
        rules=[r1, r2, r3],
        available_kobo=100_000,
        base_principal_kobo=100_000,
        wallet_map=wallet_map,
        beneficiary_map=ben_map,
    )
    assert [p.status for p in planned] == ["SKIPPED_INSUFFICIENT_FUNDS", "APPLIED", "APPLIED"]
    assert total_alloc == 35_000
    assert remainder == 65_000

    assert compute_split_execution_status(["APPLIED", "PENDING"]) == "PENDING"
    assert compute_split_execution_status(["APPLIED", "APPLIED"]) == "SUCCESSFUL"
    assert compute_split_execution_status(["APPLIED", "SKIPPED_INSUFFICIENT_FUNDS"]) == "PARTIALLY_COMPLETED"
    assert compute_split_execution_status(["APPLIED", "PARTIALLY_REVERSED"]) == "PARTIALLY_COMPLETED"
    assert compute_split_execution_status(["FAILED", "REVERSED"]) == "FAILED"


def test_webhook_and_worker_fail_closed_http_boundaries() -> None:
    cfg = _make_test_settings()
    app = create_app(cfg)
    client = TestClient(app)

    raw_body = b'{"event":"charge.success","data":{"reference":"x"}}'
    good_sig = hmac.new(cfg.paystack_secret_key.encode("utf-8"), raw_body, hashlib.sha512).hexdigest()
    assert verify_paystack_signature(raw_body, good_sig, cfg.paystack_secret_key) is True
    assert verify_paystack_signature(raw_body, "bad_sig", cfg.paystack_secret_key) is False

    resp = client.post("/api/v1/webhooks/paystack", content=raw_body, headers={"x-paystack-signature": "forged"})
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "INVALID_WEBHOOK_SIGNATURE"
    assert "X-Request-ID" in resp.headers

    # Monnify HMAC-SHA512 webhook signature validation & 401 rejection
    monnify_cfg = _make_test_settings(
        payment_provider="monnify",
        monnify_api_key="MK_TEST_unit",
        monnify_secret_key="mnf_secret_unit_123",
        monnify_base_url="https://sandbox.monnify.com",
    )
    monnify_body = b'{"eventType":"SUCCESSFUL_TRANSACTION","eventData":{"transactionReference":"MNFY|1"}}'
    monnify_sig = hmac.new(monnify_cfg.monnify_secret_key.encode("utf-8"), monnify_body, hashlib.sha512).hexdigest()
    assert verify_monnify_signature(monnify_body, monnify_sig, monnify_cfg.monnify_secret_key) is True
    assert verify_monnify_signature(monnify_body, "bad_sig", monnify_cfg.monnify_secret_key) is False
    monnify_resp = client.post("/api/v1/webhooks/monnify", content=monnify_body, headers={"monnify-signature": "forged"})
    assert monnify_resp.status_code == 401
    assert monnify_resp.json()["error"]["code"] == "INVALID_WEBHOOK_SIGNATURE"

    worker_resp = client.post("/api/v1/internal/worker/drain", headers={"X-Worker-Secret": "wrong-secret"})
    assert worker_resp.status_code == 401
    assert worker_resp.json()["error"]["code"] == "INVALID_WORKER_SECRET"

    unauth_resp = client.get("/api/v1/wallets")
    assert unauth_resp.status_code == 401
    assert unauth_resp.json()["error"]["code"] == "UNAUTHENTICATED"

    openapi_paths = set(app.openapi()["paths"].keys())
    assert "/api/v1/auth/close-account" in openapi_paths
    assert "/api/v1/wallets/{wallet_id}/move-to-salary" in openapi_paths
    assert "/api/v1/transactions/statements/export" in openapi_paths
    assert "/api/v1/webhooks/monnify" in openapi_paths
    assert len(openapi_paths) == 76
