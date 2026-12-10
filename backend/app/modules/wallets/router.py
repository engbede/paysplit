"""Wallets module (/api/v1/wallets/*): USER_SAVINGS CRUD, embedded linked_rule, and Policy B move-to-salary."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, Header, Query, Request, Response, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.exceptions import ApiError
from app.core.idempotency import (
    begin_idempotent_operation,
    complete_idempotent_operation,
    mark_idempotency_failed_before_dispatch,
)
from app.core.pagination import iso_utc, paginated_payload
from app.core.types import PositiveBoundedKoboStr, int_to_kobo_str, kobo_str_to_int
from app.db.locks import lock_rows_for_update
from app.db.session import get_app_settings, get_db_session
from app.models.destinations import AllocationRule, Wallet
from app.models.financials import LedgerEntry, LedgerJournal, WalletSalaryReturn
from app.models.identity import User
from app.modules.audit.service import record_audit_log
from app.modules.identity.deps import require_eligible_user, require_email_verified_user
from app.modules.ledger.service import JournalLineSpec, post_balanced_journal

router = APIRouter(prefix="/wallets", tags=["wallets"])


class WalletCreateReq(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    category: str | None = Field(default=None, max_length=64)
    target_amount_kobo: PositiveBoundedKoboStr | None = None
    description: str | None = Field(default=None, max_length=500)


class WalletPatchReq(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    category: str | None = Field(default=None, max_length=64)
    target_amount_kobo: PositiveBoundedKoboStr | None = None
    description: str | None = Field(default=None, max_length=500)


class MoveToSalaryReq(BaseModel):
    amount_kobo: PositiveBoundedKoboStr


def serialize_rule_summary(rule: AllocationRule | None, kyc_approved: bool) -> dict[str, Any] | None:
    if rule is None:
        return None
    blocked_reason = None
    effective = rule.status
    if rule.status == "DRAFT" and not kyc_approved:
        blocked_reason = "KYC_NOT_APPROVED"
    return {
        "id": str(rule.id),
        "name": rule.name,
        "target_type": rule.target_type,
        "destination_id": str(rule.target_wallet_id or rule.target_beneficiary_id),
        "allocation_type": rule.allocation_type,
        "fixed_amount_kobo": int_to_kobo_str(rule.fixed_amount_kobo) if rule.fixed_amount_kobo is not None else None,
        "percentage_bps": rule.percentage_bps,
        "priority": rule.priority,
        "status": rule.status,
        "effective_operational_status": effective,
        "blocked_reason": blocked_reason,
        "created_at": iso_utc(rule.created_at),
    }


def _compute_progress_bps(balance_kobo: int, target_kobo: int | None) -> int | None:
    if not target_kobo or target_kobo <= 0:
        return None
    return min(10000, (balance_kobo * 10000) // target_kobo)


def _serialize_wallet_list_item(wallet: Wallet) -> dict[str, Any]:
    return {
        "id": str(wallet.id),
        "name": wallet.name,
        "category": wallet.category,
        "description": wallet.description,
        "target_amount_kobo": int_to_kobo_str(wallet.target_amount_kobo) if wallet.target_amount_kobo is not None else None,
        "balance_kobo": int_to_kobo_str(wallet.balance_kobo),
        "progress_bps": _compute_progress_bps(wallet.balance_kobo, wallet.target_amount_kobo),
        "created_at": iso_utc(wallet.created_at),
    }


@router.get("")
async def list_wallets(
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, list[dict[str, Any]]]:
    rows = (
        await db.execute(
            select(Wallet)
            .where(
                Wallet.user_id == current_user.id,
                Wallet.account_scope == "USER",
                Wallet.wallet_type == "USER_SAVINGS",
                Wallet.deleted_at.is_(None),
            )
            .order_by(Wallet.created_at.asc(), Wallet.id.asc())
        )
    ).scalars().all()
    return {"items": [_serialize_wallet_list_item(w) for w in rows]}


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_wallet(
    body: WalletCreateReq,
    request: Request,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    target_int = kobo_str_to_int(body.target_amount_kobo, allow_zero=False) if body.target_amount_kobo else None
    wallet = Wallet(
        id=uuid.uuid4(),
        account_scope="USER",
        user_id=current_user.id,
        wallet_type="USER_SAVINGS",
        category=body.category.strip() if body.category else None,
        name=body.name.strip(),
        description=body.description.strip() if body.description else None,
        target_amount_kobo=target_int,
        currency="NGN",
        balance_kobo=0,
    )
    db.add(wallet)
    await record_audit_log(
        db,
        actor_user_id=current_user.id,
        actor_type="USER",
        action="WALLET_CREATED",
        resource_type="wallet",
        resource_id=wallet.id,
        ip_address=request.client.host if request.client else None,
        details={"name": wallet.name},
    )
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise ApiError(
            status_code=status.HTTP_409_CONFLICT,
            code="DUPLICATE_RESOURCE",
            message="A wallet with this name already exists.",
        ) from exc
    return _serialize_wallet_list_item(wallet)


@router.get("/{wallet_id}")
async def get_wallet_detail(
    wallet_id: uuid.UUID,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    wallet = (
        await db.execute(
            select(Wallet).where(
                Wallet.id == wallet_id,
                Wallet.user_id == current_user.id,
                Wallet.wallet_type == "USER_SAVINGS",
                Wallet.deleted_at.is_(None),
            )
        )
    ).scalar_one_or_none()
    if wallet is None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Wallet not found.")

    rule = (
        await db.execute(
            select(AllocationRule).where(
                AllocationRule.user_id == current_user.id,
                AllocationRule.target_wallet_id == wallet.id,
                AllocationRule.deleted_at.is_(None),
                AllocationRule.status != "ARCHIVED",
            )
        )
    ).scalar_one_or_none()

    total_alloc = (
        await db.execute(
            select(func.coalesce(func.sum(LedgerEntry.amount_kobo), 0)).where(
                LedgerEntry.wallet_id == wallet.id,
                LedgerEntry.direction == "CREDIT",
            )
        )
    ).scalar_one()
    total_back = (
        await db.execute(
            select(func.coalesce(func.sum(LedgerEntry.amount_kobo), 0)).where(
                LedgerEntry.wallet_id == wallet.id,
                LedgerEntry.direction == "DEBIT",
            )
        )
    ).scalar_one()

    return {
        "id": str(wallet.id),
        "name": wallet.name,
        "category": wallet.category,
        "description": wallet.description,
        "available_balance_kobo": int_to_kobo_str(wallet.balance_kobo),
        "target_amount_kobo": int_to_kobo_str(wallet.target_amount_kobo) if wallet.target_amount_kobo is not None else None,
        "progress_bps": _compute_progress_bps(wallet.balance_kobo, wallet.target_amount_kobo),
        "total_allocated_kobo": int_to_kobo_str(int(total_alloc)),
        "total_moved_back_kobo": int_to_kobo_str(int(total_back)),
        "pending_unavailable_kobo": "0",
        "linked_rule": serialize_rule_summary(rule, current_user.kyc_status == "APPROVED"),
        "created_at": iso_utc(wallet.created_at),
    }


@router.patch("/{wallet_id}")
async def patch_wallet(
    wallet_id: uuid.UUID,
    body: WalletPatchReq,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    wallet = (
        await db.execute(
            select(Wallet)
            .where(
                Wallet.id == wallet_id,
                Wallet.user_id == current_user.id,
                Wallet.wallet_type == "USER_SAVINGS",
                Wallet.deleted_at.is_(None),
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if wallet is None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Wallet not found.")
    if body.name is not None:
        wallet.name = body.name.strip()
    if body.category is not None:
        wallet.category = body.category.strip()
    if body.description is not None:
        wallet.description = body.description.strip()
    if body.target_amount_kobo is not None:
        wallet.target_amount_kobo = kobo_str_to_int(body.target_amount_kobo, allow_zero=False)
    wallet.updated_at = datetime.now(timezone.utc)
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise ApiError(status_code=409, code="DUPLICATE_RESOURCE", message="A wallet with this name already exists.") from exc
    return _serialize_wallet_list_item(wallet)


@router.delete("/{wallet_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_wallet(
    wallet_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> Response:
    # Canonical lock order: 5. allocation_rules (id ASC) -> 12. wallets (id ASC)
    rules = (
        await db.execute(
            select(AllocationRule)
            .where(
                AllocationRule.user_id == current_user.id,
                AllocationRule.target_wallet_id == wallet_id,
                AllocationRule.deleted_at.is_(None),
            )
            .order_by(AllocationRule.id.asc())
            .with_for_update()
        )
    ).scalars().all()

    wallets = await lock_rows_for_update(db, Wallet, [wallet_id])
    wallet = wallets[0] if wallets else None
    if wallet is None or wallet.user_id != current_user.id or wallet.wallet_type != "USER_SAVINGS" or wallet.deleted_at is not None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Wallet not found.")

    if wallet.balance_kobo > 0:
        raise ApiError(status_code=409, code="STATE_CONFLICT", message="Cannot delete a wallet with a positive balance.")
    if any(r.status != "ARCHIVED" for r in rules):
        raise ApiError(status_code=409, code="STATE_CONFLICT", message="Cannot delete a wallet linked to a split rule.")

    now = datetime.now(timezone.utc)
    wallet.deleted_at = now
    wallet.updated_at = now
    await record_audit_log(
        db,
        actor_user_id=current_user.id,
        actor_type="USER",
        action="WALLET_ARCHIVED",
        resource_type="wallet",
        resource_id=wallet.id,
        ip_address=request.client.host if request.client else None,
    )
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/{wallet_id}/activity")
async def get_wallet_activity(
    wallet_id: uuid.UUID,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    wallet = (
        await db.execute(
            select(Wallet).where(
                Wallet.id == wallet_id,
                Wallet.user_id == current_user.id,
                Wallet.wallet_type == "USER_SAVINGS",
                Wallet.deleted_at.is_(None),
            )
        )
    ).scalar_one_or_none()
    if wallet is None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Wallet not found.")

    base_q = (
        select(LedgerEntry, LedgerJournal)
        .join(LedgerJournal, LedgerEntry.journal_id == LedgerJournal.id)
        .where(LedgerEntry.wallet_id == wallet.id)
    )
    total = (await db.execute(select(func.count()).select_from(base_q.subquery()))).scalar_one()
    rows = (
        await db.execute(
            base_q.order_by(LedgerEntry.created_at.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    ).all()
    items = [
        {
            "id": str(entry.id),
            "journal_id": str(journal.id),
            "event_type": journal.event_type,
            "direction": entry.direction,
            "amount_kobo": int_to_kobo_str(entry.amount_kobo),
            "balance_after_kobo": int_to_kobo_str(entry.balance_after_kobo),
            "description": journal.description,
            "created_at": iso_utc(entry.created_at),
        }
        for entry, journal in rows
    ]
    return paginated_payload(items=items, page=page, page_size=page_size, total_items=int(total))


@router.post("/{wallet_id}/move-to-salary")
async def move_wallet_to_salary(
    wallet_id: uuid.UUID,
    body: MoveToSalaryReq,
    request: Request,
    idempotency_key: str = Header(..., alias="Idempotency-Key"),
    current_user: User = Depends(require_eligible_user),
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
):
    if not settings.wallet_to_salary_movement_enabled:
        raise ApiError(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            code="CAPABILITY_DISABLED",
            message="Wallet-to-salary movement is disabled.",
        )

    idem_rec, replay = await begin_idempotent_operation(
        db,
        user_id=current_user.id,
        scope=f"WALLET_MOVE_TO_SALARY:{wallet_id}",
        idempotency_key=idempotency_key,
        payload={"wallet_id": str(wallet_id), "amount_kobo": body.amount_kobo},
    )
    if replay is not None:
        return JSONResponse(status_code=replay["status_code"], content=replay["body"], headers={"Idempotency-Replayed": "true"})

    amount_kobo = kobo_str_to_int(body.amount_kobo, allow_zero=False)
    try:
        # Canonical lock order: 1. users -> 12. wallets (id ASC)
        await lock_rows_for_update(db, User, [current_user.id])

        clearing_lookup = (
            await db.execute(
                select(Wallet.id).where(
                    Wallet.user_id == current_user.id,
                    Wallet.account_scope == "USER",
                    Wallet.wallet_type == "SALARY_CLEARING",
                    Wallet.deleted_at.is_(None),
                )
            )
        ).scalar_one_or_none()
        if clearing_lookup is None:
            raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Salary clearing account not found.")

        locked_wallets = await lock_rows_for_update(db, Wallet, [wallet_id, clearing_lookup])
        wallet_map = {w.id: w for w in locked_wallets}
        src_wallet = wallet_map.get(wallet_id)
        clearing_wallet = wallet_map.get(clearing_lookup)
        if (
            src_wallet is None
            or src_wallet.user_id != current_user.id
            or src_wallet.wallet_type != "USER_SAVINGS"
            or src_wallet.deleted_at is not None
            or clearing_wallet is None
        ):
            raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Wallet not found.")

        if src_wallet.balance_kobo < amount_kobo:
            raise ApiError(
                status_code=status.HTTP_409_CONFLICT,
                code="INSUFFICIENT_FUNDS",
                message="Wallet balance is insufficient for this movement.",
            )

        return_id = uuid.uuid4()
        journal = await post_balanced_journal(
            db,
            idempotency_key=f"w2s:{return_id}",
            event_type="WALLET_TO_SALARY",
            reference_type="wallet_salary_return",
            reference_id=return_id,
            description=f"Wallet-to-salary return from {src_wallet.name}",
            lines=[
                JournalLineSpec(wallet=src_wallet, direction="DEBIT", amount_kobo=amount_kobo),
                JournalLineSpec(wallet=clearing_wallet, direction="CREDIT", amount_kobo=amount_kobo),
            ],
        )
        # Approved OD-05 Policy B: unlinked wallet_salary_returns row without mutating salary_payments
        ret_row = WalletSalaryReturn(
            id=return_id,
            user_id=current_user.id,
            source_wallet_id=src_wallet.id,
            source_account_scope="USER",
            source_wallet_type="USER_SAVINGS",
            amount_kobo=amount_kobo,
            unallocated_available_kobo=amount_kobo,
            journal_id=journal.id,
        )
        db.add(ret_row)
        resp_body = {
            "wallet_salary_return_id": str(return_id),
            "source_wallet_id": str(src_wallet.id),
            "amount_kobo": int_to_kobo_str(amount_kobo),
            "source_wallet_balance_kobo": int_to_kobo_str(src_wallet.balance_kobo),
            "salary_clearing_balance_kobo": int_to_kobo_str(clearing_wallet.balance_kobo),
        }
        await complete_idempotent_operation(
            db,
            idem_rec,
            status_code=200,
            response_body=resp_body,
            linked_resource_id=return_id,
        )
        await record_audit_log(
            db,
            actor_user_id=current_user.id,
            actor_type="USER",
            action="WALLET_MOVED_TO_SALARY",
            resource_type="wallet_salary_return",
            resource_id=return_id,
            ip_address=request.client.host if request.client else None,
            details={"wallet_id": str(src_wallet.id), "amount_kobo": str(amount_kobo), "policy": "POLICY_B"},
        )
        await db.commit()
        return resp_body
    except ApiError:
        await db.rollback()
        await mark_idempotency_failed_before_dispatch(db, idem_rec)
        raise
