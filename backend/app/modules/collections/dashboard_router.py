"""Dashboard summary route (/api/v1/dashboard/summary) with zero double-counting."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.pagination import iso_utc
from app.core.types import int_to_kobo_str
from app.db.session import get_db_session
from app.models.destinations import AllocationRule, Beneficiary, VirtualAccount, Wallet
from app.models.financials import LedgerEntry, LedgerJournal, SalaryPayment, SplitExecution, WalletSalaryReturn
from app.models.identity import User
from app.modules.allocation.service import serialize_split_execution
from app.modules.collections.service import compute_clamped_salary_dates
from app.modules.identity.deps import require_email_verified_user

router = APIRouter(prefix="/dashboard", tags=["dashboard"])


@router.get("/summary")
async def get_dashboard_summary(
    period_start: datetime | None = Query(None),
    period_end: datetime | None = Query(None),
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    va = (
        await db.execute(select(VirtualAccount).where(VirtualAccount.user_id == current_user.id))
    ).scalar_one_or_none()
    clearing = (
        await db.execute(
            select(Wallet).where(
                Wallet.user_id == current_user.id,
                Wallet.wallet_type == "SALARY_CLEARING",
                Wallet.deleted_at.is_(None),
            )
        )
    ).scalar_one_or_none()
    goal_wallets = (
        await db.execute(
            select(Wallet)
            .where(
                Wallet.user_id == current_user.id,
                Wallet.wallet_type == "USER_SAVINGS",
                Wallet.deleted_at.is_(None),
            )
            .order_by(Wallet.created_at.asc())
        )
    ).scalars().all()

    sal_q = select(func.coalesce(func.sum(SalaryPayment.net_amount_kobo), 0)).where(
        SalaryPayment.user_id == current_user.id,
        SalaryPayment.classification == "CONFIRMED_SALARY",
    )
    if period_start:
        sal_q = sal_q.where(SalaryPayment.created_at >= period_start)
    if period_end:
        sal_q = sal_q.where(SalaryPayment.created_at <= period_end)
    salary_received = int((await db.execute(sal_q)).scalar_one())

    alloc_q = select(func.coalesce(func.sum(SplitExecution.total_allocated_kobo), 0)).where(
        SplitExecution.user_id == current_user.id
    )
    if period_start:
        alloc_q = alloc_q.where(SplitExecution.executed_at >= period_start)
    if period_end:
        alloc_q = alloc_q.where(SplitExecution.executed_at <= period_end)
    total_allocated = int((await db.execute(alloc_q)).scalar_one())

    unalloc_sal = int(
        (
            await db.execute(
                select(func.coalesce(func.sum(SalaryPayment.unallocated_available_kobo), 0)).where(
                    SalaryPayment.user_id == current_user.id,
                    SalaryPayment.classification == "CONFIRMED_SALARY",
                )
            )
        ).scalar_one()
    )
    unalloc_ret = int(
        (
            await db.execute(
                select(func.coalesce(func.sum(WalletSalaryReturn.unallocated_available_kobo), 0)).where(
                    WalletSalaryReturn.user_id == current_user.id
                )
            )
        ).scalar_one()
    )

    recent_splits = (
        await db.execute(
            select(SplitExecution)
            .where(SplitExecution.user_id == current_user.id)
            .order_by(SplitExecution.executed_at.desc())
            .limit(5)
        )
    ).scalars().all()
    recent_tx = (
        await db.execute(
            select(LedgerEntry, LedgerJournal)
            .join(LedgerJournal, LedgerEntry.journal_id == LedgerJournal.id)
            .where(LedgerEntry.user_id == current_user.id)
            .order_by(LedgerEntry.created_at.desc())
            .limit(5)
        )
    ).all()

    ben_count = int(
        (
            await db.execute(
                select(func.count()).where(Beneficiary.user_id == current_user.id, Beneficiary.deleted_at.is_(None))
            )
        ).scalar_one()
    )
    rule_count = int(
        (
            await db.execute(
                select(func.count()).where(
                    AllocationRule.user_id == current_user.id,
                    AllocationRule.deleted_at.is_(None),
                    AllocationRule.status != "ARCHIVED",
                )
            )
        ).scalar_one()
    )

    next_sal_date, next_split_date = compute_clamped_salary_dates(current_user.expected_salary_day)
    salary_status_label = "RECEIVED" if salary_received > 0 else ("AWAITED" if next_sal_date else "NONE_YET")

    return {
        "virtual_account": (
            {
                "id": str(va.id),
                "account_number": va.account_number,
                "bank_name": va.bank_name,
                "status": va.status,
            }
            if va
            else None
        ),
        "salary_clearing_balance_kobo": int_to_kobo_str(int(clearing.balance_kobo) if clearing else 0),
        "salary_received_kobo": int_to_kobo_str(salary_received),
        "total_allocated_kobo": int_to_kobo_str(total_allocated),
        "total_goal_wallets_balance_kobo": int_to_kobo_str(sum(int(w.balance_kobo) for w in goal_wallets)),
        "remaining_salary_kobo": int_to_kobo_str(unalloc_sal + unalloc_ret),
        "next_expected_salary_date": next_sal_date,
        "next_expected_split_date": next_split_date,
        "salary_status_label": salary_status_label,
        "has_eligible_unallocated_funds": (unalloc_sal + unalloc_ret) > 0,
        "wallets": [
            {
                "id": str(w.id),
                "name": w.name,
                "balance_kobo": int_to_kobo_str(int(w.balance_kobo)),
            }
            for w in goal_wallets
        ],
        "recent_splits": [serialize_split_execution(s) for s in recent_splits],
        "recent_transactions": [
            {
                "id": str(e.id),
                "event_type": j.event_type,
                "direction": e.direction,
                "amount_kobo": int_to_kobo_str(e.amount_kobo),
                "created_at": iso_utc(e.created_at),
            }
            for e, j in recent_tx
        ],
        "onboarding_prompts": {
            "needs_kyc": current_user.kyc_status != "APPROVED",
            "needs_virtual_account": current_user.kyc_status == "APPROVED" and va is None,
            "needs_wallet": len(goal_wallets) == 0,
            "needs_beneficiary": ben_count == 0,
            "needs_rule": rule_count == 0,
        },
    }
