"""Allocation Rules module (/api/v1/rules/*): priority 1..10, tie-break ORDER BY priority ASC, created_at ASC, id ASC."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, Query, Request, Response, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import and_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.exceptions import ApiError
from app.core.pagination import iso_utc
from app.core.security import decrypt_beneficiary_account
from app.core.types import BasisPointsInt, PositiveBoundedKoboStr, int_to_kobo_str, kobo_str_to_int
from app.db.locks import lock_rows_for_update
from app.db.session import get_app_settings, get_db_session
from app.models.destinations import AllocationRule, Beneficiary, Wallet
from app.models.financials import SplitExecutionItem
from app.models.identity import User
from app.modules.audit.service import record_audit_log
from app.modules.identity.deps import require_eligible_user, require_email_verified_user
from app.modules.wallets.router import serialize_rule_summary
from app.providers.base import PaymentProvider
from app.providers.deps import get_payment_provider

router = APIRouter(prefix="/rules", tags=["rules"])


class CreateRuleReq(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    target_type: str = Field(pattern=r"^(WALLET|BENEFICIARY)$")
    destination_id: uuid.UUID
    allocation_type: str = Field(pattern=r"^(FIXED_AMOUNT|PERCENTAGE)$")
    fixed_amount_kobo: PositiveBoundedKoboStr | None = None
    percentage_bps: BasisPointsInt | None = None
    priority: int = Field(ge=1, le=10, strict=True)

    @model_validator(mode="after")
    def _validate_exclusive_amount(self) -> "CreateRuleReq":
        if self.allocation_type == "FIXED_AMOUNT":
            if self.fixed_amount_kobo is None or self.percentage_bps is not None:
                raise ValueError("FIXED_AMOUNT requires fixed_amount_kobo and forbids percentage_bps.")
        else:
            if self.percentage_bps is None or self.fixed_amount_kobo is not None:
                raise ValueError("PERCENTAGE requires percentage_bps and forbids fixed_amount_kobo.")
        return self


class PatchRuleReq(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    allocation_type: str | None = Field(default=None, pattern=r"^(FIXED_AMOUNT|PERCENTAGE)$")
    fixed_amount_kobo: PositiveBoundedKoboStr | None = None
    percentage_bps: BasisPointsInt | None = None
    priority: int | None = Field(default=None, ge=1, le=10, strict=True)


@router.get("")
async def list_rules(
    status_filter: str = Query("ALL", alias="status", pattern=r"^(ALL|ACTIVE|PAUSED|DRAFT)$"),
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, list[dict[str, Any]]]:
    stmt = select(AllocationRule).where(
        AllocationRule.user_id == current_user.id,
        AllocationRule.deleted_at.is_(None),
        AllocationRule.status != "ARCHIVED",
    )
    if status_filter != "ALL":
        stmt = stmt.where(AllocationRule.status == status_filter)
    # Canonical deterministic ordering: priority ASC, created_at ASC, id ASC
    stmt = stmt.order_by(
        AllocationRule.priority.asc(),
        AllocationRule.created_at.asc(),
        AllocationRule.id.asc(),
    )
    rows = (await db.execute(stmt)).scalars().all()
    kyc_ok = current_user.kyc_status == "APPROVED"
    return {"items": [serialize_rule_summary(r, kyc_ok) for r in rows]}


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_rule(
    body: CreateRuleReq,
    request: Request,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    # Canonical lock order: 1. users -> 6. beneficiaries (if BENEFICIARY) -> 12. wallets (if WALLET)
    await lock_rows_for_update(db, User, [current_user.id])
    target_wallet_id: uuid.UUID | None = None
    target_beneficiary_id: uuid.UUID | None = None

    if body.target_type == "WALLET":
        locked_w = await lock_rows_for_update(db, Wallet, [body.destination_id])
        wallet = locked_w[0] if locked_w else None
        if (
            wallet is None
            or wallet.user_id != current_user.id
            or wallet.wallet_type != "USER_SAVINGS"
            or wallet.deleted_at is not None
        ):
            raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Destination wallet not found.")
        target_wallet_id = wallet.id
    else:
        locked_b = await lock_rows_for_update(db, Beneficiary, [body.destination_id])
        beneficiary = locked_b[0] if locked_b else None
        if (
            beneficiary is None
            or beneficiary.user_id != current_user.id
            or beneficiary.deleted_at is not None
            or not beneficiary.is_active
        ):
            raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Destination beneficiary not found.")
        target_beneficiary_id = beneficiary.id

    rule = AllocationRule(
        id=uuid.uuid4(),
        user_id=current_user.id,
        name=body.name.strip(),
        target_type=body.target_type,
        target_wallet_id=target_wallet_id,
        target_beneficiary_id=target_beneficiary_id,
        allocation_type=body.allocation_type,
        fixed_amount_kobo=kobo_str_to_int(body.fixed_amount_kobo, allow_zero=False) if body.fixed_amount_kobo else None,
        percentage_bps=body.percentage_bps,
        priority=body.priority,
        status="DRAFT",
    )
    db.add(rule)
    await record_audit_log(
        db,
        actor_user_id=current_user.id,
        actor_type="USER",
        action="RULE_CREATED_DRAFT",
        resource_type="allocation_rule",
        resource_id=rule.id,
        ip_address=request.client.host if request.client else None,
        details={"target_type": rule.target_type, "priority": rule.priority},
    )
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise ApiError(
            status_code=409,
            code="DUPLICATE_RESOURCE",
            message="An active or draft split rule already exists for this destination.",
        ) from exc

    return serialize_rule_summary(rule, current_user.kyc_status == "APPROVED") or {}


@router.get("/{rule_id}")
async def get_rule_detail(
    rule_id: uuid.UUID,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    rule = (
        await db.execute(
            select(AllocationRule).where(
                AllocationRule.id == rule_id,
                AllocationRule.user_id == current_user.id,
                AllocationRule.deleted_at.is_(None),
            )
        )
    ).scalar_one_or_none()
    if rule is None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Rule not found.")

    history = (
        await db.execute(
            select(SplitExecutionItem)
            .where(
                SplitExecutionItem.user_id == current_user.id,
                SplitExecutionItem.allocation_rule_id == rule.id,
            )
            .order_by(SplitExecutionItem.created_at.desc())
            .limit(20)
        )
    ).scalars().all()
    payload = serialize_rule_summary(rule, current_user.kyc_status == "APPROVED") or {}
    payload["execution_history"] = [
        {
            "id": str(item.id),
            "split_execution_id": str(item.split_execution_id),
            "computed_amount_kobo": int_to_kobo_str(item.computed_amount_kobo),
            "status": item.status,
            "skip_reason": item.skip_reason,
            "created_at": iso_utc(item.created_at),
        }
        for item in history
    ]
    return payload


@router.post("/{rule_id}/confirm")
async def confirm_rule(
    rule_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_eligible_user),
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
    provider: PaymentProvider = Depends(get_payment_provider),
) -> dict[str, Any]:
    # Pre-check if beneficiary recipient sync HTTP call is needed BEFORE taking DB row locks
    pre_rule = (
        await db.execute(
            select(AllocationRule).where(
                AllocationRule.id == rule_id,
                AllocationRule.user_id == current_user.id,
                AllocationRule.deleted_at.is_(None),
            )
        )
    ).scalar_one_or_none()
    if pre_rule is None or pre_rule.status == "ARCHIVED":
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Rule not found.")

    synced_code: str | None = None
    if pre_rule.target_type == "BENEFICIARY" and pre_rule.target_beneficiary_id:
        pre_ben = (
            await db.execute(select(Beneficiary).where(Beneficiary.id == pre_rule.target_beneficiary_id))
        ).scalar_one_or_none()
        if pre_ben is None or pre_ben.deleted_at is not None:
            raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Beneficiary not found.")
        if not pre_ben.provider_recipient_code:
            acct_plain = decrypt_beneficiary_account(
                settings=settings,
                user_id=current_user.id,
                beneficiary_id=pre_ben.id,
                encrypted_value=pre_ben.account_number_encrypted,
            )
            try:
                synced_code = await provider.create_transfer_recipient(
                    name=pre_ben.account_name,
                    bank_code=pre_ben.bank_code,
                    account_number=acct_plain,
                )
            except Exception as exc:
                raise ApiError(status_code=502, code="PROVIDER_UNAVAILABLE", message=f"Payment recipient sync failed: {exc}") from exc

    # Canonical lock order: 1. users -> 5. allocation_rules -> 6. beneficiaries / 12. wallets
    await lock_rows_for_update(db, User, [current_user.id])
    locked_rules = await lock_rows_for_update(db, AllocationRule, [rule_id])
    rule = locked_rules[0] if locked_rules else None
    if rule is None or rule.user_id != current_user.id or rule.deleted_at is not None or rule.status == "ARCHIVED":
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Rule not found.")

    now = datetime.now(timezone.utc)
    if rule.target_type == "BENEFICIARY" and rule.target_beneficiary_id:
        locked_b = await lock_rows_for_update(db, Beneficiary, [rule.target_beneficiary_id])
        ben = locked_b[0] if locked_b else None
        if ben is None or ben.deleted_at is not None:
            raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Beneficiary not found.")
        if not ben.provider_recipient_code and synced_code:
            ben.provider_recipient_code = synced_code
            ben.recipient_synced_at = now
            ben.updated_at = now
    elif rule.target_wallet_id:
        locked_w = await lock_rows_for_update(db, Wallet, [rule.target_wallet_id])
        wal = locked_w[0] if locked_w else None
        if wal is None or wal.deleted_at is not None:
            raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Wallet not found.")

    rule.status = "ACTIVE"
    rule.confirmed_at = rule.confirmed_at or now
    rule.updated_at = now
    await record_audit_log(
        db,
        actor_user_id=current_user.id,
        actor_type="USER",
        action="RULE_ACTIVATED",
        resource_type="allocation_rule",
        resource_id=rule.id,
        ip_address=request.client.host if request.client else None,
    )
    await db.commit()
    return serialize_rule_summary(rule, True) or {}


@router.patch("/{rule_id}")
async def patch_rule(
    rule_id: uuid.UUID,
    body: PatchRuleReq,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    await lock_rows_for_update(db, User, [current_user.id])
    locked = await lock_rows_for_update(db, AllocationRule, [rule_id])
    rule = locked[0] if locked else None
    if rule is None or rule.user_id != current_user.id or rule.deleted_at is not None or rule.status == "ARCHIVED":
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Rule not found.")

    if body.name is not None:
        rule.name = body.name.strip()
    if body.priority is not None:
        rule.priority = body.priority

    target_alloc_type = body.allocation_type or rule.allocation_type
    if target_alloc_type == "FIXED_AMOUNT":
        new_fixed = body.fixed_amount_kobo or (
            int_to_kobo_str(rule.fixed_amount_kobo) if rule.fixed_amount_kobo is not None else None
        )
        if new_fixed is None or body.percentage_bps is not None:
            raise ApiError(status_code=422, code="VALIDATION_ERROR", message="FIXED_AMOUNT rule requires fixed_amount_kobo.")
        rule.allocation_type = "FIXED_AMOUNT"
        rule.fixed_amount_kobo = kobo_str_to_int(new_fixed, allow_zero=False)
        rule.percentage_bps = None
    else:
        new_bps = body.percentage_bps or rule.percentage_bps
        if new_bps is None or body.fixed_amount_kobo is not None:
            raise ApiError(status_code=422, code="VALIDATION_ERROR", message="PERCENTAGE rule requires percentage_bps.")
        rule.allocation_type = "PERCENTAGE"
        rule.percentage_bps = new_bps
        rule.fixed_amount_kobo = None

    rule.updated_at = datetime.now(timezone.utc)
    await db.commit()
    return serialize_rule_summary(rule, current_user.kyc_status == "APPROVED") or {}


@router.post("/{rule_id}/pause")
async def pause_rule(
    rule_id: uuid.UUID,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    locked = await lock_rows_for_update(db, AllocationRule, [rule_id])
    rule = locked[0] if locked else None
    if rule is None or rule.user_id != current_user.id or rule.deleted_at is not None or rule.status == "ARCHIVED":
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Rule not found.")
    if rule.status == "DRAFT":
        raise ApiError(status_code=409, code="STATE_CONFLICT", message="Draft rules must be confirmed before pausing.")
    rule.status = "PAUSED"
    rule.updated_at = datetime.now(timezone.utc)
    await db.commit()
    return serialize_rule_summary(rule, current_user.kyc_status == "APPROVED") or {}


@router.post("/{rule_id}/resume")
async def resume_rule(
    rule_id: uuid.UUID,
    current_user: User = Depends(require_eligible_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    locked = await lock_rows_for_update(db, AllocationRule, [rule_id])
    rule = locked[0] if locked else None
    if rule is None or rule.user_id != current_user.id or rule.deleted_at is not None or rule.status == "ARCHIVED":
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Rule not found.")
    if rule.status != "PAUSED":
        raise ApiError(status_code=409, code="STATE_CONFLICT", message="Only PAUSED rules can be resumed.")
    rule.status = "ACTIVE"
    rule.updated_at = datetime.now(timezone.utc)
    await db.commit()
    return serialize_rule_summary(rule, True) or {}


@router.delete("/{rule_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_rule(
    rule_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> Response:
    locked = await lock_rows_for_update(db, AllocationRule, [rule_id])
    rule = locked[0] if locked else None
    if rule is None or rule.user_id != current_user.id or rule.deleted_at is not None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Rule not found.")
    now = datetime.now(timezone.utc)
    rule.status = "ARCHIVED"
    rule.deleted_at = now
    rule.updated_at = now
    await record_audit_log(
        db,
        actor_user_id=current_user.id,
        actor_type="USER",
        action="RULE_ARCHIVED",
        resource_type="allocation_rule",
        resource_id=rule.id,
        ip_address=request.client.host if request.client else None,
    )
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
