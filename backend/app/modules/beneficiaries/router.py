"""Beneficiaries module (/api/v1/beneficiaries/*): AES-256-GCM AAD with pre-UUID and lazy recipient sync."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, Query, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.exceptions import ApiError
from app.core.pagination import iso_utc, paginated_payload
from app.core.rate_limit import enforce_rate_limit
from app.core.security import (
    encrypt_beneficiary_account,
    hmac_beneficiary_account,
    mask_account_number,
)
from app.core.types import int_to_kobo_str
from app.db.locks import lock_rows_for_update
from app.db.session import get_app_settings, get_db_session
from app.models.destinations import AllocationRule, Beneficiary
from app.models.identity import User
from app.models.payouts_ops import PayoutTransfer
from app.modules.audit.service import record_audit_log
from app.modules.identity.deps import require_email_verified_user
from app.modules.wallets.router import serialize_rule_summary
from app.providers.base import PaymentProvider
from app.providers.deps import get_payment_provider

router = APIRouter(prefix="/beneficiaries", tags=["beneficiaries"])


class ResolveAccountReq(BaseModel):
    bank_code: str = Field(min_length=2, max_length=32)
    account_number: str = Field(min_length=6, max_length=20)


class CreateBeneficiaryReq(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    category: str | None = Field(default=None, max_length=64)
    bank_code: str = Field(min_length=2, max_length=32)
    bank_name: str | None = Field(default=None, max_length=128)
    account_number: str = Field(min_length=6, max_length=20)
    account_name: str | None = Field(default=None, max_length=160)
    default_narration: str | None = Field(default=None, max_length=200)


class PatchBeneficiaryReq(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    category: str | None = Field(default=None, max_length=64)
    bank_code: str | None = Field(default=None, min_length=2, max_length=32)
    bank_name: str | None = Field(default=None, max_length=128)
    account_number: str | None = Field(default=None, min_length=6, max_length=20)
    account_name: str | None = Field(default=None, max_length=160)
    default_narration: str | None = Field(default=None, max_length=200)


def _serialize_beneficiary_item(b: Beneficiary, linked_rule_id: uuid.UUID | None = None) -> dict[str, Any]:
    return {
        "id": str(b.id),
        "name": b.name,
        "category": b.category,
        "bank_code": b.bank_code,
        "bank_name": b.bank_name,
        "account_number_masked": b.account_number_masked,
        "account_name": b.account_name,
        "default_narration": b.default_narration,
        "linked_rule_id": str(linked_rule_id) if linked_rule_id else None,
        "created_at": iso_utc(b.created_at),
    }


@router.get("/banks")
async def list_banks(
    _current_user: User = Depends(require_email_verified_user),
    provider: PaymentProvider = Depends(get_payment_provider),
) -> dict[str, list[dict[str, str]]]:
    try:
        banks = await provider.list_banks("nigeria")
    except Exception as exc:
        raise ApiError(status_code=502, code="PROVIDER_UNAVAILABLE", message=f"Bank directory lookup failed: {exc}") from exc
    return {"items": banks}


@router.post("/resolve", dependencies=[Depends(enforce_rate_limit("beneficiary_resolve", 15))])
async def resolve_bank_account(
    body: ResolveAccountReq,
    _current_user: User = Depends(require_email_verified_user),
    provider: PaymentProvider = Depends(get_payment_provider),
) -> dict[str, str]:
    try:
        resolved = await provider.resolve_account(bank_code=body.bank_code, account_number=body.account_number)
    except Exception as exc:
        raise ApiError(status_code=502, code="PROVIDER_UNAVAILABLE", message=f"Account resolution failed: {exc}") from exc
    return {
        "account_name": resolved["account_name"],
        "bank_name": resolved.get("bank_name", body.bank_code),
        "bank_code": body.bank_code,
        "account_number_masked": mask_account_number(body.account_number),
    }


@router.get("")
async def list_beneficiaries(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    base_q = select(Beneficiary).where(
        Beneficiary.user_id == current_user.id,
        Beneficiary.deleted_at.is_(None),
    )
    total = (await db.execute(select(func.count()).select_from(base_q.subquery()))).scalar_one()
    rows = (
        await db.execute(
            base_q.order_by(Beneficiary.created_at.asc(), Beneficiary.id.asc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    ).scalars().all()
    b_ids = [b.id for b in rows]
    rule_map: dict[uuid.UUID, uuid.UUID] = {}
    if b_ids:
        r_rows = (
            await db.execute(
                select(AllocationRule).where(
                    AllocationRule.user_id == current_user.id,
                    AllocationRule.target_beneficiary_id.in_(b_ids),
                    AllocationRule.deleted_at.is_(None),
                    AllocationRule.status != "ARCHIVED",
                )
            )
        ).scalars().all()
        rule_map = {r.target_beneficiary_id: r.id for r in r_rows if r.target_beneficiary_id is not None}
    return paginated_payload(
        items=[_serialize_beneficiary_item(b, rule_map.get(b.id)) for b in rows],
        page=page,
        page_size=page_size,
        total_items=int(total),
    )


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_beneficiary(
    body: CreateBeneficiaryReq,
    request: Request,
    current_user: User = Depends(require_email_verified_user),
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    # Pre-generate beneficiaries.id UUID BEFORE AES-256-GCM encryption so AAD = f"{user_id}:{beneficiary_id}" binds on INSERT
    beneficiary_id = uuid.uuid4()
    enc_val, enc_ver = encrypt_beneficiary_account(
        settings=settings,
        user_id=current_user.id,
        beneficiary_id=beneficiary_id,
        account_number=body.account_number,
    )
    acct_hash = hmac_beneficiary_account(
        settings=settings,
        bank_code=body.bank_code,
        account_number=body.account_number,
    )
    row = Beneficiary(
        id=beneficiary_id,
        user_id=current_user.id,
        name=body.name.strip(),
        category=body.category.strip() if body.category else None,
        bank_code=body.bank_code.strip(),
        bank_name=(body.bank_name or body.bank_code).strip(),
        account_number_encrypted=enc_val,
        enc_key_version=enc_ver,
        account_number_hash=acct_hash,
        hash_key_version=settings.beneficiary_hash_key_version,
        account_number_masked=mask_account_number(body.account_number),
        account_name=(body.account_name or body.name).strip(),
        default_narration=body.default_narration.strip() if body.default_narration else None,
        provider=settings.payment_provider.strip().lower(),
        provider_recipient_code=None,  # Lazy post-KYC sync only
    )
    db.add(row)
    await record_audit_log(
        db,
        actor_user_id=current_user.id,
        actor_type="USER",
        action="BENEFICIARY_CREATED",
        resource_type="beneficiary",
        resource_id=beneficiary_id,
        ip_address=request.client.host if request.client else None,
        details={"bank_code": row.bank_code, "account_number_masked": row.account_number_masked},
    )
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise ApiError(
            status_code=409,
            code="DUPLICATE_RESOURCE",
            message="Beneficiary bank account already exists for this user.",
        ) from exc
    return _serialize_beneficiary_item(row, None)


@router.get("/{beneficiary_id}")
async def get_beneficiary_detail(
    beneficiary_id: uuid.UUID,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    b = (
        await db.execute(
            select(Beneficiary).where(
                Beneficiary.id == beneficiary_id,
                Beneficiary.user_id == current_user.id,
                Beneficiary.deleted_at.is_(None),
            )
        )
    ).scalar_one_or_none()
    if b is None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Beneficiary not found.")

    rule = (
        await db.execute(
            select(AllocationRule).where(
                AllocationRule.user_id == current_user.id,
                AllocationRule.target_beneficiary_id == b.id,
                AllocationRule.deleted_at.is_(None),
                AllocationRule.status != "ARCHIVED",
            )
        )
    ).scalar_one_or_none()
    transfers = (
        await db.execute(
            select(PayoutTransfer)
            .where(PayoutTransfer.user_id == current_user.id, PayoutTransfer.beneficiary_id == b.id)
            .order_by(PayoutTransfer.created_at.desc())
            .limit(10)
        )
    ).scalars().all()
    return {
        "id": str(b.id),
        "name": b.name,
        "category": b.category,
        "bank_code": b.bank_code,
        "bank_name": b.bank_name,
        "account_number_masked": b.account_number_masked,
        "account_name": b.account_name,
        "default_narration": b.default_narration,
        "linked_rule": serialize_rule_summary(rule, current_user.kyc_status == "APPROVED"),
        "recent_transfers": [
            {
                "id": str(t.id),
                "amount_kobo": int_to_kobo_str(t.amount_kobo),
                "status": t.status,
                "created_at": iso_utc(t.created_at),
                "receipt_available": t.status in ("SUCCESS", "PARTIALLY_REVERSED", "REVERSED"),
            }
            for t in transfers
        ],
        "created_at": iso_utc(b.created_at),
    }


@router.get("/{beneficiary_id}/transfers")
async def get_beneficiary_transfers(
    beneficiary_id: uuid.UUID,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    b = (
        await db.execute(
            select(Beneficiary).where(
                Beneficiary.id == beneficiary_id,
                Beneficiary.user_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if b is None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Beneficiary not found.")
    base_q = select(PayoutTransfer).where(
        PayoutTransfer.user_id == current_user.id,
        PayoutTransfer.beneficiary_id == b.id,
    )
    total = (await db.execute(select(func.count()).select_from(base_q.subquery()))).scalar_one()
    rows = (
        await db.execute(
            base_q.order_by(PayoutTransfer.created_at.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    ).scalars().all()
    items = [
        {
            "id": str(t.id),
            "amount_kobo": int_to_kobo_str(t.amount_kobo),
            "status": t.status,
            "created_at": iso_utc(t.created_at),
            "receipt_available": t.status in ("SUCCESS", "PARTIALLY_REVERSED", "REVERSED"),
        }
        for t in rows
    ]
    return paginated_payload(items=items, page=page, page_size=page_size, total_items=int(total))


@router.patch("/{beneficiary_id}")
async def patch_beneficiary(
    beneficiary_id: uuid.UUID,
    body: PatchBeneficiaryReq,
    request: Request,
    current_user: User = Depends(require_email_verified_user),
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    # Canonical lock order: 5. allocation_rules (id ASC) -> 6. beneficiaries (id ASC)
    await db.execute(
        select(AllocationRule)
        .where(
            AllocationRule.user_id == current_user.id,
            AllocationRule.target_beneficiary_id == beneficiary_id,
            AllocationRule.deleted_at.is_(None),
        )
        .order_by(AllocationRule.id.asc())
        .with_for_update()
    )
    locked = await lock_rows_for_update(db, Beneficiary, [beneficiary_id])
    b = locked[0] if locked else None
    if b is None or b.user_id != current_user.id or b.deleted_at is not None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Beneficiary not found.")

    if body.name is not None:
        b.name = body.name.strip()
    if body.category is not None:
        b.category = body.category.strip()
    if body.default_narration is not None:
        b.default_narration = body.default_narration.strip()
    if body.account_name is not None:
        b.account_name = body.account_name.strip()

    bank_changed = body.bank_code is not None and body.bank_code.strip() != b.bank_code
    acct_changed = body.account_number is not None
    if bank_changed or acct_changed:
        new_bank = body.bank_code.strip() if body.bank_code else b.bank_code
        if not body.account_number:
            raise ApiError(
                status_code=400,
                code="VALIDATION_ERROR",
                message="account_number is required when changing bank_code.",
            )
        enc_val, enc_ver = encrypt_beneficiary_account(
            settings=settings,
            user_id=current_user.id,
            beneficiary_id=b.id,
            account_number=body.account_number,
        )
        b.bank_code = new_bank
        if body.bank_name is not None:
            b.bank_name = body.bank_name.strip()
        b.account_number_encrypted = enc_val
        b.enc_key_version = enc_ver
        b.account_number_hash = hmac_beneficiary_account(
            settings=settings,
            bank_code=new_bank,
            account_number=body.account_number,
        )
        b.hash_key_version = settings.beneficiary_hash_key_version
        b.account_number_masked = mask_account_number(body.account_number)
        b.provider_recipient_code = None
        b.recipient_synced_at = None
    elif body.bank_name is not None:
        b.bank_name = body.bank_name.strip()

    b.updated_at = datetime.now(timezone.utc)
    await record_audit_log(
        db,
        actor_user_id=current_user.id,
        actor_type="USER",
        action="BENEFICIARY_UPDATED",
        resource_type="beneficiary",
        resource_id=b.id,
        ip_address=request.client.host if request.client else None,
    )
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise ApiError(status_code=409, code="DUPLICATE_RESOURCE", message="Duplicate beneficiary account.") from exc
    return _serialize_beneficiary_item(b, None)


@router.delete("/{beneficiary_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_beneficiary(
    beneficiary_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> Response:
    await db.execute(
        select(AllocationRule)
        .where(
            AllocationRule.user_id == current_user.id,
            AllocationRule.target_beneficiary_id == beneficiary_id,
            AllocationRule.deleted_at.is_(None),
        )
        .order_by(AllocationRule.id.asc())
        .with_for_update()
    )
    locked = await lock_rows_for_update(db, Beneficiary, [beneficiary_id])
    b = locked[0] if locked else None
    if b is None or b.user_id != current_user.id or b.deleted_at is not None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Beneficiary not found.")

    active_transfer = (
        await db.execute(
            select(PayoutTransfer).where(
                PayoutTransfer.beneficiary_id == b.id,
                PayoutTransfer.status.in_(("INITIATED", "OTP_REQUIRED", "PENDING", "UNCERTAIN")),
            )
        )
    ).scalar_one_or_none()
    if active_transfer is not None:
        raise ApiError(
            status_code=409,
            code="STATE_CONFLICT",
            message="Cannot delete beneficiary with active or uncertain transfers.",
        )

    now = datetime.now(timezone.utc)
    b.deleted_at = now
    b.is_active = False
    b.updated_at = now
    await record_audit_log(
        db,
        actor_user_id=current_user.id,
        actor_type="USER",
        action="BENEFICIARY_DELETED",
        resource_type="beneficiary",
        resource_id=b.id,
        ip_address=request.client.host if request.client else None,
    )
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
