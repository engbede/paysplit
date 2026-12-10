"""Allocation routes (/api/v1/allocations/*): Run Now preview, idempotent confirm + immediate async drain, history."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, Header, Query, Request, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.exceptions import ApiError
from app.core.idempotency import (
    begin_idempotent_operation,
    complete_idempotent_operation,
    mark_idempotency_failed_before_dispatch,
)
from app.core.pagination import iso_utc, paginated_payload
from app.core.rate_limit import enforce_rate_limit
from app.core.types import int_to_kobo_str
from app.db.locks import lock_rows_for_update
from app.db.session import get_app_settings, get_db_session, get_session_factory
from app.models.destinations import AllocationRule, Beneficiary, Wallet
from app.models.financials import (
    SalaryPayment,
    SplitExecution,
    SplitExecutionFundingSource,
    SplitExecutionItem,
    WalletSalaryReturn,
)
from app.models.identity import User
from app.models.payouts_ops import PayoutReversalEvent, PayoutTransfer
from app.modules.allocation.service import (
    evaluate_rules_plan,
    execute_split_tx1,
    load_active_sorted_rules,
    resolve_manual_source,
    serialize_split_execution,
)
from app.modules.audit.service import record_audit_log
from app.modules.identity.deps import require_eligible_user, require_email_verified_user
from app.modules.ledger.service import load_user_control_wallets
from app.modules.payouts.worker import drain_outbox_jobs
from app.providers.base import EmailProvider, PaymentProvider
from app.providers.deps import get_email_provider, get_payment_provider

router = APIRouter(prefix="/allocations", tags=["allocation"])


class RunNowReq(BaseModel):
    salary_payment_id: uuid.UUID | None = None
    wallet_salary_return_id: uuid.UUID | None = None


async def _background_drain_task(
    *,
    session_factory: Any,
    settings: Settings,
    payment_provider: PaymentProvider,
    email_provider: EmailProvider,
) -> None:
    async with session_factory() as drain_db:
        await drain_outbox_jobs(
            drain_db,
            settings=settings,
            payment_provider=payment_provider,
            email_provider=email_provider,
        )


@router.post("/run-now/preview")
async def preview_run_now(
    body: RunNowReq,
    current_user: User = Depends(require_eligible_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    src_type, src = await resolve_manual_source(
        db,
        user_id=current_user.id,
        salary_payment_id=body.salary_payment_id,
        wallet_salary_return_id=body.wallet_salary_return_id,
    )
    rules = await load_active_sorted_rules(db, current_user.id, lock=False)
    w_ids = [r.target_wallet_id for r in rules if r.target_wallet_id]
    b_ids = [r.target_beneficiary_id for r in rules if r.target_beneficiary_id]
    wallet_map = (
        {w.id: w for w in (await db.execute(select(Wallet).where(Wallet.id.in_(w_ids)))).scalars().all()}
        if w_ids
        else {}
    )
    ben_map = (
        {b.id: b for b in (await db.execute(select(Beneficiary).where(Beneficiary.id.in_(b_ids)))).scalars().all()}
        if b_ids
        else {}
    )

    principal = int(src.net_amount_kobo) if isinstance(src, SalaryPayment) else int(src.amount_kobo)
    planned, total_alloc, remainder = evaluate_rules_plan(
        rules=rules,
        available_kobo=int(src.unallocated_available_kobo),
        base_principal_kobo=principal,
        wallet_map=wallet_map,
        beneficiary_map=ben_map,
    )
    return {
        "source_id": str(src.id),
        "source_type": src_type,
        "available_kobo": int_to_kobo_str(int(src.unallocated_available_kobo)),
        "percentage_base_kobo": int_to_kobo_str(principal),
        "total_allocated_kobo": int_to_kobo_str(total_alloc),
        "remaining_kobo": int_to_kobo_str(remainder),
        "items": [
            {
                "rule_id": str(p.rule.id),
                "rule_name": p.rule.name,
                "target_type": p.rule.target_type,
                "destination_name": (
                    p.dest_wallet.name
                    if p.dest_wallet
                    else (p.dest_beneficiary.name if p.dest_beneficiary else "Unknown")
                ),
                "priority": p.rule.priority,
                "computed_amount_kobo": int_to_kobo_str(p.computed_amount_kobo),
                "would_status": p.status,
                "skip_reason": p.skip_reason,
            }
            for p in planned
        ],
        "disclaimer": "Preview only; revalidated on confirm",
    }


@router.post(
    "/run-now",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(enforce_rate_limit("allocations_run_now", 10))],
)
async def execute_run_now(
    body: RunNowReq,
    request: Request,
    background_tasks: BackgroundTasks,
    idempotency_key: str = Header(..., alias="Idempotency-Key"),
    current_user: User = Depends(require_eligible_user),
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
    payment_provider: PaymentProvider = Depends(get_payment_provider),
    email_provider: EmailProvider = Depends(get_email_provider),
):
    idem_rec, replay = await begin_idempotent_operation(
        db,
        user_id=current_user.id,
        scope="ALLOCATION_RUN_NOW",
        idempotency_key=idempotency_key,
        payload={
            "salary_payment_id": str(body.salary_payment_id) if body.salary_payment_id else None,
            "wallet_salary_return_id": str(body.wallet_salary_return_id) if body.wallet_salary_return_id else None,
        },
    )
    if replay is not None:
        return JSONResponse(status_code=replay["status_code"], content=replay["body"], headers={"Idempotency-Replayed": "true"})

    try:
        src_type, src_lookup = await resolve_manual_source(
            db,
            user_id=current_user.id,
            salary_payment_id=body.salary_payment_id,
            wallet_salary_return_id=body.wallet_salary_return_id,
        )

        # Canonical ascending lock order: 1. users -> 3. salary_payments -> 4. wallet_salary_returns ->
        # 5. allocation_rules -> 6. beneficiaries -> 12. wallets (id ASC)
        locked_user = (await lock_rows_for_update(db, User, [current_user.id]))[0]
        if src_type == "SALARY_PAYMENT":
            source = (await lock_rows_for_update(db, SalaryPayment, [src_lookup.id]))[0]
        else:
            source = (await lock_rows_for_update(db, WalletSalaryReturn, [src_lookup.id]))[0]

        rules = await load_active_sorted_rules(db, locked_user.id, lock=True)
        b_ids = [r.target_beneficiary_id for r in rules if r.target_beneficiary_id]
        ben_map = {b.id: b for b in await lock_rows_for_update(db, Beneficiary, b_ids)}

        ctrl_wallets = await load_user_control_wallets(db, locked_user.id)
        clearing_w = ctrl_wallets["SALARY_CLEARING"]
        transit_w = ctrl_wallets["PAYOUT_IN_TRANSIT"]
        dest_w_ids = [r.target_wallet_id for r in rules if r.target_wallet_id]
        all_wallet_ids = [clearing_w.id, transit_w.id, *dest_w_ids]
        locked_wallets = await lock_rows_for_update(db, Wallet, all_wallet_ids)
        wallet_map = {w.id: w for w in locked_wallets}

        split_exec, _outbox_ids = await execute_split_tx1(
            db,
            user=locked_user,
            execution_mode="MANUAL",
            source_type=src_type,
            source=source,
            idempotency_key=f"manual:{idempotency_key}",
            rules=rules,
            clearing_wallet=wallet_map[clearing_w.id],
            transit_wallet=wallet_map[transit_w.id],
            wallet_map=wallet_map,
            beneficiary_map=ben_map,
            payment_provider_name=settings.payment_provider.strip().lower(),
        )
        resp_body = serialize_split_execution(split_exec)
        await complete_idempotent_operation(
            db,
            idem_rec,
            status_code=201,
            response_body=resp_body,
            linked_resource_id=split_exec.id,
        )
        await record_audit_log(
            db,
            actor_user_id=locked_user.id,
            actor_type="USER",
            action="MANUAL_SPLIT_EXECUTED",
            resource_type="split_execution",
            resource_id=split_exec.id,
            ip_address=request.client.host if request.client else None,
            details={"status": split_exec.status, "allocated_kobo": str(split_exec.total_allocated_kobo)},
        )
        await db.commit()

        # Dual-trigger outbox: immediate async in-process drain right after commit
        custom_factory = getattr(request.app.state, "session_factory", None) or get_session_factory(settings)
        background_tasks.add_task(
            _background_drain_task,
            session_factory=custom_factory,
            settings=settings,
            payment_provider=payment_provider,
            email_provider=email_provider,
        )
        return resp_body
    except ApiError:
        await db.rollback()
        await mark_idempotency_failed_before_dispatch(db, idem_rec)
        raise


@router.get("/executions")
async def list_split_executions(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    base_q = select(SplitExecution).where(SplitExecution.user_id == current_user.id)
    total = (await db.execute(select(func.count()).select_from(base_q.subquery()))).scalar_one()
    rows = (
        await db.execute(
            base_q.order_by(SplitExecution.executed_at.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    ).scalars().all()
    return paginated_payload(
        items=[serialize_split_execution(r) for r in rows],
        page=page,
        page_size=page_size,
        total_items=int(total),
    )


@router.get("/executions/{execution_id}")
async def get_split_execution_detail(
    execution_id: uuid.UUID,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    exec_row = (
        await db.execute(
            select(SplitExecution).where(
                SplitExecution.id == execution_id,
                SplitExecution.user_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if exec_row is None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Split execution not found.")

    items = (
        await db.execute(
            select(SplitExecutionItem)
            .where(SplitExecutionItem.split_execution_id == exec_row.id)
            .order_by(SplitExecutionItem.rule_priority_snapshot.asc(), SplitExecutionItem.created_at.asc())
        )
    ).scalars().all()
    sources = (
        await db.execute(
            select(SplitExecutionFundingSource).where(
                SplitExecutionFundingSource.split_execution_id == exec_row.id
            )
        )
    ).scalars().all()
    transfers = (
        await db.execute(
            select(PayoutTransfer).where(PayoutTransfer.split_execution_id == exec_row.id)
        )
    ).scalars().all()
    transfer_by_item = {t.split_execution_item_id: t for t in transfers}
    reversals = (
        await db.execute(
            select(PayoutReversalEvent).where(PayoutReversalEvent.split_execution_id == exec_row.id)
        )
    ).scalars().all()

    payload = serialize_split_execution(exec_row)
    payload["funding_sources"] = [
        {
            "id": str(s.id),
            "funding_source_type": s.funding_source_type,
            "salary_payment_id": str(s.salary_payment_id) if s.salary_payment_id else None,
            "wallet_salary_return_id": str(s.wallet_salary_return_id) if s.wallet_salary_return_id else None,
            "amount_drawn_kobo": int_to_kobo_str(s.amount_drawn_kobo),
            "restored_kobo": int_to_kobo_str(s.restored_kobo),
        }
        for s in sources
    ]
    payload["items"] = [
        {
            "id": str(i.id),
            "allocation_rule_id": str(i.allocation_rule_id),
            "rule_name": i.rule_name_snapshot,
            "target_type": i.target_type_snapshot,
            "destination_name": i.destination_name_snapshot,
            "destination_bank_name": i.destination_bank_name_snapshot,
            "destination_account_masked": i.destination_account_masked_snapshot,
            "priority": i.rule_priority_snapshot,
            "computed_amount_kobo": int_to_kobo_str(i.computed_amount_kobo),
            "status": i.status,
            "skip_reason": i.skip_reason,
            "failure_reason": i.failure_reason,
            "payout_transfer": (
                {
                    "id": str(transfer_by_item[i.id].id),
                    "status": transfer_by_item[i.id].status,
                    "total_reversed_kobo": int_to_kobo_str(transfer_by_item[i.id].total_reversed_kobo),
                    "idempotency_reference": transfer_by_item[i.id].idempotency_reference,
                }
                if i.id in transfer_by_item
                else None
            ),
        }
        for i in items
    ]
    payload["reversal_events"] = [
        {
            "id": str(r.id),
            "payout_transfer_id": str(r.payout_transfer_id),
            "reversal_type": r.reversal_type,
            "amount_kobo": int_to_kobo_str(r.amount_kobo),
            "is_full_reversal": r.is_full_reversal,
            "reason": r.reason,
            "created_at": iso_utc(r.created_at),
        }
        for r in reversals
    ]
    return payload
