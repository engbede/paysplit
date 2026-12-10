"""Transactions history, details, receipts, and CSV/fpdf2 PDF statements (/api/v1/transactions/*)."""

from __future__ import annotations

import csv
import io
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, Query, Response, status
from fpdf import FPDF
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ApiError
from app.core.pagination import iso_utc, paginated_payload
from app.core.security import sanitize_csv_cell
from app.core.types import int_to_kobo_str
from app.db.session import get_db_session
from app.models.destinations import Beneficiary, Wallet
from app.models.financials import (
    CollectionRefundEvent,
    LedgerEntry,
    LedgerJournal,
    SalaryPayment,
    SplitExecutionItem,
)
from app.models.identity import User
from app.models.payouts_ops import PayoutReversalEvent, PayoutTransfer
from app.modules.identity.deps import require_email_verified_user

router = APIRouter(prefix="/transactions", tags=["transactions"])


def _normalize_entry_status(event_type: str, payout_status: str | None) -> str:
    if payout_status:
        return payout_status
    mapping = {
        "UNCLASSIFIED_CREDIT_RECEIVED": "HELD_UNCLASSIFIED",
        "CREDIT_CLASSIFIED_AS_SALARY": "CONFIRMED_SALARY",
        "COLLECTION_REFUND": "REFUNDED",
        "WALLET_ALLOCATION": "SUCCESSFUL",
        "WALLET_TO_SALARY": "SUCCESSFUL",
        "PAYOUT_RESERVED": "PENDING",
        "PAYOUT_SETTLED": "SUCCESSFUL",
        "PAYOUT_REVERSED": "REVERSED",
    }
    return mapping.get(event_type, "SUCCESSFUL")


def _resolve_statement_range(
    *,
    preset: str,
    from_date: date | None,
    to_date: date | None,
) -> tuple[datetime, datetime]:
    today = datetime.now(timezone.utc).date()
    if preset == "last_30_days":
        start_d = today - timedelta(days=30)
        end_d = today
    elif preset == "current_month":
        start_d = today.replace(day=1)
        end_d = today
    elif preset == "previous_month":
        first_cur = today.replace(day=1)
        end_d = first_cur - timedelta(days=1)
        start_d = end_d.replace(day=1)
    elif preset == "custom":
        if from_date is None or to_date is None:
            raise ApiError(status_code=422, code="VALIDATION_ERROR", message="custom preset requires from_date and to_date.")
        if to_date < from_date:
            raise ApiError(status_code=422, code="VALIDATION_ERROR", message="to_date must be >= from_date.")
        if (to_date - from_date).days > 366:
            raise ApiError(status_code=422, code="VALIDATION_ERROR", message="Custom statement range cannot exceed 366 days.")
        start_d, end_d = from_date, to_date
    else:
        raise ApiError(status_code=422, code="VALIDATION_ERROR", message="Invalid statement preset.")

    start_dt = datetime(start_d.year, start_d.month, start_d.day, 0, 0, 0, tzinfo=timezone.utc)
    end_dt = datetime(end_d.year, end_d.month, end_d.day, 23, 59, 59, tzinfo=timezone.utc)
    return start_dt, end_dt


async def _query_user_feed(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    tx_type: str | None = None,
    wallet_id: uuid.UUID | None = None,
    from_dt: datetime | None = None,
    to_dt: datetime | None = None,
    q: str | None = None,
    limit: int = 20,
    offset: int = 0,
) -> tuple[list[dict[str, Any]], int]:
    base_q = (
        select(LedgerEntry, LedgerJournal, Wallet)
        .join(LedgerJournal, LedgerEntry.journal_id == LedgerJournal.id)
        .join(Wallet, LedgerEntry.wallet_id == Wallet.id)
        .where(LedgerEntry.user_id == user_id)
    )
    if tx_type:
        base_q = base_q.where(LedgerJournal.event_type == tx_type)
    if wallet_id:
        base_q = base_q.where(LedgerEntry.wallet_id == wallet_id)
    if from_dt:
        base_q = base_q.where(LedgerEntry.created_at >= from_dt)
    if to_dt:
        base_q = base_q.where(LedgerEntry.created_at <= to_dt)
    if q:
        base_q = base_q.where(LedgerJournal.description.ilike(f"%{q.strip()}%"))

    total = int((await db.execute(select(func.count()).select_from(base_q.subquery()))).scalar_one())
    rows = (
        await db.execute(base_q.order_by(LedgerEntry.created_at.desc(), LedgerEntry.id.desc()).offset(offset).limit(limit))
    ).all()

    pt_ids = [j.reference_id for _e, j, _w in rows if j.reference_type == "payout_transfer"]
    pt_map: dict[uuid.UUID, PayoutTransfer] = {}
    if pt_ids:
        pts = (await db.execute(select(PayoutTransfer).where(PayoutTransfer.id.in_(pt_ids)))).scalars().all()
        pt_map = {p.id: p for p in pts}

    items: list[dict[str, Any]] = []
    for entry, journal, wallet in rows:
        pt = pt_map.get(journal.reference_id) if journal.reference_type == "payout_transfer" else None
        items.append(
            {
                "id": str(entry.id),
                "journal_id": str(journal.id),
                "type": journal.event_type,
                "reference_type": journal.reference_type,
                "reference_id": str(journal.reference_id),
                "wallet_id": str(wallet.id),
                "wallet_name": wallet.name,
                "wallet_type": wallet.wallet_type,
                "direction": entry.direction,
                "amount_kobo": int_to_kobo_str(entry.amount_kobo),
                "balance_after_kobo": int_to_kobo_str(entry.balance_after_kobo),
                "fee_kobo": int_to_kobo_str(pt.fee_kobo) if pt else "0",
                "status": _normalize_entry_status(journal.event_type, pt.status if pt else None),
                "description": journal.description,
                "created_at": iso_utc(entry.created_at),
            }
        )
    return items, total


@router.get("")
async def list_transactions(
    tx_type: str | None = Query(None, alias="type"),
    status_filter: str | None = Query(None, alias="status"),
    wallet_id: uuid.UUID | None = Query(None),
    beneficiary_id: uuid.UUID | None = Query(None),
    from_date: date | None = Query(None),
    to_date: date | None = Query(None),
    q: str | None = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    from_dt = datetime(from_date.year, from_date.month, from_date.day, 0, 0, 0, tzinfo=timezone.utc) if from_date else None
    to_dt = datetime(to_date.year, to_date.month, to_date.day, 23, 59, 59, tzinfo=timezone.utc) if to_date else None

    if beneficiary_id is not None:
        base_pt = select(PayoutTransfer).where(
            PayoutTransfer.user_id == current_user.id,
            PayoutTransfer.beneficiary_id == beneficiary_id,
        )
        if status_filter:
            base_pt = base_pt.where(PayoutTransfer.status == status_filter)
        total = int((await db.execute(select(func.count()).select_from(base_pt.subquery()))).scalar_one())
        pts = (
            await db.execute(base_pt.order_by(PayoutTransfer.created_at.desc()).offset((page - 1) * page_size).limit(page_size))
        ).scalars().all()
        items = [
            {
                "id": str(p.id),
                "type": "PAYOUT_TRANSFER",
                "amount_kobo": int_to_kobo_str(p.amount_kobo),
                "fee_kobo": int_to_kobo_str(p.fee_kobo),
                "status": p.status,
                "reference": p.idempotency_reference,
                "created_at": iso_utc(p.created_at),
            }
            for p in pts
        ]
        return paginated_payload(items=items, page=page, page_size=page_size, total_items=total)

    items, total = await _query_user_feed(
        db,
        user_id=current_user.id,
        tx_type=tx_type,
        wallet_id=wallet_id,
        from_dt=from_dt,
        to_dt=to_dt,
        q=q,
        limit=page_size,
        offset=(page - 1) * page_size,
    )
    if status_filter:
        items = [it for it in items if it["status"] == status_filter]
    return paginated_payload(items=items, page=page, page_size=page_size, total_items=total)


@router.get("/statements/export")
async def export_statements(
    format: str = Query("csv", pattern=r"^(csv|pdf)$"),
    preset: str = Query("last_30_days", pattern=r"^(last_30_days|current_month|previous_month|custom)$"),
    from_date: date | None = Query(None),
    to_date: date | None = Query(None),
    tx_type: str | None = Query(None, alias="type"),
    status_filter: str | None = Query(None, alias="status"),
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> Response:
    start_dt, end_dt = _resolve_statement_range(preset=preset, from_date=from_date, to_date=to_date)
    items, _total = await _query_user_feed(
        db,
        user_id=current_user.id,
        tx_type=tx_type,
        from_dt=start_dt,
        to_dt=end_dt,
        limit=10000,
        offset=0,
    )
    if status_filter:
        items = [it for it in items if it["status"] == status_filter]

    if format == "csv":
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(["created_at", "type", "wallet_name", "direction", "amount_kobo", "balance_after_kobo", "status", "description"])
        for it in items:
            writer.writerow(
                [
                    sanitize_csv_cell(it["created_at"]),
                    sanitize_csv_cell(it["type"]),
                    sanitize_csv_cell(it["wallet_name"]),
                    sanitize_csv_cell(it["direction"]),
                    sanitize_csv_cell(it["amount_kobo"]),
                    sanitize_csv_cell(it["balance_after_kobo"]),
                    sanitize_csv_cell(it["status"]),
                    sanitize_csv_cell(it["description"]),
                ]
            )
        return Response(
            content=buf.getvalue().encode("utf-8"),
            media_type="text/csv",
            headers={"Content-Disposition": 'attachment; filename="paysplit-statement.csv"'},
        )

    # Pure-Python lightweight fpdf2 PDF generation (< 15 MB RAM)
    pdf = FPDF()
    pdf.set_auto_page_break(auto=True, margin=12)
    pdf.add_page()
    pdf.set_font("Helvetica", "B", 14)
    pdf.cell(0, 8, "PaySplit Account Statement", ln=1)
    pdf.set_font("Helvetica", "", 9)
    pdf.cell(0, 6, f"Account Holder: {current_user.first_name} {current_user.last_name} ({current_user.email})", ln=1)
    pdf.cell(0, 6, f"Period UTC: {iso_utc(start_dt)} to {iso_utc(end_dt)} | Currency: NGN (kobo)", ln=1)
    pdf.ln(3)
    pdf.set_font("Helvetica", "B", 8)
    pdf.cell(36, 6, "Timestamp UTC", border=1)
    pdf.cell(34, 6, "Event Type", border=1)
    pdf.cell(16, 6, "Dir", border=1)
    pdf.cell(28, 6, "Amount (kobo)", border=1)
    pdf.cell(30, 6, "Status", border=1)
    pdf.cell(46, 6, "Wallet", border=1, ln=1)
    pdf.set_font("Helvetica", "", 7)
    for it in items:
        pdf.cell(36, 5, str(it["created_at"] or "")[:20], border=1)
        pdf.cell(34, 5, str(it["type"])[:22], border=1)
        pdf.cell(16, 5, str(it["direction"])[:6], border=1)
        pdf.cell(28, 5, str(it["amount_kobo"])[:18], border=1)
        pdf.cell(30, 5, str(it["status"])[:20], border=1)
        pdf.cell(46, 5, str(it["wallet_name"])[:28], border=1, ln=1)
    pdf_bytes = bytes(pdf.output())
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="paysplit-statement.pdf"'},
    )


@router.get("/{transaction_id}")
async def get_transaction_detail(
    transaction_id: uuid.UUID,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    # Support lookup by LedgerEntry.id OR PayoutTransfer.id OR SalaryPayment.id
    row = (
        await db.execute(
            select(LedgerEntry, LedgerJournal, Wallet)
            .join(LedgerJournal, LedgerEntry.journal_id == LedgerJournal.id)
            .join(Wallet, LedgerEntry.wallet_id == Wallet.id)
            .where(LedgerEntry.id == transaction_id, LedgerEntry.user_id == current_user.id)
        )
    ).first()
    if row is not None:
        entry, journal, wallet = row
        pt = (
            await db.execute(select(PayoutTransfer).where(PayoutTransfer.id == journal.reference_id))
        ).scalar_one_or_none()
        revs = (
            await db.execute(select(PayoutReversalEvent).where(PayoutReversalEvent.payout_transfer_id == pt.id))
        ).scalars().all() if pt else []
        refunds = (
            await db.execute(select(CollectionRefundEvent).where(CollectionRefundEvent.salary_payment_id == journal.reference_id))
        ).scalars().all() if journal.reference_type == "salary_payment" else []
        return {
            "id": str(entry.id),
            "reference": journal.idempotency_key,
            "type": journal.event_type,
            "amount_kobo": int_to_kobo_str(entry.amount_kobo),
            "fee_kobo": int_to_kobo_str(pt.fee_kobo) if pt else "0",
            "status": _normalize_entry_status(journal.event_type, pt.status if pt else None),
            "source": wallet.name,
            "destination": str(pt.beneficiary_id) if pt else wallet.name,
            "provider_reference": pt.idempotency_reference if pt else None,
            "failure_reason": pt.failure_reason if pt else None,
            "reversal_events": [
                {"id": str(r.id), "amount_kobo": int_to_kobo_str(r.amount_kobo), "reversal_type": r.reversal_type}
                for r in revs
            ],
            "collection_refund_events": [
                {"id": str(c.id), "gross_refund_kobo": int_to_kobo_str(c.gross_refund_kobo)}
                for c in refunds
            ],
            "created_at": iso_utc(entry.created_at),
        }

    pt = (
        await db.execute(
            select(PayoutTransfer).where(
                PayoutTransfer.id == transaction_id,
                PayoutTransfer.user_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if pt is not None:
        ben = (await db.execute(select(Beneficiary).where(Beneficiary.id == pt.beneficiary_id))).scalar_one_or_none()
        revs = (
            await db.execute(select(PayoutReversalEvent).where(PayoutReversalEvent.payout_transfer_id == pt.id))
        ).scalars().all()
        return {
            "id": str(pt.id),
            "reference": pt.idempotency_reference,
            "type": "PAYOUT_TRANSFER",
            "amount_kobo": int_to_kobo_str(pt.amount_kobo),
            "fee_kobo": int_to_kobo_str(pt.fee_kobo),
            "status": pt.status,
            "source": "SALARY_CLEARING",
            "destination": f"{ben.name} ({ben.account_number_masked})" if ben else str(pt.beneficiary_id),
            "provider_reference": pt.provider_transfer_code,
            "failure_reason": pt.failure_reason,
            "reversal_events": [
                {"id": str(r.id), "amount_kobo": int_to_kobo_str(r.amount_kobo), "reversal_type": r.reversal_type}
                for r in revs
            ],
            "collection_refund_events": [],
            "created_at": iso_utc(pt.created_at),
        }

    raise ApiError(status_code=404, code="RESOURCE_NOT_FOUND", message="Transaction not found.")


@router.get("/{transaction_id}/receipt")
async def get_transaction_receipt(
    transaction_id: uuid.UUID,
    current_user: User = Depends(require_email_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    detail = await get_transaction_detail(transaction_id=transaction_id, current_user=current_user, db=db)
    if detail["status"] in ("INITIATED", "OTP_REQUIRED", "PENDING", "UNCERTAIN", "FAILED", "HELD_UNCLASSIFIED"):
        raise ApiError(
            status_code=status.HTTP_409_CONFLICT,
            code="STATE_CONFLICT",
            message=f"Receipt is not available while transaction status is {detail['status']}.",
        )
    return {
        "receipt_number": f"RCPT-{str(transaction_id).split('-')[0].upper()}",
        "transaction": detail,
        "currency": "NGN",
        "generated_at": iso_utc(datetime.now(timezone.utc)),
    }
