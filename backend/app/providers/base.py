"""Provider adapter Protocols (payment, KYC, email) for testability and strict decoupling."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Protocol


@dataclass
class ProviderTransferResult:
    outcome: str  # INITIATED | OTP_REQUIRED | PENDING | SUCCESS | FAILED | UNCERTAIN | REVERSED | PARTIALLY_REVERSED
    transfer_code: str | None = None
    fee_kobo: int = 0
    failure_reason: str | None = None
    reversed_amount_kobo: int = 0
    provider_reversal_reference: str | None = None
    raw_excerpt: dict[str, Any] = field(default_factory=dict)


class PaymentProvider(Protocol):
    async def list_banks(self, country: str = "nigeria") -> list[dict[str, str]]: ...

    async def resolve_account(self, *, bank_code: str, account_number: str) -> dict[str, str]: ...

    async def create_dedicated_virtual_account(
        self,
        *,
        email: str,
        first_name: str,
        last_name: str,
        phone: str | None,
    ) -> dict[str, str]: ...

    async def create_transfer_recipient(
        self,
        *,
        name: str,
        bank_code: str,
        account_number: str,
    ) -> str: ...

    async def initiate_transfer(
        self,
        *,
        amount_kobo: int,
        recipient_code: str,
        reference: str,
        reason: str,
        destination_account_name: str | None = None,
    ) -> ProviderTransferResult: ...

    async def verify_transfer(self, *, reference: str) -> ProviderTransferResult: ...

    async def initialize_test_charge(
        self,
        *,
        email: str,
        amount_kobo: int,
        reference: str,
        metadata: dict[str, Any],
    ) -> dict[str, Any]: ...


class KycProvider(Protocol):
    async def submit_identity(
        self,
        *,
        country_code: str,
        id_type: str,
        id_number: str,
        first_name: str,
        last_name: str,
        international_fields: dict[str, Any] | None = None,
    ) -> dict[str, Any]: ...

    async def verify_challenge_code(self, *, provider_reference: str, code: str) -> dict[str, Any]: ...

    async def verify_liveness(
        self,
        *,
        provider_reference: str,
        session_payload: dict[str, Any],
    ) -> dict[str, Any]: ...


class EmailProvider(Protocol):
    async def send_email(
        self,
        *,
        to_email: str,
        subject: str,
        text_body: str,
        html_body: str | None = None,
    ) -> dict[str, Any]: ...
