"""Collections, Paystack, and Monnify webhook routes (/api/v1/collections/*, /api/v1/webhooks/*)."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, Header, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.exceptions import ApiError
from app.core.pagination import iso_utc, paginated_payload
from app.core.security import redact_sensitive_data, verify_monnify_signature, verify_paystack_signature
from app.core.types import int_to_kobo_str
from app.db.locks import lock_rows_for_update
from app.db.session import get_app_settings, get_db_session, get_session_factory
from app.models.destinations import VirtualAccount, Wallet
from app.models.financials import SalaryPayment, SplitExecution
from app.models.identity import User
from app.models.payouts_ops import PayoutTransfer, WebhookEvent
from app.modules.audit.service import record_audit_log
from app.modules.collections.service import (
    compute_clamped_salary_dates,
    ingest_settled_dva_inflow,
    process_collection_chargeback,
)
from app.modules.identity.deps import (
    get_current_user,
    require_admin,
    require_eligible_user,
    require_email_verified_user,
)
from app.modules.ledger.service import JournalLineSpec, load_user_control_wallets, post_balanced_journal
from app.modules.allocation.router import _background_drain_task
from app.modules.reconciliation.service import (
    apply_payout_failure_or_reversal,
    apply_payout_settlement,
)
from app.providers.base import EmailProvider, PaymentProvider
from app.providers.monnify import naira_to_kobo_int
from app.providers.deps import get_email_provider, get_payment_provider

router = APIRouter(tags=["collections"])


class SalarySettingsPatchReq(BaseModel):
    expected_salary_day: int = Field(ge=1, le=31, strict=True)


class ClassifyReq(BaseModel):
    classification: str = Field(pattern=r"^(CONFIRMED_SALARY|NON_SALARY_CREDIT)$")
    reason: str | None = Field(default=None, max_length=300)


def _serialize_salary_payment(s: SalaryPayment) -> dict[str, Any]:
    return {
        "id": str(s.id),
        "virtual_account_id": str(s.virtual_account_id),
        "provider": s.provider,
        "provider_reference": s.provider_reference,
        "gross_amount_kobo": int_to_kobo_str(s.gross_amount_kobo),
        "provider_fee_kobo": int_to_kobo_str(s.provider_fee_kobo),
        "net_amount_kobo": int_to_kobo_str(s.net_amount_kobo),
        "unallocated_available_kobo": int_to_kobo_str(s.unallocated_available_kobo),
        "classification": s.classification,
        "status": s.status,
        "is_admin_test_payin": s.is_admin_test_payin,
        "confirmed_at": iso_utc(s.confirmed_at),
        "created_at": iso_utc(s.created_at),
    }


@router.post("/collections/virtual-account", status_code=status.HTTP_201_CREATED)
async def provision_virtual_account(
    request: Request,
    current_user: User = Depends(require_eligible_user),
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
    provider: PaymentProvider = Depends(get_payment_provider),
) -> dict[str, Any]:
    existing = (
        await db.execute(select(VirtualAccount).where(VirtualAccount.user_id == current_user.id))
    ).scalar_one_or_none()
    if existing is not None:
        return {
            "id": str(existing.id),
            "account_number": existing.account_number,
            "account_name": f"{current_user.first_name} {current_user.last_name}",
            "bank_name": existing.bank_name,
            "status": existing.status,
        }

    # External HTTP DVA provisioning runs strictly outside DB locks
    try:
        dva = await provider.create_dedicated_virtual_account(
            email=current_user.email,
            first_name=current_user.first_name,
            last_name=current_user.last_name,
            phone=current_user.phone,
        )
    except Exception as exc:
        raise ApiError(status_code=502, code="PROVIDER_UNAVAILABLE", message=f"DVA provisioning failed: {exc}") from exc

    va = VirtualAccount(
        id=uuid.uuid4(),
        user_id=current_user.id,
        provider=settings.payment_provider.strip().lower(),
        provider_customer_code=dva["provider_customer_code"],
        provider_account_id=dva["provider_account_id"],
        account_number=dva["account_number"],
        bank_name=dva["bank_name"],
        bank_slug=dva["bank_slug"],
        status="ACTIVE",
    )
    db.add(va)
    if current_user.onboarding_step == "VIRTUAL_ACCOUNT":
        current_user.onboarding_step = "COMPLETED"
        current_user.updated_at = datetime.now(timezone.utc)
    await record_audit_log(
        db,
        actor_user_id=current_user.id,
        actor_type="USER",
        action="VIRTUAL_ACCOUNT_PROVISIONED",
        resource_type="virtual_account",
        resource_id=va.id,
        ip_address=request.client.host if request.client else None,
        details={"bank_slug": va.bank_slug},
    )
    await db.commit()
    return {
        "id": str(va.id),
        "account_number": va.account_number,
        "account_name": dva.get("account_name", f"{current_user.first_name} {current_user.last_name}"),
        "bank_name": va.bank_name,
        "status": va.status,
    }


@router.get("/collections/virtual-account")
async def get_virtual_account(
    current_user: User = Depends(require_eligible_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    va = (
        await db.execute(select(VirtualAccount).where(VirtualAccount.user_id == current_user.id))
    ).scalar_one_or_none()
    if va is None:
        return {"status": "PENDING_PROVISIONING", "virtual_account": None}
    return {
        "id": str(va.id),
        "account_number": va.account_number,
        "account_name": f"{current_user.first_name} {current_user.last_name}",
        "bank_name": va.bank_name,
        "bank_slug": va.bank_slug,
        "status": va.status,
        "created_at": iso_utc(va.created_at),
    }


@router.get("/collections/salary-settings")
async def get_salary_settings(current_user: User = Depends(require_email_verified_user)) -> dict[str, Any]:
    sal_date, split_date = compute_clamped_salary_dates(current_user.expected_salary_day)
    return {
        "expected_salary_day": current_user.expected_salary_day,
        "next_expected_salary_date": sal_date,
        "next_expected_split_date": split_date,
    }


@router.patch("/collections/salary-settings")
async def patch_salary_settings(
    body: SalarySettingsPatchReq,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    current_user.expected_salary_day = body.expected_salary_day
    current_user.updated_at = datetime.now(timezone.utc)
    await db.commit()
    sal_date, split_date = compute_clamped_salary_dates(current_user.expected_salary_day)
    return {
        "expected_salary_day": current_user.expected_salary_day,
        "next_expected_salary_date": sal_date,
        "next_expected_split_date": split_date,
    }


@router.get("/collections/salary-payments")
async def list_salary_payments(
    classification: str | None = Query(None),
    status_filter: str | None = Query(None, alias="status"),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    from sqlalchemy import func

    stmt = select(SalaryPayment).where(SalaryPayment.user_id == current_user.id)
    if classification:
        stmt = stmt.where(SalaryPayment.classification == classification)
    if status_filter:
        stmt = stmt.where(SalaryPayment.status == status_filter)
    total = (await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar_one()
    rows = (
        await db.execute(
            stmt.order_by(SalaryPayment.created_at.desc()).offset((page - 1) * page_size).limit(page_size)
        )
    ).scalars().all()
    return paginated_payload(
        items=[_serialize_salary_payment(s) for s in rows],
        page=page,
        page_size=page_size,
        total_items=int(total),
    )


@router.get("/collections/salary-payments/{salary_payment_id}")
async def get_salary_payment_detail(
    salary_payment_id: uuid.UUID,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    sal = (
        await db.execute(
            select(SalaryPayment).where(
                SalaryPayment.id == salary_payment_id,
                SalaryPayment.user_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if sal is None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Salary payment not found.")
    execs = (
        await db.execute(
            select(SplitExecution)
            .where(SplitExecution.salary_payment_id == sal.id)
            .order_by(SplitExecution.executed_at.desc())
        )
    ).scalars().all()
    res = _serialize_salary_payment(sal)
    res["executions"] = [
        {"id": str(e.id), "execution_mode": e.execution_mode, "status": e.status, "total_allocated_kobo": int_to_kobo_str(e.total_allocated_kobo)}
        for e in execs
    ]
    return res


@router.post("/collections/salary-payments/{salary_payment_id}/classify")
async def classify_salary_payment(
    salary_payment_id: uuid.UUID,
    body: ClassifyReq,
    current_user: User = Depends(require_eligible_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    """Manual classification/override endpoint for PENDING_CLASSIFICATION credits."""
    sal_lookup = (
        await db.execute(
            select(SalaryPayment).where(
                SalaryPayment.id == salary_payment_id,
                SalaryPayment.user_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if sal_lookup is None:
        raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Salary payment not found.")

    ctrl = await load_user_control_wallets(db, current_user.id)
    hold_w = ctrl["NON_SALARY_HOLD"]
    clearing_w = ctrl["SALARY_CLEARING"]

    await lock_rows_for_update(db, VirtualAccount, [sal_lookup.virtual_account_id])
    sal = (await lock_rows_for_update(db, SalaryPayment, [salary_payment_id]))[0]
    locked_w = await lock_rows_for_update(db, Wallet, [hold_w.id, clearing_w.id])
    wmap = {w.id: w for w in locked_w}

    if sal.classification == body.classification:
        return _serialize_salary_payment(sal)

    if body.classification == "CONFIRMED_SALARY" and sal.classification == "PENDING_CLASSIFICATION":
        j_cls = await post_balanced_journal(
            db,
            idempotency_key=f"manual_classify:{sal.id}",
            event_type="CREDIT_CLASSIFIED_AS_SALARY",
            reference_type="salary_payment",
            reference_id=sal.id,
            description=body.reason or "Manual classification to CONFIRMED_SALARY",
            lines=[
                JournalLineSpec(wallet=wmap[hold_w.id], direction="DEBIT", amount_kobo=int(sal.net_amount_kobo)),
                JournalLineSpec(wallet=wmap[clearing_w.id], direction="CREDIT", amount_kobo=int(sal.net_amount_kobo)),
            ],
        )
        sal.classification = "CONFIRMED_SALARY"
        sal.status = "CONFIRMED"
        sal.unallocated_available_kobo = int(sal.net_amount_kobo)
        sal.classification_journal_id = j_cls.id
        sal.confirmed_at = datetime.now(timezone.utc)
    elif body.classification == "NON_SALARY_CREDIT" and sal.classification == "PENDING_CLASSIFICATION":
        sal.classification = "NON_SALARY_CREDIT"
        sal.status = "NON_SALARY_CREDIT"
    else:
        raise ApiError(status_code=409, code="STATE_CONFLICT", message="Classification transition not permitted.")

    await db.commit()
    return _serialize_salary_payment(sal)


@router.post("/webhooks/paystack")
async def paystack_webhook(
    request: Request,
    background_tasks: BackgroundTasks,
    x_paystack_signature: str | None = Header(default=None),
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
    payment_provider: PaymentProvider = Depends(get_payment_provider),
    email_provider: EmailProvider = Depends(get_email_provider),
) -> dict[str, Any]:
    raw_body = await request.body()
    if not verify_paystack_signature(raw_body, x_paystack_signature, settings.paystack_secret_key):
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="INVALID_WEBHOOK_SIGNATURE",
            message="Invalid Paystack webhook signature.",
        )

    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except Exception as exc:
        raise ApiError(status_code=400, code="VALIDATION_ERROR", message="Malformed webhook JSON.") from exc

    event_type = str(payload.get("event") or "unknown")
    data = payload.get("data") or {}
    ref = str(data.get("reference") or data.get("transfer_code") or data.get("id") or "")
    provider_event_key = f"{event_type}:{ref}:{data.get('id', '')}"

    we_id = uuid.uuid4()
    webhook_ev = WebhookEvent(
        id=we_id,
        provider="paystack",
        provider_event_key=provider_event_key,
        event_type=event_type,
        signature_valid=True,
        processing_status="RECEIVED",
        payload_redacted_json=redact_sensitive_data(payload),
    )
    db.add(webhook_ev)
    try:
        await db.flush()
    except IntegrityError:
        await db.rollback()
        return {"status": "IGNORED_DUPLICATE"}

    # Claim lock rank 0 on webhook_events row
    await lock_rows_for_update(db, WebhookEvent, [we_id])
    drain_needed = False

    if event_type == "charge.success":
        metadata = data.get("metadata") or {}
        acct_num = (data.get("authorization") or {}).get("receiver_bank_account_number") or metadata.get("account_number")
        target_va = None
        if acct_num:
            target_va = (
                await db.execute(
                    select(VirtualAccount).where(
                        VirtualAccount.account_number == str(acct_num),
                        VirtualAccount.status == "ACTIVE",
                    )
                )
            ).scalar_one_or_none()
        if target_va is None and metadata.get("virtual_account_id"):
            target_va = (
                await db.execute(
                    select(VirtualAccount).where(
                        VirtualAccount.id == uuid.UUID(str(metadata["virtual_account_id"])),
                        VirtualAccount.status == "ACTIVE",
                    )
                )
            ).scalar_one_or_none()

        if target_va is not None:
            gross_kobo = int(data.get("amount") or 0)
            fee_kobo = int(data.get("fees") or 0)
            is_admin_test = bool(metadata.get("is_admin_test_payin", False))
            admin_id = uuid.UUID(str(metadata["initiated_by_admin_id"])) if metadata.get("initiated_by_admin_id") else None
            _sal, split_exec_id, _dup = await ingest_settled_dva_inflow(
                db,
                virtual_account=target_va,
                provider="paystack",
                provider_reference=str(data.get("reference") or provider_event_key),
                gross_amount_kobo=gross_kobo,
                provider_fee_kobo=fee_kobo,
                auto_promote_to_salary=True,
                is_admin_test_payin=is_admin_test,
                initiated_by_admin_id=admin_id,
            )
            drain_needed = split_exec_id is not None

    elif event_type in ("transfer.success", "transfer.failed", "transfer.reversed"):
        pt = (
            await db.execute(select(PayoutTransfer).where(PayoutTransfer.idempotency_reference == str(data.get("reference") or "")))
        ).scalar_one_or_none()
        if pt is not None:
            if event_type == "transfer.success":
                await apply_payout_settlement(
                    db,
                    payout_transfer_id=pt.id,
                    fee_kobo=int(data.get("fee") or 0),
                    provider_transfer_code=data.get("transfer_code"),
                    webhook_event_id=we_id,
                    evidence=redact_sensitive_data(data),
                )
            elif event_type == "transfer.failed":
                await apply_payout_failure_or_reversal(
                    db,
                    payout_transfer_id=pt.id,
                    reversal_type="PRE_SETTLEMENT_FAILURE",
                    reason=str(data.get("reason") or "Paystack transfer.failed"),
                    provider_reversal_reference=str(data.get("id") or ref),
                    webhook_event_id=we_id,
                )
            else:
                rev_amt = int(data.get("amount") or pt.amount_kobo)
                rev_type = "PARTIAL_REVERSAL" if rev_amt < int(pt.amount_kobo) else "POST_SETTLEMENT_REVERSAL"
                await apply_payout_failure_or_reversal(
                    db,
                    payout_transfer_id=pt.id,
                    reversal_type=rev_type,
                    reversal_amount_kobo=rev_amt,
                    reason=str(data.get("reason") or "Paystack transfer.reversed"),
                    provider_reversal_reference=str(data.get("id") or f"rev:{ref}:{rev_amt}"),
                    webhook_event_id=we_id,
                )

    elif event_type in ("charge.dispute.create", "refund.processed"):
        refund_kobo = int(data.get("amount") or 0)
        tx_ref = str(data.get("transaction_reference") or data.get("reference") or "")
        if refund_kobo > 0 and tx_ref:
            await process_collection_chargeback(
                db,
                provider="paystack",
                provider_reference=tx_ref,
                refund_kobo=refund_kobo,
                provider_dispute_reference=str(data.get("dispute_id") or data.get("id") or ""),
                provider_refund_reference=str(data.get("refund_reference") or data.get("id") or ""),
                webhook_event_id=we_id,
                reason=str(data.get("reason") or f"Paystack {event_type}"),
                evidence=data,
            )

    webhook_ev.processing_status = "PROCESSED"
    webhook_ev.processed_at = datetime.now(timezone.utc)
    await db.commit()

    if drain_needed:
        custom_factory = getattr(request.app.state, "session_factory", None) or get_session_factory(settings)
        background_tasks.add_task(
            _background_drain_task,
            session_factory=custom_factory,
            settings=settings,
            payment_provider=payment_provider,
            email_provider=email_provider,
        )
    return {"status": "PROCESSED", "event_type": event_type}


@router.post("/webhooks/monnify")
async def monnify_webhook(
    request: Request,
    background_tasks: BackgroundTasks,
    monnify_signature: str | None = Header(default=None, alias="monnify-signature"),
    settings: Settings = Depends(get_app_settings),
    db: AsyncSession = Depends(get_db_session),
    payment_provider: PaymentProvider = Depends(get_payment_provider),
    email_provider: EmailProvider = Depends(get_email_provider),
) -> dict[str, Any]:
    raw_body = await request.body()
    if not verify_monnify_signature(raw_body, monnify_signature, settings.monnify_secret_key):
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="INVALID_WEBHOOK_SIGNATURE",
            message="Invalid Monnify webhook signature.",
        )

    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except Exception as exc:
        raise ApiError(status_code=400, code="VALIDATION_ERROR", message="Malformed webhook JSON.") from exc

    event_type = str(payload.get("eventType") or "unknown").upper()
    event_data = payload.get("eventData") or {}
    tx_ref = str(event_data.get("transactionReference") or event_data.get("reference") or event_data.get("paymentReference") or "")
    provider_event_key = f"{event_type}:{tx_ref}"

    we_id = uuid.uuid4()
    webhook_ev = WebhookEvent(
        id=we_id,
        provider="monnify",
        provider_event_key=provider_event_key,
        event_type=event_type,
        signature_valid=True,
        processing_status="RECEIVED",
        payload_redacted_json=redact_sensitive_data(payload),
    )
    db.add(webhook_ev)
    try:
        await db.flush()
    except IntegrityError:
        await db.rollback()
        return {"status": "IGNORED_DUPLICATE"}

    await lock_rows_for_update(db, WebhookEvent, [we_id])
    drain_needed = False

    if event_type == "SUCCESSFUL_TRANSACTION":
        product = event_data.get("product") or {}
        metadata = event_data.get("metaData") or event_data.get("metadata") or {}
        dest_info = event_data.get("destinationAccountInformation") or {}
        acct_ref = product.get("reference") or event_data.get("accountReference") or metadata.get("account_reference")
        acct_num = dest_info.get("accountNumber") or event_data.get("accountNumber") or metadata.get("account_number")

        target_va = None
        if acct_num:
            target_va = (
                await db.execute(
                    select(VirtualAccount).where(
                        VirtualAccount.account_number == str(acct_num),
                        VirtualAccount.status == "ACTIVE",
                    )
                )
            ).scalar_one_or_none()
        if target_va is None and acct_ref:
            target_va = (
                await db.execute(
                    select(VirtualAccount).where(
                        VirtualAccount.provider_account_id == str(acct_ref),
                        VirtualAccount.status == "ACTIVE",
                    )
                )
            ).scalar_one_or_none()
        if target_va is None and metadata.get("virtual_account_id"):
            target_va = (
                await db.execute(
                    select(VirtualAccount).where(
                        VirtualAccount.id == uuid.UUID(str(metadata["virtual_account_id"])),
                        VirtualAccount.status == "ACTIVE",
                    )
                )
            ).scalar_one_or_none()

        is_reserved_or_matched = str(product.get("type") or "").upper() == "RESERVED_ACCOUNT" or target_va is not None
        if target_va is not None and is_reserved_or_matched:
            gross_kobo = naira_to_kobo_int(event_data.get("amountPaid") or event_data.get("amount") or 0)
            fee_kobo = naira_to_kobo_int(event_data.get("fee") or 0)
            is_admin_test = bool(metadata.get("is_admin_test_payin", False))
            admin_id = uuid.UUID(str(metadata["initiated_by_admin_id"])) if metadata.get("initiated_by_admin_id") else None
            _sal, split_exec_id, _dup = await ingest_settled_dva_inflow(
                db,
                virtual_account=target_va,
                provider="monnify",
                provider_reference=tx_ref or provider_event_key,
                gross_amount_kobo=gross_kobo,
                provider_fee_kobo=fee_kobo,
                auto_promote_to_salary=True,
                is_admin_test_payin=is_admin_test,
                initiated_by_admin_id=admin_id,
            )
            drain_needed = split_exec_id is not None

    elif event_type in ("SUCCESSFUL_DISBURSEMENT", "FAILED_DISBURSEMENT", "REVERSED_DISBURSEMENT"):
        disb_ref = str(event_data.get("reference") or "")
        pt = (
            await db.execute(select(PayoutTransfer).where(PayoutTransfer.idempotency_reference == disb_ref))
        ).scalar_one_or_none()
        if pt is not None:
            if event_type == "SUCCESSFUL_DISBURSEMENT":
                await apply_payout_settlement(
                    db,
                    payout_transfer_id=pt.id,
                    fee_kobo=naira_to_kobo_int(event_data.get("fee") or 0),
                    provider_transfer_code=str(event_data.get("transactionReference") or disb_ref),
                    webhook_event_id=we_id,
                    evidence=redact_sensitive_data(event_data),
                )
            elif event_type == "FAILED_DISBURSEMENT":
                await apply_payout_failure_or_reversal(
                    db,
                    payout_transfer_id=pt.id,
                    reversal_type="PRE_SETTLEMENT_FAILURE",
                    reason=str(event_data.get("transactionDescription") or "Monnify FAILED_DISBURSEMENT"),
                    provider_reversal_reference=str(event_data.get("transactionReference") or disb_ref),
                    webhook_event_id=we_id,
                )
            else:
                rev_amt = naira_to_kobo_int(event_data.get("amount")) or int(pt.amount_kobo)
                rev_type = "PARTIAL_REVERSAL" if rev_amt < int(pt.amount_kobo) else "POST_SETTLEMENT_REVERSAL"
                await apply_payout_failure_or_reversal(
                    db,
                    payout_transfer_id=pt.id,
                    reversal_type=rev_type,
                    reversal_amount_kobo=rev_amt,
                    reason=str(event_data.get("transactionDescription") or "Monnify REVERSED_DISBURSEMENT"),
                    provider_reversal_reference=str(event_data.get("transactionReference") or f"rev:{disb_ref}:{rev_amt}"),
                    webhook_event_id=we_id,
                )

    webhook_ev.processing_status = "PROCESSED"
    webhook_ev.processed_at = datetime.now(timezone.utc)
    await db.commit()

    if drain_needed:
        custom_factory = getattr(request.app.state, "session_factory", None) or get_session_factory(settings)
        background_tasks.add_task(
            _background_drain_task,
            session_factory=custom_factory,
            settings=settings,
            payment_provider=payment_provider,
            email_provider=email_provider,
        )
    return {"status": "PROCESSED", "event_type": event_type}
