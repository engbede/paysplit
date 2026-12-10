"""Stage 1 real-sandbox probe script (OD-01, OD-06, OD-08, OD-13, Email).

Loads credentials from PaySplit/.env or PaySplit/backend/.env (without overwriting
existing OS environment variables), verifies SANDBOX_MODE fail-closed guards,
executes real HTTP requests against Paystack, Dojah, and Brevo/Resend sandbox APIs,
and logs actual sanitized responses without fabricating results.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
from dotenv import load_dotenv

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = REPO_ROOT / "backend"

PLACEHOLDER_TOKENS = {
    "",
    "replace_me",
    "sk_test_replace_me",
    "pk_test_replace_me",
    "mk_test_replace_me",
    "MK_TEST_replace_me",
    "uvk_test_replace_me",
    "re_replace_me",
    "noreply@example.com",
    "replace-with-strong-random-256bit-secret",
}


@dataclass
class ProbeStepResult:
    provider: str
    probe_name: str
    method: str
    url: str
    status: str  # EXECUTED_OK | EXECUTED_ERROR | SKIPPED_MISSING_CREDENTIALS | SKIPPED_PLACEHOLDER | NETWORK_ERROR | ABORTED_SAFETY
    http_status: int | None = None
    summary: str = ""
    response_excerpt: Any = None


@dataclass
class ProbeReport:
    executed_at_utc: str
    sandbox_mode: bool
    env_files_loaded: list[str]
    safety_passed: bool
    results: list[ProbeStepResult] = field(default_factory=list)


def _is_placeholder(value: str | None) -> bool:
    if value is None:
        return True
    cleaned = value.strip()
    return cleaned in PLACEHOLDER_TOKENS or cleaned.endswith("replace_me")


def _sanitize_payload(data: Any) -> Any:
    """Recursively strip any accidental secret-looking keys from logged JSON."""
    if isinstance(data, dict):
        sanitized: dict[str, Any] = {}
        for k, v in data.items():
            kl = k.lower()
            if any(tok in kl for tok in ("secret", "password", "token", "private_key", "api_key", "authorization")):
                sanitized[k] = "[REDACTED]"
            else:
                sanitized[k] = _sanitize_payload(v)
        return sanitized
    if isinstance(data, list):
        return [_sanitize_payload(item) for item in data[:10]]
    if isinstance(data, str) and len(data) > 500:
        return data[:500] + "...[truncated]"
    return data


def _safe_json_or_text(resp: httpx.Response) -> Any:
    try:
        return _sanitize_payload(resp.json())
    except Exception:
        return resp.text[:500]


def load_env_files() -> list[str]:
    loaded: list[str] = []
    for candidate in (REPO_ROOT / ".env", BACKEND_DIR / ".env"):
        if candidate.is_file():
            load_dotenv(candidate, override=False)
            loaded.append(str(candidate))
    return loaded


def check_sandbox_safety() -> tuple[bool, str]:
    sandbox_mode = os.getenv("SANDBOX_MODE", "true").strip().lower() in {"1", "true", "yes", "on"}
    if not sandbox_mode:
        return False, "SANDBOX_MODE must be true for Stage 1 sandbox probing."
    sk = os.getenv("PAYSTACK_SECRET_KEY", "").strip()
    pk = os.getenv("PAYSTACK_PUBLIC_KEY", "").strip()
    for val, name in ((sk, "PAYSTACK_SECRET_KEY"), (pk, "PAYSTACK_PUBLIC_KEY")):
        if "sk_live_" in val.lower() or "pk_live_" in val.lower():
            return False, f"ABORTED: Live key detected in {name} while SANDBOX_MODE=true."
    mk_key = os.getenv("MONNIFY_API_KEY", "").strip()
    if mk_key.upper().startswith("MK_PROD_"):
        return False, "ABORTED: Production key prefix MK_PROD_ detected in MONNIFY_API_KEY while SANDBOX_MODE=true."
    bytid_key = os.getenv("BYTID_API_KEY", "").strip()
    if bytid_key.lower().startswith("uvk_live_"):
        return False, "ABORTED: Live key prefix uvk_live_ detected in BYTID_API_KEY while SANDBOX_MODE=true."
    if os.getenv("PAYMENT_PROVIDER", "paystack").strip().lower() == "monnify":
        m_url = os.getenv("MONNIFY_BASE_URL", "https://sandbox.monnify.com").strip().rstrip("/").lower()
        if m_url != "https://sandbox.monnify.com":
            return False, "ABORTED: SANDBOX_MODE=true requires MONNIFY_BASE_URL='https://sandbox.monnify.com'."
    return True, "OK"


async def probe_paystack(client: httpx.AsyncClient) -> list[ProbeStepResult]:
    results: list[ProbeStepResult] = []
    base = os.getenv("PAYSTACK_BASE_URL", "https://api.paystack.co").rstrip("/")
    secret = os.getenv("PAYSTACK_SECRET_KEY", "").strip()

    if _is_placeholder(secret):
        for name, method, path in (
            ("list_banks", "GET", "/bank?country=nigeria"),
            ("resolve_account", "GET", "/bank/resolve"),
            ("create_dva_test_bank", "POST", "/dedicated_account"),
            ("initialize_transaction", "POST", "/transaction/initialize"),
            ("initiate_transfer", "POST", "/transfer"),
        ):
            results.append(
                ProbeStepResult(
                    provider="paystack",
                    probe_name=name,
                    method=method,
                    url=f"{base}{path}",
                    status="SKIPPED_PLACEHOLDER" if secret else "SKIPPED_MISSING_CREDENTIALS",
                    summary="PAYSTACK_SECRET_KEY is missing or still set to placeholder value.",
                )
            )
        return results

    if not secret.startswith("sk_test_"):
        results.append(
            ProbeStepResult(
                provider="paystack",
                probe_name="credential_prefix_check",
                method="LOCAL",
                url=base,
                status="ABORTED_SAFETY",
                summary="PAYSTACK_SECRET_KEY does not start with sk_test_.",
            )
        )
        return results

    headers = {"Authorization": f"Bearer {secret}", "Content-Type": "application/json"}

    # 1. GET /bank
    bank_code = os.getenv("PROBE_PAYSTACK_BANK_CODE", "057")
    bank_url = f"{base}/bank?country=nigeria&perPage=10"
    try:
        r = await client.get(bank_url, headers=headers)
        body = _safe_json_or_text(r)
        ok = r.is_success and isinstance(body, dict) and body.get("status") is True
        if ok and isinstance(body.get("data"), list) and body["data"]:
            bank_code = os.getenv("PROBE_PAYSTACK_BANK_CODE", str(body["data"][0].get("code", bank_code)))
        results.append(
            ProbeStepResult(
                provider="paystack",
                probe_name="list_banks",
                method="GET",
                url=bank_url,
                status="EXECUTED_OK" if ok else "EXECUTED_ERROR",
                http_status=r.status_code,
                summary=f"Retrieved banks; sample bank_code={bank_code}" if ok else "GET /bank returned non-success.",
                response_excerpt=body,
            )
        )
    except httpx.HTTPError as exc:
        results.append(
            ProbeStepResult(
                provider="paystack",
                probe_name="list_banks",
                method="GET",
                url=bank_url,
                status="NETWORK_ERROR",
                summary=f"HTTP error: {exc}",
            )
        )

    # 2. GET /bank/resolve
    acct_num = os.getenv("PROBE_PAYSTACK_ACCOUNT_NUMBER", "0001234567")
    resolve_url = f"{base}/bank/resolve?account_number={acct_num}&bank_code={bank_code}"
    try:
        r = await client.get(resolve_url, headers=headers)
        body = _safe_json_or_text(r)
        ok = r.is_success and isinstance(body, dict) and body.get("status") is True
        results.append(
            ProbeStepResult(
                provider="paystack",
                probe_name="resolve_account",
                method="GET",
                url=resolve_url,
                status="EXECUTED_OK" if ok else "EXECUTED_ERROR",
                http_status=r.status_code,
                summary="Resolved account via Paystack." if ok else "GET /bank/resolve did not succeed.",
                response_excerpt=body,
            )
        )
    except httpx.HTTPError as exc:
        results.append(
            ProbeStepResult(
                provider="paystack",
                probe_name="resolve_account",
                method="GET",
                url=resolve_url,
                status="NETWORK_ERROR",
                summary=f"HTTP error: {exc}",
            )
        )

    # 3. POST /customer + POST /dedicated_account (preferred_bank="test-bank")
    probe_email = os.getenv("PROBE_TEST_EMAIL", f"paysplit-probe-{uuid.uuid4().hex[:8]}@example.com")
    customer_code: str | None = None
    cust_url = f"{base}/customer"
    try:
        rc = await client.post(
            cust_url,
            headers=headers,
            json={
                "email": probe_email,
                "first_name": "PaySplit",
                "last_name": "Probe",
                "phone": "+2348000000001",
            },
        )
        cbody = _safe_json_or_text(rc)
        if rc.is_success and isinstance(cbody, dict) and isinstance(cbody.get("data"), dict):
            customer_code = cbody["data"].get("customer_code")
        results.append(
            ProbeStepResult(
                provider="paystack",
                probe_name="create_customer_for_dva",
                method="POST",
                url=cust_url,
                status="EXECUTED_OK" if customer_code else "EXECUTED_ERROR",
                http_status=rc.status_code,
                summary=f"customer_code={customer_code}" if customer_code else "Customer creation failed.",
                response_excerpt=cbody,
            )
        )
    except httpx.HTTPError as exc:
        results.append(
            ProbeStepResult(
                provider="paystack",
                probe_name="create_customer_for_dva",
                method="POST",
                url=cust_url,
                status="NETWORK_ERROR",
                summary=f"HTTP error: {exc}",
            )
        )

    dva_url = f"{base}/dedicated_account"
    preferred_bank = os.getenv("PAYSTACK_DVA_PREFERRED_BANK", "test-bank")
    if customer_code:
        try:
            rd = await client.post(
                dva_url,
                headers=headers,
                json={"customer": customer_code, "preferred_bank": preferred_bank},
            )
            dbody = _safe_json_or_text(rd)
            ok = rd.is_success and isinstance(dbody, dict) and dbody.get("status") is True
            results.append(
                ProbeStepResult(
                    provider="paystack",
                    probe_name="create_dva_test_bank",
                    method="POST",
                    url=dva_url,
                    status="EXECUTED_OK" if ok else "EXECUTED_ERROR",
                    http_status=rd.status_code,
                    summary=f"DVA preferred_bank={preferred_bank} response recorded.",
                    response_excerpt=dbody,
                )
            )
        except httpx.HTTPError as exc:
            results.append(
                ProbeStepResult(
                    provider="paystack",
                    probe_name="create_dva_test_bank",
                    method="POST",
                    url=dva_url,
                    status="NETWORK_ERROR",
                    summary=f"HTTP error: {exc}",
                )
            )
    else:
        results.append(
            ProbeStepResult(
                provider="paystack",
                probe_name="create_dva_test_bank",
                method="POST",
                url=dva_url,
                status="EXECUTED_ERROR",
                summary="Skipped DVA creation because prerequisite POST /customer returned no customer_code.",
            )
        )

    # 4. POST /transaction/initialize
    init_url = f"{base}/transaction/initialize"
    tx_ref = f"ps_probe_{uuid.uuid4().hex[:12]}"
    try:
        ri = await client.post(
            init_url,
            headers=headers,
            json={"email": probe_email, "amount": 500000, "currency": "NGN", "reference": tx_ref},
        )
        ibody = _safe_json_or_text(ri)
        ok = ri.is_success and isinstance(ibody, dict) and ibody.get("status") is True
        results.append(
            ProbeStepResult(
                provider="paystack",
                probe_name="initialize_transaction",
                method="POST",
                url=init_url,
                status="EXECUTED_OK" if ok else "EXECUTED_ERROR",
                http_status=ri.status_code,
                summary="Transaction initialization recorded." if ok else "Transaction initialize failed.",
                response_excerpt=ibody,
            )
        )
    except httpx.HTTPError as exc:
        results.append(
            ProbeStepResult(
                provider="paystack",
                probe_name="initialize_transaction",
                method="POST",
                url=init_url,
                status="NETWORK_ERROR",
                summary=f"HTTP error: {exc}",
            )
        )

    # 5. POST /transferrecipient -> POST /transfer
    recip_url = f"{base}/transferrecipient"
    recipient_code: str | None = None
    try:
        rr = await client.post(
            recip_url,
            headers=headers,
            json={
                "type": "nuban",
                "name": "PaySplit Probe Recipient",
                "account_number": acct_num,
                "bank_code": bank_code,
                "currency": "NGN",
            },
        )
        rbody = _safe_json_or_text(rr)
        if rr.is_success and isinstance(rbody, dict) and isinstance(rbody.get("data"), dict):
            recipient_code = rbody["data"].get("recipient_code")
        results.append(
            ProbeStepResult(
                provider="paystack",
                probe_name="create_transfer_recipient",
                method="POST",
                url=recip_url,
                status="EXECUTED_OK" if recipient_code else "EXECUTED_ERROR",
                http_status=rr.status_code,
                summary=f"recipient_code={recipient_code}" if recipient_code else "Recipient creation failed.",
                response_excerpt=rbody,
            )
        )
    except httpx.HTTPError as exc:
        results.append(
            ProbeStepResult(
                provider="paystack",
                probe_name="create_transfer_recipient",
                method="POST",
                url=recip_url,
                status="NETWORK_ERROR",
                summary=f"HTTP error: {exc}",
            )
        )

    transfer_url = f"{base}/transfer"
    if recipient_code:
        try:
            rt = await client.post(
                transfer_url,
                headers=headers,
                json={
                    "source": "balance",
                    "amount": 10000,
                    "recipient": recipient_code,
                    "reference": f"ps_trf_{uuid.uuid4().hex[:12]}",
                    "reason": "Stage 1 sandbox transfer probe",
                },
            )
            tbody = _safe_json_or_text(rt)
            ok = rt.is_success and isinstance(tbody, dict) and tbody.get("status") is True
            results.append(
                ProbeStepResult(
                    provider="paystack",
                    probe_name="initiate_transfer",
                    method="POST",
                    url=transfer_url,
                    status="EXECUTED_OK" if ok else "EXECUTED_ERROR",
                    http_status=rt.status_code,
                    summary="Transfer response recorded.",
                    response_excerpt=tbody,
                )
            )
        except httpx.HTTPError as exc:
            results.append(
                ProbeStepResult(
                    provider="paystack",
                    probe_name="initiate_transfer",
                    method="POST",
                    url=transfer_url,
                    status="NETWORK_ERROR",
                    summary=f"HTTP error: {exc}",
                )
            )
    else:
        results.append(
            ProbeStepResult(
                provider="paystack",
                probe_name="initiate_transfer",
                method="POST",
                url=transfer_url,
                status="EXECUTED_ERROR",
                summary="Skipped POST /transfer because POST /transferrecipient did not return recipient_code.",
            )
        )

    return results


async def probe_monnify(client: httpx.AsyncClient) -> list[ProbeStepResult]:
    results: list[ProbeStepResult] = []
    base = os.getenv("MONNIFY_BASE_URL", "https://sandbox.monnify.com").rstrip("/")
    api_key = os.getenv("MONNIFY_API_KEY", "").strip()
    secret_key = os.getenv("MONNIFY_SECRET_KEY", "").strip()
    contract_code = os.getenv("MONNIFY_CONTRACT_CODE", "").strip()
    src_wallet = os.getenv("MONNIFY_SOURCE_WALLET_ACCOUNT", "").strip()

    if _is_placeholder(api_key) or _is_placeholder(secret_key):
        for name, method, path in (
            ("auth_login", "POST", "/api/v1/auth/login"),
            ("list_banks", "GET", "/api/v1/sdk/transactions/banks"),
            ("validate_account", "GET", "/api/v2/disbursements/account/validate"),
            ("create_reserved_account", "POST", "/api/v2/bank-transfer/reserved-accounts"),
            ("init_test_charge", "POST", "/api/v1/merchant/transactions/init-transaction"),
            ("single_transfer", "POST", "/api/v2/disbursements/single"),
        ):
            results.append(
                ProbeStepResult(
                    provider="monnify",
                    probe_name=name,
                    method=method,
                    url=f"{base}{path}",
                    status="SKIPPED_PLACEHOLDER" if (api_key or secret_key) else "SKIPPED_MISSING_CREDENTIALS",
                    summary="MONNIFY_API_KEY or MONNIFY_SECRET_KEY is missing or still set to placeholder value.",
                )
            )
        return results

    # 1. POST /api/v1/auth/login
    login_url = f"{base}/api/v1/auth/login"
    basic_token = base64.b64encode(f"{api_key}:{secret_key}".encode("utf-8")).decode("ascii")
    access_token: str | None = None
    try:
        rl = await client.post(
            login_url,
            headers={"Authorization": f"Basic {basic_token}", "Content-Type": "application/json"},
        )
        lbody = _safe_json_or_text(rl)
        if rl.is_success:
            try:
                access_token = str((rl.json().get("responseBody") or {}).get("accessToken") or "")
            except Exception:
                access_token = None
        results.append(
            ProbeStepResult(
                provider="monnify",
                probe_name="auth_login",
                method="POST",
                url=login_url,
                status="EXECUTED_OK" if access_token else "EXECUTED_ERROR",
                http_status=rl.status_code,
                summary="Monnify Bearer token obtained." if access_token else "Monnify auth login failed.",
                response_excerpt=lbody,
            )
        )
    except httpx.HTTPError as exc:
        results.append(
            ProbeStepResult(
                provider="monnify",
                probe_name="auth_login",
                method="POST",
                url=login_url,
                status="NETWORK_ERROR",
                summary=f"HTTP error: {exc}",
            )
        )

    if not access_token:
        return results

    bearer = {"Authorization": f"Bearer {access_token}", "Content-Type": "application/json"}

    # 2. GET /api/v1/sdk/transactions/banks
    banks_url = f"{base}/api/v1/sdk/transactions/banks"
    bank_code = os.getenv("PROBE_BANK_CODE", "058")
    acct_num = os.getenv("PROBE_ACCOUNT_NUMBER", "0123456789")
    try:
        rb = await client.get(banks_url, headers=bearer)
        bbody = _safe_json_or_text(rb)
        rows = rb.json().get("responseBody") or [] if rb.is_success else []
        if rows and not os.getenv("PROBE_BANK_CODE"):
            first_code = rows[0].get("code") or rows[0].get("bankCode")
            if first_code:
                bank_code = str(first_code)
        results.append(
            ProbeStepResult(
                provider="monnify",
                probe_name="list_banks",
                method="GET",
                url=banks_url,
                status="EXECUTED_OK" if rb.is_success else "EXECUTED_ERROR",
                http_status=rb.status_code,
                summary=f"Returned {len(rows)} banks.",
                response_excerpt={"count": len(rows), "sample": _sanitize_payload(rows[:3])},
            )
        )
    except httpx.HTTPError as exc:
        results.append(
            ProbeStepResult(
                provider="monnify",
                probe_name="list_banks",
                method="GET",
                url=banks_url,
                status="NETWORK_ERROR",
                summary=f"HTTP error: {exc}",
            )
        )

    # 3. GET /api/v2/disbursements/account/validate
    val_url = f"{base}/api/v2/disbursements/account/validate"
    try:
        rv = await client.get(val_url, params={"accountNumber": acct_num, "bankCode": bank_code}, headers=bearer)
        results.append(
            ProbeStepResult(
                provider="monnify",
                probe_name="validate_account",
                method="GET",
                url=val_url,
                status="EXECUTED_OK" if rv.is_success else "EXECUTED_ERROR",
                http_status=rv.status_code,
                summary=f"Validate returned HTTP {rv.status_code} for bank={bank_code}.",
                response_excerpt=_safe_json_or_text(rv),
            )
        )
    except httpx.HTTPError as exc:
        results.append(
            ProbeStepResult(
                provider="monnify",
                probe_name="validate_account",
                method="GET",
                url=val_url,
                status="NETWORK_ERROR",
                summary=f"HTTP error: {exc}",
            )
        )

    # 4. POST /api/v2/bank-transfer/reserved-accounts
    rva_url = f"{base}/api/v2/bank-transfer/reserved-accounts"
    if _is_placeholder(contract_code):
        results.append(
            ProbeStepResult(
                provider="monnify",
                probe_name="create_reserved_account",
                method="POST",
                url=rva_url,
                status="SKIPPED_MISSING_CREDENTIALS",
                summary="MONNIFY_CONTRACT_CODE missing/placeholder.",
            )
        )
    else:
        unique_id = uuid.uuid4().hex[:10]
        probe_email = f"probe-{unique_id}@paysplit.test"
        rva_ref = f"ps_mnf_probe_{unique_id}"
        try:
            rva = await client.post(
                rva_url,
                headers=bearer,
                json={
                    "accountReference": rva_ref,
                    "accountName": "PaySplit Probe",
                    "currencyCode": "NGN",
                    "contractCode": contract_code,
                    "customerEmail": probe_email,
                    "customerName": "PaySplit Probe",
                    "getAllAvailableBanks": True,
                },
            )
            results.append(
                ProbeStepResult(
                    provider="monnify",
                    probe_name="create_reserved_account",
                    method="POST",
                    url=rva_url,
                    status="EXECUTED_OK" if rva.is_success else "EXECUTED_ERROR",
                    http_status=rva.status_code,
                    summary=f"Reserved account probe returned HTTP {rva.status_code}.",
                    response_excerpt=_safe_json_or_text(rva),
                )
            )
        except httpx.HTTPError as exc:
            results.append(
                ProbeStepResult(
                    provider="monnify",
                    probe_name="create_reserved_account",
                    method="POST",
                    url=rva_url,
                    status="NETWORK_ERROR",
                    summary=f"HTTP error: {exc}",
                )
            )

    # 5. POST /api/v1/merchant/transactions/init-transaction
    init_url = f"{base}/api/v1/merchant/transactions/init-transaction"
    if _is_placeholder(contract_code):
        results.append(
            ProbeStepResult(
                provider="monnify",
                probe_name="init_test_charge",
                method="POST",
                url=init_url,
                status="SKIPPED_MISSING_CREDENTIALS",
                summary="MONNIFY_CONTRACT_CODE missing/placeholder.",
            )
        )
    else:
        try:
            ri = await client.post(
                init_url,
                headers=bearer,
                json={
                    "amount": 5000.00,
                    "customerName": "PaySplit Probe",
                    "customerEmail": os.getenv("PROBE_CUSTOMER_EMAIL", "paysplit.probe@example.com"),
                    "paymentReference": f"ps_mnf_tx_{uuid.uuid4().hex[:12]}",
                    "paymentDescription": "PaySplit Sandbox Probe",
                    "currencyCode": "NGN",
                    "contractCode": contract_code,
                    "redirectUrl": "http://localhost:5173/admin/users",
                    "paymentMethods": ["ACCOUNT_TRANSFER", "CARD"],
                },
            )
            results.append(
                ProbeStepResult(
                    provider="monnify",
                    probe_name="init_test_charge",
                    method="POST",
                    url=init_url,
                    status="EXECUTED_OK" if ri.is_success else "EXECUTED_ERROR",
                    http_status=ri.status_code,
                    summary=f"Transaction init returned HTTP {ri.status_code}.",
                    response_excerpt=_safe_json_or_text(ri),
                )
            )
        except httpx.HTTPError as exc:
            results.append(
                ProbeStepResult(
                    provider="monnify",
                    probe_name="init_test_charge",
                    method="POST",
                    url=init_url,
                    status="NETWORK_ERROR",
                    summary=f"HTTP error: {exc}",
                )
            )

    # 6. POST /api/v2/disbursements/single
    disb_url = f"{base}/api/v2/disbursements/single"
    if _is_placeholder(src_wallet):
        results.append(
            ProbeStepResult(
                provider="monnify",
                probe_name="single_transfer",
                method="POST",
                url=disb_url,
                status="SKIPPED_MISSING_CREDENTIALS",
                summary="MONNIFY_SOURCE_WALLET_ACCOUNT missing/placeholder.",
            )
        )
    else:
        try:
            rd = await client.post(
                disb_url,
                headers=bearer,
                json={
                    "amount": 100.00,
                    "reference": f"ps_mnf_disb_{uuid.uuid4().hex[:12]}",
                    "narration": "PaySplit Sandbox Probe Disbursement",
                    "destinationBankCode": bank_code,
                    "destinationAccountNumber": acct_num,
                    "destinationAccountName": "PaySplit Probe Recipient",
                    "currency": "NGN",
                    "sourceAccountNumber": src_wallet,
                },
            )
            results.append(
                ProbeStepResult(
                    provider="monnify",
                    probe_name="single_transfer",
                    method="POST",
                    url=disb_url,
                    status="EXECUTED_OK" if rd.is_success else "EXECUTED_ERROR",
                    http_status=rd.status_code,
                    summary=f"Disbursement probe returned HTTP {rd.status_code}.",
                    response_excerpt=_safe_json_or_text(rd),
                )
            )
        except httpx.HTTPError as exc:
            results.append(
                ProbeStepResult(
                    provider="monnify",
                    probe_name="single_transfer",
                    method="POST",
                    url=disb_url,
                    status="NETWORK_ERROR",
                    summary=f"HTTP error: {exc}",
                )
            )
    return results


async def probe_bytid(client: httpx.AsyncClient) -> list[ProbeStepResult]:
    results: list[ProbeStepResult] = []
    base = os.getenv("BYTID_BASE_URL", "https://api.bytid.com/v1").rstrip("/")
    api_key = os.getenv("BYTID_API_KEY", "").strip()

    if _is_placeholder(api_key):
        for name, method, path in (
            ("bvn_lookup", "POST", "/identity/bvn"),
            ("nin_lookup", "POST", "/identity/nin"),
        ):
            results.append(
                ProbeStepResult(
                    provider="bytid",
                    probe_name=name,
                    method=method,
                    url=f"{base}{path}",
                    status="SKIPPED_PLACEHOLDER" if api_key else "SKIPPED_MISSING_CREDENTIALS",
                    summary="BYTID_API_KEY is missing or still set to placeholder value.",
                )
            )
        return results

    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    bvn = os.getenv("PROBE_DOJAH_BVN", "22222222222")
    nin = os.getenv("PROBE_DOJAH_NIN", "70123456789")
    for name, path, id_num in (
        ("bvn_lookup", "/identity/bvn", bvn),
        ("nin_lookup", "/identity/nin", nin),
    ):
        url = f"{base}{path}"
        try:
            r = await client.post(url, headers=headers, json={"id_number": id_num})
            results.append(
                ProbeStepResult(
                    provider="bytid",
                    probe_name=name,
                    method="POST",
                    url=url,
                    status="EXECUTED_OK" if r.is_success else "EXECUTED_ERROR",
                    http_status=r.status_code,
                    summary=f"Bytid {name} returned HTTP {r.status_code}.",
                    response_excerpt=_safe_json_or_text(r),
                )
            )
        except httpx.HTTPError as exc:
            results.append(
                ProbeStepResult(
                    provider="bytid",
                    probe_name=name,
                    method="POST",
                    url=url,
                    status="NETWORK_ERROR",
                    summary=f"HTTP error: {exc}",
                )
            )
    return results


async def probe_dojah(client: httpx.AsyncClient) -> list[ProbeStepResult]:
    results: list[ProbeStepResult] = []
    base = os.getenv("DOJAH_BASE_URL", "https://sandbox.dojah.io").rstrip("/")
    app_id = os.getenv("DOJAH_APP_ID", "").strip()
    priv_key = os.getenv("DOJAH_PRIVATE_KEY", "").strip()

    if _is_placeholder(app_id) or _is_placeholder(priv_key):
        for name, method, path in (
            ("bvn_lookup", "GET", "/api/v1/kyc/bvn"),
            ("nin_lookup", "GET", "/api/v1/kyc/nin"),
            ("liveness_check", "POST", "/api/v1/ml/liveness/"),
        ):
            results.append(
                ProbeStepResult(
                    provider="dojah",
                    probe_name=name,
                    method=method,
                    url=f"{base}{path}",
                    status="SKIPPED_PLACEHOLDER" if (app_id or priv_key) else "SKIPPED_MISSING_CREDENTIALS",
                    summary="DOJAH_APP_ID or DOJAH_PRIVATE_KEY is missing or still set to placeholder value.",
                )
            )
        return results

    headers = {"AppId": app_id, "Authorization": priv_key, "Content-Type": "application/json"}
    bvn = os.getenv("PROBE_DOJAH_BVN", "22222222222")
    nin = os.getenv("PROBE_DOJAH_NIN", "70123456789")

    for name, method, url, payload in (
        ("bvn_lookup", "GET", f"{base}/api/v1/kyc/bvn?bvn={bvn}", None),
        ("nin_lookup", "GET", f"{base}/api/v1/kyc/nin?nin={nin}", None),
        ("liveness_check", "POST", f"{base}/api/v1/ml/liveness/", {"image": os.getenv("PROBE_DOJAH_LIVENESS_IMAGE", "")}),
    ):
        try:
            r = await (client.get(url, headers=headers) if method == "GET" else client.post(url, headers=headers, json=payload))
            body = _safe_json_or_text(r)
            results.append(
                ProbeStepResult(
                    provider="dojah",
                    probe_name=name,
                    method=method,
                    url=url,
                    status="EXECUTED_OK" if r.is_success else "EXECUTED_ERROR",
                    http_status=r.status_code,
                    summary=f"Dojah {name} returned HTTP {r.status_code}.",
                    response_excerpt=body,
                )
            )
        except httpx.HTTPError as exc:
            results.append(
                ProbeStepResult(
                    provider="dojah",
                    probe_name=name,
                    method=method,
                    url=url,
                    status="NETWORK_ERROR",
                    summary=f"HTTP error: {exc}",
                )
            )
    return results


async def probe_email(client: httpx.AsyncClient) -> list[ProbeStepResult]:
    results: list[ProbeStepResult] = []
    provider = os.getenv("EMAIL_PROVIDER", "brevo").strip().lower()
    from_email = os.getenv("EMAIL_FROM_ADDRESS", "").strip()
    from_name = os.getenv("EMAIL_FROM_NAME", "PaySplit Sandbox").strip()
    to_email = os.getenv("PROBE_EMAIL_TO", "").strip() or ("" if _is_placeholder(from_email) else from_email)

    if provider == "resend":
        api_key = os.getenv("RESEND_API_KEY", "").strip()
        url = "https://api.resend.com/emails"
        if _is_placeholder(api_key) or _is_placeholder(from_email) or _is_placeholder(to_email):
            results.append(
                ProbeStepResult(
                    provider="resend",
                    probe_name="real_inbox_delivery",
                    method="POST",
                    url=url,
                    status="SKIPPED_PLACEHOLDER" if (api_key or from_email) else "SKIPPED_MISSING_CREDENTIALS",
                    summary="RESEND_API_KEY, EMAIL_FROM_ADDRESS, or PROBE_EMAIL_TO missing/placeholder.",
                )
            )
            return results
        try:
            r = await client.post(
                url,
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                json={
                    "from": f"{from_name} <{from_email}>",
                    "to": [to_email],
                    "subject": "PaySplit Stage 1 Sandbox Probe",
                    "text": "PaySplit Stage 1 email delivery probe.",
                },
            )
            results.append(
                ProbeStepResult(
                    provider="resend",
                    probe_name="real_inbox_delivery",
                    method="POST",
                    url=url,
                    status="EXECUTED_OK" if r.is_success else "EXECUTED_ERROR",
                    http_status=r.status_code,
                    summary=f"Resend returned HTTP {r.status_code}.",
                    response_excerpt=_safe_json_or_text(r),
                )
            )
        except httpx.HTTPError as exc:
            results.append(
                ProbeStepResult(
                    provider="resend",
                    probe_name="real_inbox_delivery",
                    method="POST",
                    url=url,
                    status="NETWORK_ERROR",
                    summary=f"HTTP error: {exc}",
                )
            )
        return results

    # Brevo real-inbox delivery probe (intentionally omits X-Sib-Sandbox: drop)
    api_key = os.getenv("BREVO_API_KEY", "").strip()
    url = "https://api.brevo.com/v3/smtp/email"
    if _is_placeholder(api_key) or _is_placeholder(from_email) or _is_placeholder(to_email):
        results.append(
            ProbeStepResult(
                provider="brevo",
                probe_name="real_inbox_delivery",
                method="POST",
                url=url,
                status="SKIPPED_PLACEHOLDER" if (api_key or from_email) else "SKIPPED_MISSING_CREDENTIALS",
                summary="BREVO_API_KEY, EMAIL_FROM_ADDRESS, or PROBE_EMAIL_TO missing/placeholder.",
            )
        )
        return results

    try:
        r = await client.post(
            url,
            headers={"api-key": api_key, "Content-Type": "application/json"},
            json={
                "sender": {"name": from_name, "email": from_email},
                "to": [{"email": to_email}],
                "subject": "PaySplit Stage 1 Sandbox Probe",
                "textContent": "PaySplit Stage 1 real-inbox Brevo delivery probe (non-drop).",
            },
        )
        results.append(
            ProbeStepResult(
                provider="brevo",
                probe_name="real_inbox_delivery",
                method="POST",
                url=url,
                status="EXECUTED_OK" if r.is_success else "EXECUTED_ERROR",
                http_status=r.status_code,
                summary=f"Brevo returned HTTP {r.status_code}.",
                response_excerpt=_safe_json_or_text(r),
            )
        )
    except httpx.HTTPError as exc:
        results.append(
            ProbeStepResult(
                provider="brevo",
                probe_name="real_inbox_delivery",
                method="POST",
                url=url,
                status="NETWORK_ERROR",
                summary=f"HTTP error: {exc}",
            )
        )
    return results


async def run_probes() -> ProbeReport:
    loaded = load_env_files()
    sandbox_mode = os.getenv("SANDBOX_MODE", "true").strip().lower() in {"1", "true", "yes", "on"}
    safety_ok, safety_msg = check_sandbox_safety()
    report = ProbeReport(
        executed_at_utc=datetime.now(timezone.utc).isoformat(),
        sandbox_mode=sandbox_mode,
        env_files_loaded=loaded,
        safety_passed=safety_ok,
    )
    if not safety_ok:
        report.results.append(
            ProbeStepResult(
                provider="safety",
                probe_name="sandbox_guard",
                method="LOCAL",
                url="",
                status="ABORTED_SAFETY",
                summary=safety_msg,
            )
        )
        return report

    pay_provider = os.getenv("PAYMENT_PROVIDER", "paystack").strip().lower()
    kyc_provider = os.getenv("KYC_PROVIDER", "dojah").strip().lower()

    async with httpx.AsyncClient(timeout=httpx.Timeout(15.0)) as client:
        if pay_provider == "monnify":
            report.results.extend(await probe_monnify(client))
        else:
            report.results.extend(await probe_paystack(client))

        if kyc_provider == "bytid":
            report.results.extend(await probe_bytid(client))
        else:
            report.results.extend(await probe_dojah(client))

        report.results.extend(await probe_email(client))
    return report


def main() -> int:
    import asyncio

    parser = argparse.ArgumentParser(description="PaySplit Stage 1 real-sandbox probe runner")
    parser.add_argument("--json-out", help="Optional path to write JSON probe report", default=None)
    parser.add_argument("--strict", action="store_true", help="Exit non-zero if any probe failed or was skipped")
    args = parser.parse_args()

    report = asyncio.run(run_probes())
    payload = {
        "executed_at_utc": report.executed_at_utc,
        "sandbox_mode": report.sandbox_mode,
        "env_files_loaded": report.env_files_loaded,
        "safety_passed": report.safety_passed,
        "results": [asdict(item) for item in report.results],
    }
    text = json.dumps(payload, indent=2)
    print(text)
    if args.json_out:
        out_path = Path(args.json_out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(text + "\n", encoding="utf-8")

    if not report.safety_passed:
        return 2
    if args.strict and any(item.status != "EXECUTED_OK" for item in report.results):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
