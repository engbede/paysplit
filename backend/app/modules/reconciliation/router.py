"""Reconciliation API routes (/api/v1/reconciliation/*)."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.pagination import iso_utc, paginated_payload
from app.core.types import int_to_kobo_str
from app.db.session import get_db_session
from app.models.identity import User
from app.models.payouts_ops import PayoutTransfer, ReconciliationConflict
from app.modules.identity.deps import require_admin
from app.modules.reconciliation.service import (
    apply_payout_failure_or_reversal,
    apply_payout_settlement,
    resolve_reconciliation_conflict,
)
from app.providers.base import PaymentProvider
from app.providers.deps import get_payment_provider

router = APIRouter(prefix="/reconciliation", tags=["reconciliation"])


class ResolveConflictReq(BaseModel):
    resolution_type: str = Field(
        pattern=r"^(RESOLVED_PROVIDER_REFUND|RESOLVED_USER_RECOVERY|RESOLVED_PLATFORM_WRITEOFF)$"
    )
    notes: str = Field(min_length=3, max_length=1000)
    current_password: str = Field(min_length=1, max_length=128)
    funding_source_type: str | None = Field(default=None, pattern=r"^(SALARY_PAYMENT|WALLET_SALARY_RETURN)$")
    salary_payment_id: uuid.UUID | None = None
    wallet_salary_return_id: uuid.UUID | None = None


@router.post("/run")
async def run_reconciliation(
    _admin: User = Depends(require_admin("FINANCE_ADMIN")),
    db: AsyncSession = Depends(get_db_session),
    payment_provider: PaymentProvider = Depends(get_payment_provider),
) -> dict[str, int]:
    targets = (
        await db.execute(
            select(PayoutTransfer).where(PayoutTransfer.status.in_(("INITIATED", "OTP_REQUIRED", "PENDING", "UNCERTAIN")))
        )
    ).scalars().all()
    checked = 0
    settled = 0
    reversed_cnt = 0
    conflicts_opened = 0

    for pt in targets:
        checked += 1
        res = await payment_provider.verify_transfer(reference=pt.idempotency_reference)
        if res.outcome == "SUCCESS":
            outcome = await apply_payout_settlement(
                db,
                payout_transfer_id=pt.id,
                fee_kobo=res.fee_kobo,
                provider_transfer_code=res.transfer_code,
                evidence=res.raw_excerpt,
            )
            await db.commit()
            if outcome == "SETTLED":
                settled += 1
            elif outcome == "CONFLICT_OPENED":
                conflicts_opened += 1
        elif res.outcome == "FAILED":
            await apply_payout_failure_or_reversal(
                db,
                payout_transfer_id=pt.id,
                reversal_type="PRE_SETTLEMENT_FAILURE",
                reason=res.failure_reason or "Reconciliation verify failed",
            )
            await db.commit()
            reversed_cnt += 1
        elif res.outcome == "REVERSED":
            await apply_payout_failure_or_reversal(
                db,
                payout_transfer_id=pt.id,
                reversal_type="POST_SETTLEMENT_REVERSAL",
                reason=res.failure_reason or "Reconciliation verify reversed",
            )
            await db.commit()
            reversed_cnt += 1

    return {
        "checked": checked,
        "settled": settled,
        "reversed": reversed_cnt,
        "conflicts_opened": conflicts_opened,
    }


@router.get("/conflicts")
async def list_conflicts(
    status_filter: str | None = Query(None, alias="status"),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    _admin: User = Depends(require_admin("STANDARD_ADMIN")),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    base_q = select(ReconciliationConflict)
    if status_filter:
        base_q = base_q.where(ReconciliationConflict.status == status_filter)
    total = int((await db.execute(select(func.count()).select_from(base_q.subquery()))).scalar_one())
    rows = (
        await db.execute(
            base_q.order_by(ReconciliationConflict.detected_at.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    ).scalars().all()
    items = [
        {
            "id": str(c.id),
            "user_id": str(c.user_id),
            "conflict_type": c.conflict_type,
            "payout_transfer_id": str(c.payout_transfer_id) if c.payout_transfer_id else None,
            "salary_payment_id": str(c.salary_payment_id) if c.salary_payment_id else None,
            "collection_refund_event_id": str(c.collection_refund_event_id) if c.collection_refund_event_id else None,
            "discrepancy_amount_kobo": int_to_kobo_str(c.discrepancy_amount_kobo),
            "status": c.status,
            "resolution_notes": c.resolution_notes,
            "detected_at": iso_utc(c.detected_at),
            "resolved_at": iso_utc(c.resolved_at),
        }
        for c in rows
    ]
    return paginated_payload(items=items, page=page, page_size=page_size, total_items=total)


@router.post("/conflicts/{conflict_id}/resolve")
async def resolve_conflict_endpoint(
    conflict_id: uuid.UUID,
    body: ResolveConflictReq,
    request: Request,
    admin: User = Depends(require_admin("FINANCE_ADMIN")),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    conflict = await resolve_reconciliation_conflict(
        db,
        conflict_id=conflict_id,
        admin=admin,
        resolution_type=body.resolution_type,
        notes=body.notes,
        current_password=body.current_password,
        funding_source_type=body.funding_source_type,
        salary_payment_id=body.salary_payment_id,
        wallet_salary_return_id=body.wallet_salary_return_id,
        ip_address=request.client.host if request.client else None,
    )
    return {
        "conflict_id": str(conflict.id),
        "conflict_status": conflict.status,
        "resolution_journal_id": str(conflict.resolution_journal_id) if conflict.resolution_journal_id else None,
    }
