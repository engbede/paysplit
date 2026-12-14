"""Dojah KYC sandbox and Email (Brevo / Resend) adapters."""

from __future__ import annotations

import uuid
from typing import Any

import httpx

from app.core.config import Settings

_HTTP_TIMEOUT = httpx.Timeout(18.0)


class DojahClient:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.base_url = settings.dojah_base_url.rstrip("/")

    def _headers(self) -> dict[str, str]:
        return {
            "AppId": self.settings.dojah_app_id,
            "Authorization": self.settings.dojah_private_key,
            "Content-Type": "application/json",
        }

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
        # Lightweight international metadata profile (OD-07) completes identity check for liveness progression
        if country_code.upper() != "NG":
            return {
                "provider_reference": f"intl_{uuid.uuid4().hex[:16]}",
                "status": "IN_PROGRESS",
                "challenge_code_required": False,
                "liveness_required": True,
            }

        path = "/api/v1/kyc/bvn" if id_type.upper() == "BVN" else "/api/v1/kyc/nin"
        param_name = "bvn" if id_type.upper() == "BVN" else "nin"
        async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
            resp = await client.get(
                f"{self.base_url}{path}",
                params={param_name: id_number.strip()},
                headers=self._headers(),
            )
        resp.raise_for_status()
        entity = resp.json().get("entity", {})
        verified_first = entity.get("first_name") or entity.get("firstName")
        verified_last = entity.get("last_name") or entity.get("lastName")
        return {
            "provider_reference": str(entity.get("reference") or f"dojah_{uuid.uuid4().hex[:16]}"),
            "status": "IN_PROGRESS",
            "challenge_code_required": False,
            "liveness_required": True,
            "verified_first_name": str(verified_first).strip() if verified_first else None,
            "verified_last_name": str(verified_last).strip() if verified_last else None,
        }

    async def verify_challenge_code(self, *, provider_reference: str, code: str) -> dict[str, Any]:
        return {"verified": bool(code and code.strip()), "provider_reference": provider_reference}

    async def verify_liveness(
        self,
        *,
        provider_reference: str,
        session_payload: dict[str, Any],
    ) -> dict[str, Any]:
        async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
            resp = await client.post(
                f"{self.base_url}/api/v1/ml/liveness/",
                headers=self._headers(),
                json=session_payload,
            )
        resp.raise_for_status()
        entity = resp.json().get("entity", {})
        passed = bool(entity.get("liveness", {}).get("liveness_check", True))
        return {"liveness_passed": passed, "status": "APPROVED" if passed else "ACTION_REQUIRED"}

    async def send_sms_otp(
        self,
        *,
        destination_e164: str,
        otp_code: str | None = None,
        expiry_minutes: int = 10,
    ) -> dict[str, Any]:
        app_id = (self.settings.dojah_app_id or "").strip()
        priv_key = (self.settings.dojah_private_key or "").strip()
        if not app_id or not priv_key or app_id.startswith("replace_") or priv_key.startswith("replace_"):
            return {"provider": "dojah", "dispatched": False, "reason": "missing_credentials"}

        # Dojah expects international digits without leading '+' (e.g., 2348012345678)
        dest_digits = destination_e164.lstrip("+").strip()
        payload: dict[str, Any] = {
            "sender_id": (self.settings.dojah_sender_id or "PaySplit").strip(),
            "destination": dest_digits,
            "channel": "sms",
            "length": 6,
            "expiry": expiry_minutes,
        }
        if otp_code:
            payload["otp"] = otp_code

        async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
            resp = await client.post(
                f"{self.base_url}/api/v1/messaging/otp",
                headers=self._headers(),
                json=payload,
            )
        resp.raise_for_status()
        body = resp.json()
        entity = body.get("entity")
        ref_id = None
        if isinstance(entity, list) and entity:
            ref_id = entity[0].get("reference_id")
        elif isinstance(entity, dict):
            ref_id = entity.get("reference_id")
        return {
            "provider": "dojah",
            "dispatched": True,
            "reference_id": ref_id,
            "raw": body,
        }


class TransactionalEmailClient:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings

    async def send_email(
        self,
        *,
        to_email: str,
        subject: str,
        text_body: str,
        html_body: str | None = None,
    ) -> dict[str, Any]:
        if self.settings.email_provider.lower() == "resend":
            async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
                resp = await client.post(
                    "https://api.resend.com/emails",
                    headers={
                        "Authorization": f"Bearer {self.settings.resend_api_key}",
                        "Content-Type": "application/json",
                    },
                    json={
                        "from": f"{self.settings.email_from_name} <{self.settings.email_from_address}>",
                        "to": [to_email],
                        "subject": subject,
                        "text": text_body,
                    },
                )
            resp.raise_for_status()
            return {"provider": "resend", "accepted": True, "response": resp.json()}

        headers = {
            "api-key": self.settings.brevo_api_key,
            "Content-Type": "application/json",
        }
        if self.settings.brevo_sandbox_drop:
            headers["X-Sib-Sandbox"] = "drop"
        async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
            resp = await client.post(
                "https://api.brevo.com/v3/smtp/email",
                headers=headers,
                json={
                    "sender": {"name": self.settings.email_from_name, "email": self.settings.email_from_address},
                    "to": [{"email": to_email}],
                    "subject": subject,
                    "textContent": text_body,
                    "htmlContent": html_body or f"<p>{text_body}</p>",
                },
            )
        resp.raise_for_status()
        return {"provider": "brevo", "accepted": True}
