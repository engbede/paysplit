"""Admin operational endpoints (/api/v1/admin/*): KPIs, inspection, test-payin, outbox DLQ, audit logs."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, Header, Query, Request, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ApiError
from app.core.idempotency import (
    begin_idempotent_operation,
    complete_idempotent_operation,
    mark_idempotency_failed_before_dispatch,
)
from app.core.pagination import iso_utc, paginated_payload
from app.core.types import PositiveBoundedKoboStr, int_to_kobo_str, kobo_str_to_int
from app.db.session import get_db_session
from app.models.destinations import AllocationRule, Beneficiary, VirtualAccount, Wallet
from app.models.financials import SalaryPayment, SplitExecution
from app.models.identity import KycVerification, OutboxJob, User
from app.models.payouts_ops import AuditLog
from app.modules.allocation.service import serialize_split_execution
from app.modules.audit.service import record_audit_log
from app.modules.identity.deps import require_admin
from app.modules.wallets.router import serialize_rule_summary
from app.providers.base import PaymentProvider
from app.providers.deps import get_payment_provider

router = APIRouter(prefix="/admin", tags=["administration-ops"])


class AdminTestPayinReq(BaseModel):
    user_id: uuid.UUID
    amount_kobo: PositiveBoundedKoboStr


@router.get("/overview")
async def admin_overview(
    _admin: User = Depends(require_admin("STANDARD_ADMIN")),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    total_users = int((await db.execute(select(func.count()).where(User.role == "USER"))).scalar_one())
    verified_users = int(
        (await db.execute(select(func.count()).where(User.role == "USER", User.kyc_status == "APPROVED"))).scalar_one()
    )
    unverified_users = total_users - verified_users
    confirmed_salary = int(
        (
            await db.execute(
                select(func.coalesce(func.sum(SalaryPayment.net_amount_kobo), 0)).where(
                    SalaryPayment.classification == "CONFIRMED_SALARY"
                )
            )
        ).scalar_one()
    )
    return {
        "total_users": total_users,
        "verified_users": verified_users,
        "unverified_users": unverified_users,
        "total_confirmed_salary_kobo": int_to_kobo_str(confirmed_salary),
    }


@router.get("/users")
async def admin_list_users(
    q: str | None = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    _admin: User = Depends(require_admin("STANDARD_ADMIN")),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    stmt = select(User).where(User.role == "USER")
    if q:
        like_pat = f"%{q.strip()}%"
        stmt = stmt.where((User.email.ilike(like_pat)) | (User.first_name.ilike(like_pat)) | (User.last_name.ilike(like_pat)))
    total = int((await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar_one())
    rows = (await db.execute(stmt.order_by(User.created_at.desc()).offset((page - 1) * page_size).limit(page_size))).scalars().all()
    items = [
        {
            "id": str(u.id),
            "email": u.email,
            "first_name": u.first_name,
            "last_name": u.last_name,
            "country_code": u.country_code,
            "email_verified": u.email_verified,
            "kyc_status": u.kyc_status,
            "is_active": u.is_active,
            "created_at": iso_utc(u.created_at),
        }
        for u in rows
    ]
    return paginated_payload(items=items, page=page, page_size=page_size, total_items=total)


@router.get("/users/{user_id}")
async def admin_user_detail(
    user_id: uuid.UUID,
    _admin: User = Depends(require_admin("STANDARD_ADMIN")),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    u = (await db.execute(select(User).where(User.id == user_id, User.role == "USER"))).scalar_one_or_none()
    if u is None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="User not found.")
    va = (await db.execute(select(VirtualAccount).where(VirtualAccount.user_id == u.id))).scalar_one_or_none()
    kyc = (
        await db.execute(
            select(KycVerification).where(KycVerification.user_id == u.id).order_by(KycVerification.created_at.desc()).limit(1)
        )
    ).scalar_one_or_none()
    eligible_payin = u.kyc_status == "APPROVED" and va is not None and va.status == "ACTIVE"
    return {
        "id": str(u.id),
        "email": u.email,
        "first_name": u.first_name,
        "last_name": u.last_name,
        "country_code": u.country_code,
        "email_verified": u.email_verified,
        "kyc_status": u.kyc_status,
        "latest_kyc": (
            {"id_type": kyc.id_type, "id_number_masked": kyc.id_number_masked, "status": kyc.status} if kyc else None
        ),
        "virtual_account": (
            {"id": str(va.id), "account_number": va.account_number, "bank_name": va.bank_name, "status": va.status}
            if va
            else None
        ),
        "payin_eligible": eligible_payin,
        "created_at": iso_utc(u.created_at),
    }


@router.get("/users/{user_id}/destinations")
async def admin_user_destinations(
    user_id: uuid.UUID,
    _admin: User = Depends(require_admin("STANDARD_ADMIN")),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    u = (await db.execute(select(User).where(User.id == user_id, User.role == "USER"))).scalar_one_or_none()
    if u is None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="User not found.")
    wallets = (
        await db.execute(
            select(Wallet).where(Wallet.user_id == u.id, Wallet.wallet_type == "USER_SAVINGS", Wallet.deleted_at.is_(None))
        )
    ).scalars().all()
    bens = (await db.execute(select(Beneficiary).where(Beneficiary.user_id == u.id, Beneficiary.deleted_at.is_(None)))).scalars().all()
    rules = (
        await db.execute(
            select(AllocationRule)
            .where(AllocationRule.user_id == u.id, AllocationRule.deleted_at.is_(None))
            .order_by(AllocationRule.priority.asc(), AllocationRule.created_at.asc(), AllocationRule.id.asc())
        )
    ).scalars().all()
    return {
        "wallets": [{"id": str(w.id), "name": w.name, "balance_kobo": int_to_kobo_str(w.balance_kobo)} for w in wallets],
        "beneficiaries": [
            {
                "id": str(b.id),
                "name": b.name,
                "bank_name": b.bank_name,
                "account_number_masked": b.account_number_masked,
                "account_name": b.account_name,
            }
            for b in bens
        ],
        "rules": [serialize_rule_summary(r, u.kyc_status == "APPROVED") for r in rules],
    }


@router.get("/salary-payments")
async def admin_list_salary_payments(
    user_id: uuid.UUID | None = Query(None),
    classification: str | None = Query(None),
    status_filter: str | None = Query(None, alias="status"),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    _admin: User = Depends(require_admin("STANDARD_ADMIN")),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    stmt = select(SalaryPayment)
    if user_id:
        stmt = stmt.where(SalaryPayment.user_id == user_id)
    if classification:
        stmt = stmt.where(SalaryPayment.classification == classification)
    if status_filter:
        stmt = stmt.where(SalaryPayment.status == status_filter)
    total = int((await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar_one())
    rows = (await db.execute(stmt.order_by(SalaryPayment.created_at.desc()).offset((page - 1) * page_size).limit(page_size))).scalars().all()
    items = [
        {
            "id": str(s.id),
            "user_id": str(s.user_id),
            "provider_reference": s.provider_reference,
            "gross_amount_kobo": int_to_kobo_str(s.gross_amount_kobo),
            "net_amount_kobo": int_to_kobo_str(s.net_amount_kobo),
            "unallocated_available_kobo": int_to_kobo_str(s.unallocated_available_kobo),
            "classification": s.classification,
            "status": s.status,
            "is_admin_test_payin": s.is_admin_test_payin,
            "created_at": iso_utc(s.created_at),
        }
        for s in rows
    ]
    return paginated_payload(items=items, page=page, page_size=page_size, total_items=total)


@router.get("/split-executions")
async def admin_list_split_executions(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    _admin: User = Depends(require_admin("STANDARD_ADMIN")),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    stmt = select(SplitExecution)
    total = int((await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar_one())
    rows = (await db.execute(stmt.order_by(SplitExecution.executed_at.desc()).offset((page - 1) * page_size).limit(page_size))).scalars().all()
    return paginated_payload(items=[serialize_split_execution(r) for r in rows], page=page, page_size=page_size, total_items=total)


@router.get("/test-payins/preview/{user_id}")
async def admin_preview_test_payin(
    user_id: uuid.UUID,
    _admin: User = Depends(require_admin("FINANCE_ADMIN")),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    u = (await db.execute(select(User).where(User.id == user_id, User.role == "USER"))).scalar_one_or_none()
    if u is None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="User not found.")
    va = (await db.execute(select(VirtualAccount).where(VirtualAccount.user_id == u.id, VirtualAccount.status == "ACTIVE"))).scalar_one_or_none()
    if u.kyc_status != "APPROVED" or va is None:
        raise ApiError(status_code=409, code="STATE_CONFLICT", message="User must be KYC APPROVED with an active DVA.")
    rules = (
        await db.execute(
            select(AllocationRule)
            .where(AllocationRule.user_id == u.id, AllocationRule.status == "ACTIVE", AllocationRule.deleted_at.is_(None))
            .order_by(AllocationRule.priority.asc(), AllocationRule.created_at.asc(), AllocationRule.id.asc())
        )
    ).scalars().all()
    return {
        "user_id": str(u.id),
        "virtual_account": {"id": str(va.id), "account_number": va.account_number, "bank_name": va.bank_name},
        "active_rules": [serialize_rule_summary(r, True) for r in rules],
    }


@router.post("/test-payin", status_code=status.HTTP_202_ACCEPTED)
async def admin_initiate_test_payin(
    body: AdminTestPayinReq,
    request: Request,
    idempotency_key: str = Header(..., alias="Idempotency-Key"),
    admin: User = Depends(require_admin("FINANCE_ADMIN")),
    db: AsyncSession = Depends(get_db_session),
    payment_provider: PaymentProvider = Depends(get_payment_provider),
):
    idem_rec, replay = await begin_idempotent_operation(
        db,
        user_id=admin.id,
        scope="ADMIN_TEST_PAYIN",
        idempotency_key=idempotency_key,
        payload={"user_id": str(body.user_id), "amount_kobo": body.amount_kobo},
    )
    if replay is not None:
        return JSONResponse(status_code=replay["status_code"], content=replay["body"], headers={"Idempotency-Replayed": "true"})

    try:
        u = (await db.execute(select(User).where(User.id == body.user_id, User.role == "USER"))).scalar_one_or_none()
        if u is None:
            raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Target user not found.")
        va = (await db.execute(select(VirtualAccount).where(VirtualAccount.user_id == u.id, VirtualAccount.status == "ACTIVE"))).scalar_one_or_none()
        if u.kyc_status != "APPROVED" or va is None:
            raise ApiError(status_code=409, code="STATE_CONFLICT", message="Target user must be KYC APPROVED with active DVA.")

        amount_int = kobo_str_to_int(body.amount_kobo, allow_zero=False)
        tx_ref = f"ps_admin_payin_{uuid.uuid4().hex}"
        try:
            init_res = await payment_provider.initialize_test_charge(
                email=u.email,
                amount_kobo=amount_int,
                reference=tx_ref,
                metadata={
                    "is_admin_test_payin": True,
                    "customer_name": f"{u.first_name} {u.last_name}".strip(),
                    "virtual_account_id": str(va.id),
                    "account_reference": va.provider_account_id,
                    "account_number": va.account_number,
                    "initiated_by_admin_id": str(admin.id),
                },
            )
        except Exception as exc:
            raise ApiError(status_code=502, code="PROVIDER_UNAVAILABLE", message=f"Test pay-in initialization failed: {exc}") from exc

        resp_body = {
            "status": "PENDING_PROVIDER_WEBHOOK",
            "reference": init_res.get("reference", tx_ref),
            "authorization_url": init_res.get("authorization_url"),
            "payment_simulator_url": init_res.get("payment_simulator_url"),
            "virtual_account_number": init_res.get("virtual_account_number") or va.account_number,
            "amount_kobo": int_to_kobo_str(amount_int),
            "user_id": str(u.id),
        }
        await complete_idempotent_operation(db, idem_rec, status_code=202, response_body=resp_body)
        await record_audit_log(
            db,
            actor_user_id=admin.id,
            actor_type="ADMIN",
            action="ADMIN_TEST_PAYIN_INITIATED",
            resource_type="virtual_account",
            resource_id=va.id,
            ip_address=request.client.host if request.client else None,
            details={"target_user_id": str(u.id), "amount_kobo": str(amount_int), "reference": resp_body["reference"]},
        )
        await db.commit()
        return resp_body
    except ApiError:
        await db.rollback()
        await mark_idempotency_failed_before_dispatch(db, idem_rec)
        raise


@router.get("/test-payins")
async def admin_list_test_payins(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    _admin: User = Depends(require_admin("STANDARD_ADMIN")),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    stmt = select(SalaryPayment).where(SalaryPayment.is_admin_test_payin.is_(True))
    total = int((await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar_one())
    rows = (await db.execute(stmt.order_by(SalaryPayment.created_at.desc()).offset((page - 1) * page_size).limit(page_size))).scalars().all()
    items = [
        {
            "id": str(s.id),
            "user_id": str(s.user_id),
            "provider_reference": s.provider_reference,
            "net_amount_kobo": int_to_kobo_str(s.net_amount_kobo),
            "status": s.status,
            "created_at": iso_utc(s.created_at),
        }
        for s in rows
    ]
    return paginated_payload(items=items, page=page, page_size=page_size, total_items=total)


@router.get("/test-payins/{salary_payment_id}")
async def admin_test_payin_detail(
    salary_payment_id: uuid.UUID,
    _admin: User = Depends(require_admin("STANDARD_ADMIN")),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    s = (
        await db.execute(
            select(SalaryPayment).where(SalaryPayment.id == salary_payment_id, SalaryPayment.is_admin_test_payin.is_(True))
        )
    ).scalar_one_or_none()
    if s is None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Admin test pay-in record not found.")
    return {
        "id": str(s.id),
        "user_id": str(s.user_id),
        "provider_reference": s.provider_reference,
        "gross_amount_kobo": int_to_kobo_str(s.gross_amount_kobo),
        "net_amount_kobo": int_to_kobo_str(s.net_amount_kobo),
        "classification": s.classification,
        "status": s.status,
        "created_at": iso_utc(s.created_at),
    }


@router.get("/outbox")
async def admin_list_outbox(
    status_filter: str | None = Query(None, alias="status"),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    _admin: User = Depends(require_admin("STANDARD_ADMIN")),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    stmt = select(OutboxJob)
    if status_filter:
        stmt = stmt.where(OutboxJob.status == status_filter)
    total = int((await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar_one())
    rows = (await db.execute(stmt.order_by(OutboxJob.created_at.desc()).offset((page - 1) * page_size).limit(page_size))).scalars().all()
    items = [
        {
            "id": str(j.id),
            "job_type": j.job_type,
            "status": j.status,
            "attempt_count": j.attempt_count,
            "max_attempts": j.max_attempts,
            "claim_generation": j.claim_generation,
            "external_idempotency_key": j.external_idempotency_key,
            "last_error": j.last_error,
            "dead_lettered_at": iso_utc(j.dead_lettered_at),
            "created_at": iso_utc(j.created_at),
        }
        for j in rows
    ]
    return paginated_payload(items=items, page=page, page_size=page_size, total_items=total)


@router.post("/outbox/{job_id}/replay")
async def admin_replay_outbox_job(
    job_id: uuid.UUID,
    request: Request,
    admin: User = Depends(require_admin("STANDARD_ADMIN")),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    job = (await db.execute(select(OutboxJob).where(OutboxJob.id == job_id).with_for_update())).scalar_one_or_none()
    if job is None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Outbox job not found.")
    if job.job_type != "EMAIL_DISPATCH" and admin.admin_tier != "FINANCE_ADMIN":
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="FORBIDDEN_ADMIN_TIER",
            message="FINANCE_ADMIN tier required to replay financial or webhook outbox jobs.",
        )
    if job.status != "DEAD_LETTER":
        raise ApiError(status_code=409, code="STATE_CONFLICT", message="Only DEAD_LETTER jobs can be replayed.")

    now = datetime.now(timezone.utc)
    job.status = "PENDING"
    job.attempt_count = 0
    job.dead_lettered_at = None
    job.claim_fencing_token = None
    job.claimed_by_worker_id = None
    job.claimed_at = None
    job.lease_expires_at = None
    job.next_retry_at = now
    job.updated_at = now

    await record_audit_log(
        db,
        actor_user_id=admin.id,
        actor_type="ADMIN",
        action="OUTBOX_JOB_REPLAYED",
        resource_type="outbox_job",
        resource_id=job.id,
        ip_address=request.client.host if request.client else None,
        details={"job_type": job.job_type, "external_idempotency_key": job.external_idempotency_key},
    )
    await db.commit()
    return {"id": str(job.id), "status": job.status, "external_idempotency_key": job.external_idempotency_key}


@router.get("/audit-logs")
async def admin_list_audit_logs(
    action: str | None = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    _admin: User = Depends(require_admin("STANDARD_ADMIN")),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    stmt = select(AuditLog)
    if action:
        stmt = stmt.where(AuditLog.action == action)
    total = int((await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar_one())
    rows = (await db.execute(stmt.order_by(AuditLog.created_at.desc()).offset((page - 1) * page_size).limit(page_size))).scalars().all()
    items = [
        {
            "id": str(a.id),
            "actor_user_id": str(a.actor_user_id) if a.actor_user_id else None,
            "actor_type": a.actor_type,
            "action": a.action,
            "resource_type": a.resource_type,
            "resource_id": a.resource_id,
            "request_id": a.request_id,
            "details_json": a.details_json,
            "created_at": iso_utc(a.created_at),
        }
        for a in rows
    ]
    return paginated_payload(items=items, page=page, page_size=page_size, total_items=total)
