"""Unit tests for Stage 1 config fail-closed guard, kobo Pydantic types, and 28-entity schema metadata."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from pydantic import BaseModel, ValidationError

from app.core.config import SandboxSafetyError, Settings
from app.core.types import (
    BasisPointsInt,
    MAX_SINGLE_MONETARY_KOBO,
    NonNegativeKoboStr,
    PositiveBoundedKoboStr,
    calculate_bps_kobo,
)
from app.db.base import Base
from app.main import create_app
import app.models  # noqa: F401
from app.modules import MODULES


class SampleAllocationPayload(BaseModel):
    amount_kobo: PositiveBoundedKoboStr
    balance_kobo: NonNegativeKoboStr
    percentage_bps: BasisPointsInt | None = None


def test_strict_kobo_decimal_string_validation() -> None:
    valid = SampleAllocationPayload(amount_kobo="5000000", balance_kobo="0", percentage_bps=2500)
    assert valid.amount_kobo == "5000000"
    assert valid.balance_kobo == "0"
    assert calculate_bps_kobo(5_000_000, 2500) == 1_250_000

    max_valid = SampleAllocationPayload(amount_kobo=str(MAX_SINGLE_MONETARY_KOBO), balance_kobo="0")
    assert max_valid.amount_kobo == str(MAX_SINGLE_MONETARY_KOBO)

    invalid_inputs = [
        {"amount_kobo": 5000, "balance_kobo": "0"},          # int rejected
        {"amount_kobo": 5000.0, "balance_kobo": "0"},        # float rejected
        {"amount_kobo": True, "balance_kobo": "0"},          # bool rejected
        {"amount_kobo": "0100", "balance_kobo": "0"},        # leading zero rejected
        {"amount_kobo": "0", "balance_kobo": "0"},           # zero not allowed on PositiveBoundedKoboStr
        {"amount_kobo": "-100", "balance_kobo": "0"},        # negative rejected
        {"amount_kobo": "100.50", "balance_kobo": "0"},      # decimal point rejected
        {"amount_kobo": "1e5", "balance_kobo": "0"},         # scientific notation rejected
        {"amount_kobo": " 100", "balance_kobo": "0"},        # whitespace rejected
        {"amount_kobo": str(MAX_SINGLE_MONETARY_KOBO + 1), "balance_kobo": "0"},  # exceeds cap
    ]
    for bad in invalid_inputs:
        with pytest.raises(ValidationError):
            SampleAllocationPayload(**bad)


def test_fail_closed_sandbox_startup_guard() -> None:
    # Live secret key while SANDBOX_MODE=true must abort immediately
    with pytest.raises(SandboxSafetyError, match="sk_live_|pk_live_|live"):
        Settings(
            sandbox_mode=True,
            payment_provider="paystack",
            paystack_secret_key="sk_live_should_fail",
            paystack_public_key="pk_test_ok",
        )

    # Live public key while SANDBOX_MODE=true must abort immediately
    with pytest.raises(SandboxSafetyError, match="sk_live_|pk_live_|live"):
        Settings(
            sandbox_mode=True,
            payment_provider="paystack",
            paystack_secret_key="sk_test_ok",
            paystack_public_key="pk_live_should_fail",
        )

    # Non-test prefix while SANDBOX_MODE=true must abort immediately
    with pytest.raises(SandboxSafetyError):
        Settings(
            sandbox_mode=True,
            payment_provider="paystack",
            paystack_secret_key="not_a_test_key",
            paystack_public_key="pk_test_ok",
        )

    # create_app aborts cleanly if handed unsafe settings
    unsafe = Settings.model_construct(
        app_name="PaySplit",
        api_v1_prefix="/api/v1",
        sandbox_mode=True,
        payment_provider="paystack",
        kyc_provider="dojah",
        paystack_secret_key="sk_live_constructed",
        paystack_public_key="pk_test_ok",
        frontend_origin="http://localhost:5173",
    )
    with pytest.raises(SandboxSafetyError):
        create_app(unsafe)

    # Valid sandbox keys boot cleanly and expose /api/v1/health
    safe = Settings(
        sandbox_mode=True,
        payment_provider="paystack",
        paystack_secret_key="sk_test_valid_sandbox",
        paystack_public_key="pk_test_valid_sandbox",
    )
    client = TestClient(create_app(safe))
    resp = client.get("/api/v1/health")
    assert resp.status_code == 200
    assert resp.json()["status"] == "ok"
    assert resp.json()["sandbox_mode"] is True

    # Monnify fail-closed guards (MK_PROD_ key and non-sandbox URL rejected)
    with pytest.raises(SandboxSafetyError, match="MK_PROD_"):
        Settings(
            sandbox_mode=True,
            payment_provider="monnify",
            monnify_api_key="MK_PROD_should_fail",
            monnify_base_url="https://sandbox.monnify.com",
            kyc_provider="bytid",
            bytid_api_key="uvk_test_ok",
        )
    with pytest.raises(SandboxSafetyError, match="sandbox.monnify.com"):
        Settings(
            sandbox_mode=True,
            payment_provider="monnify",
            monnify_api_key="MK_TEST_ok",
            monnify_base_url="https://api.monnify.com",
            kyc_provider="bytid",
            bytid_api_key="uvk_test_ok",
        )
    safe_monnify = Settings(
        sandbox_mode=True,
        payment_provider="monnify",
        monnify_api_key="MK_TEST_ok",
        monnify_secret_key="secret_ok",
        monnify_base_url="https://sandbox.monnify.com",
        kyc_provider="bytid",
        bytid_api_key="uvk_test_ok",
    )
    assert safe_monnify.payment_provider == "monnify"

    # Bytid fail-closed guard rejects live prefix uvk_live_ when SANDBOX_MODE=true
    with pytest.raises(SandboxSafetyError, match="uvk_live_"):
        Settings(
            sandbox_mode=True,
            payment_provider="monnify",
            monnify_api_key="MK_TEST_ok",
            monnify_base_url="https://sandbox.monnify.com",
            kyc_provider="bytid",
            bytid_api_key="uvk_live_should_fail",
        )


def test_monnify_amount_conversion_and_status_mapping() -> None:
    from app.providers.monnify import MonnifyClient, kobo_to_naira_amount, naira_to_kobo_int

    assert kobo_to_naira_amount(500_050) == 5000.50
    assert naira_to_kobo_int("5000.50") == 500_050
    assert naira_to_kobo_int(1234.56) == 123_456
    assert MonnifyClient._parse_recipient_code("monnify:058:0123456789") == ("058", "0123456789")
    assert MonnifyClient._map_disbursement_status("PENDING_AUTHORIZATION") == "OTP_REQUIRED"
    assert MonnifyClient._map_disbursement_status("SUCCESS") == "SUCCESS"
    assert MonnifyClient._map_disbursement_status("FAILED") == "FAILED"
    assert MonnifyClient._map_disbursement_status("REVERSED") == "REVERSED"
    assert MonnifyClient._map_disbursement_status("AWAITING_PROCESSING") == "PENDING"


def test_metadata_contains_all_28_entities_and_13_modules() -> None:
    expected_tables = {
        "users",
        "email_verification_tokens",
        "password_reset_tokens",
        "refresh_sessions",
        "kyc_verifications",
        "idempotency_records",
        "outbox_jobs",
        "virtual_accounts",
        "wallets",
        "beneficiaries",
        "allocation_rules",
        "salary_payments",
        "collection_refund_events",
        "salary_funding_adjustments",
        "wallet_salary_returns",
        "split_executions",
        "split_execution_funding_sources",
        "split_execution_items",
        "ledger_journals",
        "ledger_entries",
        "payout_transfers",
        "payout_reversal_events",
        "payout_reversal_funding_restorations",
        "webhook_events",
        "reconciliation_conflicts",
        "notification_preferences",
        "notifications",
        "audit_logs",
    }
    assert set(Base.metadata.tables.keys()) == expected_tables
    assert len(expected_tables) == 28
    assert len(MODULES) == 13
    assert "portal_scope" in Base.metadata.tables["password_reset_tokens"].columns
    assert "user_id" in Base.metadata.tables["ledger_entries"].columns
