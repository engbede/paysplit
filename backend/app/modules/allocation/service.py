"""Deterministic Allocation Engine (Tx 1 synchronous reservation + automatic/manual splits)."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Any

from fastapi import status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ApiError
from app.core.pagination import iso_utc
from app.core.types import calculate_bps_kobo, int_to_kobo_str
from app.db.locks import lock_rows_for_update
from app.models.destinations import AllocationRule, Beneficiary, Wallet
from app.models.financials import (
    SalaryPayment,
    SplitExecution,
    SplitExecutionFundingSource,
    SplitExecutionItem,
    WalletSalaryReturn,
)
from app.models.identity import User
from app.models.payouts_ops import PayoutTransfer
from app.modules.ledger.service import JournalLineSpec, post_balanced_journal
from app.modules.notifications.service import enqueue_outbox_job, queue_user_notification


def compute_split_execution_status(item_statuses: list[str]) -> str:
    """Compute aggregate split_executions.status independently of external payout settlement."""
    if any(s == "PENDING" for s in item_statuses):
        return "PENDING"
    if not item_statuses:
        return "SUCCESSFUL"
    if all(s == "APPLIED" for s in item_statuses):
        return "SUCCESSFUL"
    if any(s in ("APPLIED", "PARTIALLY_REVERSED") for s in item_statuses) and any(
        s in ("SKIPPED_INSUFFICIENT_FUNDS", "FAILED", "PARTIALLY_REVERSED", "REVERSED") for s in item_statuses
    ):
        return "PARTIALLY_COMPLETED"
    return "FAILED"


@dataclass
class PlannedItem:
    rule: AllocationRule
    computed_amount_kobo: int
    status: str  # APPLIED | PENDING | SKIPPED_INSUFFICIENT_FUNDS
    skip_reason: str | None
    dest_wallet: Wallet | None
    dest_beneficiary: Beneficiary | None


async def load_active_sorted_rules(db: AsyncSession, user_id: uuid.UUID, *, lock: bool = False) -> list[AllocationRule]:
    stmt = (
        select(AllocationRule)
        .where(
            AllocationRule.user_id == user_id,
            AllocationRule.status == "ACTIVE",
            AllocationRule.deleted_at.is_(None),
        )
        .order_by(
            AllocationRule.priority.asc(),
            AllocationRule.created_at.asc(),
            AllocationRule.id.asc(),
        )
    )
    if lock:
        # Lock rank #5 by id ASC cleanly first, then keep deterministic priority order in memory
        ids = list((await db.execute(stmt.with_only_columns(AllocationRule.id))).scalars().all())
        if not ids:
            return []
        locked = await lock_rows_for_update(db, AllocationRule, ids)
        locked.sort(key=lambda r: (r.priority, r.created_at, r.id))
        return locked
    return list((await db.execute(stmt)).scalars().all())


async def resolve_manual_source(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    salary_payment_id: uuid.UUID | None,
    wallet_salary_return_id: uuid.UUID | None,
) -> tuple[str, SalaryPayment | WalletSalaryReturn]:
    """Approved OD-03 Option A: single source target, defaulting to oldest unallocated CONFIRMED_SALARY."""
    if salary_payment_id is not None and wallet_salary_return_id is not None:
        raise ApiError(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            code="VALIDATION_ERROR",
            message="Provide at most one of salary_payment_id or wallet_salary_return_id.",
        )

    if wallet_salary_return_id is not None:
        ret = (
            await db.execute(
                select(WalletSalaryReturn).where(
                    WalletSalaryReturn.id == wallet_salary_return_id,
                    WalletSalaryReturn.user_id == user_id,
                )
            )
        ).scalar_one_or_none()
        if ret is None:
            raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Wallet salary return not found.")
        if ret.unallocated_available_kobo <= 0:
            raise ApiError(status_code=409, code="INSUFFICIENT_FUNDS", message="Selected return pool has zero available funds.")
        return "WALLET_SALARY_RETURN", ret

    if salary_payment_id is not None:
        sal = (
            await db.execute(
                select(SalaryPayment).where(
                    SalaryPayment.id == salary_payment_id,
                    SalaryPayment.user_id == user_id,
                )
            )
        ).scalar_one_or_none()
        if sal is None:
            raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Salary payment not found.")
        if sal.classification != "CONFIRMED_SALARY" or sal.status != "CONFIRMED":
            raise ApiError(status_code=409, code="STATE_CONFLICT", message="Selected credit is not a confirmed salary.")
        if sal.unallocated_available_kobo <= 0:
            raise ApiError(status_code=409, code="INSUFFICIENT_FUNDS", message="Selected salary payment has no unallocated balance.")
        return "SALARY_PAYMENT", sal

    oldest_sal = (
        await db.execute(
            select(SalaryPayment)
            .where(
                SalaryPayment.user_id == user_id,
                SalaryPayment.classification == "CONFIRMED_SALARY",
                SalaryPayment.status == "CONFIRMED",
                SalaryPayment.unallocated_available_kobo > 0,
            )
            .order_by(SalaryPayment.created_at.asc(), SalaryPayment.id.asc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if oldest_sal is not None:
        return "SALARY_PAYMENT", oldest_sal

    oldest_ret = (
        await db.execute(
            select(WalletSalaryReturn)
            .where(
                WalletSalaryReturn.user_id == user_id,
                WalletSalaryReturn.unallocated_available_kobo > 0,
            )
            .order_by(WalletSalaryReturn.created_at.asc(), WalletSalaryReturn.id.asc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if oldest_ret is not None:
        return "WALLET_SALARY_RETURN", oldest_ret

    raise ApiError(status_code=409, code="INSUFFICIENT_FUNDS", message="No unallocated confirmed salary or return funds available.")


def evaluate_rules_plan(
    *,
    rules: list[AllocationRule],
    available_kobo: int,
    base_principal_kobo: int,
    wallet_map: dict[uuid.UUID, Wallet],
    beneficiary_map: dict[uuid.UUID, Beneficiary],
) -> tuple[list[PlannedItem], int, int]:
    """Deterministic greedy pass: percentage base = base_principal_kobo (Option A); no partial rule allocation."""
    remaining = available_kobo
    total_allocated = 0
    planned: list[PlannedItem] = []

    for rule in rules:
        if rule.allocation_type == "FIXED_AMOUNT":
            desired = int(rule.fixed_amount_kobo or 0)
        else:
            desired = calculate_bps_kobo(base_principal_kobo, int(rule.percentage_bps or 0))

        dest_wallet = wallet_map.get(rule.target_wallet_id) if rule.target_wallet_id else None
        dest_ben = beneficiary_map.get(rule.target_beneficiary_id) if rule.target_beneficiary_id else None

        if desired <= 0 or desired > remaining:
            planned.append(
                PlannedItem(
                    rule=rule,
                    computed_amount_kobo=desired,
                    status="SKIPPED_INSUFFICIENT_FUNDS",
                    skip_reason="INSUFFICIENT_AVAILABLE_SALARY",
                    dest_wallet=dest_wallet,
                    dest_beneficiary=dest_beneficiary_or_none(dest_ben),
                )
            )
            continue

        remaining -= desired
        total_allocated += desired
        planned.append(
            PlannedItem(
                rule=rule,
                computed_amount_kobo=desired,
                status="APPLIED" if rule.target_type == "WALLET" else "PENDING",
                skip_reason=None,
                dest_wallet=dest_wallet,
                dest_beneficiary=dest_ben,
            )
        )

    return planned, total_allocated, remaining


def dest_beneficiary_or_none(b: Beneficiary | None) -> Beneficiary | None:
    return b


async def execute_split_tx1(
    db: AsyncSession,
    *,
    user: User,
    execution_mode: str,
    source_type: str,
    source: SalaryPayment | WalletSalaryReturn,
    idempotency_key: str,
    rules: list[AllocationRule],
    clearing_wallet: Wallet,
    transit_wallet: Wallet,
    wallet_map: dict[uuid.UUID, Wallet],
    beneficiary_map: dict[uuid.UUID, Beneficiary],
    payment_provider_name: str = "paystack",
) -> tuple[SplitExecution, list[uuid.UUID]]:
    """Execute synchronous Tx 1 split allocation under already-acquired canonical 0..12 locks."""
    if user.kyc_status != "APPROVED":
        raise ApiError(status_code=403, code="KYC_NOT_APPROVED", message="KYC approval required for split execution.")

    available_before = int(source.unallocated_available_kobo)
    if available_before <= 0:
        raise ApiError(status_code=409, code="INSUFFICIENT_FUNDS", message="Source has no unallocated funds.")
    if int(clearing_wallet.balance_kobo) < available_before:
        raise ApiError(status_code=409, code="STATE_CONFLICT", message="Clearing wallet balance disagrees with source pool.")

    principal_kobo = (
        int(source.net_amount_kobo) if isinstance(source, SalaryPayment) else int(source.amount_kobo)
    )
    planned, total_allocated, remainder = evaluate_rules_plan(
        rules=rules,
        available_kobo=available_before,
        base_principal_kobo=principal_kobo,
        wallet_map=wallet_map,
        beneficiary_map=beneficiary_map,
    )

    exec_id = uuid.uuid4()
    item_statuses = [p.status for p in planned]
    applied_count = sum(1 for p in planned if p.status == "APPLIED")
    skipped_count = sum(1 for p in planned if p.status == "SKIPPED_INSUFFICIENT_FUNDS")

    split_exec = SplitExecution(
        id=exec_id,
        user_id=user.id,
        salary_payment_id=source.id if isinstance(source, SalaryPayment) else None,
        execution_mode=execution_mode,
        idempotency_key=idempotency_key,
        total_available_before_kobo=available_before,
        total_allocated_kobo=total_allocated,
        unallocated_remainder_kobo=remainder,
        applied_count=applied_count,
        skipped_count=skipped_count,
        failed_count=0,
        reversed_count=0,
        status=compute_split_execution_status(item_statuses),
    )
    db.add(split_exec)
    await db.flush()

    if total_allocated > 0:
        db.add(
            SplitExecutionFundingSource(
                id=uuid.uuid4(),
                user_id=user.id,
                split_execution_id=exec_id,
                funding_source_type=source_type,
                salary_payment_id=source.id if source_type == "SALARY_PAYMENT" else None,
                wallet_salary_return_id=source.id if source_type == "WALLET_SALARY_RETURN" else None,
                amount_drawn_kobo=total_allocated,
                restored_kobo=0,
                source_principal_kobo_snapshot=principal_kobo,
            )
        )
        source.unallocated_available_kobo = remainder
        await db.flush()

    payout_outbox_job_ids: list[uuid.UUID] = []

    for p in planned:
        item_id = uuid.uuid4()
        dest_name = p.dest_wallet.name if p.dest_wallet else (p.dest_beneficiary.name if p.dest_beneficiary else "Unknown")
        dest_cat = p.dest_wallet.category if p.dest_wallet else (p.dest_beneficiary.category if p.dest_beneficiary else None)
        sei = SplitExecutionItem(
            id=item_id,
            user_id=user.id,
            split_execution_id=exec_id,
            allocation_rule_id=p.rule.id,
            rule_name_snapshot=p.rule.name,
            target_type_snapshot=p.rule.target_type,
            target_wallet_id_snapshot=p.rule.target_wallet_id,
            target_beneficiary_id_snapshot=p.rule.target_beneficiary_id,
            destination_name_snapshot=dest_name,
            destination_category_snapshot=dest_cat,
            destination_bank_name_snapshot=p.dest_beneficiary.bank_name if p.dest_beneficiary else None,
            destination_account_masked_snapshot=p.dest_beneficiary.account_number_masked if p.dest_beneficiary else None,
            rule_priority_snapshot=p.rule.priority,
            allocation_type_snapshot=p.rule.allocation_type,
            fixed_amount_kobo_snapshot=p.rule.fixed_amount_kobo,
            percentage_bps_snapshot=p.rule.percentage_bps,
            computed_amount_kobo=p.computed_amount_kobo,
            status=p.status,
            skip_reason=p.skip_reason,
        )
        db.add(sei)
        await db.flush()

        if p.status == "APPLIED" and p.dest_wallet is not None:
            await post_balanced_journal(
                db,
                idempotency_key=f"alloc_wallet:{item_id}",
                event_type="WALLET_ALLOCATION",
                reference_type="split_execution_item",
                reference_id=item_id,
                description=f"Allocated to savings wallet {p.dest_wallet.name}",
                lines=[
                    JournalLineSpec(wallet=clearing_wallet, direction="DEBIT", amount_kobo=p.computed_amount_kobo),
                    JournalLineSpec(wallet=p.dest_wallet, direction="CREDIT", amount_kobo=p.computed_amount_kobo),
                ],
            )
        elif p.status == "PENDING" and p.dest_beneficiary is not None:
            payout_id = uuid.uuid4()
            payout_ref = f"ps_pay_{payout_id.hex}"
            await post_balanced_journal(
                db,
                idempotency_key=f"payout_reserve:{payout_id}",
                event_type="PAYOUT_RESERVED",
                reference_type="payout_transfer",
                reference_id=payout_id,
                description=f"Reserved payout to {p.dest_beneficiary.name}",
                lines=[
                    JournalLineSpec(wallet=clearing_wallet, direction="DEBIT", amount_kobo=p.computed_amount_kobo),
                    JournalLineSpec(wallet=transit_wallet, direction="CREDIT", amount_kobo=p.computed_amount_kobo),
                ],
            )
            db.add(
                PayoutTransfer(
                    id=payout_id,
                    user_id=user.id,
                    split_execution_id=exec_id,
                    split_execution_item_id=item_id,
                    beneficiary_id=p.dest_beneficiary.id,
                    amount_kobo=p.computed_amount_kobo,
                    total_reversed_kobo=0,
                    fee_kobo=0,
                    idempotency_reference=payout_ref,
                    provider=payment_provider_name,
                    status="INITIATED",
                )
            )
            await db.flush()
            job = await enqueue_outbox_job(
                db,
                job_type="PAYOUT_DISPATCH",
                aggregate_type="payout_transfer",
                aggregate_id=payout_id,
                external_idempotency_key=payout_ref,
                payload={
                    "payout_transfer_id": str(payout_id),
                    "user_id": str(user.id),
                    "beneficiary_id": str(p.dest_beneficiary.id),
                    "amount_kobo": p.computed_amount_kobo,
                    "reference": payout_ref,
                    "reason": p.dest_beneficiary.default_narration or f"PaySplit: {p.rule.name}",
                },
            )
            payout_outbox_job_ids.append(job.id)

    await queue_user_notification(
        db,
        user=user,
        event_type="SPLIT_EXECUTED",
        idempotency_key=f"split_notif:{exec_id}",
        title="Split execution processed",
        body=f"Allocated {int_to_kobo_str(total_allocated)} kobo ({split_exec.status}).",
        preference_field="email_disbursement_receipt",
    )
    await db.flush()
    return split_exec, payout_outbox_job_ids


def serialize_split_execution(exec_row: SplitExecution) -> dict[str, Any]:
    return {
        "id": str(exec_row.id),
        "salary_payment_id": str(exec_row.salary_payment_id) if exec_row.salary_payment_id else None,
        "execution_mode": exec_row.execution_mode,
        "total_available_before_kobo": int_to_kobo_str(exec_row.total_available_before_kobo),
        "total_allocated_kobo": int_to_kobo_str(exec_row.total_allocated_kobo),
        "unallocated_remainder_kobo": int_to_kobo_str(exec_row.unallocated_remainder_kobo),
        "applied_count": exec_row.applied_count,
        "skipped_count": exec_row.skipped_count,
        "failed_count": exec_row.failed_count,
        "reversed_count": exec_row.reversed_count,
        "status": exec_row.status,
        "executed_at": iso_utc(exec_row.executed_at),
    }
