"""Fenced durable outbox worker with claim_generation, claim_fencing_token, lease expiry, and UNCERTAIN holds."""

from __future__ import annotations

import logging
import random
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import and_, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.security import decrypt_beneficiary_account
from app.db.locks import lock_rows_for_update
from app.models.destinations import Beneficiary
from app.models.identity import IdempotencyRecord, OutboxJob
from app.models.payouts_ops import Notification, PayoutTransfer
from app.modules.reconciliation.service import (
    apply_payout_failure_or_reversal,
    apply_payout_settlement,
)
from app.providers.base import EmailProvider, PaymentProvider

logger = logging.getLogger(__name__)


async def _sweep_expired_dlq_leases(db: AsyncSession) -> int:
    now = datetime.now(timezone.utc)
    res = await db.execute(
        update(OutboxJob)
        .where(
            OutboxJob.status == "PROCESSING",
            OutboxJob.lease_expires_at < now,
            OutboxJob.attempt_count >= OutboxJob.max_attempts,
        )
        .values(
            status="DEAD_LETTER",
            dead_lettered_at=now,
            claim_fencing_token=None,
            claimed_by_worker_id=None,
            claimed_at=None,
            lease_expires_at=None,
            last_error=text("COALESCE(last_error, 'LEASE_EXPIRED_MAX_ATTEMPTS')"),
            updated_at=now,
        )
    )
    await db.commit()
    return int(res.rowcount or 0)


async def _claim_next_jobs(
    db: AsyncSession,
    *,
    worker_id: str,
    limit: int = 10,
) -> list[dict[str, Any]]:
    now = datetime.now(timezone.utc)
    stmt = (
        select(OutboxJob)
        .where(
            or_(
                and_(
                    OutboxJob.status == "PENDING",
                    OutboxJob.next_retry_at <= now,
                    OutboxJob.attempt_count < OutboxJob.max_attempts,
                ),
                and_(
                    OutboxJob.status == "PROCESSING",
                    OutboxJob.lease_expires_at < now,
                    OutboxJob.attempt_count < OutboxJob.max_attempts,
                ),
            )
        )
        .order_by(OutboxJob.next_retry_at.asc(), OutboxJob.created_at.asc())
        .with_for_update(skip_locked=True)
        .limit(limit)
    )
    jobs = list((await db.execute(stmt)).scalars().all())
    if not jobs:
        return []

    claimed_snapshots: list[dict[str, Any]] = []
    lease_until = now + timedelta(seconds=60)
    for job in jobs:
        was_reclaimed = job.status == "PROCESSING"
        token = uuid.uuid4()
        job.status = "PROCESSING"
        job.attempt_count += 1
        job.claim_generation += 1
        job.claim_fencing_token = token
        job.claimed_by_worker_id = worker_id
        job.claimed_at = now
        job.lease_expires_at = lease_until
        job.updated_at = now

        # Expired PAYOUT_DISPATCH lease must force UNCERTAIN hold and reconcile rather than re-submitting POST /transfer
        effective_job_type = job.job_type
        if was_reclaimed and job.job_type == "PAYOUT_DISPATCH":
            pt_id = uuid.UUID(str(job.payload_json["payout_transfer_id"]))
            locked_pt = await lock_rows_for_update(db, PayoutTransfer, [pt_id])
            if locked_pt and locked_pt[0].status in ("INITIATED", "PENDING", "OTP_REQUIRED"):
                locked_pt[0].status = "UNCERTAIN"
                locked_pt[0].failure_reason = "WORKER_LEASE_EXPIRED_RECONCILE"
                locked_pt[0].updated_at = now
                idem = (
                    await db.execute(
                        select(IdempotencyRecord).where(
                            IdempotencyRecord.linked_resource_id == locked_pt[0].split_execution_id
                        )
                    )
                ).scalar_one_or_none()
                if idem is not None and idem.status != "COMPLETED":
                    idem.status = "UNCERTAIN_PENDING_RECONCILIATION"
            effective_job_type = "RECONCILIATION_CHECK"

        claimed_snapshots.append(
            {
                "id": job.id,
                "job_type": effective_job_type,
                "original_job_type": job.job_type,
                "claim_generation": int(job.claim_generation),
                "claim_fencing_token": token,
                "worker_id": worker_id,
                "attempt_count": int(job.attempt_count),
                "max_attempts": int(job.max_attempts),
                "payload": dict(job.payload_json),
            }
        )

    await db.commit()
    return claimed_snapshots


async def _conditional_finalize_job(
    db: AsyncSession,
    *,
    claim: dict[str, Any],
    new_status: str,  # COMPLETED | PENDING | DEAD_LETTER
    last_error: str | None = None,
    next_retry_at: datetime | None = None,
) -> bool:
    now = datetime.now(timezone.utc)
    values: dict[str, Any] = {
        "status": new_status,
        "claim_fencing_token": None,
        "claimed_by_worker_id": None,
        "claimed_at": None,
        "lease_expires_at": None,
        "updated_at": now,
    }
    if last_error is not None:
        values["last_error"] = last_error[:1000]
    if new_status == "DEAD_LETTER":
        values["dead_lettered_at"] = now
    elif new_status == "PENDING":
        values["next_retry_at"] = next_retry_at or (
            now + timedelta(seconds=min(3600, 15 * (2 ** claim["attempt_count"])) + random.randint(0, 5))
        )

    res = await db.execute(
        update(OutboxJob)
        .where(
            OutboxJob.id == claim["id"],
            OutboxJob.status == "PROCESSING",
            OutboxJob.claim_generation == claim["claim_generation"],
            OutboxJob.claim_fencing_token == claim["claim_fencing_token"],
            OutboxJob.claimed_by_worker_id == claim["worker_id"],
        )
        .values(**values)
    )
    if int(res.rowcount or 0) == 0:
        await db.rollback()
        return False
    await db.commit()
    return True


async def drain_outbox_jobs(
    db: AsyncSession,
    *,
    settings: Settings,
    payment_provider: PaymentProvider,
    email_provider: EmailProvider,
    worker_id: str | None = None,
    max_jobs: int = 25,
) -> dict[str, int]:
    wid = worker_id or f"worker-{uuid.uuid4().hex[:12]}"
    dlq_swept = await _sweep_expired_dlq_leases(db)
    claims = await _claim_next_jobs(db, worker_id=wid, limit=max_jobs)

    completed = 0
    retried = 0
    dead_lettered = dlq_swept
    fenced = 0

    for claim in claims:
        payload = claim["payload"]
        jtype = claim["job_type"]
        try:
            if jtype == "EMAIL_DISPATCH":
                await email_provider.send_email(
                    to_email=str(payload["to_email"]),
                    subject=str(payload["subject"]),
                    text_body=str(payload["text_body"]),
                    html_body=payload.get("html_body"),
                )
                if "notification_id" in payload:
                    await db.execute(
                        update(Notification)
                        .where(Notification.id == uuid.UUID(str(payload["notification_id"])))
                        .values(delivery_status="SENT")
                    )
                if await _conditional_finalize_job(db, claim=claim, new_status="COMPLETED"):
                    completed += 1
                else:
                    fenced += 1

            elif jtype == "PAYOUT_DISPATCH":
                pt_id = uuid.UUID(str(payload["payout_transfer_id"]))
                ben_id = uuid.UUID(str(payload["beneficiary_id"]))
                user_id = uuid.UUID(str(payload["user_id"]))
                pt_row = (await db.execute(select(PayoutTransfer).where(PayoutTransfer.id == pt_id))).scalar_one_or_none()
                if pt_row is None or pt_row.status != "INITIATED":
                    if await _conditional_finalize_job(db, claim=claim, new_status="COMPLETED"):
                        completed += 1
                    else:
                        fenced += 1
                    continue

                ben = (await db.execute(select(Beneficiary).where(Beneficiary.id == ben_id))).scalar_one()
                recipient_code = ben.provider_recipient_code
                if not recipient_code:
                    plain_acct = decrypt_beneficiary_account(
                        settings=settings,
                        user_id=user_id,
                        beneficiary_id=ben.id,
                        encrypted_value=ben.account_number_encrypted,
                    )
                    recipient_code = await payment_provider.create_transfer_recipient(
                        name=ben.account_name,
                        bank_code=ben.bank_code,
                        account_number=plain_acct,
                    )
                    ben.provider_recipient_code = recipient_code
                    ben.recipient_synced_at = datetime.now(timezone.utc)
                    await db.commit()

                # External provider transfer request executes strictly outside DB locks
                prov_res = await payment_provider.initiate_transfer(
                    amount_kobo=int(payload["amount_kobo"]),
                    recipient_code=recipient_code,
                    reference=str(payload["reference"]),
                    reason=str(payload.get("reason") or "PaySplit disbursement"),
                    destination_account_name=ben.account_name,
                )

                # Guard against stale lease before updating transfer state
                still_owner = (
                    await db.execute(
                        select(OutboxJob.id).where(
                            OutboxJob.id == claim["id"],
                            OutboxJob.status == "PROCESSING",
                            OutboxJob.claim_generation == claim["claim_generation"],
                            OutboxJob.claim_fencing_token == claim["claim_fencing_token"],
                        )
                    )
                ).scalar_one_or_none()
                if still_owner is None:
                    fenced += 1
                    continue

                if prov_res.outcome == "UNCERTAIN":
                    pt_locked = (await lock_rows_for_update(db, PayoutTransfer, [pt_id]))[0]
                    if pt_locked.status in ("INITIATED", "PENDING", "OTP_REQUIRED"):
                        pt_locked.status = "UNCERTAIN"
                        pt_locked.failure_reason = prov_res.failure_reason
                        pt_locked.updated_at = datetime.now(timezone.utc)
                    idem = (
                        await db.execute(
                            select(IdempotencyRecord).where(
                                IdempotencyRecord.linked_resource_id == pt_locked.split_execution_id
                            )
                        )
                    ).scalar_one_or_none()
                    if idem is not None and idem.status != "COMPLETED":
                        idem.status = "UNCERTAIN_PENDING_RECONCILIATION"
                    await db.commit()
                    if await _conditional_finalize_job(
                        db,
                        claim=claim,
                        new_status="COMPLETED",
                        last_error=prov_res.failure_reason,
                    ):
                        completed += 1
                    else:
                        fenced += 1

                elif prov_res.outcome == "SUCCESS":
                    await apply_payout_settlement(
                        db,
                        payout_transfer_id=pt_id,
                        fee_kobo=prov_res.fee_kobo,
                        provider_transfer_code=prov_res.transfer_code,
                        evidence=prov_res.raw_excerpt,
                    )
                    await db.commit()
                    if await _conditional_finalize_job(db, claim=claim, new_status="COMPLETED"):
                        completed += 1
                    else:
                        fenced += 1

                elif prov_res.outcome == "FAILED":
                    await apply_payout_failure_or_reversal(
                        db,
                        payout_transfer_id=pt_id,
                        reversal_type="PRE_SETTLEMENT_FAILURE",
                        reason=prov_res.failure_reason or "Paystack rejected transfer",
                    )
                    await db.commit()
                    if await _conditional_finalize_job(db, claim=claim, new_status="COMPLETED"):
                        completed += 1
                    else:
                        fenced += 1
                else:
                    # INITIATED -> PENDING / OTP_REQUIRED awaiting authoritative webhook or verify
                    pt_locked = (await lock_rows_for_update(db, PayoutTransfer, [pt_id]))[0]
                    if pt_locked.status == "INITIATED":
                        pt_locked.status = prov_res.outcome
                        if prov_res.transfer_code:
                            pt_locked.provider_transfer_code = prov_res.transfer_code
                        pt_locked.updated_at = datetime.now(timezone.utc)
                        await db.commit()
                    if await _conditional_finalize_job(db, claim=claim, new_status="COMPLETED"):
                        completed += 1
                    else:
                        fenced += 1

            elif jtype == "RECONCILIATION_CHECK":
                pt_id = uuid.UUID(str(payload["payout_transfer_id"]))
                ref = str(payload["reference"])
                verify_res = await payment_provider.verify_transfer(reference=ref)
                if verify_res.outcome == "SUCCESS":
                    await apply_payout_settlement(
                        db,
                        payout_transfer_id=pt_id,
                        fee_kobo=verify_res.fee_kobo,
                        provider_transfer_code=verify_res.transfer_code,
                        evidence=verify_res.raw_excerpt,
                    )
                    await db.commit()
                elif verify_res.outcome == "FAILED":
                    await apply_payout_failure_or_reversal(
                        db,
                        payout_transfer_id=pt_id,
                        reversal_type="PRE_SETTLEMENT_FAILURE",
                        reason=verify_res.failure_reason or "Verify reported failed",
                    )
                    await db.commit()
                elif verify_res.outcome == "REVERSED":
                    await apply_payout_failure_or_reversal(
                        db,
                        payout_transfer_id=pt_id,
                        reversal_type="POST_SETTLEMENT_REVERSAL",
                        reason=verify_res.failure_reason or "Verify reported reversed",
                    )
                    await db.commit()
                if await _conditional_finalize_job(db, claim=claim, new_status="COMPLETED"):
                    completed += 1
                else:
                    fenced += 1
            else:
                if await _conditional_finalize_job(db, claim=claim, new_status="COMPLETED"):
                    completed += 1
                else:
                    fenced += 1

        except Exception as exc:
            await db.rollback()
            logger.exception("Outbox job %s failed (attempt %s/%s)", claim["id"], claim["attempt_count"], claim["max_attempts"])
            if claim["attempt_count"] >= claim["max_attempts"]:
                if await _conditional_finalize_job(db, claim=claim, new_status="DEAD_LETTER", last_error=str(exc)):
                    dead_lettered += 1
                else:
                    fenced += 1
            else:
                if await _conditional_finalize_job(db, claim=claim, new_status="PENDING", last_error=str(exc)):
                    retried += 1
                else:
                    fenced += 1

    return {
        "claimed": len(claims),
        "completed": completed,
        "retried": retried,
        "dead_lettered": dead_lettered,
        "fenced": fenced,
    }
