"""Shared portal-aware authentication, session rotation/reuse revocation, and reset token service."""

from __future__ import annotations

import hmac
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import Request, Response, status
from sqlalchemy import and_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.exceptions import ApiError
from app.core.security import (
    create_access_token,
    generate_opaque_token,
    hash_opaque_token,
    hash_password,
    verify_password,
)
from app.models.identity import (
    EmailVerificationToken,
    PasswordResetToken,
    RefreshSession,
    User,
)
from app.models.destinations import Wallet
from app.models.payouts_ops import NotificationPreference, PayoutTransfer
from app.modules.audit.service import record_audit_log
from app.modules.notifications.service import enqueue_outbox_job

REFRESH_COOKIE_USER = "paysplit_refresh_token"
CSRF_COOKIE_USER = "paysplit_csrf_token"
REFRESH_COOKIE_ADMIN = "paysplit_admin_refresh_token"
CSRF_COOKIE_ADMIN = "paysplit_admin_csrf_token"


def cookie_names_for_portal(portal_scope: str) -> tuple[str, str]:
    if portal_scope == "ADMIN":
        return REFRESH_COOKIE_ADMIN, CSRF_COOKIE_ADMIN
    return REFRESH_COOKIE_USER, CSRF_COOKIE_USER


def validate_csrf_and_origin(request: Request, settings: Settings, portal_scope: str) -> None:
    _, csrf_cookie_name = cookie_names_for_portal(portal_scope)
    csrf_cookie = request.cookies.get(csrf_cookie_name)
    csrf_header = request.headers.get("X-CSRF-Token")
    if not csrf_cookie or not csrf_header or not hmac.compare_digest(csrf_cookie, csrf_header):
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="CSRF_VALIDATION_FAILED",
            message="Missing or mismatched CSRF token.",
        )
    origin = request.headers.get("Origin") or ""
    referer = request.headers.get("Referer") or ""
    allowed = settings.frontend_origin.rstrip("/")
    if origin:
        if origin.rstrip("/") != allowed:
            raise ApiError(
                status_code=status.HTTP_403_FORBIDDEN,
                code="CSRF_VALIDATION_FAILED",
                message="Invalid request Origin.",
            )
    elif referer:
        if not referer.startswith(allowed):
            raise ApiError(
                status_code=status.HTTP_403_FORBIDDEN,
                code="CSRF_VALIDATION_FAILED",
                message="Invalid request Referer.",
            )
    else:
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="CSRF_VALIDATION_FAILED",
            message="Origin or Referer header required.",
        )


def set_session_cookies(
    *,
    response: Response,
    settings: Settings,
    portal_scope: str,
    raw_refresh_token: str,
    csrf_token: str,
) -> None:
    refresh_name, csrf_name = cookie_names_for_portal(portal_scope)
    max_age = settings.refresh_token_expire_days * 86400
    secure_flag = settings.app_env not in {"development", "test"}
    response.set_cookie(
        key=refresh_name,
        value=raw_refresh_token,
        httponly=True,
        secure=secure_flag,
        samesite="strict",
        path="/api/v1",
        max_age=max_age,
    )
    response.set_cookie(
        key=csrf_name,
        value=csrf_token,
        httponly=False,
        secure=secure_flag,
        samesite="strict",
        path="/api/v1",
        max_age=max_age,
    )


def clear_session_cookies(response: Response, portal_scope: str) -> None:
    refresh_name, csrf_name = cookie_names_for_portal(portal_scope)
    response.delete_cookie(refresh_name, path="/api/v1")
    response.delete_cookie(csrf_name, path="/api/v1")


async def provision_user_control_wallets(db: AsyncSession, user_id: uuid.UUID) -> None:
    for w_type, w_name in (
        ("SALARY_CLEARING", "Salary Account"),
        ("PAYOUT_IN_TRANSIT", "Payout In Transit"),
        ("NON_SALARY_HOLD", "Unclassified Hold"),
    ):
        db.add(
            Wallet(
                id=uuid.uuid4(),
                account_scope="USER",
                user_id=user_id,
                wallet_type=w_type,
                name=w_name,
                currency="NGN",
                balance_kobo=0,
            )
        )


async def revoke_all_refresh_sessions(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    reason: str,
) -> None:
    now = datetime.now(timezone.utc)
    await db.execute(
        update(RefreshSession)
        .where(and_(RefreshSession.user_id == user_id, RefreshSession.revoked_at.is_(None)))
        .values(revoked_at=now, revoked_reason=reason)
    )


async def create_login_session(
    db: AsyncSession,
    *,
    settings: Settings,
    user: User,
    audience: str,
) -> tuple[str, int, str, str]:
    access_token, expires_in = create_access_token(
        settings=settings,
        user_id=user.id,
        role=user.role,
        audience=audience,
        admin_tier=user.admin_tier,
    )
    raw_refresh = generate_opaque_token()
    csrf_token = generate_opaque_token()
    db.add(
        RefreshSession(
            id=uuid.uuid4(),
            user_id=user.id,
            family_id=uuid.uuid4(),
            token_hash=hash_opaque_token(raw_refresh),
            expires_at=datetime.now(timezone.utc) + timedelta(days=settings.refresh_token_expire_days),
        )
    )
    return access_token, expires_in, raw_refresh, csrf_token


async def rotate_refresh_session(
    db: AsyncSession,
    *,
    request: Request,
    settings: Settings,
    portal_scope: str,
    required_role: str,
    audience: str,
) -> tuple[User, str, int, str, str]:
    validate_csrf_and_origin(request, settings, portal_scope)
    refresh_cookie_name, _ = cookie_names_for_portal(portal_scope)
    raw_token = request.cookies.get(refresh_cookie_name)
    if not raw_token:
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="UNAUTHENTICATED",
            message="Refresh token cookie is missing.",
        )

    token_hash = hash_opaque_token(raw_token)
    session_row = (
        await db.execute(
            select(RefreshSession).where(RefreshSession.token_hash == token_hash).with_for_update()
        )
    ).scalar_one_or_none()

    if session_row is None:
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="UNAUTHENTICATED",
            message="Invalid refresh session.",
        )

    now = datetime.now(timezone.utc)
    if session_row.revoked_at is not None:
        # Family reuse detection -> revoke entire family immediately
        await db.execute(
            update(RefreshSession)
            .where(
                and_(
                    RefreshSession.family_id == session_row.family_id,
                    RefreshSession.revoked_at.is_(None),
                )
            )
            .values(revoked_at=now, revoked_reason="REUSE_DETECTED")
        )
        await record_audit_log(
            db,
            actor_user_id=session_row.user_id,
            actor_type=required_role,
            action="REFRESH_TOKEN_REUSE_DETECTED",
            resource_type="refresh_session",
            resource_id=session_row.family_id,
            ip_address=request.client.host if request.client else None,
            details={"family_id": str(session_row.family_id), "portal_scope": portal_scope},
        )
        await db.commit()
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="TOKEN_EXPIRED",
            message="Refresh token reuse detected. Session family revoked.",
        )

    if session_row.expires_at <= now:
        session_row.revoked_at = now
        session_row.revoked_reason = "EXPIRED"
        await db.commit()
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="TOKEN_EXPIRED",
            message="Refresh session expired.",
        )

    user = (await db.execute(select(User).where(User.id == session_row.user_id))).scalar_one_or_none()
    if user is None or not user.is_active:
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="UNAUTHENTICATED",
            message="Account is inactive.",
        )
    if user.role != required_role:
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="FORBIDDEN_PORTAL",
            message="Refresh token cannot be used on this portal.",
        )

    new_raw = generate_opaque_token()
    new_csrf = generate_opaque_token()
    new_session = RefreshSession(
        id=uuid.uuid4(),
        user_id=user.id,
        family_id=session_row.family_id,
        token_hash=hash_opaque_token(new_raw),
        expires_at=now + timedelta(days=settings.refresh_token_expire_days),
    )
    db.add(new_session)
    await db.flush()
    session_row.revoked_at = now
    session_row.revoked_reason = "ROTATED"
    session_row.replaced_by_session_id = new_session.id

    access_token, expires_in = create_access_token(
        settings=settings,
        user_id=user.id,
        role=user.role,
        audience=audience,
        admin_tier=user.admin_tier,
    )
    await db.commit()
    return user, access_token, expires_in, new_raw, new_csrf


async def revoke_current_refresh_session(
    db: AsyncSession,
    *,
    request: Request,
    settings: Settings,
    portal_scope: str,
) -> None:
    validate_csrf_and_origin(request, settings, portal_scope)
    refresh_cookie_name, _ = cookie_names_for_portal(portal_scope)
    raw_token = request.cookies.get(refresh_cookie_name)
    if raw_token:
        token_hash = hash_opaque_token(raw_token)
        row = (
            await db.execute(select(RefreshSession).where(RefreshSession.token_hash == token_hash))
        ).scalar_one_or_none()
        if row is not None and row.revoked_at is None:
            row.revoked_at = datetime.now(timezone.utc)
            row.revoked_reason = "LOGOUT"
            await db.commit()


async def issue_password_reset(
    db: AsyncSession,
    *,
    email: str,
    portal_scope: str,
    required_role: str,
    settings: Settings,
) -> None:
    user = (
        await db.execute(select(User).where(User.email == email.strip().lower()))
    ).scalar_one_or_none()
    if user is None or not user.is_active or user.role != required_role:
        return

    raw_token = generate_opaque_token()
    prt = PasswordResetToken(
        id=uuid.uuid4(),
        user_id=user.id,
        portal_scope=portal_scope,
        token_hash=hash_opaque_token(raw_token),
        expires_at=datetime.now(timezone.utc) + timedelta(minutes=30),
    )
    db.add(prt)
    reset_url = f"{settings.frontend_origin.rstrip('/')}/reset-password?token={raw_token}"
    await enqueue_outbox_job(
        db,
        job_type="EMAIL_DISPATCH",
        aggregate_type="password_reset_token",
        aggregate_id=prt.id,
        external_idempotency_key=f"pwdreset:{prt.id}",
        payload={
            "user_id": str(user.id),
            "portal_scope": portal_scope,
            "to_email": user.email,
            "subject": "PaySplit Password Reset",
            "text_body": f"Use this link to reset your password: {reset_url}",
            "token": raw_token,
        },
    )
    await db.commit()


async def complete_password_reset(
    db: AsyncSession,
    *,
    token: str,
    new_password: str,
    expected_portal_scope: str,
    ip_address: str | None = None,
) -> None:
    token_hash = hash_opaque_token(token)
    prt = (
        await db.execute(
            select(PasswordResetToken).where(PasswordResetToken.token_hash == token_hash).with_for_update()
        )
    ).scalar_one_or_none()

    now = datetime.now(timezone.utc)
    if prt is None or prt.used_at is not None or prt.expires_at <= now:
        raise ApiError(
            status_code=status.HTTP_400_BAD_REQUEST,
            code="VALIDATION_ERROR",
            message="Password reset token is invalid or expired.",
        )
    if prt.portal_scope != expected_portal_scope:
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="FORBIDDEN_PORTAL",
            message="Password reset token belongs to a different portal.",
        )

    user = (await db.execute(select(User).where(User.id == prt.user_id).with_for_update())).scalar_one()
    user.password_hash = hash_password(new_password)
    user.updated_at = now
    prt.used_at = now
    await revoke_all_refresh_sessions(db, user_id=user.id, reason="PASSWORD_RESET")
    await record_audit_log(
        db,
        actor_user_id=user.id,
        actor_type=user.role,
        action="PASSWORD_RESET_COMPLETED",
        resource_type="user",
        resource_id=user.id,
        ip_address=ip_address,
        details={"portal_scope": expected_portal_scope},
    )
    await db.commit()


async def close_customer_account(
    db: AsyncSession,
    *,
    user: User,
    current_password: str,
    ip_address: str | None = None,
) -> None:
    if not verify_password(current_password, user.password_hash):
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="STEP_UP_REQUIRED",
            message="Current password verification failed.",
        )

    # Check open balances and active outbound transfers
    positive_wallet = (
        await db.execute(
            select(Wallet).where(
                Wallet.user_id == user.id,
                Wallet.account_scope == "USER",
                Wallet.deleted_at.is_(None),
                Wallet.balance_kobo > 0,
            )
        )
    ).scalar_one_or_none()
    if positive_wallet is not None:
        raise ApiError(
            status_code=status.HTTP_409_CONFLICT,
            code="STATE_CONFLICT",
            message="Account cannot be closed while any wallet holds a positive balance.",
        )

    active_transfer = (
        await db.execute(
            select(PayoutTransfer).where(
                PayoutTransfer.user_id == user.id,
                PayoutTransfer.status.in_(("INITIATED", "OTP_REQUIRED", "PENDING", "UNCERTAIN")),
            )
        )
    ).scalar_one_or_none()
    if active_transfer is not None:
        raise ApiError(
            status_code=status.HTTP_409_CONFLICT,
            code="STATE_CONFLICT",
            message="Account cannot be closed while outbound transfers are pending or uncertain.",
        )

    user.is_active = False
    user.updated_at = datetime.now(timezone.utc)
    await revoke_all_refresh_sessions(db, user_id=user.id, reason="ACCOUNT_CLOSED")
    await record_audit_log(
        db,
        actor_user_id=user.id,
        actor_type="USER",
        action="ACCOUNT_CLOSED",
        resource_type="user",
        resource_id=user.id,
        ip_address=ip_address,
    )
    await db.commit()
