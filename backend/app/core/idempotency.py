"""Database-backed idempotency lifecycle supporting authenticated and anonymous scopes."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import status
from sqlalchemy import and_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ApiError
from app.core.security import canonical_fingerprint
from app.models.identity import IdempotencyRecord


async def begin_idempotent_operation(
    db: AsyncSession,
    *,
    user_id: uuid.UUID | None,
    scope: str,
    idempotency_key: str,
    payload: Any,
    ttl_hours: int = 24,
) -> tuple[IdempotencyRecord | None, dict[str, Any] | None]:
    """Begin or replay an idempotent operation.

    Returns (new_or_retried_record, replay_tuple_dict) where:
    - If replay_tuple_dict is not None, the caller must return the stored replay immediately
      with header `Idempotency-Replayed: true`.
    - Raises 409 IDEMPOTENCY_CONFLICT, REQUEST_IN_PROGRESS, or UNCERTAIN_REQUIRES_RECONCILIATION
      when the key is invalidly reused or held.
    """
    if not idempotency_key or not idempotency_key.strip():
        raise ApiError(
            status_code=status.HTTP_400_BAD_REQUEST,
            code="VALIDATION_ERROR",
            message="Idempotency-Key header is required.",
        )

    clean_key = idempotency_key.strip()
    fingerprint = canonical_fingerprint(payload)
    now = datetime.now(timezone.utc)

    async def _find_existing() -> IdempotencyRecord | None:
        if user_id is not None:
            cond = and_(
                IdempotencyRecord.user_id == user_id,
                IdempotencyRecord.scope == scope,
                IdempotencyRecord.idempotency_key == clean_key,
            )
        else:
            cond = and_(
                IdempotencyRecord.user_id.is_(None),
                IdempotencyRecord.scope == scope,
                IdempotencyRecord.idempotency_key == clean_key,
            )
        res = await db.execute(select(IdempotencyRecord).where(cond))
        return res.scalar_one_or_none()

    existing = await _find_existing()
    if existing is not None:
        return None, _evaluate_existing(existing, fingerprint)

    record = IdempotencyRecord(
        id=uuid.uuid4(),
        user_id=user_id,
        scope=scope,
        idempotency_key=clean_key,
        request_fingerprint_sha256=fingerprint,
        status="IN_PROGRESS",
        expires_at=now + timedelta(hours=ttl_hours),
    )
    db.add(record)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        existing = await _find_existing()
        if existing is not None:
            if existing.status == "FAILED_BEFORE_DISPATCH":
                existing.status = "IN_PROGRESS"
                existing.expires_at = now + timedelta(hours=ttl_hours)
                await db.commit()
                return existing, None
            return None, _evaluate_existing(existing, fingerprint)
        raise

    return record, None


def _evaluate_existing(existing: IdempotencyRecord, fingerprint: str) -> dict[str, Any] | None:
    if existing.request_fingerprint_sha256 != fingerprint:
        raise ApiError(
            status_code=status.HTTP_409_CONFLICT,
            code="IDEMPOTENCY_CONFLICT",
            message="Idempotency-Key already used with a different request payload.",
        )
    if existing.status == "COMPLETED":
        return {
            "status_code": existing.response_status_code or 200,
            "body": existing.response_body_json or {},
        }
    if existing.status == "IN_PROGRESS":
        raise ApiError(
            status_code=status.HTTP_409_CONFLICT,
            code="REQUEST_IN_PROGRESS",
            message="An identical request is currently executing.",
        )
    if existing.status == "UNCERTAIN_PENDING_RECONCILIATION":
        raise ApiError(
            status_code=status.HTTP_409_CONFLICT,
            code="UNCERTAIN_REQUIRES_RECONCILIATION",
            message="Previous request outcome is uncertain and requires reconciliation before retrying.",
            details={
                "linked_resource_id": str(existing.linked_resource_id) if existing.linked_resource_id else None,
            },
        )
    # FAILED_BEFORE_DISPATCH is reusable
    return None


async def complete_idempotent_operation(
    db: AsyncSession,
    record: IdempotencyRecord | None,
    *,
    status_code: int,
    response_body: dict[str, Any],
    linked_resource_id: uuid.UUID | None = None,
) -> None:
    if record is None:
        return
    record.status = "COMPLETED"
    record.response_status_code = status_code
    record.response_body_json = response_body
    if linked_resource_id is not None:
        record.linked_resource_id = linked_resource_id


async def mark_idempotency_failed_before_dispatch(
    db: AsyncSession,
    record: IdempotencyRecord | None,
) -> None:
    if record is None:
        return
    record.status = "FAILED_BEFORE_DISPATCH"
    await db.commit()


async def mark_idempotency_uncertain(
    db: AsyncSession,
    record: IdempotencyRecord | None,
    *,
    linked_resource_id: uuid.UUID | None = None,
) -> None:
    if record is None:
        return
    record.status = "UNCERTAIN_PENDING_RECONCILIATION"
    if linked_resource_id is not None:
        record.linked_resource_id = linked_resource_id
    await db.commit()
