"""Reconciliation engine: payout settlement, reversals/failures, chargebacks, and step-up conflict resolution."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ApiError
from app.core.security import verify_password
from app.core.types import int_to_kobo_str
from app.db.locks import lock_rows_for_update
from app.models.destinations import Wallet
from app.models.financials import (
    SalaryFundingAdjustment,
    SalaryPayment,
    SplitExecution,
    SplitExecutionFundingSource,
    SplitExecutionItem,
    WalletSalaryReturn,
)
from app.models.identity import IdempotencyRecord, User
from app.models.payouts_ops import (
    PayoutReversalEvent,
    PayoutReversalFundingRestoration,
    PayoutTransfer,
    ReconciliationConflict,
)
from app.modules.allocation.service import compute_split_execution_status
from app.modules.audit.service import record_audit_log
from app.modules.ledger.service import (
    JournalLineSpec,
    ensure_system_wallets_exist,
    load_user_control_wallets,
    post_balanced_journal,
)
from app.modules.notifications.service import queue_user_notification


async def apply_payout_settlement(
    db: AsyncSession,
    *,
    payout_transfer_id: uuid.UUID,
    fee_kobo: int = 0,
    provider_transfer_code: str | None = None,
    webhook_event_id: uuid.UUID | None = None,
    evidence: dict[str, Any] | None = None,
) -> str:
    """Apply authoritative SUCCESS outcome under canonical locks 7 -> 8 -> 10 -> 12."""
    pt_lookup = (await db.execute(select(PayoutTransfer).where(PayoutTransfer.id == payout_transfer_id))).scalar_one_or_none()
    if pt_lookup is None:
        return "IGNORED_NOT_FOUND"

    sys_wallets = await ensure_system_wallets_exist(db)
    user_ctrl = await load_user_control_wallets(db, pt_lookup.user_id)
    transit_w = user_ctrl["PAYOUT_IN_TRANSIT"]
    ext_ctrl_w = sys_wallets["EXTERNAL_SETTLEMENT_CONTROL"]
    fee_exp_w = sys_wallets["PROVIDER_FEE_EXPENSE"]
    suspense_w = sys_wallets["RECONCILIATION_SUSPENSE"]

    # Canonical lock order: 7. split_executions -> 8. split_execution_items -> 10. payout_transfers -> 12. wallets
    await lock_rows_for_update(db, SplitExecution, [pt_lookup.split_execution_id])
    await lock_rows_for_update(db, SplitExecutionItem, [pt_lookup.split_execution_item_id])
    pt = (await lock_rows_for_update(db, PayoutTransfer, [payout_transfer_id]))[0]
    exec_row = (await db.execute(select(SplitExecution).where(SplitExecution.id == pt.split_execution_id))).scalar_one()
    item_row = (await db.execute(select(SplitExecutionItem).where(SplitExecutionItem.id == pt.split_execution_item_id))).scalar_one()

    await lock_rows_for_update(db, Wallet, [transit_w.id, ext_ctrl_w.id, fee_exp_w.id, suspense_w.id])

    if pt.status == "SUCCESS":
        return "ALREADY_SETTLED"

    # Contradictory settlement after prior failure/reversal -> open PAYOUT_CONTRADICTION conflict
    if pt.status in ("FAILED", "REVERSED", "PARTIALLY_REVERSED"):
        existing_conflict = (
            await db.execute(
                select(ReconciliationConflict).where(ReconciliationConflict.payout_transfer_id == pt.id)
            )
        ).scalar_one_or_none()
        if existing_conflict is not None:
            return "CONFLICT_ALREADY_OPEN"

        rev_ev = (
            await db.execute(
                select(PayoutReversalEvent)
                .where(PayoutReversalEvent.payout_transfer_id == pt.id)
                .order_by(PayoutReversalEvent.created_at.desc())
                .limit(1)
            )
        ).scalar_one()
        discrepancy = int(pt.total_reversed_kobo) if int(pt.total_reversed_kobo) > 0 else int(pt.amount_kobo)
        conflict_id = uuid.uuid4()
        j_disc = await post_balanced_journal(
            db,
            idempotency_key=f"recon_disc:{conflict_id}",
            event_type="RECONCILIATION_DISCREPANCY",
            reference_type="reconciliation_conflict",
            reference_id=conflict_id,
            description=f"Contradictory provider settlement for transfer {pt.idempotency_reference}",
            lines=[
                JournalLineSpec(wallet=suspense_w, direction="DEBIT", amount_kobo=discrepancy),
                JournalLineSpec(wallet=ext_ctrl_w, direction="CREDIT", amount_kobo=discrepancy),
            ],
        )
        db.add(
            ReconciliationConflict(
                id=conflict_id,
                user_id=pt.user_id,
                conflict_type="PAYOUT_CONTRADICTION",
                payout_transfer_id=pt.id,
                split_execution_id=pt.split_execution_id,
                restoration_event_id=rev_ev.id,
                suspense_journal_id=j_disc.id,
                contradictory_webhook_event_id=webhook_event_id,
                provider_evidence_json=evidence or {"outcome": "SUCCESS_AFTER_REVERSAL"},
                discrepancy_amount_kobo=discrepancy,
                status="OPEN",
            )
        )
        pt.status = "RECONCILIATION_CONFLICT"
        pt.last_reconciled_at = datetime.now(timezone.utc)
        pt.updated_at = datetime.now(timezone.utc)
        return "CONFLICT_OPENED"

    if pt.status not in ("INITIATED", "OTP_REQUIRED", "PENDING", "UNCERTAIN"):
        return "IGNORED_TERMINAL"

    now = datetime.now(timezone.utc)
    await post_balanced_journal(
        db,
        idempotency_key=f"payout_settle:{pt.id}",
        event_type="PAYOUT_SETTLED",
        reference_type="payout_transfer",
        reference_id=pt.id,
        description=f"Payout transfer {pt.idempotency_reference} settled",
        lines=[
            JournalLineSpec(wallet=transit_w, direction="DEBIT", amount_kobo=int(pt.amount_kobo)),
            JournalLineSpec(wallet=ext_ctrl_w, direction="CREDIT", amount_kobo=int(pt.amount_kobo)),
        ],
    )
    if fee_kobo > 0:
        await post_balanced_journal(
            db,
            idempotency_key=f"payout_fee:{pt.id}",
            event_type="OUTBOUND_PROVIDER_FEE",
            reference_type="payout_transfer",
            reference_id=pt.id,
            description=f"Provider fee for transfer {pt.idempotency_reference}",
            lines=[
                JournalLineSpec(wallet=fee_exp_w, direction="DEBIT", amount_kobo=fee_kobo),
                JournalLineSpec(wallet=ext_ctrl_w, direction="CREDIT", amount_kobo=fee_kobo),
            ],
        )
        pt.fee_kobo = fee_kobo

    if provider_transfer_code:
        pt.provider_transfer_code = provider_transfer_code
    pt.status = "SUCCESS"
    pt.last_reconciled_at = now
    pt.updated_at = now
    item_row.status = "APPLIED"
    item_row.updated_at = now

    all_items = (
        await db.execute(select(SplitExecutionItem).where(SplitExecutionItem.split_execution_id == exec_row.id))
    ).scalars().all()
    statuses = [i.status for i in all_items]
    exec_row.applied_count = sum(1 for s in statuses if s == "APPLIED")
    exec_row.status = compute_split_execution_status(statuses)
    exec_row.updated_at = now

    # Resolve any held idempotency record
    idem = (
        await db.execute(
            select(IdempotencyRecord).where(
                IdempotencyRecord.linked_resource_id == exec_row.id,
                IdempotencyRecord.status == "UNCERTAIN_PENDING_RECONCILIATION",
            )
        )
    ).scalar_one_or_none()
    if idem is not None and not any(s == "PENDING" for s in statuses):
        idem.status = "COMPLETED"

    return "SETTLED"


async def apply_payout_failure_or_reversal(
    db: AsyncSession,
    *,
    payout_transfer_id: uuid.UUID,
    reversal_type: str,  # PRE_SETTLEMENT_FAILURE | POST_SETTLEMENT_REVERSAL | PARTIAL_REVERSAL
    reversal_amount_kobo: int | None = None,
    reason: str = "Transfer failed or reversed at provider",
    provider_reversal_reference: str | None = None,
    webhook_event_id: uuid.UUID | None = None,
) -> str:
    """Restore funding sources and post balanced reversal journal under canonical 0..12 locks."""
    pt_lookup = (await db.execute(select(PayoutTransfer).where(PayoutTransfer.id == payout_transfer_id))).scalar_one_or_none()
    if pt_lookup is None:
        return "IGNORED_NOT_FOUND"

    if provider_reversal_reference:
        dup = (
            await db.execute(
                select(PayoutReversalEvent).where(
                    PayoutReversalEvent.provider_reversal_reference == provider_reversal_reference
                )
            )
        ).scalar_one_or_none()
        if dup is not None:
            return "IGNORED_DUPLICATE_REVERSAL"

    # Unlocked discovery of upstream funding sources and wallets
    sefs_rows = (
        await db.execute(
            select(SplitExecutionFundingSource).where(
                SplitExecutionFundingSource.split_execution_id == pt_lookup.split_execution_id
            )
        )
    ).scalars().all()
    sal_ids = [f.salary_payment_id for f in sefs_rows if f.salary_payment_id is not None]
    ret_ids = [f.wallet_salary_return_id for f in sefs_rows if f.wallet_salary_return_id is not None]

    sys_wallets = await ensure_system_wallets_exist(db)
    user_ctrl = await load_user_control_wallets(db, pt_lookup.user_id)
    clearing_w = user_ctrl["SALARY_CLEARING"]
    transit_w = user_ctrl["PAYOUT_IN_TRANSIT"]
    ext_ctrl_w = sys_wallets["EXTERNAL_SETTLEMENT_CONTROL"]

    # Canonical lock order: 3. salary_payments -> 4. wallet_salary_returns -> 7. split_executions ->
    # 8. split_execution_items -> 9. split_execution_funding_sources -> 10. payout_transfers -> 12. wallets
    sal_map = {s.id: s for s in await lock_rows_for_update(db, SalaryPayment, sal_ids)}
    ret_map = {r.id: r for r in await lock_rows_for_update(db, WalletSalaryReturn, ret_ids)}
    exec_row = (await lock_rows_for_update(db, SplitExecution, [pt_lookup.split_execution_id]))[0]
    item_row = (await lock_rows_for_update(db, SplitExecutionItem, [pt_lookup.split_execution_item_id]))[0]
    locked_sefs = await lock_rows_for_update(db, SplitExecutionFundingSource, [f.id for f in sefs_rows])
    pt = (await lock_rows_for_update(db, PayoutTransfer, [payout_transfer_id]))[0]
    await lock_rows_for_update(db, Wallet, [clearing_w.id, transit_w.id, ext_ctrl_w.id])

    if reversal_type == "PRE_SETTLEMENT_FAILURE":
        if pt.status in ("FAILED", "REVERSED", "RECONCILIATION_CONFLICT"):
            return "ALREADY_FINAL"
        if pt.status == "SUCCESS":
            reversal_type = "POST_SETTLEMENT_REVERSAL"
    elif pt.status in ("FAILED", "REVERSED", "RECONCILIATION_CONFLICT"):
        return "ALREADY_FINAL"

    is_full = reversal_type in ("PRE_SETTLEMENT_FAILURE", "POST_SETTLEMENT_REVERSAL")
    target_rev_amt = int(pt.amount_kobo) if is_full else int(reversal_amount_kobo or 0)
    if target_rev_amt <= 0 or int(pt.total_reversed_kobo) + target_rev_amt > int(pt.amount_kobo):
        raise ApiError(status_code=409, code="STATE_CONFLICT", message="Invalid reversal amount exceeds transfer remaining.")

    # Compute restoration splits across funding sources still having un-restored draws
    needed = target_rev_amt
    restoration_plan: list[tuple[SplitExecutionFundingSource, int]] = []
    for src_fs in locked_sefs:
        avail_to_restore = int(src_fs.amount_drawn_kobo) - int(src_fs.restored_kobo)
        if avail_to_restore <= 0 or needed <= 0:
            continue
        take = min(avail_to_restore, needed)
        restoration_plan.append((src_fs, take))
        needed -= take
    if needed != 0:
        raise ApiError(status_code=409, code="STATE_CONFLICT", message="Insufficient funding source draws to restore reversal.")

    rev_id = uuid.uuid4()
    src_acct = transit_w if reversal_type == "PRE_SETTLEMENT_FAILURE" else ext_ctrl_w
    j_rev = await post_balanced_journal(
        db,
        idempotency_key=f"payout_rev:{rev_id}",
        event_type="PAYOUT_REVERSED",
        reference_type="payout_reversal_event",
        reference_id=rev_id,
        description=f"{reversal_type}: {reason}",
        lines=[
            JournalLineSpec(wallet=src_acct, direction="DEBIT", amount_kobo=target_rev_amt),
            JournalLineSpec(wallet=clearing_w, direction="CREDIT", amount_kobo=target_rev_amt),
        ],
    )

    rev_ev = PayoutReversalEvent(
        id=rev_id,
        user_id=pt.user_id,
        payout_transfer_id=pt.id,
        split_execution_item_id=item_row.id,
        split_execution_id=exec_row.id,
        reversal_type=reversal_type,
        journal_id=j_rev.id,
        webhook_event_id=webhook_event_id,
        provider_reversal_reference=provider_reversal_reference,
        amount_kobo=target_rev_amt,
        is_full_reversal=is_full,
        reason=reason,
    )
    db.add(rev_ev)
    await db.flush()

    for src_fs, restore_amt in restoration_plan:
        db.add(
            PayoutReversalFundingRestoration(
                id=uuid.uuid4(),
                user_id=pt.user_id,
                payout_reversal_event_id=rev_id,
                split_execution_id=exec_row.id,
                split_execution_funding_source_id=src_fs.id,
                funding_source_type=src_fs.funding_source_type,
                salary_payment_id=src_fs.salary_payment_id,
                wallet_salary_return_id=src_fs.wallet_salary_return_id,
                restored_amount_kobo=restore_amt,
            )
        )
        if src_fs.salary_payment_id and src_fs.salary_payment_id in sal_map:
            sal_map[src_fs.salary_payment_id].unallocated_available_kobo += restore_amt
        elif src_fs.wallet_salary_return_id and src_fs.wallet_salary_return_id in ret_map:
            ret_map[src_fs.wallet_salary_return_id].unallocated_available_kobo += restore_amt
    await db.flush()

    now = datetime.now(timezone.utc)
    # Refresh projection value updated by SECURITY DEFINER trigger
    await db.refresh(pt)
    if reversal_type == "PRE_SETTLEMENT_FAILURE":
        pt.status = "FAILED"
        pt.failure_reason = reason
        item_row.status = "FAILED"
        item_row.failure_reason = reason
    elif int(pt.total_reversed_kobo) >= int(pt.amount_kobo):
        pt.status = "REVERSED"
        item_row.status = "REVERSED"
    else:
        pt.status = "PARTIALLY_REVERSED"
        item_row.status = "PARTIALLY_REVERSED"
    pt.last_reconciled_at = now
    pt.updated_at = now
    item_row.updated_at = now

    all_items = (
        await db.execute(select(SplitExecutionItem).where(SplitExecutionItem.split_execution_id == exec_row.id))
    ).scalars().all()
    statuses = [i.status for i in all_items]
    exec_row.applied_count = sum(1 for s in statuses if s == "APPLIED")
    exec_row.failed_count = sum(1 for s in statuses if s == "FAILED")
    exec_row.reversed_count = sum(1 for s in statuses if s in ("PARTIALLY_REVERSED", "REVERSED"))
    exec_row.status = compute_split_execution_status(statuses)
    exec_row.updated_at = now

    user_row = (await db.execute(select(User).where(User.id == pt.user_id))).scalar_one()
    await queue_user_notification(
        db,
        user=user_row,
        event_type="PAYOUT_REVERSED",
        idempotency_key=f"payout_rev_notif:{rev_id}",
        title="Transfer failed or reversed — funds restored",
        body=f"Transfer {pt.idempotency_reference} returned {int_to_kobo_str(target_rev_amt)} kobo to your salary clearing balance.",
        preference_field="email_failed_transfer_alert",
    )
    return pt.status


async def resolve_reconciliation_conflict(
    db: AsyncSession,
    *,
    conflict_id: uuid.UUID,
    admin: User,
    resolution_type: str,  # RESOLVED_PROVIDER_REFUND | RESOLVED_USER_RECOVERY | RESOLVED_PLATFORM_WRITEOFF
    notes: str,
    current_password: str,
    funding_source_type: str | None = None,
    salary_payment_id: uuid.UUID | None = None,
    wallet_salary_return_id: uuid.UUID | None = None,
    ip_address: str | None = None,
) -> ReconciliationConflict:
    """Resolve an OPEN/UNDER_INVESTIGATION conflict under FINANCE_ADMIN + step-up password."""
    if not verify_password(current_password, admin.password_hash):
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="STEP_UP_REQUIRED",
            message="Step-up password verification failed.",
        )

    c_lookup = (await db.execute(select(ReconciliationConflict).where(ReconciliationConflict.id == conflict_id))).scalar_one_or_none()
    if c_lookup is None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Reconciliation conflict not found.")

    sys_wallets = await ensure_system_wallets_exist(db)
    user_ctrl = await load_user_control_wallets(db, c_lookup.user_id)
    clearing_w = user_ctrl["SALARY_CLEARING"]
    suspense_w = sys_wallets["RECONCILIATION_SUSPENSE"]
    prov_rec_w = sys_wallets["PROVIDER_RECEIVABLE"]
    loss_w = sys_wallets["PLATFORM_LOSS_WRITEOFF"]

    # Canonical locks: 1. users -> 3. salary_payments -> 4. wallet_salary_returns -> 10. payout_transfers -> 11. conflicts -> 12. wallets
    await lock_rows_for_update(db, User, [c_lookup.user_id])
    sal_ids = [i for i in (c_lookup.salary_payment_id, salary_payment_id) if i is not None]
    ret_ids = [i for i in (wallet_salary_return_id,) if i is not None]
    sal_map = {s.id: s for s in await lock_rows_for_update(db, SalaryPayment, sal_ids)}
    ret_map = {r.id: r for r in await lock_rows_for_update(db, WalletSalaryReturn, ret_ids)}
    if c_lookup.payout_transfer_id:
        await lock_rows_for_update(db, PayoutTransfer, [c_lookup.payout_transfer_id])
    conflict = (await lock_rows_for_update(db, ReconciliationConflict, [conflict_id]))[0]
    await lock_rows_for_update(db, Wallet, [clearing_w.id, suspense_w.id, prov_rec_w.id, loss_w.id])

    if conflict.status not in ("OPEN", "UNDER_INVESTIGATION"):
        raise ApiError(status_code=409, code="STATE_CONFLICT", message="Conflict is already resolved.")

    amt = int(conflict.discrepancy_amount_kobo)
    if resolution_type == "RESOLVED_PROVIDER_REFUND":
        dr_wallet = prov_rec_w
    elif resolution_type == "RESOLVED_PLATFORM_WRITEOFF":
        dr_wallet = loss_w
    elif resolution_type == "RESOLVED_USER_RECOVERY":
        if conflict.conflict_type == "NON_SALARY_CHARGEBACK_SHORTFALL":
            raise ApiError(
                status_code=409,
                code="STATE_CONFLICT",
                message="Non-salary chargeback shortfall cannot be recovered from SALARY_CLEARING.",
            )
        if int(clearing_w.balance_kobo) < amt:
            raise ApiError(
                status_code=409,
                code="INSUFFICIENT_FUNDS",
                message="USER:SALARY_CLEARING balance is insufficient for conflict recovery.",
            )
        # Validate attributed source (SALARY_PAYMENT vs WALLET_SALARY_RETURN)
        target_sal = sal_map.get(salary_payment_id or conflict.salary_payment_id) if (salary_payment_id or conflict.salary_payment_id) else None
        target_ret = ret_map.get(wallet_salary_return_id) if wallet_salary_return_id else None
        if funding_source_type == "WALLET_SALARY_RETURN" or (target_ret is not None and funding_source_type != "SALARY_PAYMENT"):
            if target_ret is None or int(target_ret.unallocated_available_kobo) < amt:
                raise ApiError(status_code=409, code="INSUFFICIENT_FUNDS", message="Unlinked wallet return balance insufficient.")
            target_ret.unallocated_available_kobo -= amt
            src_type = "WALLET_SALARY_RETURN"
            sal_fk = None
            ret_fk = target_ret.id
        else:
            if target_sal is None or int(target_sal.unallocated_available_kobo) < amt:
                raise ApiError(status_code=409, code="INSUFFICIENT_FUNDS", message="Salary source unallocated balance insufficient.")
            target_sal.unallocated_available_kobo -= amt
            src_type = "SALARY_PAYMENT"
            sal_fk = target_sal.id
            ret_fk = None
        dr_wallet = clearing_w
    else:
        raise ApiError(status_code=422, code="VALIDATION_ERROR", message="Invalid resolution_type.")

    res_j = await post_balanced_journal(
        db,
        idempotency_key=f"conflict_res:{conflict.id}",
        event_type="RECONCILIATION_RESOLVED",
        reference_type="reconciliation_conflict",
        reference_id=conflict.id,
        description=f"Conflict {conflict.id} resolved via {resolution_type}",
        lines=[
            JournalLineSpec(wallet=dr_wallet, direction="DEBIT", amount_kobo=amt),
            JournalLineSpec(wallet=suspense_w, direction="CREDIT", amount_kobo=amt),
        ],
    )

    if resolution_type == "RESOLVED_USER_RECOVERY":
        db.add(
            SalaryFundingAdjustment(
                id=uuid.uuid4(),
                user_id=conflict.user_id,
                funding_source_type=src_type,
                salary_payment_id=sal_fk,
                wallet_salary_return_id=ret_fk,
                adjustment_type="CONFLICT_USER_RECOVERY",
                amount_kobo=amt,
                journal_id=res_j.id,
                reconciliation_conflict_id=conflict.id,
                reason=notes,
            )
        )

    now = datetime.now(timezone.utc)
    conflict.status = resolution_type
    conflict.resolution_journal_id = res_j.id
    conflict.resolution_notes = notes
    conflict.resolved_by_admin_id = admin.id
    conflict.resolved_at = now

    await record_audit_log(
        db,
        actor_user_id=admin.id,
        actor_type="ADMIN",
        action="RECONCILIATION_CONFLICT_RESOLVED",
        resource_type="reconciliation_conflict",
        resource_id=conflict.id,
        ip_address=ip_address,
        details={"resolution_type": resolution_type, "amount_kobo": str(amt)},
    )
    await db.commit()
    return conflict
