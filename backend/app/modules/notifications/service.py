"""Notifications, outbox job enqueueing, and user preference routes."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, Query, status
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ApiError
from app.core.pagination import iso_utc, paginated_payload
from app.core.security import redact_sensitive_data
from app.db.session import get_db_session
from app.models.identity import OutboxJob, User
from app.models.payouts_ops import Notification, NotificationPreference
from app.modules.identity.deps import get_current_user

router = APIRouter(tags=["notifications"])


async def enqueue_outbox_job(
    db: AsyncSession,
    *,
    job_type: str,
    aggregate_type: str,
    aggregate_id: uuid.UUID,
    external_idempotency_key: str,
    payload: dict[str, Any],
    max_attempts: int = 5,
) -> OutboxJob:
    job = OutboxJob(
        id=uuid.uuid4(),
        job_type=job_type,
        aggregate_type=aggregate_type,
        aggregate_id=aggregate_id,
        external_idempotency_key=external_idempotency_key,
        payload_json=payload,
        status="PENDING",
        claim_generation=0,
        attempt_count=0,
        max_attempts=max_attempts,
        next_retry_at=datetime.now(timezone.utc),
    )
    db.add(job)
    return job


async def queue_user_notification(
    db: AsyncSession,
    *,
    user: User,
    event_type: str,
    idempotency_key: str,
    title: str,
    body: str,
    email_subject: str | None = None,
    email_text: str | None = None,
    preference_field: str | None = None,
    is_mandatory: bool = False,
) -> None:
    """Create in-app notification + optional/mandatory EMAIL_DISPATCH outbox job inside caller tx."""
    prefs = (
        await db.execute(select(NotificationPreference).where(NotificationPreference.user_id == user.id))
    ).scalar_one_or_none()

    in_app_ok = True if (is_mandatory or prefs is None) else bool(prefs.in_app_enabled)
    email_ok = True if is_mandatory else (True if prefs is None else bool(getattr(prefs, preference_field, True)) if preference_field else True)

    if in_app_ok:
        db.add(
            Notification(
                id=uuid.uuid4(),
                user_id=user.id,
                channel="IN_APP",
                event_type=event_type,
                idempotency_key=f"inapp:{idempotency_key}",
                is_mandatory=is_mandatory,
                title=title,
                body=body,
                delivery_status="SENT",
            )
        )

    if email_ok and (email_subject or title):
        notif_id = uuid.uuid4()
        db.add(
            Notification(
                id=notif_id,
                user_id=user.id,
                channel="EMAIL",
                event_type=event_type,
                idempotency_key=f"email:{idempotency_key}",
                is_mandatory=is_mandatory,
                title=email_subject or title,
                body=body,
                delivery_status="PENDING",
            )
        )
        await enqueue_outbox_job(
            db,
            job_type="EMAIL_DISPATCH",
            aggregate_type="notification",
            aggregate_id=notif_id,
            external_idempotency_key=f"email:{idempotency_key}",
            payload={
                "notification_id": str(notif_id),
                "user_id": str(user.id),
                "to_email": user.email,
                "subject": email_subject or title,
                "text_body": email_text or body,
            },
        )


class NotificationPreferencesPatch(BaseModel):
    email_salary_received: bool | None = None
    email_disbursement_receipt: bool | None = None
    email_failed_transfer_alert: bool | None = None
    email_monthly_split_summary: bool | None = None
    in_app_enabled: bool | None = None


@router.get("/notifications")
async def list_notifications(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    base_q = select(Notification).where(
        Notification.user_id == current_user.id,
        Notification.channel == "IN_APP",
    )
    total = (
        await db.execute(select(func.count()).select_from(base_q.subquery()))
    ).scalar_one()
    rows = (
        await db.execute(
            base_q.order_by(Notification.created_at.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    ).scalars().all()
    items = [
        {
            "id": str(n.id),
            "event_type": n.event_type,
            "is_mandatory": n.is_mandatory,
            "title": n.title,
            "body": n.body,
            "delivery_status": n.delivery_status,
            "read_at": iso_utc(n.read_at),
            "created_at": iso_utc(n.created_at),
        }
        for n in rows
    ]
    return paginated_payload(items=items, page=page, page_size=page_size, total_items=int(total))


@router.post("/notifications/{notification_id}/read")
async def mark_notification_read(
    notification_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    notif = (
        await db.execute(
            select(Notification).where(
                Notification.id == notification_id,
                Notification.user_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if notif is None:
        raise ApiError(
            status_code=status.HTTP_404_NOT_FOUND,
            code="RESOURCE_NOT_FOUND",
            message="Notification not found.",
        )
    if notif.read_at is None:
        notif.read_at = datetime.now(timezone.utc)
        await db.commit()
    return {"id": str(notif.id), "read_at": iso_utc(notif.read_at)}


@router.get("/settings/notifications")
async def get_notification_preferences(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    prefs = (
        await db.execute(select(NotificationPreference).where(NotificationPreference.user_id == current_user.id))
    ).scalar_one_or_none()
    if prefs is None:
        prefs = NotificationPreference(id=uuid.uuid4(), user_id=current_user.id)
        db.add(prefs)
        await db.commit()
    return {
        "email_salary_received": prefs.email_salary_received,
        "email_disbursement_receipt": prefs.email_disbursement_receipt,
        "email_failed_transfer_alert": prefs.email_failed_transfer_alert,
        "email_monthly_split_summary": prefs.email_monthly_split_summary,
        "in_app_enabled": prefs.in_app_enabled,
        "mandatory_alerts_always_enabled": True,
        "updated_at": iso_utc(prefs.updated_at),
    }


@router.patch("/settings/notifications")
async def update_notification_preferences(
    body: NotificationPreferencesPatch,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    prefs = (
        await db.execute(select(NotificationPreference).where(NotificationPreference.user_id == current_user.id))
    ).scalar_one_or_none()
    if prefs is None:
        prefs = NotificationPreference(id=uuid.uuid4(), user_id=current_user.id)
        db.add(prefs)

    for field_name in (
        "email_salary_received",
        "email_disbursement_receipt",
        "email_failed_transfer_alert",
        "email_monthly_split_summary",
        "in_app_enabled",
    ):
        val = getattr(body, field_name)
        if val is not None:
            setattr(prefs, field_name, val)
    prefs.updated_at = datetime.now(timezone.utc)
    await db.commit()
    return {
        "email_salary_received": prefs.email_salary_received,
        "email_disbursement_receipt": prefs.email_disbursement_receipt,
        "email_failed_transfer_alert": prefs.email_failed_transfer_alert,
        "email_monthly_split_summary": prefs.email_monthly_split_summary,
        "in_app_enabled": prefs.in_app_enabled,
        "mandatory_alerts_always_enabled": True,
        "updated_at": iso_utc(prefs.updated_at),
    }
