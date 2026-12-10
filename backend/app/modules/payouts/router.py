"""Payout detail and authenticated internal worker drain routes."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, Header, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.exceptions import ApiError
from app.core.pagination import iso_utc
from app.core.security import verify_worker_cron_secret
from app.core.types import int_to_kobo_str
from app.db.session import get_app_settings, get_db_session
from app.models.identity import User
from app.models.payouts_ops import PayoutReversalEvent, PayoutTransfer
from app.modules.identity.deps import require_email_verified_user
from app.modules.payouts.worker import drain_outbox_jobs
from app.providers.base import EmailProvider, PaymentProvider
from app.providers.deps import get_email_provider, get_payment_provider

router = APIRouter(tags=["payouts"])


@router.get("/payouts/{payout_id}")
async def get_payout_detail(
    payout_id: uuid.UUID,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    pt = (
        await db.execute(
            select(PayoutTransfer).where(
                PayoutTransfer.id == payout_id,
                PayoutTransfer.user_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if pt is None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Payout transfer not found.")

    revs = (
        await db.execute(
            select(PayoutReversalEvent)
            .where(PayoutReversalEvent.payout_transfer_id == pt.id)
            .order_by(PayoutReversalEvent.created_at.asc())
        )
    ).scalars().all()
    return {
        "id": str(pt.id),
        "split_execution_id": str(pt.split_execution_id),
        "split_execution_item_id": str(pt.split_execution_item_id),
        "beneficiary_id": str(pt.beneficiary_id),
        "amount_kobo": int_to_kobo_str(pt.amount_kobo),
        "total_reversed_kobo": int_to_kobo_str(pt.total_reversed_kobo),
        "fee_kobo": int_to_kobo_str(pt.fee_kobo),
        "status": pt.status,
        "idempotency_reference": pt.idempotency_reference,
        "provider_transfer_code": pt.provider_transfer_code,
        "failure_reason": pt.failure_reason,
        "last_reconciled_at": iso_utc(pt.last_reconciled_at),
        "created_at": iso_utc(pt.created_at),
        "reversal_events": [
            {
                "id": str(r.id),
                "reversal_type": r.reversal_type,
                "amount_kobo": int_to_kobo_str(r.amount_kobo),
                "is_full_reversal": r.is_full_reversal,
                "reason": r.reason,
                "created_at": iso_utc(r.created_at),
            }
            for r in revs
        ],
    }


@router.post("/internal/worker/drain")
async def trigger_worker_drain(
    x_worker_secret: str | None = Header(default=None, alias="X-Worker-Secret"),
    authorization: str | None = Header(default=None),
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
    payment_provider: PaymentProvider = Depends(get_payment_provider),
    email_provider: EmailProvider = Depends(get_email_provider),
) -> dict[str, int]:
    provided = x_worker_secret
    if not provided and authorization and authorization.lower().startswith("bearer "):
        provided = authorization[7:].strip()
    if not verify_worker_cron_secret(provided, settings.worker_cron_secret):
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="INVALID_WORKER_SECRET",
            message="Invalid worker cron authentication secret.",
        )
    return await drain_outbox_jobs(
        db,
        settings=settings,
        payment_provider=payment_provider,
        email_provider=email_provider,
    )
