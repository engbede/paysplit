"""Facia KYC & Biometrics Liveness provider adapter."""

from __future__ import annotations

import uuid
from typing import Any

import httpx

from app.core.config import Settings
from app.providers.bytid import BytidClient
from app.providers.dojah_email import DojahClient

_HTTP_TIMEOUT = httpx.Timeout(18.0)
_PLACEHOLDER_TOKENS = {"", "replace_me", "uvk_test_replace_me"}
_SANDBOX_NG_REGISTRY: dict[str, tuple[str, str]] = {
    "12345678901": ("Emmanuel", "Ngbede"),
    "12345678902": ("Emmanuel", "Ngbede"),
    "22222222222": ("Chinedu", "Okafor"),
    "33333333333": ("Amina", "Bello"),
}


def _is_placeholder(value: str | None) -> bool:
    if value is None:
        return True
    cleaned = value.strip()
    return cleaned in _PLACEHOLDER_TOKENS or cleaned.endswith("replace_me")


class FaciaClient:
    """Facia KycProvider supporting live OAuth transaction APIs and local/demo sandbox fallback."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.client_id = (settings.facia_client_id or "").strip()
        self.client_secret = (settings.facia_client_secret or "").strip()
        self.base_url = (settings.facia_base_url or "https://app.facia.ai/backend/api").rstrip("/")

    def _has_live_credentials(self) -> bool:
        return bool(self.client_id and self.client_secret)

    async def _get_access_token(self) -> str:
        async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
            resp = await client.post(
                f"{self.base_url}/transaction/get-access-token",
                json={
                    "client_id": self.client_id,
                    "client_secret": self.client_secret,
                },
            )
        resp.raise_for_status()
        body = resp.json()
        result = body.get("result") if isinstance(body.get("result"), dict) else body
        token = (
            result.get("token")
            or result.get("access_token")
            or body.get("token")
            or body.get("access_token")
        )
        if not token:
            raise RuntimeError("Facia authentication succeeded without returning an access token.")
        return str(token)

    async def submit_identity(
        self,
        *,
        country_code: str,
        id_type: str,
        id_number: str,
        first_name: str,
        last_name: str,
        international_fields: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        clean_id = id_number.strip()
        verified_first: str | None = None
        verified_last: str | None = None

        if country_code.upper() == "NG":
            has_dojah = not _is_placeholder(self.settings.dojah_app_id) and not _is_placeholder(
                self.settings.dojah_private_key
            )
            has_bytid = not _is_placeholder(self.settings.bytid_api_key)
            if has_dojah:
                reg_res = await DojahClient(self.settings).submit_identity(
                    country_code=country_code,
                    id_type=id_type,
                    id_number=clean_id,
                    first_name=first_name,
                    last_name=last_name,
                    international_fields=international_fields,
                )
                verified_first = reg_res.get("verified_first_name")
                verified_last = reg_res.get("verified_last_name")
            elif has_bytid:
                reg_res = await BytidClient(self.settings).submit_identity(
                    country_code=country_code,
                    id_type=id_type,
                    id_number=clean_id,
                    first_name=first_name,
                    last_name=last_name,
                    international_fields=international_fields,
                )
                verified_first = reg_res.get("verified_first_name")
                verified_last = reg_res.get("verified_last_name")
            elif clean_id in _SANDBOX_NG_REGISTRY:
                verified_first, verified_last = _SANDBOX_NG_REGISTRY[clean_id]
            else:
                raise ValueError(
                    "BVN/NIN record not found in sandbox registry. Use a valid registered test BVN/NIN "
                    "(e.g. 12345678901) or configure live Dojah/Bytid keys."
                )

        if not self._has_live_credentials():
            return {
                "provider_reference": f"facia_sbx_{uuid.uuid4().hex[:16]}",
                "status": "IN_PROGRESS",
                "challenge_code_required": False,
                "liveness_required": True,
                "verified_first_name": verified_first,
                "verified_last_name": verified_last,
            }

        token = await self._get_access_token()
        customer_ref = f"paysplit_{uuid.uuid4().hex[:16]}"
        frontend_origin = self.settings.frontend_origin.rstrip("/")
        async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
            resp = await client.post(
                f"{self.base_url}/transaction/create-transaction",
                headers={
                    "Authorization": f"Bearer {token}",
                    "Content-Type": "application/json",
                },
                json={
                    "redirect_url": f"{frontend_origin}/onboarding/kyc",
                    "callback_url": f"{frontend_origin}/onboarding/kyc",
                    "customer_reference": customer_ref,
                    "reference_id": customer_ref,
                    "country_code": country_code,
                    "id_type": id_type,
                    "first_name": first_name,
                    "last_name": last_name,
                },
            )
        resp.raise_for_status()
        body = resp.json()
        result = body.get("result") if isinstance(body.get("result"), dict) else body
        ref = result.get("reference_id") or result.get("transaction_id") or body.get("reference_id") or customer_ref
        facia_first = result.get("first_name") or result.get("firstName")
        facia_last = result.get("last_name") or result.get("lastName")
        return {
            "provider_reference": str(ref),
            "status": "IN_PROGRESS",
            "challenge_code_required": False,
            "liveness_required": True,
            "verified_first_name": verified_first or (str(facia_first).strip() if facia_first else None),
            "verified_last_name": verified_last or (str(facia_last).strip() if facia_last else None),
        }

    async def verify_challenge_code(self, *, provider_reference: str, code: str) -> dict[str, Any]:
        return {"verified": bool(code and code.strip()), "provider_reference": provider_reference}

    async def verify_liveness(
        self,
        *,
        provider_reference: str,
        session_payload: dict[str, Any],
    ) -> dict[str, Any]:
        if self._has_live_credentials() and not str(provider_reference).startswith("facia_sbx_"):
            token = await self._get_access_token()
            async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
                resp = await client.post(
                    f"{self.base_url}/transaction/transaction-status",
                    headers={
                        "Authorization": f"Bearer {token}",
                        "Content-Type": "application/json",
                    },
                    json={"reference_id": provider_reference},
                )
            resp.raise_for_status()
            body = resp.json()
            result = body.get("result") if isinstance(body.get("result"), dict) else body
            status_val = str(result.get("status") or body.get("status") or "").strip().lower()
            is_live_val = result.get("is_live")
            verified_val = result.get("verified")
            if is_live_val is False or verified_val is False:
                passed = False
            elif is_live_val is True or verified_val is True:
                passed = True
            else:
                passed = status_val in {"verified", "approved", "completed", "success", "passed", "accepted"}
            return {"liveness_passed": passed, "status": "APPROVED" if passed else "ACTION_REQUIRED"}

        session_ref = str(session_payload.get("session_reference") or "").strip()
        liveness_confirmed = bool(session_payload.get("liveness_confirmed"))
        passed = bool(session_ref or liveness_confirmed)
        return {"liveness_passed": passed, "status": "APPROVED" if passed else "ACTION_REQUIRED"}
