"""Monnify REST sandbox adapter (executed strictly outside DB locks, timeout <= 20s)."""

from __future__ import annotations

import base64
import hashlib
import time
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

import httpx

from app.core.config import Settings
from app.providers.base import ProviderTransferResult

_HTTP_TIMEOUT = httpx.Timeout(18.0)


def kobo_to_naira_amount(amount_kobo: int) -> float:
    """Convert integer kobo exactly to a 2-decimal Naira numeric value for Monnify JSON payloads."""
    dec = (Decimal(amount_kobo) / Decimal(100)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return float(dec)


def naira_to_kobo_int(amount_naira: Any) -> int:
    """Convert Monnify Naira decimal/numeric amount strictly to integer kobo via Decimal."""
    if amount_naira is None or amount_naira == "":
        return 0
    dec = Decimal(str(amount_naira))
    return int((dec * Decimal(100)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


class MonnifyClient:
    """Monnify Sandbox PaymentProvider adapter supporting collections, reserved accounts & disbursements."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.base_url = settings.monnify_base_url.rstrip("/")
        self._access_token: str | None = None
        self._token_expires_mono: float = 0.0

    def _basic_auth_header(self) -> str:
        self.settings.assert_sandbox_safety()
        raw = f"{self.settings.monnify_api_key}:{self.settings.monnify_secret_key}".encode("utf-8")
        return f"Basic {base64.b64encode(raw).decode('ascii')}"

    async def _get_access_token(self, client: httpx.AsyncClient) -> str:
        now = time.monotonic()
        if self._access_token and now < self._token_expires_mono:
            return self._access_token

        resp = await client.post(
            f"{self.base_url}/api/v1/auth/login",
            headers={
                "Authorization": self._basic_auth_header(),
                "Content-Type": "application/json",
            },
        )
        resp.raise_for_status()
        body = resp.json().get("responseBody") or {}
        token = str(body.get("accessToken") or "")
        if not token:
            raise RuntimeError("Monnify /api/v1/auth/login returned no accessToken.")
        expires_in = int(body.get("expiresIn") or 300)
        self._access_token = token
        # Refresh 30s ahead of nominal expiry
        self._token_expires_mono = now + max(15, expires_in - 30)
        return token

    async def _bearer_headers(self, client: httpx.AsyncClient) -> dict[str, str]:
        token = await self._get_access_token(client)
        return {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        }

    async def list_banks(self, country: str = "nigeria") -> list[dict[str, str]]:
        async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
            headers = await self._bearer_headers(client)
            resp = await client.get(f"{self.base_url}/api/v1/sdk/transactions/banks", headers=headers)
        resp.raise_for_status()
        rows = resp.json().get("responseBody") or []
        return [
            {
                "code": str(b.get("code") or b.get("bankCode")),
                "name": str(b.get("name") or b.get("bankName")),
                "slug": str(b.get("ussdTemplate") or b.get("baseUssdCode") or ""),
            }
            for b in rows
            if (b.get("code") or b.get("bankCode")) and (b.get("name") or b.get("bankName"))
        ]

    async def resolve_account(self, *, bank_code: str, account_number: str) -> dict[str, str]:
        async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
            headers = await self._bearer_headers(client)
            resp = await client.get(
                f"{self.base_url}/api/v2/disbursements/account/validate",
                params={"accountNumber": account_number, "bankCode": bank_code},
                headers=headers,
            )
        resp.raise_for_status()
        data = resp.json().get("responseBody") or {}
        return {
            "account_number": str(data.get("accountNumber") or account_number),
            "account_name": str(data.get("accountName") or ""),
            "bank_code": str(data.get("bankCode") or bank_code),
            "bank_name": str(data.get("bankName") or bank_code),
        }

    async def create_dedicated_virtual_account(
        self,
        *,
        email: str,
        first_name: str,
        last_name: str,
        phone: str | None,
    ) -> dict[str, str]:
        full_name = f"{first_name} {last_name}".strip()
        email_norm = email.strip().lower()
        account_ref = f"ps_mnf_{hashlib.sha256(email_norm.encode('utf-8')).hexdigest()[:20]}"
        payload: dict[str, Any] = {
            "accountReference": account_ref,
            "accountName": full_name,
            "currencyCode": "NGN",
            "contractCode": self.settings.monnify_contract_code,
            "customerEmail": email_norm,
            "customerName": full_name,
            "getAllAvailableBanks": True,
        }
        if self.settings.sandbox_mode:
            payload["bvn"] = "22222222222"
        async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
            headers = await self._bearer_headers(client)
            resp = await client.post(
                f"{self.base_url}/api/v2/bank-transfer/reserved-accounts",
                headers=headers,
                json=payload,
            )
            if resp.status_code == 422:
                err_data = resp.json() if resp.content else {}
                err_msg = str(err_data.get("responseMessage") or "")
                if "same reference" in err_msg.lower() or "already" in err_msg.lower():
                    resp = await client.get(
                        f"{self.base_url}/api/v2/bank-transfer/reserved-accounts/{account_ref}",
                        headers=headers,
                    )
                else:
                    raise RuntimeError(
                        f"Monnify rejected reserved account (422): {err_msg or resp.text}"
                    )
        resp.raise_for_status()
        body = resp.json().get("responseBody") or {}
        accounts = body.get("accounts") or []
        if not accounts:
            raise RuntimeError("Monnify reserved-accounts response returned no bank accounts.")
        primary = accounts[0]
        bank_name = str(primary.get("bankName") or "Monnify Reserved Bank")
        bank_code = str(primary.get("bankCode") or "monnify-bank")
        return {
            "provider_customer_code": str(body.get("customerEmail") or email_norm),
            "provider_account_id": str(body.get("accountReference") or account_ref),
            "account_number": str(primary["accountNumber"]),
            "account_name": str(primary.get("accountName") or body.get("accountName") or full_name),
            "bank_name": bank_name,
            "bank_slug": bank_code,
        }

    async def create_transfer_recipient(
        self,
        *,
        name: str,
        bank_code: str,
        account_number: str,
    ) -> str:
        # Monnify single disbursements address destinationBankCode + destinationAccountNumber directly;
        # validate against Monnify account-validation endpoint when available and store compact token.
        try:
            await self.resolve_account(bank_code=bank_code, account_number=account_number)
        except httpx.HTTPError:
            pass
        return f"monnify:{bank_code.strip()}:{account_number.strip()}"

    @staticmethod
    def _parse_recipient_code(recipient_code: str) -> tuple[str, str]:
        parts = recipient_code.split(":")
        if len(parts) == 3 and parts[0] == "monnify":
            return parts[1], parts[2]
        if len(parts) == 2:
            return parts[0], parts[1]
        raise ValueError(f"Unsupported Monnify recipient_code format: {recipient_code}")

    @staticmethod
    def _map_disbursement_status(raw_status: str) -> str:
        st = (raw_status or "").strip().upper()
        if st in ("PENDING_AUTHORIZATION", "OTP", "OTP_REQUIRED"):
            return "OTP_REQUIRED"
        if st in ("SUCCESS", "PAID", "COMPLETED"):
            return "SUCCESS"
        if st in ("FAILED", "REJECTED", "EXPIRED"):
            return "FAILED"
        if st in ("REVERSED",):
            return "REVERSED"
        if st in ("PARTIALLY_REVERSED",):
            return "PARTIALLY_REVERSED"
        return "PENDING"

    async def initiate_transfer(
        self,
        *,
        amount_kobo: int,
        recipient_code: str,
        reference: str,
        reason: str,
        destination_account_name: str | None = None,
    ) -> ProviderTransferResult:
        dest_bank_code, dest_acct_num = self._parse_recipient_code(recipient_code)
        payload = {
            "amount": kobo_to_naira_amount(amount_kobo),
            "reference": reference,
            "narration": reason,
            "destinationBankCode": dest_bank_code,
            "destinationAccountNumber": dest_acct_num,
            "destinationAccountName": destination_account_name or "PaySplit Beneficiary",
            "currency": "NGN",
            "sourceAccountNumber": self.settings.monnify_source_wallet_account,
        }
        try:
            async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
                headers = await self._bearer_headers(client)
                resp = await client.post(
                    f"{self.base_url}/api/v2/disbursements/single",
                    headers=headers,
                    json=payload,
                )
        except (httpx.TimeoutException, httpx.ConnectError, httpx.NetworkError) as exc:
            return ProviderTransferResult(outcome="UNCERTAIN", failure_reason=f"Network ambiguity: {exc}")

        if resp.status_code >= 500:
            return ProviderTransferResult(outcome="UNCERTAIN", failure_reason=f"Monnify HTTP {resp.status_code}")

        if resp.status_code >= 400:
            return ProviderTransferResult(outcome="FAILED", failure_reason=resp.text[:300])

        body = resp.json().get("responseBody") or {}
        outcome = self._map_disbursement_status(str(body.get("status") or "PENDING"))
        return ProviderTransferResult(
            outcome=outcome,
            transfer_code=str(body.get("reference") or body.get("transactionReference") or reference),
            fee_kobo=naira_to_kobo_int(body.get("fee") if body.get("fee") is not None else body.get("totalFee")),
            raw_excerpt={"status": body.get("status"), "reference": body.get("reference")},
        )

    async def verify_transfer(self, *, reference: str) -> ProviderTransferResult:
        try:
            async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
                headers = await self._bearer_headers(client)
                resp = await client.get(
                    f"{self.base_url}/api/v2/disbursements/single/summary",
                    params={"reference": reference},
                    headers=headers,
                )
        except httpx.HTTPError as exc:
            return ProviderTransferResult(outcome="UNCERTAIN", failure_reason=f"Verify HTTP error: {exc}")

        if resp.status_code >= 500:
            return ProviderTransferResult(outcome="UNCERTAIN", failure_reason=f"Verify HTTP {resp.status_code}")
        if resp.status_code == 404:
            return ProviderTransferResult(outcome="FAILED", failure_reason="Disbursement reference not found at Monnify.")
        if resp.status_code >= 400:
            return ProviderTransferResult(outcome="UNCERTAIN", failure_reason=resp.text[:300])

        body = resp.json().get("responseBody") or {}
        outcome = self._map_disbursement_status(str(body.get("status") or "PENDING"))
        return ProviderTransferResult(
            outcome=outcome,
            transfer_code=str(body.get("reference") or body.get("transactionReference") or reference),
            fee_kobo=naira_to_kobo_int(body.get("fee") if body.get("fee") is not None else body.get("totalFee")),
            failure_reason=body.get("responseMessage"),
            raw_excerpt={"status": body.get("status"), "reference": body.get("reference")},
        )

    async def initialize_test_charge(
        self,
        *,
        email: str,
        amount_kobo: int,
        reference: str,
        metadata: dict[str, Any],
    ) -> dict[str, Any]:
        payload = {
            "amount": kobo_to_naira_amount(amount_kobo),
            "customerName": str(metadata.get("customer_name") or email),
            "customerEmail": email,
            "paymentReference": reference,
            "paymentDescription": "PaySplit Admin Sandbox Test Pay-In",
            "currencyCode": "NGN",
            "contractCode": self.settings.monnify_contract_code,
            "redirectUrl": self.settings.frontend_origin.rstrip("/") + "/admin/users",
            "paymentMethods": ["ACCOUNT_TRANSFER", "CARD"],
            "metadata": metadata,
        }
        async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
            headers = await self._bearer_headers(client)
            resp = await client.post(
                f"{self.base_url}/api/v1/merchant/transactions/init-transaction",
                headers=headers,
                json=payload,
            )
        resp.raise_for_status()
        body = resp.json().get("responseBody") or {}
        return {
            "authorization_url": body.get("checkoutUrl"),
            "transaction_reference": body.get("transactionReference"),
            "reference": body.get("paymentReference", reference),
            "payment_simulator_url": "https://websim.sdk.monnify.com",
            "virtual_account_number": metadata.get("account_number"),
        }
