"""Audit logging service writing redacted events to append-only audit_logs."""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import request_id_ctx
from app.core.security import redact_sensitive_data
from app.models.payouts_ops import AuditLog


async def record_audit_log(
    db: AsyncSession,
    *,
    actor_user_id: uuid.UUID | None,
    actor_type: str,
    action: str,
    resource_type: str,
    resource_id: str | uuid.UUID,
    ip_address: str | None = None,
    request_id: str | None = None,
    details: dict[str, Any] | None = None,
) -> AuditLog:
    entry = AuditLog(
        id=uuid.uuid4(),
        actor_user_id=actor_user_id,
        actor_type=actor_type,
        action=action,
        resource_type=resource_type,
        resource_id=str(resource_id),
        ip_address=ip_address,
        request_id=request_id or request_id_ctx.get(),
        details_json=redact_sensitive_data(details or {}),
    )
    db.add(entry)
    return entry
