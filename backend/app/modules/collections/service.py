"""Collections domain service: month-end clamped salary dates, DVA inflow quarantine, same-tx auto-promotion, and chargebacks."""

from __future__ import annotations

import calendar
import uuid
from datetime import date, datetime, timezone
from typing import Any

from fastapi import status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ApiError
from app.core.security import redact_sensitive_data
from app.core.types import int_to_kobo_str
from app.db.locks import lock_rows_for_update
from app.models.destinations import AllocationRule, Beneficiary, VirtualAccount, Wallet
from app.models.financials import (
    CollectionRefundEvent,
    SalaryFundingAdjustment,
    SalaryPayment,
)
from app.models.identity import User
from app.models.payouts_ops import ReconciliationConflict, WebhookEvent
from app.modules.allocation.service import execute_split_tx1, load_active_sorted_rules
from app.modules.ledger.service import (
    JournalLineSpec,
    ensure_system_wallets_exist,
    load_user_control_wallets,
    post_balanced_journal,
)
from app.modules.notifications.service import queue_user_notification


def compute_clamped_salary_dates(expected_salary_day: int | None, *, today: date | None = None) -> tuple[str | None, str | None]:
    if expected_salary_day is None:
        return None, None
    ref = today or datetime.now(timezone.utc).date()
    last_day_cur = calendar.monthrange(ref.year, ref.month)[1]
    clamped_cur = min(expected_salary_day, last_day_cur)
    candidate = date(ref.year, ref.month, clamped_cur)
    if candidate < ref:
        year = ref.year + (1 if ref.month == 12 else 0)
        month = 1 if ref.month == 12 else ref.month + 1
        last_day_next = calendar.monthrange(year, month)[1]
        candidate = date(year, month, min(expected_salary_day, last_day_next))
    iso = candidate.isoformat()
    return iso, iso


async def ingest_settled_dva_inflow(
    db: AsyncSession,
    *,
    virtual_account: VirtualAccount,
    provider: str,
    provider_reference: str,
    gross_amount_kobo: int,
    provider_fee_kobo: int = 0,
    auto_promote_to_salary: bool = True,
    is_admin_test_payin: bool = False,
    initiated_by_admin_id: uuid.UUID | None = None,
) -> tuple[SalaryPayment, uuid.UUID | None, bool]:
    """Process settled DVA inflow in one ACID transaction using canonical 0..12 lock ordering.

    Posts UNCLASSIFIED_CREDIT_RECEIVED to USER:NON_SALARY_HOLD first, then immediately
    auto-promotes in the same transaction to USER:SALARY_CLEARING (CONFIRMED_SALARY) and
    executes AUTOMATIC split (Tx 1) when auto_promote_to_salary=True (OD-02 ACCEPTED).
    """
    existing = (
        await db.execute(
            select(SalaryPayment).where(
                SalaryPayment.provider == provider,
                SalaryPayment.provider_reference == provider_reference,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        return existing, None, True

    if gross_amount_kobo <= 0 or provider_fee_kobo < 0 or provider_fee_kobo >= gross_amount_kobo:
        raise ApiError(status_code=422, code="VALIDATION_ERROR", message="Invalid collection gross/fee amounts.")
    net_amount_kobo = gross_amount_kobo - provider_fee_kobo

    sys_wallets = await ensure_system_wallets_exist(db)
    user_ctrl = await load_user_control_wallets(db, virtual_account.user_id)
    hold_w = user_ctrl["NON_SALARY_HOLD"]
    clearing_w = user_ctrl["SALARY_CLEARING"]
    transit_w = user_ctrl["PAYOUT_IN_TRANSIT"]
    coll_clr_w = sys_wallets["COLLECTION_CLEARING"]
    fee_wh_w = sys_wallets["PROVIDER_FEE_WITHHELD"]

    # Acquire ALL locks strictly in canonical 0..12 ascending order BEFORE any ledger/split writes
    locked_user = (await lock_rows_for_update(db, User, [virtual_account.user_id]))[0]
    va = (await lock_rows_for_update(db, VirtualAccount, [virtual_account.id]))[0]
    rules = await load_active_sorted_rules(db, locked_user.id, lock=True) if auto_promote_to_salary else []
    b_ids = [r.target_beneficiary_id for r in rules if r.target_beneficiary_id]
    ben_map = {b.id: b for b in await lock_rows_for_update(db, Beneficiary, b_ids)}
    dest_w_ids = [r.target_wallet_id for r in rules if r.target_wallet_id]

    locked_wallets = await lock_rows_for_update(
        db,
        Wallet,
        [coll_clr_w.id, fee_wh_w.id, hold_w.id, clearing_w.id, transit_w.id, *dest_w_ids],
    )
    wallet_map = {w.id: w for w in locked_wallets}

    sal_id = uuid.uuid4()
    inflow_lines: list[JournalLineSpec] = [
        JournalLineSpec(wallet=wallet_map[coll_clr_w.id], direction="DEBIT", amount_kobo=gross_amount_kobo),
        JournalLineSpec(wallet=wallet_map[hold_w.id], direction="CREDIT", amount_kobo=net_amount_kobo),
    ]
    if provider_fee_kobo > 0:
        inflow_lines.append(
            JournalLineSpec(wallet=wallet_map[fee_wh_w.id], direction="CREDIT", amount_kobo=provider_fee_kobo)
        )

    j_inflow = await post_balanced_journal(
        db,
        idempotency_key=f"inflow:{provider}:{provider_reference}",
        event_type="UNCLASSIFIED_CREDIT_RECEIVED",
        reference_type="salary_payment",
        reference_id=sal_id,
        description=f"Collection credit {provider_reference}",
        lines=inflow_lines,
    )

    sal = SalaryPayment(
        id=sal_id,
        user_id=locked_user.id,
        virtual_account_id=va.id,
        provider=provider,
        provider_reference=provider_reference,
        gross_amount_kobo=gross_amount_kobo,
        provider_fee_kobo=provider_fee_kobo,
        net_amount_kobo=net_amount_kobo,
        unallocated_available_kobo=0,
        classification="PENDING_CLASSIFICATION",
        status="HELD_UNCLASSIFIED",
        inflow_journal_id=j_inflow.id,
        is_admin_test_payin=is_admin_test_payin,
        initiated_by_admin_id=initiated_by_admin_id,
    )
    db.add(sal)
    await db.flush()

    split_exec_id: uuid.UUID | None = None
    if auto_promote_to_salary:
        j_cls = await post_balanced_journal(
            db,
            idempotency_key=f"classify_salary:{sal.id}",
            event_type="CREDIT_CLASSIFIED_AS_SALARY",
            reference_type="salary_payment",
            reference_id=sal.id,
            description=f"Auto-promoted DVA salary credit {provider_reference}",
            lines=[
                JournalLineSpec(wallet=wallet_map[hold_w.id], direction="DEBIT", amount_kobo=net_amount_kobo),
                JournalLineSpec(wallet=wallet_map[clearing_w.id], direction="CREDIT", amount_kobo=net_amount_kobo),
            ],
        )
        sal.classification = "CONFIRMED_SALARY"
        sal.status = "CONFIRMED"
        sal.unallocated_available_kobo = net_amount_kobo
        sal.classification_journal_id = j_cls.id
        sal.confirmed_at = datetime.now(timezone.utc)
        await db.flush()

        await queue_user_notification(
            db,
            user=locked_user,
            event_type="SALARY_RECEIVED",
            idempotency_key=f"sal_rx:{sal.id}",
            title="Salary received",
            body=f"Confirmed salary credit of {int_to_kobo_str(net_amount_kobo)} kobo.",
            preference_field="email_salary_received",
        )

        if locked_user.kyc_status == "APPROVED" and rules:
            split_exec, _ = await execute_split_tx1(
                db,
                user=locked_user,
                execution_mode="AUTOMATIC",
                source_type="SALARY_PAYMENT",
                source=sal,
                idempotency_key=f"auto_split:{sal.id}",
                rules=rules,
                clearing_wallet=wallet_map[clearing_w.id],
                transit_wallet=wallet_map[transit_w.id],
                wallet_map=wallet_map,
                beneficiary_map=ben_map,
                payment_provider_name=provider,
            )
            split_exec_id = split_exec.id

    return sal, split_exec_id, False


async def process_collection_chargeback(
    db: AsyncSession,
    *,
    provider: str,
    provider_reference: str,
    refund_kobo: int,
    provider_dispute_reference: str | None = None,
    provider_refund_reference: str | None = None,
    webhook_event_id: uuid.UUID | None = None,
    reason: str = "Chargeback / collection refund received",
    evidence: dict[str, Any] | None = None,
) -> CollectionRefundEvent | None:
    """Process a collection chargeback independently of payouts/executions, opening typed shortfall conflict if needed."""
    sal_lookup = (
        await db.execute(
            select(SalaryPayment).where(
                SalaryPayment.provider == provider,
                SalaryPayment.provider_reference == provider_reference,
            )
        )
    ).scalar_one_or_none()
    if sal_lookup is None:
        return None

    sys_wallets = await ensure_system_wallets_exist(db)
    user_ctrl = await load_user_control_wallets(db, sal_lookup.user_id)
    hold_w = user_ctrl["NON_SALARY_HOLD"]
    clearing_w = user_ctrl["SALARY_CLEARING"]
    coll_clr_w = sys_wallets["COLLECTION_CLEARING"]
    suspense_w = sys_wallets["RECONCILIATION_SUSPENSE"]

    # Canonical lock order: 2. virtual_accounts -> 3. salary_payments -> 12. wallets
    await lock_rows_for_update(db, VirtualAccount, [sal_lookup.virtual_account_id])
    sal = (await lock_rows_for_update(db, SalaryPayment, [sal_lookup.id]))[0]
    await lock_rows_for_update(db, Wallet, [hold_w.id, clearing_w.id, coll_clr_w.id, suspense_w.id])

    prior_recovered = (
        await db.execute(
            select(func.coalesce(func.sum(CollectionRefundEvent.recovered_from_user_kobo), 0)).where(
                CollectionRefundEvent.salary_payment_id == sal.id
            )
        )
    ).scalar_one()

    if sal.classification in ("PENDING_CLASSIFICATION", "NON_SALARY_CREDIT"):
        src_acct_type = "NON_SALARY_HOLD"
        src_wallet = hold_w
        recoverable = min(
            refund_kobo,
            int(hold_w.balance_kobo),
            int(sal.net_amount_kobo) - int(prior_recovered),
        )
        conflict_type = "NON_SALARY_CHARGEBACK_SHORTFALL"
    else:
        src_acct_type = "SALARY_CLEARING"
        src_wallet = clearing_w
        recoverable = min(
            refund_kobo,
            int(sal.unallocated_available_kobo),
            int(clearing_w.balance_kobo),
        )
        conflict_type = "SALARY_CHARGEBACK_SHORTFALL"

    recoverable = max(0, recoverable)
    shortfall = refund_kobo - recoverable

    ref_id = uuid.uuid4()
    lines: list[JournalLineSpec] = [
        JournalLineSpec(wallet=coll_clr_w, direction="CREDIT", amount_kobo=refund_kobo),
    ]
    if recoverable > 0:
        lines.append(JournalLineSpec(wallet=src_wallet, direction="DEBIT", amount_kobo=recoverable))
    if shortfall > 0:
        lines.append(JournalLineSpec(wallet=suspense_w, direction="DEBIT", amount_kobo=shortfall))

    j_ref = await post_balanced_journal(
        db,
        idempotency_key=f"coll_refund:{ref_id}",
        event_type="COLLECTION_REFUND",
        reference_type="collection_refund_event",
        reference_id=ref_id,
        description=reason,
        lines=lines,
    )

    refund_ev = CollectionRefundEvent(
        id=ref_id,
        user_id=sal.user_id,
        salary_payment_id=sal.id,
        provider=provider,
        provider_dispute_reference=provider_dispute_reference,
        provider_refund_reference=provider_refund_reference,
        gross_refund_kobo=refund_kobo,
        recovered_from_user_kobo=recoverable,
        shortfall_suspense_kobo=shortfall,
        source_account_type=src_acct_type,
        journal_id=j_ref.id,
        webhook_event_id=webhook_event_id,
        reason=reason,
    )
    db.add(refund_ev)
    await db.flush()

    if sal.classification == "CONFIRMED_SALARY" and recoverable > 0:
        sal.unallocated_available_kobo -= recoverable
        db.add(
            SalaryFundingAdjustment(
                id=uuid.uuid4(),
                user_id=sal.user_id,
                funding_source_type="SALARY_PAYMENT",
                salary_payment_id=sal.id,
                adjustment_type="CHARGEBACK_OR_REFUND",
                amount_kobo=recoverable,
                journal_id=j_ref.id,
                reason=reason,
            )
        )

    if shortfall > 0:
        db.add(
            ReconciliationConflict(
                id=uuid.uuid4(),
                user_id=sal.user_id,
                conflict_type=conflict_type,
                salary_payment_id=sal.id,
                collection_refund_event_id=refund_ev.id,
                provider_dispute_reference=provider_dispute_reference,
                suspense_journal_id=j_ref.id,
                contradictory_webhook_event_id=webhook_event_id,
                provider_evidence_json=redact_sensitive_data(evidence or {"refund_kobo": refund_kobo}),
                discrepancy_amount_kobo=shortfall,
                status="OPEN",
            )
        )

    return refund_ev
