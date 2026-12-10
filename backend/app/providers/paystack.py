"""Paystack REST sandbox adapter (requests executed strictly outside DB locks, timeout <= 20s)."""

from __future__ import annotations

from typing import Any

import httpx

from app.core.config import Settings
from app.providers.base import ProviderTransferResult

_HTTP_TIMEOUT = httpx.Timeout(18.0)


class PaystackClient:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.base_url = settings.paystack_base_url.rstrip("/")

    def _headers(self) -> dict[str, str]:
        self.settings.assert_sandbox_safety()
        return {
            "Authorization": f"Bearer {self.settings.paystack_secret_key}",
            "Content-Type": "application/json",
        }

    async def list_banks(self, country: str = "nigeria") -> list[dict[str, str]]:
        async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
            resp = await client.get(f"{self.base_url}/bank?country={country}", headers=self._headers())
        resp.raise_for_status()
        payload = resp.json()
        return [
            {"code": str(b["code"]), "name": str(b["name"]), "slug": str(b.get("slug", ""))}
            for b in payload.get("data", [])
            if b.get("code") and b.get("name")
        ]

    async def resolve_account(self, *, bank_code: str, account_number: str) -> dict[str, str]:
        async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
            resp = await client.get(
                f"{self.base_url}/bank/resolve",
                params={"account_number": account_number, "bank_code": bank_code},
                headers=self._headers(),
            )
        resp.raise_for_status()
        data = resp.json().get("data", {})
        return {
            "account_number": str(data.get("account_number", account_number)),
            "account_name": str(data.get("account_name", "")),
            "bank_code": bank_code,
        }

    async def create_dedicated_virtual_account(
        self,
        *,
        email: str,
        first_name: str,
        last_name: str,
        phone: str | None,
    ) -> dict[str, str]:
        async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
            cust_resp = await client.post(
                f"{self.base_url}/customer",
                headers=self._headers(),
                json={
                    "email": email,
                    "first_name": first_name,
                    "last_name": last_name,
                    "phone": phone or "+2348000000000",
                },
            )
            cust_resp.raise_for_status()
            customer_code = cust_resp.json()["data"]["customer_code"]

            dva_resp = await client.post(
                f"{self.base_url}/dedicated_account",
                headers=self._headers(),
                json={
                    "customer": customer_code,
                    "preferred_bank": self.settings.paystack_dva_preferred_bank,
                },
            )
            dva_resp.raise_for_status()
            dva_data = dva_resp.json()["data"]
        bank_info = dva_data.get("bank") or {}
        return {
            "provider_customer_code": str(customer_code),
            "provider_account_id": str(dva_data.get("id", dva_data.get("account_number"))),
            "account_number": str(dva_data["account_number"]),
            "account_name": str(dva_data.get("account_name") or f"{first_name} {last_name}"),
            "bank_name": str(bank_info.get("name") or "Test Bank"),
            "bank_slug": str(bank_info.get("slug") or self.settings.paystack_dva_preferred_bank),
        }

    async def create_transfer_recipient(
        self,
        *,
        name: str,
        bank_code: str,
        account_number: str,
    ) -> str:
        async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
            resp = await client.post(
                f"{self.base_url}/transferrecipient",
                headers=self._headers(),
                json={
                    "type": "nuban",
                    "name": name,
                    "account_number": account_number,
                    "bank_code": bank_code,
                    "currency": "NGN",
                },
            )
        resp.raise_for_status()
        return str(resp.json()["data"]["recipient_code"])

    async def initiate_transfer(
        self,
        *,
        amount_kobo: int,
        recipient_code: str,
        reference: str,
        reason: str,
        destination_account_name: str | None = None,
    ) -> ProviderTransferResult:
        try:
            async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
                resp = await client.post(
                    f"{self.base_url}/transfer",
                    headers=self._headers(),
                    json={
                        "source": "balance",
                        "amount": amount_kobo,
                        "recipient": recipient_code,
                        "reference": reference,
                        "reason": reason,
                        "currency": "NGN",
                    },
                )
        except (httpx.TimeoutException, httpx.ConnectError, httpx.NetworkError) as exc:
            return ProviderTransferResult(outcome="UNCERTAIN", failure_reason=f"Network ambiguity: {exc}")

        if resp.status_code >= 500:
            return ProviderTransferResult(outcome="UNCERTAIN", failure_reason=f"Paystack HTTP {resp.status_code}")

        if resp.status_code >= 400:
            return ProviderTransferResult(outcome="FAILED", failure_reason=resp.text[:300])

        data = resp.json().get("data", {})
        status_str = str(data.get("status", "pending")).lower()
        mapping = {
            "otp": "OTP_REQUIRED",
            "pending": "PENDING",
            "queued": "PENDING",
            "success": "SUCCESS",
            "failed": "FAILED",
            "reversed": "REVERSED",
        }
        return ProviderTransferResult(
            outcome=mapping.get(status_str, "PENDING"),
            transfer_code=data.get("transfer_code"),
            fee_kobo=int(data.get("fee") or 0),
            raw_excerpt={"status": status_str, "transfer_code": data.get("transfer_code")},
        )

    async def verify_transfer(self, *, reference: str) -> ProviderTransferResult:
        try:
            async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
                resp = await client.get(f"{self.base_url}/transfer/verify/{reference}", headers=self._headers())
        except httpx.HTTPError as exc:
            return ProviderTransferResult(outcome="UNCERTAIN", failure_reason=f"Verify HTTP error: {exc}")

        if resp.status_code >= 500:
            return ProviderTransferResult(outcome="UNCERTAIN", failure_reason=f"Verify HTTP {resp.status_code}")
        if resp.status_code == 404:
            return ProviderTransferResult(outcome="FAILED", failure_reason="Transfer reference not found at provider.")
        if resp.status_code >= 400:
            return ProviderTransferResult(outcome="UNCERTAIN", failure_reason=resp.text[:300])

        data = resp.json().get("data", {})
        status_str = str(data.get("status", "pending")).lower()
        mapping = {
            "otp": "OTP_REQUIRED",
            "pending": "PENDING",
            "queued": "PENDING",
            "success": "SUCCESS",
            "failed": "FAILED",
            "reversed": "REVERSED",
        }
        return ProviderTransferResult(
            outcome=mapping.get(status_str, "PENDING"),
            transfer_code=data.get("transfer_code"),
            fee_kobo=int(data.get("fee") or 0),
            raw_excerpt={"status": status_str, "transfer_code": data.get("transfer_code")},
        )

    async def initialize_test_charge(
        self,
        *,
        email: str,
        amount_kobo: int,
        reference: str,
        metadata: dict[str, Any],
    ) -> dict[str, Any]:
        async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
            resp = await client.post(
                f"{self.base_url}/transaction/initialize",
                headers=self._headers(),
                json={
                    "email": email,
                    "amount": amount_kobo,
                    "currency": "NGN",
                    "reference": reference,
                    "metadata": metadata,
                },
            )
        resp.raise_for_status()
        data = resp.json().get("data", {})
        return {
            "authorization_url": data.get("authorization_url"),
            "access_code": data.get("access_code"),
            "reference": data.get("reference", reference),
        }
